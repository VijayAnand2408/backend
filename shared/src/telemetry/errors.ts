
/**
 * Standardized Error Codes for DB Insight Studio
 */
/**
 * Standardized Error Codes for DB Insight Studio
 */
export enum AppErrorCode {
    // LLM / AI Errors
    LLM_TIMEOUT = 'LLM_TIMEOUT',
    LLM_BAD_OUTPUT = 'LLM_BAD_OUTPUT',
    LLM_PROVIDER_ERROR = 'LLM_PROVIDER_ERROR',

    // Guardrail Errors
    GUARDRAIL_BLOCKED = 'GUARDRAIL_BLOCKED',

    // SQL Errors
    SQL_INVALID = 'SQL_INVALID',
    SQL_UNSAFE = 'SQL_UNSAFE',
    SQL_NO_TABLE_MATCH = 'SQL_NO_TABLE_MATCH',
    SQL_GENERATION_FAILED = 'SQL_GENERATION_FAILED',

    // Database Execution Errors
    DB_CONNECTION_ERROR = 'DB_CONNECTION_ERROR',
    DB_EXEC_ERROR = 'DB_EXEC_ERROR',
    DB_TIMEOUT = 'DB_TIMEOUT',
    DB_EXPLAIN_DOWN = 'DB_EXPLAIN_DOWN',

    // System Errors
    INTERNAL_ERROR = 'INTERNAL_ERROR',
    BAD_REQUEST = 'BAD_REQUEST',
    NOT_FOUND = 'NOT_FOUND'
}

/**
 * Base Application Error with Telemetry Support
 */
/**
 * Base Application Error with Telemetry Support
 */
export class TelemetryError extends Error {
    public readonly code: AppErrorCode;
    public readonly service: string;
    public readonly traceId?: string;
    public readonly retriable: boolean;
    public readonly details?: unknown;

    constructor(params: {
        message: string;
        code: AppErrorCode;
        service: string;
        traceId?: string;
        retriable?: boolean;
        cause?: unknown;
        details?: unknown;
    }) {
        super(params.message);
        this.name = 'TelemetryError';
        this.code = params.code;
        this.service = params.service;
        this.traceId = params.traceId;
        this.retriable = params.retriable ?? false;
        this.details = params.details;

        if (params.cause) {
            this.cause = params.cause;
        }

        // Capture stack trace
        Error.captureStackTrace(this, TelemetryError);
    }

    /**
     * Convert to JSON-safe object for logging/API responses
     */
    toJSON() {
        return {
            error: {
                message: this.message,
                code: this.code,
                service: this.service,
                traceId: this.traceId,
                retriable: this.retriable,
                details: this.details
            }
        };
    }
}

/**
 * Safe Error Mapper
 */
export function toTelemetryError(
    error: unknown,
    service: string,
    context?: { traceId?: string, defaultCode?: AppErrorCode }
): TelemetryError {
    if (error instanceof TelemetryError) {
        return error;
    }

    const message = error instanceof Error ? error.message : String(error);
    const code = context?.defaultCode || AppErrorCode.INTERNAL_ERROR;

    return new TelemetryError({
        message,
        code,
        service,
        traceId: context?.traceId,
        cause: error,
        retriable: false
    });
}
