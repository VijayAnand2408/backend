import { Conversation, Message } from '@db-insight/db-library';
import type { MessageRole } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';
import { AppError, HTTP_STATUS, ERROR_CODES } from '@db-insight/shared';

export interface CreateConversationDto {
    userId: string;
    projectId: string;
    title?: string;
}

export interface AddMessageDto {
    conversationId: string;
    role: MessageRole;
    content: string;
    metadata?: Record<string, unknown>;
}

export class ConversationService {
    async getConversations(userId: string, projectId?: string) {
        const where: Record<string, string> = { userId };
        if (projectId) where.projectId = projectId;

        return Conversation.findAll({
            where,
            order: [['updatedAt', 'DESC']],
        });
    }

    async getConversationById(conversationId: string) {
        const conversation = await Conversation.findByPk(conversationId);
        if (!conversation) {
            throw new AppError('Conversation not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.CONVERSATION_NOT_FOUND);
        }
        return conversation;
    }

    async createConversation(data: CreateConversationDto) {
        return Conversation.create({
            id: uuidv4(),
            userId: data.userId,
            projectId: data.projectId,
            title: data.title || 'New Conversation',
        });
    }

    async deleteConversation(conversationId: string) {
        const conversation = await Conversation.findByPk(conversationId);
        if (!conversation) {
            throw new AppError('Conversation not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.CONVERSATION_NOT_FOUND);
        }
        await Message.destroy({ where: { conversationId } });
        await conversation.destroy();
        return true;
    }

    async getMessages(conversationId: string) {
        await this.getConversationById(conversationId);
        return Message.findAll({
            where: { conversationId },
            order: [['createdAt', 'ASC']],
        });
    }

    async addMessage(data: AddMessageDto) {
        await this.getConversationById(data.conversationId);

        const message = await Message.create({
            id: uuidv4(),
            conversationId: data.conversationId,
            role: data.role,
            content: data.content,
            metadata: data.metadata || null,
        });

        await Conversation.update(
            { updatedAt: new Date() },
            { where: { id: data.conversationId } }
        );

        return message;
    }

    async updateConversationTitle(conversationId: string, title: string) {
        const conversation = await this.getConversationById(conversationId);
        await conversation.update({ title });
        return conversation;
    }
}
