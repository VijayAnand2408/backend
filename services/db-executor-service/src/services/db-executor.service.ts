import pg from 'pg';
import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { AppError, HTTP_STATUS, ERROR_CODES, createLogger, TelemetryError, AppErrorCode, toTelemetryError } from '@db-insight/shared';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level, suppressInfoDebug: true });
const { Pool } = pg;

const BLOCKED_KEYWORDS = ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'TRUNCATE', 'ALTER', 'CREATE', 'GRANT', 'REVOKE', 'EXECUTE', 'CALL'];

// =============================================================================
// Phase-4: Structured Error Codes for DB Execution
// Maps PostgreSQL error codes to semantic error codes for downstream consumption
// =============================================================================
export type ExecutionErrorCode =
    | 'COLUMN_NOT_FOUND'
    | 'TABLE_NOT_FOUND'
    | 'SYNTAX_ERROR'
    | 'PERMISSION_DENIED'
    | 'TIMEOUT'
    | 'CONNECTION_ERROR'
    | 'UNKNOWN';

const PG_ERROR_MAP: Record<string, ExecutionErrorCode> = {
    '42703': 'COLUMN_NOT_FOUND',   // undefined_column
    '42P01': 'TABLE_NOT_FOUND',    // undefined_table
    '42601': 'SYNTAX_ERROR',       // syntax_error
    '42501': 'PERMISSION_DENIED',  // insufficient_privilege
    '57014': 'TIMEOUT',            // query_canceled (statement_timeout)
    '08000': 'CONNECTION_ERROR',   // connection_exception
    '08003': 'CONNECTION_ERROR',   // connection_does_not_exist
    '08006': 'CONNECTION_ERROR',   // connection_failure
};

/**
 * Map PostgreSQL error code to structured ExecutionErrorCode
 */
function mapPgErrorCode(pgCode: string | undefined): ExecutionErrorCode {
    if (!pgCode) return 'UNKNOWN';
    return PG_ERROR_MAP[pgCode] || 'UNKNOWN';
}

// Cache pools per project to reuse connections
const projectPools = new Map<string, pg.Pool>();

export interface QueryResult {
    rows: Record<string, unknown>[];
    rowCount: number;
    fields: Array<{ name: string; dataType: string }>;
    executionTimeMs: number;
}

interface ProjectConnection {
    host: string;
    port: number;
    databaseName: string;
    username: string;
    password: string;
}

export class DbExecutorService {
    /**
     * Get or create a connection pool for a project
     */
    private async getPoolForProject(projectId: string): Promise<pg.Pool> {
        // Check cache first
        if (projectPools.has(projectId)) {
            return projectPools.get(projectId)!;
        }

        try {
            // Fetch connection details from project-service
            const response = await axios.get(`${envConfig.services.projectService}/projects/${projectId}/connection`);
            const conn: ProjectConnection = response.data.data;

            if (!conn || !conn.host) {
                throw new AppError(
                    'No database connection configured for this project',
                    HTTP_STATUS.BAD_REQUEST,
                    ERROR_CODES.VALIDATION_ERROR
                );
            }

            // Create new pool with SSL for AWS RDS
            const pool = new Pool({
                host: conn.host,
                port: conn.port || 5432,
                database: conn.databaseName,
                user: conn.username,
                password: conn.password,
                max: 5,
                idleTimeoutMillis: 30000,
                connectionTimeoutMillis: 10000,
                ssl: { rejectUnauthorized: false },
            });

            projectPools.set(projectId, pool);
            logger.info(`Created connection pool for project ${projectId}`);
            return pool;
        } catch (error) {
            if (error instanceof AppError) throw error;
            const err = error as Error;
            logger.error('Failed to get project connection', { projectId, error: err.message });
            throw new AppError(
                `Failed to get database connection: ${err.message}`,
                HTTP_STATUS.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR
            );
        }
    }

    /**
     * Run EXPLAIN (FORMAT JSON) on a query to validate semantics without executing.
     * Only allows SELECT queries for safety.
     */
    async explainQuery(projectId: string, sql: string, traceId?: string): Promise<{ valid: boolean; error?: string; plan?: any }> {
        // safety check: only explain SELECT
        const normalized = sql.trim().toLowerCase();
        if (!normalized.startsWith('select') && !normalized.startsWith('with')) {
            return { valid: false, error: 'Only SELECT queries can be explained' };
        }

        // Block DML keywords just in case
        if (BLOCKED_KEYWORDS.some(kw => sql.toUpperCase().includes(kw))) {
            return { valid: false, error: 'DML keywords are not allowed in explain' };
        }

        const pool = await this.getPoolForProject(projectId);
        const client = await pool.connect();
        try {
            // Set short timeout for explain
            await client.query('SET statement_timeout = 5000');
            const result = await client.query(`EXPLAIN (FORMAT JSON) ${sql}`);
            return { valid: true, plan: result.rows[0]['QUERY PLAN'] };
        } catch (error: any) {
            const pgError = error.code ? mapPgErrorCode(error.code) : 'UNKNOWN';
            const msg = error.message || 'Unknown explanation error';
            logger.warn('EXPLAIN failed', { projectId, error: msg, code: pgError, traceId });
            return { valid: false, error: msg };
        } finally {
            client.release();
        }
    }

