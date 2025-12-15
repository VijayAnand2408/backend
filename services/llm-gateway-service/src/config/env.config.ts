import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), `.env.${process.env.NODE_ENV || 'development'}`) });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const envConfig = {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3009', 10),
    serviceName: process.env.SERVICE_NAME || 'llm-gateway-service',
    llm: {
        apiUrl: process.env.LLM_API_URL || 'http://localhost:11434',
        model: process.env.LLM_MODEL || 'llama3.2:1b',
        embeddingModel: process.env.LLM_EMBEDDING_MODEL || 'nomic-embed-text',
        timeout: parseInt(process.env.LLM_TIMEOUT || '120000', 10),
        embeddingDim: parseInt(process.env.LLM_EMBEDDING_DIM || '768', 10), // Expected dimension for pgvector validation
    },
    logging: { level: (process.env.LOG_LEVEL || 'debug') as 'debug' | 'info' | 'warn' | 'error' },
    security: { corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000' },
};
