import dotenv from 'dotenv';
import path from 'path';

// Load environment file based on NODE_ENV
const envFile = `.env.${process.env.NODE_ENV || 'development'}`;
dotenv.config({ path: path.resolve(process.cwd(), envFile) });

// Fallback to .env if specific env file not found
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3011', 10),
    serviceName: process.env.SERVICE_NAME || 'project-service',

    db: {
        url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres',
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        name: process.env.DB_NAME || 'postgres',
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        poolMin: parseInt(process.env.DB_POOL_MIN || '2', 10),
        poolMax: parseInt(process.env.DB_POOL_MAX || '10', 10),
        logging: process.env.DB_LOGGING === 'true',
    },

    services: {
        apiGateway: process.env.API_GATEWAY_URL || 'http://localhost:3001',
        catalogService: process.env.CATALOG_SERVICE_URL || 'http://localhost:3012',
        ingestionService: process.env.INGESTION_SERVICE_URL || 'http://localhost:3013',
        dbExecutorService: process.env.DB_EXECUTOR_SERVICE_URL || 'http://localhost:3007',
        llmGateway: process.env.LLM_GATEWAY_URL || 'http://localhost:3009',
    },

    logging: {
        level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error',
        format: process.env.LOG_FORMAT || 'dev',
    },

    security: {
        jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
        corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    },
};
