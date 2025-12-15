import type { Request, Response, NextFunction } from 'express';
import { SynthesizerService } from '../services/synthesizer.service.js';

export class SynthesizerController {
    private synthesizerService: SynthesizerService;
    constructor() { this.synthesizerService = new SynthesizerService(); }

    synthesize = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { question, sql, result, status, errorMessage } = req.body;
            const traceId = req.headers['x-trace-id'] as string;
            const response = await this.synthesizerService.synthesize({
                question,
                sql,
                result,
                status,
                errorMessage,
                traceId
            });
            res.json({ success: true, data: response });
        } catch (error) { next(error); }
    };
}
