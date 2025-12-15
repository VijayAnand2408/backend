import { Embedding, Project } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';
import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger } from '@db-insight/shared';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level, suppressInfoDebug: true });

export interface ProcessFileRequest {
    projectId: string;
    fileContent: string;
    fileName: string;
}

export class IngestionService {
    async processFile(request: ProcessFileRequest): Promise<{ success: boolean; chunksCreated: number }> {
        try {
            await this.updateProjectStatus(request.projectId, 'processing');

            // Parse SQL and create semantic chunks
            const chunks = this.createSemanticChunks(request.fileContent, request.fileName);
            logger.info(`Created ${chunks.length} semantic chunks for project ${request.projectId}`);

            // Generate embeddings and store (with failure tracking)
            let chunksCreated = 0;
            let failedChunks = 0;

            for (const chunk of chunks) {
                try {
                    const embedding = await this.generateEmbedding(chunk.text);

                    // Check for empty embedding
                    if (!embedding || embedding.length === 0) {
                        failedChunks++;
                        logger.error(`Empty embedding for chunk`, { tableName: chunk.tableName });
                        continue;
                    }

                    // Format as pgvector string: '[0.1,0.2,...]'
                    const vectorString = `[${embedding.join(',')}]`;
                    await Embedding.create({
                        id: uuidv4(),
                        projectId: request.projectId,
                        tableName: chunk.tableName,
                        kind: chunk.kind,
                        text: chunk.text,
                        embedding: vectorString as unknown as number[],
                        metadata: chunk.metadata,
                    });
                    chunksCreated++;
                } catch (error) {
                    logger.error('Failed to create embedding for chunk', { tableName: chunk.tableName, error });
                    failedChunks++;
                }
            }

            // Check failure ratio - fail if too many chunks failed (>=10% threshold)
            const totalChunks = chunks.length;

            // Explicit check for zero chunks (don't divide by zero)
            if (totalChunks === 0) {
                logger.error('File ingestion failed: no chunks generated', { projectId: request.projectId });
                await this.updateProjectStatus(request.projectId, 'ai_error', 'No chunks could be generated from input');
                return { success: false, chunksCreated: 0 };
            }

            const failureRatio = failedChunks / totalChunks;
            if (failureRatio >= 0.1) {
                logger.error(`File ingestion failed: ${failedChunks}/${totalChunks} chunks failed (${Math.round(failureRatio * 100)}%)`, { projectId: request.projectId });
                await this.updateProjectStatus(request.projectId, 'ai_error', `Ingestion partially failed: ${failedChunks}/${totalChunks} chunks failed`);
                return { success: false, chunksCreated };
            }

            await this.updateProjectStatus(request.projectId, 'ai_ready');
            return { success: true, chunksCreated };
        } catch (error) {
            logger.error('File processing failed', error);
            // Generic processing error - could be file parsing, network, etc.
            await this.updateProjectStatus(request.projectId, 'ai_error', 'Processing failed');
            return { success: false, chunksCreated: 0 };
        }
    }

