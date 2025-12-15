import { Router } from 'express';
import { RagController } from '../controllers/rag.controller.js';
const router = Router();
const controller = new RagController();
router.post('/search', controller.search);
router.get('/chunks/:projectId', controller.getChunks);
export default router;
