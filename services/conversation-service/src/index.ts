import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { Sequelize } from 'sequelize';

import { envConfig } from './config/env.config.js';
import { conversationRoutes } from './routes/index.js';
import { initModels } from '@db-insight/db-library';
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

app.use('/conversations', conversationRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const startServer = async () => {
    try {
        const sequelize = new Sequelize(envConfig.db.url, {
            dialect: 'postgres',
            logging: envConfig.db.logging ? (sql) => logger.debug(sql) : false,
        });
        await sequelize.authenticate();
        initModels(sequelize);
        // Note: Database sync is handled by auth-service only to prevent race conditions
        app.listen(envConfig.port, () => logger.info(`${envConfig.serviceName} running on port ${envConfig.port}`));
    } catch (error) {
        logger.error('Failed to start server', error);
        process.exit(1);
    }
};

startServer();
export { app };
