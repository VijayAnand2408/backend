import type { Request, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service.js';
import { HTTP_STATUS } from '@db-insight/shared';

export class AuthController {
    private authService: AuthService;

    constructor() {
        this.authService = new AuthService();
    }

    /**
     * POST /auth/register
     */
    register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { email, password, name } = req.body;
            const result = await this.authService.register({ email, password, name });

            res.status(HTTP_STATUS.CREATED).json({
                success: true,
                data: result,
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /auth/login
     */
    login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { email, password } = req.body;
            const result = await this.authService.login({ email, password });

            res.json({
                success: true,
                data: result,
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /auth/refresh
     */
    refreshToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { refreshToken } = req.body;
            const tokens = await this.authService.refreshToken(refreshToken);

            res.json({
                success: true,
                data: tokens,
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * GET /auth/me
     */
    getCurrentUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const authHeader = req.headers.authorization;
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                res.status(HTTP_STATUS.UNAUTHORIZED).json({
                    success: false,
                    error: { code: 'UNAUTHORIZED', message: 'No token provided' },
                });
                return;
            }

            const token = authHeader.split(' ')[1];
            const { userId } = this.authService.verifyToken(token);
            const user = await this.authService.getCurrentUser(userId);

            res.json({
                success: true,
                data: user,
            });
        } catch (error) {
            next(error);
        }
    };

    /**
     * POST /auth/verify
     */
    verifyToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { token } = req.body;
            const result = this.authService.verifyToken(token);

            res.json({
                success: true,
                data: result,
            });
        } catch (error) {
            next(error);
        }
    };
}
