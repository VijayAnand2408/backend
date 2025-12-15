import axios from 'axios';
import { Embedding } from '@db-insight/db-library';
import { envConfig } from '../config/env.config.js';
import { createLogger } from '@db-insight/shared';
import { Op, Sequelize } from 'sequelize';

const logger = createLogger({ serviceName: 'rag-service', level: envConfig.logging?.level || 'info' });

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'can']);

export interface SearchRequest {
    projectId: string;
    query: string;
    topK?: number;
}

export interface ChunkResult {
    id: string;
    text: string;
    tableName: string | null;
    kind: string;
    similarity?: number;
    metadata: Record<string, unknown> | null;
}

export class RagService {
    async searchByVector(request: SearchRequest): Promise<ChunkResult[]> {
        const topK = request.topK ?? 5;

        try {
            // Generate embedding for query
            const response = await axios.post(`${envConfig.services.llmGateway}/embeddings`, { text: request.query });
            const queryEmbedding = response.data.data?.embedding as number[] | undefined;

            if (!queryEmbedding || queryEmbedding.length === 0) {
                logger.debug('No query embedding received, falling back to keyword search', {
                    projectId: request.projectId,
                });
                return this.searchByKeyword(request);
            }

            // Format embedding as pgvector string: '[0.1,0.2,...]'
            const vectorString = `[${queryEmbedding.join(',')}]`;

            // Use pgvector's <=> operator for cosine distance (order by ASC for similarity)
            const embeddings = await Embedding.findAll({
                where: { projectId: request.projectId },
                order: [
                    [Sequelize.literal(`embedding <=> '${vectorString}'`), 'ASC'],
                ],
                limit: topK,
                // Add distance as a computed column
                attributes: {
                    include: [
                        [Sequelize.literal(`1 - (embedding <=> '${vectorString}')`), 'similarity'],
                    ],
                },
            });

            logger.debug('Vector search completed', {
                projectId: request.projectId,
                resultCount: embeddings.length,
            });

            return embeddings.map((e: any) => ({
                id: e.id,
                text: e.text,
                tableName: e.tableName,
                kind: e.kind,
                similarity: e.getDataValue('similarity'),
                metadata: e.metadata,
            }));
        } catch (error) {
            const errorInfo = error instanceof Error
                ? { message: error.message }
                : error;

            logger.warn('Vector search failed, falling back to keyword search', {
                projectId: request.projectId,
                error: errorInfo,
            });

            return this.searchByKeyword(request);
        }
    }

    async searchByKeyword(request: SearchRequest): Promise<ChunkResult[]> {
        const topK = request.topK ?? 5;

        // Tokenize: lowercase, strip punctuation at edges, filter short words and stopwords
        const rawTokens = request.query
            .toLowerCase()
            .split(/\s+/)
            .map((w) => w.replace(/^[^\w]+|[^\w]+$/g, ''))
            .filter((w) => w.length > 2);

        const keywords = rawTokens.filter((w) => !STOPWORDS.has(w));

        if (keywords.length === 0) {
            logger.debug('No keywords extracted from query', { projectId: request.projectId, query: request.query });
            return [];
        }

        const embeddings = await Embedding.findAll({
            where: {
                projectId: request.projectId,
                [Op.or]: keywords.map(kw => ({
                    text: { [Op.iLike]: `%${kw}%` }
                }))
            },
            limit: topK,
        });

        logger.debug('Keyword search completed', {
            projectId: request.projectId,
            keywords,
            resultCount: embeddings.length,
        });

        return embeddings.map(e => ({
            id: e.id,
            text: e.text,
            tableName: e.tableName,
            kind: e.kind,
            metadata: e.metadata,
        }));
    }

    async getChunks(projectId: string): Promise<ChunkResult[]> {
        const embeddings = await Embedding.findAll({
            where: { projectId },
            order: [['createdAt', 'DESC']],
        });

        return embeddings.map(e => ({
            id: e.id,
            text: e.text,
            tableName: e.tableName,
            kind: e.kind,
            metadata: e.metadata,
        }));
    }
}

