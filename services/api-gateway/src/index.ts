import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';

import { envConfig } from './config/env.config.js';
import { proxyRoutes } from './routes/index.js';
import { createLogger, errorHandler, notFoundHandler } from '@db-insight/shared';

// Initialize logger
const logger = createLogger({
    serviceName: envConfig.serviceName,
    level: envConfig.logging.level,
    suppressInfoDebug: true,
});

// Initialize Express app
const app = express();

// Security middleware
app.use(helmet());
app.use(cors({
    origin: envConfig.security.corsOrigin,
    credentials: true,
}));

// Rate limiting
const limiter = rateLimit({
    windowMs: envConfig.rateLimit.windowMs,
    max: envConfig.rateLimit.max,
    message: {
        success: false,
        error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many requests, please try again later',
        },
    },
});
app.use(limiter);

// Body parsing
// Body parsing - DISABLED for proxy support
// app.use(compression()); // compression is fine
// App uses proxy, body parsing should be handled by downstream services or applied only to specific routes
// app.use(express.json({ limit: '10mb' }));
// app.use(express.urlencoded({ extended: true }));
app.use(compression());


// Request logging
app.use((req, res, next) => {
    logger.info(`${req.method} ${req.path}`, { ip: req.ip });
    next();
});

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        service: envConfig.serviceName,
        timestamp: new Date().toISOString(),
    });
});

// Service status endpoint
app.get('/services', (req, res) => {
    res.json({
        success: true,
        data: {
            services: Object.entries(envConfig.services).map(([name, url]) => ({
                name,
                url,
            })),
        },
    });
});

// Proxy routes to downstream services
app.use('/api', proxyRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server
const startServer = async () => {
    try {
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
