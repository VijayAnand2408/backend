import type { Request, Response, NextFunction } from 'express';
import { CatalogService } from '../services/catalog.service.js';
import { HTTP_STATUS } from '@db-insight/shared';

export class CatalogController {
    private catalogService: CatalogService;
    constructor() { this.catalogService = new CatalogService(); }

    getTables = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const tables = await this.catalogService.getTables(req.params.projectId);
            res.json({ success: true, data: tables });
        } catch (error) { next(error); }
    };

    getTableById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const table = await this.catalogService.getTableById(req.params.tableId);
            res.json({ success: true, data: table });
        } catch (error) { next(error); }
    };

    createTable = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const table = await this.catalogService.createTable(req.body);
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: table });
        } catch (error) { next(error); }
    };

    deleteTable = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            await this.catalogService.deleteTable(req.params.tableId);
            res.status(HTTP_STATUS.NO_CONTENT).send();
        } catch (error) { next(error); }
    };

    getColumns = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const columns = await this.catalogService.getColumns(req.params.tableId);
            res.json({ success: true, data: columns });
        } catch (error) { next(error); }
    };

    bulkCreateTables = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { projectId, tables } = req.body;
            const result = await this.catalogService.bulkCreateTables(projectId, tables);
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: result });
        } catch (error) { next(error); }
    };
}
