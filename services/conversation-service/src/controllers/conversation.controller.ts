import type { Request, Response, NextFunction } from 'express';
import { ConversationService } from '../services/conversation.service.js';
import { HTTP_STATUS } from '@db-insight/shared';

export class ConversationController {
    private conversationService: ConversationService;

    constructor() {
        this.conversationService = new ConversationService();
    }

    getConversations = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const userId = req.query.userId as string || 'dev-user';
            const projectId = req.query.projectId as string | undefined;
            const conversations = await this.conversationService.getConversations(userId, projectId);
            res.json({ success: true, data: conversations });
        } catch (error) {
            next(error);
        }
    };

    getConversationById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const conversation = await this.conversationService.getConversationById(req.params.id);
            res.json({ success: true, data: conversation });
        } catch (error) {
            next(error);
        }
    };

    createConversation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { userId, projectId, title } = req.body;
            const conversation = await this.conversationService.createConversation({
                userId: userId || 'dev-user',
                projectId,
                title,
            });
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: conversation });
        } catch (error) {
            next(error);
        }
    };

    deleteConversation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            await this.conversationService.deleteConversation(req.params.id);
            res.status(HTTP_STATUS.NO_CONTENT).send();
        } catch (error) {
            next(error);
        }
    };

    getMessages = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const messages = await this.conversationService.getMessages(req.params.id);
            res.json({ success: true, data: messages });
        } catch (error) {
            next(error);
        }
    };

    addMessage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { role, content, metadata } = req.body;
            const message = await this.conversationService.addMessage({
                conversationId: req.params.id,
                role,
                content,
                metadata,
            });
            res.status(HTTP_STATUS.CREATED).json({ success: true, data: message });
        } catch (error) {
            next(error);
        }
    };
}
