import type { Request, Response, NextFunction } from 'express';
import { LearningService } from '../services/learning.service.js';
import { HTTP_STATUS } from '@db-insight/shared';

export class LearningController {
    private learningService: LearningService;
    constructor() { this.learningService = new LearningService(); }

    recordExample = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const example = await this.learningService.recordExample(req.body);
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: example });
        } catch (error) { next(error); }
    };

    recordFeedback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { exampleId, feedback } = req.body;
            const example = await this.learningService.recordFeedback(exampleId, feedback);
            res.json({ success: true, data: example });
        } catch (error) { next(error); }
    };

    getExamples = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const examples = await this.learningService.getExamples(req.params.projectId, parseInt(req.query.limit as string) || 10);
            res.json({ success: true, data: examples });
        } catch (error) { next(error); }
    };

    getSimilarExamples = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, question, limit } = req.body;
            const examples = await this.learningService.getSimilarExamples(projectId, question, limit);
            res.json({ success: true, data: examples });
        } catch (error) { next(error); }
    };
}
