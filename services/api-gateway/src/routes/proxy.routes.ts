import { Router, Request, Response, RequestHandler } from 'express';
import { createProxyMiddleware, Options } from 'http-proxy-middleware';
import { envConfig } from '../config/env.config.js';
import { optionalAuthMiddleware } from '../middlewares/auth.middleware.js';

const router = Router();

// Proxy options factory - routePrefix is the path that triggers this proxy (e.g., '/projects')
// This ensures that /api/projects -> http://project-service/projects (keeping the prefix)
const createProxy = (target: string, routePrefix: string): RequestHandler => {
    const options: Options = {
        target,
        changeOrigin: true,
        // Prepend the route prefix to ensure downstream service receives the full path
        pathRewrite: (path) => `${routePrefix}${path}`,
        on: {
            proxyReq: (proxyReq, req) => {
                // Forward any custom headers
                const customReq = req as Request & { userId?: string };
                if (customReq.userId) {
                    proxyReq.setHeader('X-User-Id', customReq.userId);
                }
            },
            error: (err, req, res) => {
                console.error(`Proxy error for ${req.url}:`, err.message);
                const response = res as Response;
                if (!response.headersSent) {
                    response.status(503).json({
                        success: false,
                        error: {
                            code: 'SERVICE_UNAVAILABLE',
                            message: 'Service temporarily unavailable',
                        },
                    });
                }
            },
        },
    };
    return createProxyMiddleware(options);
};

// Auth routes - proxy to auth-service
router.use('/auth', createProxy(envConfig.services.authService, '/auth'));

// Project routes - proxy to project-service
router.use('/projects', optionalAuthMiddleware, createProxy(envConfig.services.projectService, '/projects'));

// Catalog routes - proxy to catalog-service
router.use('/catalog', optionalAuthMiddleware, createProxy(envConfig.services.catalogService, '/catalog'));

// Chat routes - proxy to orchestrator-service
router.use('/chat', optionalAuthMiddleware, createProxy(envConfig.services.orchestratorService, '/chat'));

// Conversations routes - proxy to conversation-service
router.use('/conversations', optionalAuthMiddleware, createProxy(envConfig.services.conversationService, '/conversations'));

// Ingestion routes - proxy to ingestion-service
router.use('/ingest', optionalAuthMiddleware, createProxy(envConfig.services.ingestionService, '/ingest'));

// SQL execution routes - proxy to db-executor-service
router.use('/execute', optionalAuthMiddleware, createProxy(envConfig.services.dbExecutorService, '/execute'));

// RAG routes - proxy to rag-service
router.use('/rag', optionalAuthMiddleware, createProxy(envConfig.services.ragService, '/rag'));

// LLM routes - proxy to llm-gateway-service
router.use('/llm', optionalAuthMiddleware, createProxy(envConfig.services.llmGatewayService, '/llm'));

// Learning routes - proxy to learning-service
router.use('/learning', optionalAuthMiddleware, createProxy(envConfig.services.learningService, '/learning'));

export default router;

