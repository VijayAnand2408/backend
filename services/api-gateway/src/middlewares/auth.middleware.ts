import type { Request, Response, NextFunction } from 'express';
import { AppError } from '@db-insight/shared';

/**
 * Verify JWT token middleware
 * For now, this is a placeholder - implement full JWT verification in auth-service
 */
export const authMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        // For development, allow requests without auth
        if (process.env.NODE_ENV === 'development') {
            return next();
        }

        throw new AppError('No authorization token provided', 401, 'UNAUTHORIZED');
    }

    const token = authHeader.split(' ')[1];

    // TODO: Verify token with auth-service
    // For now, just pass through in development
    if (token) {
        // Add user info to request if needed
        (req as Request & { userId?: string }).userId = 'dev-user';
    }

    next();
};

/**
 * Optional auth - doesn't fail if no token
 */
export const optionalAuthMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        if (token) {
            (req as Request & { userId?: string }).userId = 'dev-user';
        }
    }

    next();
};
