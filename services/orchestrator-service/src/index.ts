import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';

import { envConfig } from './config/env.config.js';
import { chatRoutes } from './routes/index.js';
import { createLogger, errorHandler, notFoundHandler } from '@db-insight/shared';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level });
const app = express();

app.use(helmet());
app.use(cors({ origin: envConfig.security.corsOrigin }));
app.use(compression());
app.use(express.json({ limit: '10mb' }));

app.get('/health', (req, res) => {
    res.json({ status: 'healthy', service: envConfig.serviceName, timestamp: new Date().toISOString() });
});

app.use('/', chatRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const startServer = async () => {
    try {
        app.listen(envConfig.port, () => logger.info(`${envConfig.serviceName} running on port ${envConfig.port}`));
    } catch (error) {
        logger.error('Failed to start server', error);
        process.exit(1);
    }
};

startServer();
export { app };
