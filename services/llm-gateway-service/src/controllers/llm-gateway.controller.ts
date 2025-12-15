import type { Request, Response, NextFunction } from 'express';
import { LlmGatewayService } from '../services/llm-gateway.service.js';

export class LlmGatewayController {
    private llmService: LlmGatewayService;
    constructor() { this.llmService = new LlmGatewayService(); }

    generate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { prompt, model, temperature, maxTokens } = req.body;
            const result = await this.llmService.generate({ prompt, model, temperature, maxTokens });
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    embeddings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { text, model } = req.body;
            const result = await this.llmService.generateEmbedding({ text, model });
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    listModels = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const result = await this.llmService.listModels();
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    llmHealth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const result = await this.llmService.healthCheck();
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };
}
