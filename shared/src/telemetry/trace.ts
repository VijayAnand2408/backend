
import { randomUUID } from 'crypto';

/**
 * Generate a UUID v4 for tracing
 */
export function generateTraceId(): string {
    return randomUUID();
}

/**
 * Standard Context for tracing across services
 */
export interface TraceContext {
    traceId: string;
    projectId?: string;
    requestId?: string;
    userId?: string;
}

/**
 * Standardize headers for inter-service communication
 */
export function getTraceHeaders(context: Partial<TraceContext>): Record<string, string> {
    const headers: Record<string, string> = {};
    if (context.traceId) headers['x-trace-id'] = context.traceId;
    if (context.projectId) headers['x-project-id'] = context.projectId;
    if (context.requestId) headers['x-request-id'] = context.requestId;
    return headers;
}
