import type { Request, Response, NextFunction } from 'express';

/**
 * Application error class with status code and error code
 */
export class AppError extends Error {
    public readonly statusCode: number;
    public readonly errorCode: string;
    public readonly isOperational: boolean;
    public readonly details?: unknown;

    constructor(
        message: string,
        statusCode: number = 500,
        errorCode: string = 'INTERNAL_ERROR',
        isOperational: boolean = true,
        details?: unknown,
    ) {
        super(message);
        this.statusCode = statusCode;
        this.errorCode = errorCode;
        this.isOperational = isOperational;
        this.details = details;

        Object.setPrototypeOf(this, AppError.prototype);
        Error.captureStackTrace(this, this.constructor);
    }
}

/**
 * Error response structure
 */
export interface ErrorResponse {
    success: false;
    error: {
        code: string;
        message: string;
        details?: unknown;
    };
}

/**
 * Express error handler middleware
 */
export const errorHandler = (
    err: Error | AppError,
    req: Request,
    res: Response,
    _next: NextFunction,
): void => {
    const isAppError = err instanceof AppError;

    const statusCode = isAppError ? err.statusCode : 500;
    const errorCode = isAppError ? err.errorCode : 'INTERNAL_ERROR';
    const message = isAppError && err.isOperational ? err.message : 'An unexpected error occurred';
    const details = isAppError ? err.details : undefined;

    // Log the error
    console.error(`[ERROR] ${req.method} ${req.path}:`, {
        errorCode,
        message: err.message,
        stack: err.stack,
    });

    const response: ErrorResponse = {
        success: false,
        error: {
            code: errorCode,
            message,
            ...(details && process.env.NODE_ENV !== 'production' ? { details } : {}),
        },
    };

    res.status(statusCode).json(response);
};

/**
 * Not found handler middleware
 */
export const notFoundHandler = (req: Request, res: Response): void => {
    const response: ErrorResponse = {
        success: false,
        error: {
            code: 'NOT_FOUND',
            message: `Route ${req.method} ${req.path} not found`,
        },
    };

    res.status(404).json(response);
};

/**
 * Async handler wrapper to catch async errors
 */
export const asyncHandler = <T>(
    fn: (req: Request, res: Response, next: NextFunction) => Promise<T>,
) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
};
