import { Router } from 'express';
import { GuardrailController } from '../controllers/guardrail.controller.js';

const router = Router();
const controller = new GuardrailController();

router.post('/classify', controller.classify);
router.post('/quick-response', controller.quickResponse);

export default router;
