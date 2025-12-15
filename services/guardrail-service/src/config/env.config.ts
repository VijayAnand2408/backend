import dotenv from 'dotenv';
import path from 'path';

const envFile = `.env.${process.env.NODE_ENV || 'development'}`;
dotenv.config({ path: path.resolve(process.cwd(), envFile) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3005', 10),
    serviceName: process.env.SERVICE_NAME || 'guardrail-service',
    services: {
        llmGateway: process.env.LLM_GATEWAY_SERVICE_URL || 'http://localhost:3009',
        rag: process.env.RAG_SERVICE_URL || 'http://localhost:3007',
    },
    logging: {
        level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error',
    },
    security: {
        corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    },
};
