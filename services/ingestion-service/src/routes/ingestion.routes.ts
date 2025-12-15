import { Router } from 'express';
import multer from 'multer';
import { IngestionController } from '../controllers/ingestion.controller.js';
import { envConfig } from '../config/env.config.js';

const router = Router();
const controller = new IngestionController();
const upload = multer({ dest: envConfig.upload.uploadDir, limits: { fileSize: envConfig.upload.maxFileSize } });

router.post('/process', controller.processFile);
router.post('/upload', upload.single('file'), controller.uploadFile);
router.post('/start', controller.startIngestion);
router.delete('/embeddings/:projectId', controller.clearEmbeddings);

export default router;
