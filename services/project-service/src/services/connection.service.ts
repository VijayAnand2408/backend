import pg from 'pg';
import { DbConnection } from '@db-insight/db-library';
import { createLogger } from '@db-insight/shared';
import { envConfig } from '../config/env.config.js';

const logger = createLogger({ serviceName: envConfig.serviceName, level: envConfig.logging.level });
const { Pool } = pg;

export interface ConnectionConfig {
    host: string;
    port: number;
    databaseName: string;
    username: string;
    password: string;
}

export interface ExtractedSchema {
    tables: Array<{
        name: string;
        columns: Array<{
            name: string;
            type: string;
            isPrimaryKey: boolean;
            isForeignKey: boolean;
            isNullable: boolean;
            defaultValue: string | null;
        }>;
    }>;
    relationships: Array<{
        id: string;
        fromTable: string;
        fromColumn: string;
        toTable: string;
        toColumn: string;
        source: 'fk' | 'inferred' | 'manual';
    }>;
}

export class ConnectionService {
    /**
     * Test if connection credentials are valid
     */
    async testConnection(config: ConnectionConfig): Promise<{ success: boolean; message: string; version?: string }> {
        const pool = new Pool({
            host: config.host,
            port: config.port,
            database: config.databaseName,
            user: config.username,
            password: config.password,
            connectionTimeoutMillis: 10000,
            max: 1,
            ssl: { rejectUnauthorized: false },
        });

        try {
            const client = await pool.connect();
            const result = await client.query('SELECT version()');
            client.release();
            await pool.end();
            return {
                success: true,
                message: 'Connection successful!',
                version: result.rows[0]?.version
            };
        } catch (error) {
            await pool.end().catch(() => { });
            const err = error as Error;
            logger.error('Connection test failed', { error: err.message });
            return { success: false, message: err.message };
        }
    }

    /**
     * Extract schema from connected database
     */
    async extractSchema(config: ConnectionConfig): Promise<ExtractedSchema> {
        const pool = new Pool({
            host: config.host,
            port: config.port,
            database: config.databaseName,
            user: config.username,
            password: config.password,
            connectionTimeoutMillis: 10000,
            max: 3,
            ssl: { rejectUnauthorized: false },
        });

        try {
            const client = await pool.connect();

            // Get all tables
            const tablesResult = await client.query(`
                SELECT table_name 
                FROM information_schema.tables 
                WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                ORDER BY table_name
            `);

            // Get all columns
            const columnsResult = await client.query(`
                SELECT 
                    c.table_name,
                    c.column_name,
                    c.data_type,
                    c.is_nullable,
                    c.column_default
                FROM information_schema.columns c
                WHERE c.table_schema = 'public'
                ORDER BY c.table_name, c.ordinal_position
            `);

            // Get primary keys
            const pkResult = await client.query(`
                SELECT 
                    tc.table_name,
                    kcu.column_name
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu 
                    ON tc.constraint_name = kcu.constraint_name
                    AND tc.table_schema = kcu.table_schema
                WHERE tc.constraint_type = 'PRIMARY KEY'
                    AND tc.table_schema = 'public'
            `);

            // Get foreign keys
            const fkResult = await client.query(`
                SELECT 
                    tc.table_name AS source_table,
                    kcu.column_name AS source_column,
                    ccu.table_name AS target_table,
                    ccu.column_name AS target_column,
                    tc.constraint_name
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu 
                    ON tc.constraint_name = kcu.constraint_name
                    AND tc.table_schema = kcu.table_schema
                JOIN information_schema.constraint_column_usage ccu 
                    ON tc.constraint_name = ccu.constraint_name
                    AND tc.table_schema = ccu.table_schema
                WHERE tc.constraint_type = 'FOREIGN KEY'
                    AND tc.table_schema = 'public'
            `);

            client.release();
            await pool.end();

            // Build primary key lookup
            const pkMap = new Map<string, Set<string>>();
            for (const row of pkResult.rows) {
                if (!pkMap.has(row.table_name)) {
                    pkMap.set(row.table_name, new Set());
                }
                pkMap.get(row.table_name)!.add(row.column_name);
            }

            // Build foreign key lookup
            const fkMap = new Map<string, Set<string>>();
            for (const row of fkResult.rows) {
                const key = `${row.source_table}.${row.source_column}`;
                fkMap.set(key, new Set([row.target_table]));
            }

            // Build columns by table
            const columnsByTable = new Map<string, any[]>();
            for (const row of columnsResult.rows) {
                if (!columnsByTable.has(row.table_name)) {
                    columnsByTable.set(row.table_name, []);
                }
                const isPK = pkMap.get(row.table_name)?.has(row.column_name) || false;
                const isFK = fkMap.has(`${row.table_name}.${row.column_name}`);

                columnsByTable.get(row.table_name)!.push({
                    name: row.column_name,
                    type: row.data_type.toUpperCase(),
                    isPrimaryKey: isPK,
                    isForeignKey: isFK,
                    isNullable: row.is_nullable === 'YES',
                    defaultValue: row.column_default,
                });
            }

            // Build tables array
            const tables = tablesResult.rows.map(row => ({
                name: row.table_name,
                columns: columnsByTable.get(row.table_name) || [],
            }));

            // Build relationships array (using frontend expected format)
            const relationships = fkResult.rows.map(row => ({
                id: row.constraint_name,
                fromTable: row.source_table,
                fromColumn: row.source_column,
                toTable: row.target_table,
                toColumn: row.target_column,
                source: 'fk' as const,
            }));

            logger.info(`Extracted schema: ${tables.length} tables, ${relationships.length} relationships`);

            return { tables, relationships };
        } catch (error) {
            await pool.end().catch(() => { });
            throw error;
        }
    }

    /**
     * Save connection to database
     */
    async saveConnection(projectId: string, config: ConnectionConfig): Promise<DbConnection> {
        const existing = await DbConnection.findOne({ where: { projectId } });

        if (existing) {
            // Update existing connection
            await existing.update({
                host: config.host,
                port: config.port,
                databaseName: config.databaseName,
                username: config.username,
                password: config.password,
                lastTestedAt: new Date(),
            });
            return existing;
        } else {
            // Create new connection
            return await DbConnection.create({
                projectId,
                host: config.host,
                port: config.port,
                databaseName: config.databaseName,
                username: config.username,
                password: config.password,
                lastTestedAt: new Date(),
            });
        }
    }

    /**
     * Get connection for a project
     */
    async getConnection(projectId: string): Promise<DbConnection | null> {
        return await DbConnection.findOne({ where: { projectId } });
    }

    /**
     * Build connection config from DbConnection model
     */
    buildConfigFromConnection(connection: DbConnection): ConnectionConfig {
        return {
            host: connection.host,
            port: connection.port,
            databaseName: connection.databaseName,
            username: connection.username,
            password: connection.password,
        };
    }
}
