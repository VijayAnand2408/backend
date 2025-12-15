import type { Request, Response, NextFunction } from 'express';
import { SqlAgentService } from '../services/sql-agent.service.js';

export class SqlAgentController {
    private sqlAgentService: SqlAgentService;
    constructor() { this.sqlAgentService = new SqlAgentService(); }

    generate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { question, projectId, context, likelyTables, schemaInfo, previousSql, validationError, instruction } = req.body;
            const traceId = req.headers['x-trace-id'] as string;
            // Pass traceId to service
            const result = await this.sqlAgentService.generateSql({
                question,
                projectId,
                context,
                likelyTables,
                schemaInfo,
                previousSql,
                validationError,
                instruction,
                traceId // Add to request object
            });
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    validate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { sql } = req.body;
            const traceId = req.headers['x-trace-id'] as string;
            const result = await this.sqlAgentService.validateSql(sql, traceId);
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };
}
