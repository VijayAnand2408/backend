import { Router } from 'express';
import { DbExecutorController } from '../controllers/db-executor.controller.js';
const router = Router();
const controller = new DbExecutorController();
router.post('/execute', controller.execute);
router.post('/explain', controller.explain); // Semantic validation endpoint
router.get('/test-connection', controller.testConnection);
router.post('/pools/:projectId/clear', controller.clearPool); // Pool invalidation endpoint
export default router;
