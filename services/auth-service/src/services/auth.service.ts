import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';
import { envConfig } from '../config/env.config.js';
import { AppError, HTTP_STATUS, ERROR_CODES } from '@db-insight/shared';

export interface RegisterDto {
    email: string;
    password: string;
    name?: string;
}

export interface LoginDto {
    email: string;
    password: string;
}

export interface AuthTokens {
    accessToken: string;
    refreshToken: string;
    expiresIn: string;
}

export interface UserResponse {
    id: string;
    email: string;
    name: string | null;
    role: string;
    isActive: boolean;
    createdAt: Date;
}

export class AuthService {
    /**
     * Register a new user
     */
    async register(data: RegisterDto): Promise<{ user: UserResponse; tokens: AuthTokens }> {
        // Check if user already exists
        const existingUser = await User.findOne({ where: { email: data.email } });
        if (existingUser) {
            throw new AppError(
                'User with this email already exists',
                HTTP_STATUS.CONFLICT,
                ERROR_CODES.USER_ALREADY_EXISTS,
            );
        }

        // Hash password
        const passwordHash = await bcrypt.hash(data.password, envConfig.bcrypt.saltRounds);

        // Create user
        const user = await User.create({
            id: uuidv4(),
            email: data.email,
            passwordHash,
            name: data.name || null,
            role: 'user',
            isActive: true,
        });

        // Generate tokens
        const tokens = this.generateTokens(user.id, user.email, user.role);

        return {
            user: this.formatUserResponse(user),
            tokens,
        };
    }

    /**
     * Login user
     */
    async login(data: LoginDto): Promise<{ user: UserResponse; tokens: AuthTokens }> {
        // Find user
        const user = await User.findOne({ where: { email: data.email } });
        if (!user) {
            throw new AppError(
                'Invalid email or password',
                HTTP_STATUS.UNAUTHORIZED,
                ERROR_CODES.INVALID_CREDENTIALS,
            );
        }

        // Check if user is active
        if (!user.isActive) {
            throw new AppError(
                'Account is deactivated',
                HTTP_STATUS.FORBIDDEN,
                ERROR_CODES.FORBIDDEN,
            );
        }

        // Verify password
        const isValid = await bcrypt.compare(data.password, user.passwordHash);
        if (!isValid) {
            throw new AppError(
                'Invalid email or password',
                HTTP_STATUS.UNAUTHORIZED,
                ERROR_CODES.INVALID_CREDENTIALS,
            );
        }

        // Generate tokens
        const tokens = this.generateTokens(user.id, user.email, user.role);

        return {
            user: this.formatUserResponse(user),
            tokens,
        };
    }

    /**
     * Refresh access token
     */
    async refreshToken(refreshToken: string): Promise<AuthTokens> {
        try {
            const decoded = jwt.verify(refreshToken, envConfig.jwt.secret) as {
                userId: string;
                email: string;
                role: string;
                type: string;
            };

            if (decoded.type !== 'refresh') {
                throw new AppError('Invalid refresh token', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.INVALID_TOKEN);
            }

            // Verify user still exists and is active
            const user = await User.findByPk(decoded.userId);
            if (!user || !user.isActive) {
                throw new AppError('User not found or inactive', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.USER_NOT_FOUND);
            }

            return this.generateTokens(user.id, user.email, user.role);
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw new AppError('Invalid or expired refresh token', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.TOKEN_EXPIRED);
        }
    }

    /**
     * Get current user by ID
     */
    async getCurrentUser(userId: string): Promise<UserResponse> {
        const user = await User.findByPk(userId);
        if (!user) {
            throw new AppError('User not found', HTTP_STATUS.NOT_FOUND, ERROR_CODES.USER_NOT_FOUND);
        }
        return this.formatUserResponse(user);
    }

    /**
     * Verify access token
     */
    verifyToken(token: string): { userId: string; email: string; role: string } {
        try {
            const decoded = jwt.verify(token, envConfig.jwt.secret) as {
                userId: string;
                email: string;
                role: string;
                type: string;
            };

            if (decoded.type !== 'access') {
                throw new AppError('Invalid access token', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.INVALID_TOKEN);
            }

            return { userId: decoded.userId, email: decoded.email, role: decoded.role };
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw new AppError('Invalid or expired token', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.TOKEN_EXPIRED);
        }
    }

    private generateTokens(userId: string, email: string, role: string): AuthTokens {
        const accessToken = jwt.sign(
            { userId, email, role, type: 'access' },
            envConfig.jwt.secret,
            { expiresIn: envConfig.jwt.expiresIn } as jwt.SignOptions,
        );

        const refreshToken = jwt.sign(
            { userId, email, role, type: 'refresh' },
            envConfig.jwt.secret,
            { expiresIn: envConfig.jwt.refreshExpiresIn } as jwt.SignOptions,
        );

        return {
            accessToken,
            refreshToken,
            expiresIn: envConfig.jwt.expiresIn,
        };
    }

    private formatUserResponse(user: User): UserResponse {
        return {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            isActive: user.isActive,
            createdAt: user.createdAt,
        };
    }
}