    private createSemanticChunks(content: string, fileName: string): Array<{ text: string; tableName: string | null; kind: 'table_schema' | 'overview'; metadata: Record<string, unknown> | null }> {
        const chunks: Array<{ text: string; tableName: string | null; kind: 'table_schema' | 'overview'; metadata: Record<string, unknown> | null }> = [];

        // Extract CREATE TABLE statements
        const tablePattern = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?(\w+)[`"']?\s*\([^;]+\);?/gi;
        let match;
        while ((match = tablePattern.exec(content)) !== null) {
            chunks.push({
                text: match[0],
                tableName: match[1],
                kind: 'table_schema',
                metadata: { fileName },
            });
        }

        // Add overview chunk
        if (chunks.length > 0) {
            const tableNames = chunks.map(c => c.tableName).join(', ');
            chunks.push({
                text: `Database schema contains the following tables: ${tableNames}`,
                tableName: null,
                kind: 'overview',
                metadata: { fileName, tableCount: chunks.length },
            });
        }

        return chunks;
    }

    private async generateEmbedding(text: string): Promise<number[]> {
        try {
            const response = await axios.post(`${envConfig.services.llmGateway}/embeddings`, { text });
            return response.data.data?.embedding || [];
        } catch {
            return [];
        }
    }

    private async updateProjectStatus(projectId: string, status: string, message?: string) {
        try {
            await axios.put(`${envConfig.services.project}/projects/${projectId}`, { status, message });
        } catch (error) {
            logger.error('Failed to update project status', error);
        }
    }

    async clearProjectEmbeddings(projectId: string): Promise<number> {
        const result = await Embedding.destroy({ where: { projectId } });
        return result;
    }

    async processSchema(request: { projectId: string; schema: any }): Promise<{ success: boolean; chunksCreated: number }> {
        const startedAt = Date.now();
        const totalSteps = 5;

        const sendProgress = async (step: number, phase: string, details?: Record<string, unknown>) => {
            const progress = JSON.stringify({
                step,
                totalSteps,
                phase,
                startedAt,
                elapsedMs: Date.now() - startedAt,
                ...details
            });
            await this.updateProjectStatus(request.projectId, 'processing', progress);
        };

        try {
            // Step 1: Saving schema
            await sendProgress(1, 'Saving schema...');
            await this.saveSchemaToProject(request.projectId, request.schema);

            // Step 2: Clearing old embeddings
            await sendProgress(2, 'Clearing existing embeddings...');
            await this.clearProjectEmbeddings(request.projectId);

            // Step 3: Preparing chunks
            await sendProgress(3, 'Preparing schema chunks...');
            const chunks: Array<{ text: string; tableName: string | null; kind: 'table_schema' | 'overview' | 'relationship'; metadata: Record<string, unknown> | null }> = [];
            const ddlStatements: string[] = [];

            if (request.schema.tables && Array.isArray(request.schema.tables)) {
                for (const table of request.schema.tables) {
                    const columns = table.columns.map((c: any) =>
                        `${c.name} ${c.type}${c.isPrimaryKey ? ' PRIMARY KEY' : ''}${c.isForeignKey ? ' FOREIGN KEY' : ''}${!c.isNullable ? ' NOT NULL' : ''}`
                    ).join(', ');

                    const createSql = `CREATE TABLE IF NOT EXISTS "${table.name}" (${columns});`;
                    ddlStatements.push(`DROP TABLE IF EXISTS "${table.name}" CASCADE;`);
                    ddlStatements.push(createSql);

                    chunks.push({
                        text: createSql,
                        tableName: table.name,
                        kind: 'table_schema',
                        metadata: { source: 'schema_editor' },
                    });
                }

                // Add relationship embeddings for better RAG search
                if (request.schema.relationships && Array.isArray(request.schema.relationships)) {
                    for (const rel of request.schema.relationships) {
                        const relText = `Foreign key relationship: ${rel.fromTable}.${rel.fromColumn} references ${rel.toTable}.${rel.toColumn}. ` +
                            `The ${rel.fromTable} table has a foreign key column ${rel.fromColumn} that links to ${rel.toTable}.${rel.toColumn}.`;

                        chunks.push({
                            text: relText,
                            tableName: rel.fromTable,  // Associate with the FK table
                            kind: 'relationship',
                            metadata: {
                                source: rel.source || 'explicit',
                                fromTable: rel.fromTable,
                                fromColumn: rel.fromColumn,
                                toTable: rel.toTable,
                                toColumn: rel.toColumn,
                            },
                        });
                    }
                }

                if (chunks.length > 0) {
                    const tableNames = request.schema.tables.map((t: any) => t.name).join(', ');
                    const relationshipCount = request.schema.relationships?.length || 0;
                    chunks.push({
                        text: `Database schema contains the following tables: ${tableNames}. There are ${relationshipCount} foreign key relationships.`,
                        tableName: null,
                        kind: 'overview',
                        metadata: { source: 'schema_editor', tableCount: request.schema.tables.length, relationshipCount },
                    });
                }
            }

            // Step 4: Generating embeddings (with sub-progress and failure tracking)
            logger.info(`Creating ${chunks.length} embeddings for project ${request.projectId}`);
            let chunksCreated = 0;
            let failedChunks = 0;

            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                // Update progress every 5 chunks or on first/last
                if (i === 0 || i === chunks.length - 1 || i % 5 === 0) {
                    await sendProgress(4, `Creating embeddings... (${i + 1}/${chunks.length})`, {
                        currentChunk: i + 1,
                        totalChunks: chunks.length,
                        chunksCreated,
                        failedChunks,
                    });
                }

                try {
                    const embedding = await this.generateEmbedding(chunk.text);

                    // Check for empty embedding (dimension validation happens in llm-gateway)
                    if (!embedding || embedding.length === 0) {
                        failedChunks++;
                        logger.error(`Empty embedding for chunk ${i + 1}/${chunks.length}`, { tableName: chunk.tableName });
                        continue;
                    }

                    // Format as pgvector string: '[0.1,0.2,...]'
                    const vectorString = `[${embedding.join(',')}]`;
                    await Embedding.create({
                        id: uuidv4(),
                        projectId: request.projectId,
                        tableName: chunk.tableName,
                        kind: chunk.kind,
                        text: chunk.text,
                        embedding: vectorString as unknown as number[],
                        metadata: chunk.metadata,
                    });
                    chunksCreated++;
                } catch (error) {
                    logger.error('Failed to create embedding for chunk', { chunkIndex: i, tableName: chunk.tableName, error });
                    failedChunks++;
                }
            }

            // Check failure ratio - if too many chunks failed, mark project as ai_error
            const totalChunks = chunks.length;

            // Explicit check for zero chunks
            if (totalChunks === 0) {
                const errorMessage = JSON.stringify({
                    step: 4,
                    totalSteps,
                    phase: 'No schema chunks to process',
                    startedAt,
                    elapsedMs: Date.now() - startedAt,
                });
                await this.updateProjectStatus(request.projectId, 'ai_error', errorMessage);
                return { success: false, chunksCreated: 0 };
            }

            const failureRatio = failedChunks / totalChunks;
            if (failureRatio >= 0.1) { // >=10% failed
                const errorMessage = JSON.stringify({
                    step: 4,
                    totalSteps,
                    phase: 'Too many embedding failures',
                    startedAt,
                    elapsedMs: Date.now() - startedAt,
                    totalChunks,
                    chunksCreated,
                    failedChunks,
                    failureRatio: Math.round(failureRatio * 100) + '%',
                });
                logger.error(`Ingestion failed: ${failedChunks}/${totalChunks} chunks failed (${Math.round(failureRatio * 100)}%)`, { projectId: request.projectId });
                await this.updateProjectStatus(request.projectId, 'ai_error', errorMessage);
                return { success: false, chunksCreated };
            }

            // Step 5: Finalizing (DDL execution - non-fatal)
            await sendProgress(5, 'Finalizing AI setup...');
            if (ddlStatements.length > 0) {
                try {
                    const { Sequelize } = require('sequelize');
                    const sequelize = new Sequelize(envConfig.db.url, {
                        dialect: 'postgres',
                        logging: false
                    });

                    logger.info(`Executing ${ddlStatements.length} DDL statements for project ${request.projectId}`);
                    try {
                        for (const sql of ddlStatements) {
                            await sequelize.query(sql);
                        }
                    } catch (dbError) {
                        logger.error('Failed to execute DDL statements', dbError);
                    } finally {
                        await sequelize.close();
                    }
                } catch (connError) {
                    logger.error('Failed to connect for DDL execution', connError);
                }
            }

            // Complete - set to ai_ready (only if failure ratio is acceptable)
            const completedMessage = JSON.stringify({
                step: totalSteps,
                totalSteps,
                phase: 'AI Ready!',
                startedAt,
                completedAt: Date.now(),
                elapsedMs: Date.now() - startedAt,
                chunksCreated,
                failedChunks,
            });
            await this.updateProjectStatus(request.projectId, 'ai_ready', completedMessage);
            return { success: true, chunksCreated };
        } catch (error) {
            logger.error('Schema processing failed', error);
            const errorMessage = JSON.stringify({
                phase: 'Error occurred',
                error: error instanceof Error ? error.message : 'Processing failed',
                startedAt,
                elapsedMs: Date.now() - startedAt
            });
            await this.updateProjectStatus(request.projectId, 'ai_error', errorMessage);
            return { success: false, chunksCreated: 0 };
        }
    }

    private async saveSchemaToProject(projectId: string, schema: any) {
        try {
            // Save schema updates directly to the schema field
            // Single source of truth - no editedSchema to avoid LLM confusion
            await axios.put(`${envConfig.services.project}/projects/${projectId}`, { schema });
            logger.info(`Schema saved to project ${projectId}`);
        } catch (error) {
            logger.error('Failed to save schema to project', error);
        }
    }
}

