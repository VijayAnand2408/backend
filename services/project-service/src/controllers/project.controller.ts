import type { Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { ProjectService } from '../services/project.service.js';
import { ConnectionService } from '../services/connection.service.js';
import { AliasService, TableInfo } from '../services/alias.service.js';
import { AppError, createLogger } from '@db-insight/shared';
import { HTTP_STATUS, ERROR_CODES } from '@db-insight/shared';
import { envConfig } from '../config/env.config.js';
import { TableMetadata } from '@db-insight/db-library';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level });

export class ProjectController {
    private projectService: ProjectService;
    private connectionService: ConnectionService;
    private aliasService: AliasService;

    constructor() {
        this.projectService = new ProjectService();
        this.connectionService = new ConnectionService();
        this.aliasService = new AliasService();
    }

    /**
     * GET /projects
     */
    getProjects = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const userId = req.query.userId as string | undefined;
            const projects = await this.projectService.getAllProjects(userId);
            res.json({ success: true, data: projects });
        } catch (error) {
            next(error);
        }
    };

    /**
     * GET /projects/:id
     */
    getProjectById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;
            const project = await this.projectService.getProjectById(id);
            if (!project) {
                throw new AppError('Project not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.PROJECT_NOT_FOUND);
            }
            res.json({ success: true, data: project });
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /projects
     */
    createProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { name, description, userId } = req.body;
            if (!name) {
                throw new AppError('Name is required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const project = await this.projectService.createProject({ name, description, userId: userId || null });
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: project });
        } catch (error) {
            next(error);
        }
    };

    /**
     * PUT /projects/:id
     */
    updateProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;
            const project = await this.projectService.updateProject(id, req.body);
            if (!project) {
                throw new AppError('Project not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.PROJECT_NOT_FOUND);
            }
            res.json({ success: true, data: project });
        } catch (error) {
            next(error);
        }
    };

    /**
     * DELETE /projects/:id
     */
    deleteProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;
            const deleted = await this.projectService.deleteProject(id);
            if (!deleted) {
                throw new AppError('Project not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.PROJECT_NOT_FOUND);
            }
            res.status(HTTP_STATUS.NO_CONTENT).send();
        } catch (error) {
            next(error);
        }
    };

    /**
     * PATCH /projects/:id/status
     */
    updateProjectStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;
            const { status, message } = req.body;
            if (!status) {
                throw new AppError('Status is required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const project = await this.projectService.updateProjectStatus(id, status, message);
            if (!project) {
                throw new AppError('Project not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.PROJECT_NOT_FOUND);
            }
            res.json({ success: true, data: project });
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /projects/:id/test-connection
     */
    testConnection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { host, port, databaseName, username, password } = req.body;
            if (!host || !databaseName || !username || !password) {
                throw new AppError('Missing required connection parameters', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const result = await this.connectionService.testConnection({
                host, port: port || 5432, databaseName, username, password,
            });
            if (result.success) {
                res.json({ success: true, data: result });
            } else {
                res.status(HTTP_STATUS.BAD_REQUEST).json({ success: false, message: result.message });
            }
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /projects/:id/connect
     */
    connectDatabase = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;
            const { host, port, databaseName, username, password } = req.body;
            if (!host || !databaseName || !username || !password) {
                throw new AppError('Missing required connection parameters', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const config = { host, port: port || 5432, databaseName, username, password };

            // Test connection first
            const testResult = await this.connectionService.testConnection(config);
            if (!testResult.success) {
                throw new AppError(`Connection failed: ${testResult.message}`, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }

            // Extract schema from database
            const schema = await this.connectionService.extractSchema(config);

            // Save connection credentials
            await this.connectionService.saveConnection(id, config);

            // Clear cached connection pool in db-executor (connection credentials changed)
            axios.post(`${envConfig.services.dbExecutorService}/pools/${id}/clear`).catch((err) => {
                logger.warn(`Failed to clear db-executor pool for project ${id}`, err.message);
            });

            // Update project with schema - set to 'processing' while embeddings are being generated
            const project = await this.projectService.updateProject(id, {
                originalSchema: schema as unknown as Record<string, unknown>,
                schema: schema as unknown as Record<string, unknown>,
                dbType: 'postgresql',
                dbVersion: testResult.version?.split(' ')[1] || null,
                lastSchemaSync: new Date(),
                status: 'processing',
            });

            // Trigger embedding generation in background (fire-and-forget)
            // The ingestion-service will update project status to 'ai_ready' when complete
            logger.info(`Triggering embedding generation for project ${id}`);
            axios.post(`${envConfig.services.ingestionService}/ingest/start`, {
                projectId: id,
                schema: schema,
            }).then(() => {
                logger.info(`Embedding generation triggered successfully for project ${id}`);
            }).catch((error) => {
                logger.error(`Failed to trigger embedding generation for project ${id}`, error);
            });

            // Generate and upsert TableMetadata with aliases
            this.generateAndUpsertTableMetadata(id, schema).catch((error) => {
                logger.error(`Failed to generate table metadata for project ${id}`, error);
            });

            res.json({ success: true, data: { project, schema } });
        } catch (error) {
            next(error);
        }
    };


    /**
     * POST /projects/:id/sync-schema
     */
    syncSchema = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;

            // Get existing connection
            const connection = await this.connectionService.getConnection(id);
            if (!connection) {
                throw new AppError('No database connection found for this project', HTTP_STATUS.NOT_FOUND, ERROR_CODES.VALIDATION_ERROR);
            }

            // Extract fresh schema
            const config = this.connectionService.buildConfigFromConnection(connection);
            const schema = await this.connectionService.extractSchema(config);

            // Clear cached connection pool in db-executor (schema changed, may need fresh metadata)
            axios.post(`${envConfig.services.dbExecutorService}/pools/${id}/clear`).catch((err) => {
                logger.warn(`Failed to clear db-executor pool for project ${id}`, err.message);
            });

            // Update project with new schema - set to 'processing' while embeddings regenerate
            const project = await this.projectService.updateProject(id, {
                originalSchema: schema as unknown as Record<string, unknown>,
                schema: schema as unknown as Record<string, unknown>,
                lastSchemaSync: new Date(),
                status: 'processing',
            });

            await connection.update({ lastSyncedAt: new Date() });

            // Trigger embedding regeneration in background
            logger.info(`Triggering embedding regeneration for project ${id} after schema sync`);
            axios.post(`${envConfig.services.ingestionService}/ingest/start`, {
                projectId: id,
                schema: schema,
            }).then(() => {
                logger.info(`Embedding regeneration triggered successfully for project ${id}`);
            }).catch((error) => {
                logger.error(`Failed to trigger embedding regeneration for project ${id}`, error);
            });

            // Regenerate TableMetadata with aliases
            this.generateAndUpsertTableMetadata(id, schema).catch((error) => {
                logger.error(`Failed to regenerate table metadata for project ${id}`, error);
            });

            res.json({ success: true, data: { project, schema } });
        } catch (error) {
            next(error);
        }
    };


    /**
     * GET /projects/:id/connection
     */
    getConnection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;

            const connection = await this.connectionService.getConnection(id);
            if (!connection) {
                throw new AppError('No database connection found for this project', HTTP_STATUS.NOT_FOUND, ERROR_CODES.VALIDATION_ERROR);
            }

            res.json({
                success: true,
                data: {
                    host: connection.host,
                    port: connection.port,
                    databaseName: connection.databaseName,
                    username: connection.username,
                    password: connection.password,
                },
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * GET /projects/:id/connection-status
     * Returns live connection health status (does NOT expose password)
     */
    getConnectionStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;

            const connection = await this.connectionService.getConnection(id);
            if (!connection) {
                res.json({
                    success: true,
                    data: {
                        connected: false,
                        message: 'No database connection configured'
                    }
                });
                return;
            }

            // Test if connection is still valid
            const config = this.connectionService.buildConfigFromConnection(connection);
            const testResult = await this.connectionService.testConnection(config);

            res.json({
                success: true,
                data: {
                    connected: testResult.success,
                    host: connection.host,
                    port: connection.port,
                    databaseName: connection.databaseName,
                    username: connection.username,
                    // Don't expose password for security
                    dbType: 'postgresql',
                    version: testResult.version,
                    message: testResult.message
                }
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * GET /projects/:id/table-metadata
     * Returns table metadata with aliases AND columns for schema-grounded intent classification
     */
    getTableMetadata = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { id } = req.params;

            // Fetch table metadata
            const metadata = await TableMetadata.findAll({
                where: { projectId: id },
                attributes: ['tableName', 'description', 'aliases'],
                order: [['tableName', 'ASC']],
            });

            // Fetch project schema for column info
            const project = await this.projectService.getProjectById(id);
            const schema = project?.schema as { tables?: { name: string; columns?: { name: string }[] }[] } | null;

            // Build table -> columns lookup
            const tableColumns = new Map<string, string[]>();
            if (schema?.tables) {
                for (const table of schema.tables) {
                    const columns = (table.columns || []).map((c: { name: string }) => c.name);
                    tableColumns.set(table.name.toLowerCase(), columns);
                }
            }

            res.json({
                success: true,
                data: metadata.map(m => ({
                    tableName: m.tableName,
                    description: m.description,
                    aliases: m.aliases,
                    columns: tableColumns.get(m.tableName.toLowerCase()) || [],
                })),
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * Generate aliases for tables and upsert TableMetadata records
     * Called after schema extraction during connectDatabase and syncSchema
     */
    private async generateAndUpsertTableMetadata(
        projectId: string,
        schema: { tables?: Array<{ name: string; columns?: Array<{ name: string; type: string }> }> }
    ): Promise<void> {
        const tables = schema?.tables || [];
        if (tables.length === 0) {
            logger.warn(`No tables found in schema for project ${projectId}`);
            return;
        }

        logger.info(`Generating aliases for ${tables.length} tables in project ${projectId}`);

        // Convert to TableInfo format
        const tableInfos: TableInfo[] = tables.map(t => ({
            name: t.name,
            columns: (t.columns || []).map(c => ({ name: c.name, type: c.type })),
        }));

        // Generate aliases (deterministic + LLM)
        const aliasResults = await this.aliasService.generateAliases(tableInfos);

        // Delete existing metadata for this project (idempotent upsert)
        await TableMetadata.destroy({ where: { projectId } });

        // Insert new metadata records
        for (const result of aliasResults) {
            await TableMetadata.create({
                projectId,
                tableName: result.tableName,
                description: result.description,
                aliases: result.aliases,
            });
        }

        logger.info(`Generated and stored metadata for ${aliasResults.length} tables in project ${projectId}`);
    }
}
