import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), `.env.${process.env.NODE_ENV || 'development'}`) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3010', 10),
    serviceName: process.env.SERVICE_NAME || 'learning-service',
    db: { url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', logging: process.env.DB_LOGGING === 'true' },
    logging: { level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error' },
    security: { corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000' },
};
