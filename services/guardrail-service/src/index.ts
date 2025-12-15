import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';

import { envConfig } from './config/env.config.js';
import { guardrailRoutes } from './routes/index.js';
import { createLogger, errorHandler, notFoundHandler } from '@db-insight/shared';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level, suppressInfoDebug: true });
const app = express();

app.use(helmet());
app.use(cors({ origin: envConfig.security.corsOrigin }));
app.use(compression());
app.use(express.json());

app.get('/health', (req, res) => {
    res.json({ status: 'healthy', service: envConfig.serviceName, timestamp: new Date().toISOString() });
});

app.use('/', guardrailRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

app.listen(envConfig.port, () => logger.info(`${envConfig.serviceName} running on port ${envConfig.port}`));

export { app };
