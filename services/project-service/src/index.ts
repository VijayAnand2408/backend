import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { Sequelize } from 'sequelize';

import { envConfig } from './config/env.config.js';
import { projectRoutes } from './routes/index.js';
import { initModels } from '@db-insight/db-library';
import { createLogger, errorHandler, notFoundHandler } from '@db-insight/shared';

// Initialize logger
const logger = createLogger({
    serviceName: envConfig.serviceName,
    level: envConfig.logging.level,
    suppressInfoDebug: true,
});

// Initialize Express app
const app = express();

// Middleware
app.use(helmet());
app.use(cors({ origin: envConfig.security.corsOrigin }));
app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        service: envConfig.serviceName,
        timestamp: new Date().toISOString(),
    });
});

// API Routes
app.use('/projects', projectRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Database connection and server start
const startServer = async () => {
    try {
        // Initialize Sequelize
        const sequelize = new Sequelize(envConfig.db.url, {
            dialect: 'postgres',
            logging: envConfig.db.logging ? (sql) => logger.debug(sql) : false,
            pool: {
                min: envConfig.db.poolMin,
                max: envConfig.db.poolMax,
            },
        });

        // Test connection
        await sequelize.authenticate();
        logger.info('Database connection established successfully');

        // Initialize models
        initModels(sequelize);
        logger.info('Database models initialized');
        // Note: Database sync is handled by auth-service only to prevent race conditions

        // Start server
        app.listen(envConfig.port, () => {
            logger.info(`${envConfig.serviceName} running on port ${envConfig.port}`);
            logger.info(`Environment: ${envConfig.nodeEnv}`);
        });
    } catch (error) {
        logger.error('Failed to start server', error);
        process.exit(1);
    }
};

startServer();

export { app };
