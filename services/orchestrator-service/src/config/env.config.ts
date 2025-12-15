import dotenv from 'dotenv';
import path from 'path';

const envFile = `.env.${process.env.NODE_ENV || 'development'}`;
dotenv.config({ path: path.resolve(process.cwd(), envFile) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3004', 10),
    serviceName: process.env.SERVICE_NAME || 'orchestrator-service',

    services: {
        guardrail: process.env.GUARDRAIL_SERVICE_URL || 'http://localhost:3005',
        sqlAgent: process.env.SQL_AGENT_SERVICE_URL || 'http://localhost:3006',
        rag: process.env.RAG_SERVICE_URL || 'http://localhost:3007',
        synthesizer: process.env.SYNTHESIZER_SERVICE_URL || 'http://localhost:3008',
        llmGateway: process.env.LLM_GATEWAY_SERVICE_URL || 'http://localhost:3009',
        conversation: process.env.CONVERSATION_SERVICE_URL || 'http://localhost:3003',
        project: process.env.PROJECT_SERVICE_URL || 'http://localhost:3011',
        catalog: process.env.CATALOG_SERVICE_URL || 'http://localhost:3012',
        dbExecutor: process.env.DB_EXECUTOR_SERVICE_URL || 'http://localhost:3014',
    },

    logging: {
        level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error',
    },

    security: {
        corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    },
};
