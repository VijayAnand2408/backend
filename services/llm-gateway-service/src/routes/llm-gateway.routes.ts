import { Router } from 'express';
import { LlmGatewayController } from '../controllers/llm-gateway.controller.js';
const router = Router();
const controller = new LlmGatewayController();
router.post('/generate', controller.generate);
router.post('/embeddings', controller.embeddings);
router.get('/models', controller.listModels);
router.get('/llm-health', controller.llmHealth);
export default router;
