/**
 * Common API response types
 */

export interface SuccessResponse<T = unknown> {
    success: true;
    data: T;
    meta?: {
        page?: number;
        limit?: number;
        total?: number;
        totalPages?: number;
    };
}

export interface ErrorResponseType {
    success: false;
    error: {
        code: string;
        message: string;
        details?: unknown;
    };
}

export type ApiResponse<T = unknown> = SuccessResponse<T> | ErrorResponseType;

/**
 * Pagination parameters
 */
export interface PaginationParams {
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
}

/**
 * Service-to-service communication types
 */
export interface ServiceRequest<T = unknown> {
    requestId: string;
    timestamp: string;
    data: T;
}

export interface ServiceResponse<T = unknown> {
    requestId: string;
    timestamp: string;
    success: boolean;
    data?: T;
    error?: {
        code: string;
        message: string;
    };
}
