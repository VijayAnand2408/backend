import type { Request, Response, NextFunction } from 'express';
import { GuardrailService } from '../services/guardrail.service.js';

export class GuardrailController {
    private guardrailService: GuardrailService;

    constructor() {
        this.guardrailService = new GuardrailService();
    }

    classify = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { message, tableMetadata, tableNames } = req.body;
            const traceId = req.headers['x-trace-id'] as string;

            // Use async LLM-based classification with table metadata (new) or table names (legacy)
            const guardrailResult = await this.guardrailService.classifyMessage({
                message: message || '',
                tableMetadata: tableMetadata || [],
                traceId
            });

            // Convert to legacy format for backward compatibility
            const legacyResult = this.guardrailService.guardrailToLegacy(guardrailResult);

            res.json({ success: true, data: legacyResult });
        } catch (error) {
            next(error);
        }
    };

    // Sync endpoint for backward compatibility (uses fallback heuristics)
    classifySync = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { message } = req.body;
            const result = this.guardrailService.classifyMessageSync(message || '');
            res.json({ success: true, data: result });
        } catch (error) {
            next(error);
        }
    };

    quickResponse = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { classification, message } = req.body;
            const response = this.guardrailService.getQuickResponse(classification, message);
            res.json({ success: true, data: { response } });
        } catch (error) {
            next(error);
        }
    };
}

