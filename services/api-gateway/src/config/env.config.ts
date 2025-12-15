import dotenv from 'dotenv';
import path from 'path';

const envFile = `.env.${process.env.NODE_ENV || 'development'}`;
dotenv.config({ path: path.resolve(process.cwd(), envFile) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3001', 10),
    serviceName: process.env.SERVICE_NAME || 'api-gateway',

    services: {
        authService: process.env.AUTH_SERVICE_URL || 'http://localhost:3002',
        conversationService: process.env.CONVERSATION_SERVICE_URL || 'http://localhost:3003',
        orchestratorService: process.env.ORCHESTRATOR_SERVICE_URL || 'http://localhost:3004',
        guardrailService: process.env.GUARDRAIL_SERVICE_URL || 'http://localhost:3005',
        sqlAgentService: process.env.SQL_AGENT_SERVICE_URL || 'http://localhost:3006',
        ragService: process.env.RAG_SERVICE_URL || 'http://localhost:3007',
        synthesizerService: process.env.SYNTHESIZER_SERVICE_URL || 'http://localhost:3008',
        llmGatewayService: process.env.LLM_GATEWAY_SERVICE_URL || 'http://localhost:3009',
        learningService: process.env.LEARNING_SERVICE_URL || 'http://localhost:3010',
        projectService: process.env.PROJECT_SERVICE_URL || 'http://localhost:3011',
        catalogService: process.env.CATALOG_SERVICE_URL || 'http://localhost:3012',
        ingestionService: process.env.INGESTION_SERVICE_URL || 'http://localhost:3013',
        dbExecutorService: process.env.DB_EXECUTOR_SERVICE_URL || 'http://localhost:3014',
    },

    rateLimit: {
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '520000', 10),
        max: parseInt(process.env.RATE_LIMIT_MAX || '100', 10),
    },

    logging: {
        level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error',
    },

    security: {
        jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
        corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    },
};
