import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), `.env.${process.env.NODE_ENV || 'development'}`) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3013', 10),
    serviceName: process.env.SERVICE_NAME || 'ingestion-service',
    db: { url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', logging: process.env.DB_LOGGING === 'true' },
    services: {
        llmGateway: process.env.LLM_GATEWAY_SERVICE_URL || 'http://localhost:3009',
        catalog: process.env.CATALOG_SERVICE_URL || 'http://localhost:3012',
        project: process.env.PROJECT_SERVICE_URL || 'http://localhost:3011',
    },
    upload: { maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '52428800', 10), uploadDir: process.env.UPLOAD_DIR || './uploads' },
    logging: { level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error' },
    security: { corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000' },
};
