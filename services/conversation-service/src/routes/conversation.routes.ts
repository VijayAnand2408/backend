import { Router } from 'express';
import { ConversationController } from '../controllers/conversation.controller.js';

const router = Router();
const controller = new ConversationController();

router.get('/', controller.getConversations);
router.post('/', controller.createConversation);
router.get('/:id', controller.getConversationById);
router.delete('/:id', controller.deleteConversation);
router.get('/:id/messages', controller.getMessages);
router.post('/:id/messages', controller.addMessage);

export default router;