    async executeQuery(projectId: string, sql: string, traceId?: string): Promise<QueryResult> {
        const startTime = Date.now();

        // Validate SQL is read-only
        const validation = this.validateQuery(sql);
        if (!validation.valid) {
            throw new AppError(validation.error || 'Invalid query', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.UNSAFE_QUERY);
        }

        try {
            const pool = await this.getPoolForProject(projectId);
            const client = await pool.connect();

            try {
                // Set statement timeout
                await client.query(`SET statement_timeout = ${envConfig.query.timeout}`);

                // Add LIMIT if not present to prevent large result sets
                const limitedSql = this.addLimitIfNeeded(sql);

                logger.debug('Executing query', { projectId, sql: limitedSql.substring(0, 200), traceId });
                const result = await client.query(limitedSql);

                return {
                    rows: result.rows as Record<string, unknown>[],
                    rowCount: result.rowCount ?? result.rows.length,
                    fields: result.fields?.map(f => ({ name: f.name, dataType: String(f.dataTypeID) })) || [],
                    executionTimeMs: Date.now() - startTime,
                };
            } finally {
                client.release();
            }
        } catch (error) {
            const err = error as Error;
            // Phase-4: Extract PostgreSQL error code and map to structured code
            const pgError = error as any;
            const pgCode = pgError.code as string | undefined;
            const mappedCode = mapPgErrorCode(pgCode);

            let appCode = AppErrorCode.DB_EXEC_ERROR;
            if (mappedCode === 'TIMEOUT') appCode = AppErrorCode.DB_TIMEOUT;
            if (mappedCode === 'CONNECTION_ERROR') appCode = AppErrorCode.DB_CONNECTION_ERROR;

            logger.error('Query execution failed', {
                projectId,
                error: err.message,
                pgCode,
                mappedCode,
                detail: pgError.detail,
                hint: pgError.hint,
                traceId
            });

            // Throw structured TelemetryError
            throw new TelemetryError({
                message: `Query failed: ${err.message}`,
                code: appCode,
                service: envConfig.serviceName,
                traceId,
                details: { pgCode, detail: pgError.detail, hint: pgError.hint }
            });
        }
    }

    private validateQuery(sql: string): { valid: boolean; error?: string } {
        const upperSql = sql.toUpperCase().trim();

        // Must start with SELECT or WITH (for CTEs)
        if (!upperSql.startsWith('SELECT') && !upperSql.startsWith('WITH')) {
            return { valid: false, error: 'Only SELECT queries are allowed' };
        }

        // Check for blocked keywords using word boundaries
        // This prevents false positives like CREATE in CURRENT_DATE
        for (const keyword of BLOCKED_KEYWORDS) {
            const pattern = new RegExp(`\\b${keyword}\\b`, 'i');
            if (pattern.test(sql)) {
                return { valid: false, error: `Blocked keyword found: ${keyword}` };
            }
        }

        return { valid: true };
    }

    private addLimitIfNeeded(sql: string): string {
        const upperSql = sql.toUpperCase();
        if (!upperSql.includes('LIMIT')) {
            return `${sql.trim().replace(/;$/, '')} LIMIT ${envConfig.query.maxRows}`;
        }
        return sql;
    }

    /**
     * Clear cached pool for a project (call when connection changes)
     */
    async clearProjectPool(projectId: string): Promise<void> {
        const pool = projectPools.get(projectId);
        if (pool) {
            await pool.end();
            projectPools.delete(projectId);
            logger.info(`Cleared connection pool for project ${projectId}`);
        }
    }

    /**
     * Test connection to the default database (health check)
     */
    async testConnection(): Promise<boolean> {
        try {
            const pool = new Pool({ connectionString: envConfig.db.url, max: 1 });
            const client = await pool.connect();
            await client.query('SELECT 1');
            client.release();
            await pool.end();
            return true;
        } catch {
            return false;
        }
    }
}
