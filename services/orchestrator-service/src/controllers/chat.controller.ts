import type { Request, Response, NextFunction } from 'express';
import { OrchestratorService } from '../services/orchestrator.service.js';
import { AppError, HTTP_STATUS, ERROR_CODES } from '@db-insight/shared';

export class ChatController {
    private orchestratorService: OrchestratorService;

    constructor() {
        this.orchestratorService = new OrchestratorService();
    }

    processChat = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, message, conversationId, userId } = req.body;

            if (!projectId || !message) {
                throw new AppError('projectId and message are required', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
            }

            const result = await this.orchestratorService.processChat({
                projectId,
                message,
                conversationId,
                userId,
            });

            res.json({ success: true, data: result });
        } catch (error) {
            next(error);
        }
    };
}
