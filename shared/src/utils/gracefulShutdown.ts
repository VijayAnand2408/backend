/**
 * Graceful Shutdown Handler
 * Handles SIGINT, SIGTERM, uncaughtException, unhandledRejection, and nodemon restarts
 */

import type http from 'http';
import { Sequelize } from 'sequelize';
import { createLogger } from './logger.js';

const logger = createLogger({ serviceName: 'shutdown' });

let isShuttingDown = false;

export interface ShutdownOptions {
    httpServer?: http.Server;
    sequelize?: Sequelize;
    cleanupFunctions?: Array<() => Promise<void>>;
    serviceName?: string;
}

export const setupGracefulShutdown = (options: ShutdownOptions): void => {
    const { httpServer, sequelize, cleanupFunctions = [], serviceName = 'service' } = options;

    const gracefulShutdown = async (): Promise<void> => {
        if (isShuttingDown) {
            return;
        }
        isShuttingDown = true;
        logger.info(`🛑 ${serviceName} shutting down...`);

        try {
            // Run custom cleanup functions
            for (const cleanup of cleanupFunctions) {
                try {
                    await cleanup();
                } catch (err) {
                    logger.error('Error in cleanup function:', err);
                }
            }

            // Close Sequelize connection
            if (sequelize) {
                await sequelize.close();
                logger.info('📦 Sequelize DB connection closed');
            }

            // Close HTTP server
            if (httpServer) {
                httpServer.close(() => {
                    logger.info('🧯 HTTP server closed');
                    process.exit(0);
                });

                // Force close after 10 seconds
                setTimeout(() => {
                    logger.warn('⏱️ Forcing shutdown after timeout');
                    process.exit(1);
                }, 10000);
            } else {
                process.exit(0);
            }
        } catch (err) {
            logger.error('❌ Error during shutdown:', err);
            process.exit(1);
        }
    };

    // Signal handlers
    process.on('SIGINT', () => {
        void gracefulShutdown();
    });

    process.on('SIGTERM', () => {
        void gracefulShutdown();
    });

    // Uncaught exception handler
    process.on('uncaughtException', (err: unknown) => {
        logger.error('💥 Uncaught exception:', err);
        void gracefulShutdown();
    });

    // Unhandled rejection handler
    process.on('unhandledRejection', (reason: unknown) => {
        logger.error('💥 Unhandled promise rejection:', reason);
        void gracefulShutdown();
    });

    // Nodemon restart handler
    process.once('SIGUSR2', () => {
        logger.info('🔄 Nodemon restart signal received (SIGUSR2)');
        void (async () => {
            await gracefulShutdown();
            // Allow nodemon to restart after cleanup
            process.kill(process.pid, 'SIGUSR2');
        })();
    });

    logger.info(`✅ Graceful shutdown handlers registered for ${serviceName}`);
};
