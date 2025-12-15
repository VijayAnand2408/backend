import { Router } from 'express';
import { SynthesizerController } from '../controllers/synthesizer.controller.js';
const router = Router();
const controller = new SynthesizerController();
router.post('/synthesize', controller.synthesize);
export default router;
