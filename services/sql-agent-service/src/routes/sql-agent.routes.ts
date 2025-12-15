import { Router } from 'express';
import { SqlAgentController } from '../controllers/sql-agent.controller.js';
const router = Router();
const controller = new SqlAgentController();
router.post('/generate', controller.generate);
router.post('/validate', controller.validate);
export default router;
