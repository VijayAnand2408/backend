import type { Request, Response, NextFunction } from 'express';
import { IngestionService } from '../services/ingestion.service.js';
import { HTTP_STATUS } from '@db-insight/shared';
import fs from 'fs';

export class IngestionController {
    private ingestionService: IngestionService;
    constructor() { this.ingestionService = new IngestionService(); }

    processFile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, fileContent, fileName } = req.body;
            const result = await this.ingestionService.processFile({ projectId, fileContent, fileName });
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    uploadFile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const file = req.file;
            const { projectId } = req.body;
            if (!file) {
                res.status(HTTP_STATUS.BAD_REQUEST).json({ success: false, error: { code: 'NO_FILE', message: 'No file uploaded' } });
                return;
            }
            const fileContent = fs.readFileSync(file.path, 'utf-8');
            const result = await this.ingestionService.processFile({ projectId, fileContent, fileName: file.originalname });
            fs.unlinkSync(file.path);
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };

    clearEmbeddings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const deleted = await this.ingestionService.clearProjectEmbeddings(req.params.projectId);
            res.json({ success: true, data: { deleted } });
        } catch (error) { next(error); }
    };

    startIngestion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, schema } = req.body;
            if (!projectId || !schema) {
                res.status(HTTP_STATUS.BAD_REQUEST).json({
                    success: false,
                    error: { code: 'MISSING_FIELDS', message: 'projectId and schema are required' }
                });
                return;
            }
            // Trigger processing in background or await it? 
            // Usually start operations return quickly, but existing processFile awaits.
            // Let's await for now to be safe, user can see progress via status updates if implemented, 
            // but for this simple version, expecting a return is fine or we can return immediately only if it's long running.
            // processFile returns result, so let's await.
            const result = await this.ingestionService.processSchema({ projectId, schema });
            res.json({ success: true, data: result });
        } catch (error) { next(error); }
    };
}
