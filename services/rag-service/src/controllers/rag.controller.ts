import type { Request, Response, NextFunction } from 'express';
import { RagService } from '../services/rag.service.js';

export class RagController {
    private ragService: RagService;
    constructor() { this.ragService = new RagService(); }

    search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, query, topK } = req.body;
            const chunks = await this.ragService.searchByVector({ projectId, query, topK });
            res.json({ success: true, data: { chunks } });
        } catch (error) { next(error); }
    };

    getChunks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const chunks = await this.ragService.getChunks(req.params.projectId);
            res.json({ success: true, data: chunks });
        } catch (error) { next(error); }
    };
}
