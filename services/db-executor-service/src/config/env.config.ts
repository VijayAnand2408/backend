import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), `.env.${process.env.NODE_ENV || 'development'}`) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3014', 10),
    serviceName: process.env.SERVICE_NAME || 'db-executor-service',
    db: { url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres' },
    query: {
        timeout: parseInt(process.env.QUERY_TIMEOUT || '30000', 10),
        maxRows: parseInt(process.env.MAX_ROWS || '1000', 10),
    },
    services: {
        projectService: process.env.PROJECT_SERVICE_URL || 'http://localhost:3011',
    },
    logging: { level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error' },
    security: { corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000' },
};
