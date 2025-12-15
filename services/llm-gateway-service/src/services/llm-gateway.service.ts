import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger } from '@db-insight/shared';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level, suppressInfoDebug: true });

export interface GenerateRequest {
    prompt: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
}

export interface EmbeddingRequest {
    text: string;
    model?: string;
}

export class LlmGatewayService {
    async generate(request: GenerateRequest): Promise<{ response: string }> {
        try {
            const response = await axios.post(
                `${envConfig.llm.apiUrl}/api/generate`,
                {
                    model: request.model || envConfig.llm.model,
                    prompt: request.prompt,
                    stream: false,
                    options: {
                        temperature: request.temperature || 0.7,
                        num_predict: request.maxTokens || 1024,
                    },
                },
                { timeout: envConfig.llm.timeout }
            );

            return { response: response.data.response || '' };
        } catch (error) {
            logger.error('LLM generation error', error);
            throw error;
        }
    }

    async generateEmbedding(request: EmbeddingRequest): Promise<{ embedding: number[] }> {
        try {
            const response = await axios.post(
                `${envConfig.llm.apiUrl}/api/embeddings`,
                {
                    model: request.model || envConfig.llm.embeddingModel,
                    prompt: request.text,
                },
                { timeout: envConfig.llm.timeout }
            );

            const embedding = response.data.embedding || [];

            // Validate embedding is not empty
            if (!Array.isArray(embedding) || embedding.length === 0) {
                throw new Error('Empty embedding returned from LLM');
            }

            // Validate embedding dimension matches expected (prevents silent pgvector insert failures)
            const expectedDim = envConfig.llm.embeddingDim;
            if (expectedDim && embedding.length !== expectedDim) {
                const msg = `Embedding dimension mismatch: expected ${expectedDim}, got ${embedding.length}. Check LLM_EMBEDDING_DIM env var or migrate pgvector column.`;
                logger.error(msg);
                throw new Error(msg);
            }

            return { embedding };
        } catch (error) {
            logger.error('Embedding generation error', error);
            throw error;
        }
    }

    async listModels(): Promise<{ models: string[] }> {
        try {
            const response = await axios.get(`${envConfig.llm.apiUrl}/api/tags`);
            const models = response.data.models?.map((m: { name: string }) => m.name) || [];
            return { models };
        } catch (error) {
            logger.error('Failed to list models', error);
            return { models: [] };
        }
    }

    async healthCheck(): Promise<{ healthy: boolean; model: string; embeddingModel: string }> {
        try {
            await axios.get(`${envConfig.llm.apiUrl}/api/tags`);
            return {
                healthy: true,
                model: envConfig.llm.model,
                embeddingModel: envConfig.llm.embeddingModel,
            };
        } catch {
            return { healthy: false, model: envConfig.llm.model, embeddingModel: envConfig.llm.embeddingModel };
        }
    }
}
