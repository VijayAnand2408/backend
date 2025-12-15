import type { Request, Response, NextFunction } from 'express';
import { DbExecutorService } from '../services/db-executor.service.js';
import { AppError, HTTP_STATUS, ERROR_CODES, createLogger } from '@db-insight/shared';

const logger = createLogger({ serviceName: 'db-executor-service', level: 'info' });
const dbExecutorService = new DbExecutorService();

export class DbExecutorController {
    execute = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, sql } = req.body;
            const traceId = req.headers['x-trace-id'] as string;
            if (!sql) {
                throw new AppError('SQL query is required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const result = await dbExecutorService.executeQuery(projectId, sql, traceId);
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    /**
     * Run EXPLAIN (FORMAT JSON) for validation
     */
    explain = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, sql } = req.body;
            const traceId = req.headers['x-trace-id'] as string;
            if (!sql) {
                throw new AppError('SQL query is required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            const result = await dbExecutorService.explainQuery(projectId, sql, traceId);
            // Result is expected to be { valid: boolean, error?: string, plan?: any } 
            res.json({
                success: true,
                data: {
                    valid: result.valid,
                    error: result.error,
                    plan: result.plan
                }
            });
        } catch (error) { next(error); }
    };

    testConnection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const connected = await dbExecutorService.testConnection();
            res.json({ success: true, data: { connected } });
        } catch (error) { next(error); }
    };

    /**
     * Clear cached connection pool for a project
     * Call this when DB credentials are updated to force reconnection
     */
    clearPool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId } = req.params;
            if (!projectId) {
                throw new AppError('projectId is required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }
            await dbExecutorService.clearProjectPool(projectId);
            logger.info(`Pool cleared for project ${projectId}`);
            res.json({ success: true, message: `Connection pool cleared for project ${projectId}` });
        } catch (error) { next(error); }
    };
}
