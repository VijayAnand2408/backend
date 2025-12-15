import { Router } from 'express';
import { LearningController } from '../controllers/learning.controller.js';
const router = Router();
const controller = new LearningController();
router.post('/examples', controller.recordExample);
router.post('/feedback', controller.recordFeedback);
router.get('/examples/:projectId', controller.getExamples);
router.post('/similar', controller.getSimilarExamples);
export default router;
