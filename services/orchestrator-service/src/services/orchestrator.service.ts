/**
 * Orchestrator Service with Trust-Based Routing
 * Implements A+D+E+C-lite architecture for intent classification
 */

import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { envConfig } from '../config/env.config.js';
import { createLogger, generateTraceId, DecisionLog, sanitizeDecisionLog, AppErrorCode } from '@db-insight/shared';

const logger = createLogger({ serviceName: 'orchestrator-service', level: envConfig.logging.level });

// =============================================================================
// Types
// =============================================================================

export interface ChatRequest {
    projectId: string;
    message: string;
    conversationId?: string;
    userId?: string;
}

export interface ChatResponse {
    answer: string;
    sources?: string[];
    sqlQuery?: string | null;
    queryResult?: unknown;
    intent?: string;
    processingTimeMs: number;
    trustLevel?: TrustLevel;
    requiresConfirmation?: boolean;
    dataStatus?: 'no_sql' | 'sql_validation_error' | 'db_error' | 'no_rows' | 'single_aggregate' | 'single_row' | 'multi_row';
    validationReason?: string;
    dbError?: string;
    // Phase-4: Structured error code for downstream consumers
    errorCode?: ExecutionErrorCode;
    traceId?: string;
}

// Phase-4: Structured error codes (matches db-executor-service)
type ExecutionErrorCode =
    | 'COLUMN_NOT_FOUND'
    | 'TABLE_NOT_FOUND'
    | 'SYNTAX_ERROR'
    | 'PERMISSION_DENIED'
    | 'TIMEOUT'
    | 'CONNECTION_ERROR'
    | 'SQL_VALIDATION_ERROR'
    | 'UNKNOWN';

/**
 * Table metadata from project-service
 */
interface TableMetadataInput {
    tableName: string;
    description: string;
    aliases: string[];
}

/**
 * Guardrail result with structured multi-signal output
 */
interface GuardrailResult {
    reasoning: string;
    mentionsEntities: string[];
    likelyTables: string[];
    dataActionDetected: boolean;
    intent: string;
    confidence: number;
}

/**
 * Legacy classification result for backward compatibility
 */
interface ClassificationResult {
    intent: string;
    confidence: string;
    skipRAG: boolean;
    category: string;
    reason?: string;
    requiresSchema?: boolean;
    guardrailResult?: GuardrailResult;
}

interface SchemaTable {
    name: string;
    columns: string[];
}

interface ForeignKeyInfo {
    fromTable: string;
    fromColumn: string;
    toTable: string;
    toColumn: string;
}

interface SchemaInfo {
    tables: SchemaTable[];
    foreignKeys?: ForeignKeyInfo[];
}

interface ProjectContext {
    summary: string;
    schemaContext: string;
    status: string;
    hasSchema: boolean;
    schemaInfo?: SchemaInfo;
}

type TrustLevel = 'high' | 'medium' | 'low';

// =============================================================================
// Trust Computation
// =============================================================================

/**
 * Data action detection regex (matches guardrail-service)
 */
const DATA_ACTION_PATTERN = /\b(list|show|get|find|select|count|how many|who|which|what are|display|fetch|retrieve|top|first|last|all|total|sum|average|avg)\b/i;

/**
 * Compute trust level from guardrail result
 * Score components:
 * - dataActionDetected: +30
 * - likelyTables.length > 0: +30
 * - looksLikeDataQuestion: +20
 * - confidence >= 0.8: +20 (or +10 for >= 0.6)
 * 
 * Thresholds: high >= 80, medium >= 50, low < 50
 */
function computeTrust(result: GuardrailResult, message: string): TrustLevel {
    let score = 0;

    if (result.dataActionDetected) score += 30;
    if (result.likelyTables.length > 0) score += 30;
    if (DATA_ACTION_PATTERN.test(message)) score += 20;
    if (result.confidence >= 0.8) score += 20;
    else if (result.confidence >= 0.6) score += 10;

    logger.debug('Trust computation', { score, result });

    if (score >= 80) return 'high';
    if (score >= 50) return 'medium';
    return 'low';
}

// =============================================================================
// Orchestrator Service
// =============================================================================

export class OrchestratorService {
    /**
     * Process a chat message through the trust-based pipeline:
     * 1. Get project context + TableMetadata
     * 2. Pre-gate for broken projects (greetings still work)
     * 3. Guardrail classification with table metadata
     * 4. Compute trust level
     * 5. Route based on trust:
     *    - High: Execute full pipeline
     *    - Medium: Execute + soft confirm
     *    - Low: Clarify or fallback
     * 6. RAG retrieval (if needed)
     * 7. SQL generation + execution (if data query)
     * 8. Answer synthesis
     */
    /**
     * Process a chat message through the trust-based pipeline
     */
    async processChat(request: ChatRequest): Promise<ChatResponse> {
        const startTime = Date.now();

        // Phase 7: Telemetry Initialization
        const traceId = generateTraceId();
        const headers = {
            'x-trace-id': traceId,
            'x-project-id': request.projectId
        };

        const decisionLog: DecisionLog = {
            version: '1.0.0',
            traceId,
            projectId: request.projectId,
            timestamp: new Date().toISOString(),
            durationMs: 0,
            userMessage: request.message,
            intent: 'unknown',
            route: 'llm', // Default
            dataStatus: 'unknown'
        };

        let finalResponse: ChatResponse | undefined;

        try {
            // Step 1: Get project context + TableMetadata
            const [projectContext, tableMetadata] = await Promise.all([
                this.getProjectContext(request.projectId),
                this.getTableMetadata(request.projectId),
            ]);

            logger.debug('Project context loaded', {
                hasSchema: projectContext.hasSchema,
                status: projectContext.status,
                tableMetadataCount: tableMetadata.length,
                traceId
            });

            // ===== PHASE-6: Router Shortcuts (Deterministic Fast Path) =====
            const shortcutResponse = this.checkShortcuts(request, projectContext, startTime);
            if (shortcutResponse) {
                logger.info('Router shortcut hit', { intent: shortcutResponse.intent, traceId });
                decisionLog.route = 'shortcut';
                decisionLog.intent = shortcutResponse.intent || 'shortcut';
                decisionLog.dataStatus = shortcutResponse.dataStatus || 'no_sql';
                finalResponse = shortcutResponse;
                return finalResponse;
            }

            // Step 2: Classify with structured guardrail (includes table aliases)
            const classification = await this.classifyMessage(request.projectId, request.message, tableMetadata, headers);
            const guardrailResult = classification.guardrailResult;
            decisionLog.intent = classification.intent;

            if (!guardrailResult) {
                // Fallback to legacy behavior if no guardrail result
                finalResponse = await this.handleLegacyClassification(request, classification, projectContext, startTime);
                return finalResponse;
            }

            // Step 3: Compute trust level
            const trust = computeTrust(guardrailResult, request.message);

            logger.info('Classification complete', {
                intent: guardrailResult.intent,
                trust,
                likelyTables: guardrailResult.likelyTables,
                dataActionDetected: guardrailResult.dataActionDetected,
                confidence: guardrailResult.confidence,
                traceId
            });

            // Step 4: Handle non-data intents quickly
            if (classification.skipRAG && guardrailResult.intent !== 'data_query' && guardrailResult.intent !== 'schema_question') {
                const quickResponse = await this.getQuickResponse(classification, request.message, headers);
                finalResponse = {
                    answer: quickResponse,
                    intent: guardrailResult.intent,
                    processingTimeMs: Date.now() - startTime,
                    trustLevel: trust,
                };
                return finalResponse;
            }

            // Step 5: Project readiness gating for data queries
            if (guardrailResult.intent === 'data_query') {
                const gateResult = this.checkProjectGates(projectContext, guardrailResult, tableMetadata, trust, startTime);
                if (gateResult) {
                    finalResponse = gateResult;
                    return finalResponse;
                }
            }

            // Step 6: Route based on trust level
            finalResponse = await this.handleByTrust(request, guardrailResult, classification, projectContext, tableMetadata, trust, startTime, headers, decisionLog);
            return finalResponse;

        } catch (error) {
            logger.error('Chat processing error', { error, traceId });
            decisionLog.error = error instanceof Error ? error.message : String(error);
            finalResponse = {
                answer: 'I apologize, but I encountered an error processing your request. Please try again.',
                processingTimeMs: Date.now() - startTime,
                dataStatus: 'no_sql', // Use valid type 'no_sql' instead of 'error'
            };
            return finalResponse;
        } finally {
            if (finalResponse) {
                finalResponse.traceId = traceId;
                decisionLog.finalAnswer = finalResponse.answer;
            }
            decisionLog.durationMs = Date.now() - startTime;

            // Async save (fire and forget handled internally)
            await this.saveChatRun(decisionLog);
        }
    }

    // =========================================================================
    // Trust-Based Routing
    // =========================================================================

    private async handleByTrust(
        request: ChatRequest,
        guardrailResult: GuardrailResult,
        classification: ClassificationResult,
        projectContext: ProjectContext,
        tableMetadata: TableMetadataInput[],
        trust: TrustLevel,
        startTime: number,
        headers: Record<string, string>,
        decisionLog: DecisionLog
    ): Promise<ChatResponse> {
        // ===== PHASE-4: Handle schema questions FIRST (before any other routing) =====
        if (guardrailResult.intent === 'schema_question') {
            decisionLog.route = 'shortcut'; // It's a handler shortcut effectively
            return this.handleSchemaQuestion(request, projectContext, startTime, headers);
        }

        // ===== Check for data action with NO matching tables =====
        // This should trigger clarification, not blind execution
        if (guardrailResult.dataActionDetected && guardrailResult.likelyTables.length === 0) {
            // No tables matched - we need to clarify before executing
            if (tableMetadata.length === 0) {
                // Schema metadata not ready yet
                return {
                    answer: `I'm still learning your database schema. Please wait a moment and try again, or be more specific about which table you want to query.`,
                    intent: 'clarification_needed',
                    processingTimeMs: Date.now() - startTime,
                    trustLevel: trust,
                };
            }

            // Metadata exists but no match - suggest tables
            const tableNames = tableMetadata.map(t => t.tableName).slice(0, 10);
            return {
                answer: `I couldn't match your question to any specific tables. Here are the available tables:\n\n**${tableNames.join(', ')}**\n\nCould you specify which table you'd like to query? For example: "List all customers" or "Show orders from last month"`,
                intent: 'clarification_needed',
                processingTimeMs: Date.now() - startTime,
                trustLevel: trust,
            };
        }

        // ===== HIGH TRUST: Execute full pipeline =====
        if (trust === 'high') {
            return this.executeDataQuery(request, projectContext, guardrailResult, startTime, headers, decisionLog);
        }

        // ===== MEDIUM TRUST: Execute + soft confirm =====
        if (trust === 'medium') {
            const response = await this.executeDataQuery(request, projectContext, guardrailResult, startTime, headers, decisionLog);
            // Only add confirmation if response looks successful
            if (!response.answer.includes('error') && !response.answer.includes('apologize') && !response.answer.includes('rejected')) {
                response.answer += '\n\n*Is this what you were looking for?*';
            }
            response.trustLevel = 'medium';
            return response;
        }

        // ===== LOW TRUST: Need careful handling =====
        if (guardrailResult.dataActionDetected && guardrailResult.likelyTables.length > 0) {
            // Has action + tables but low confidence - still try to execute
            if (projectContext.status === 'ai_ready') {
                const response = await this.executeDataQuery(request, projectContext, guardrailResult, startTime, headers, decisionLog);
                if (!response.answer.includes('error') && !response.answer.includes('rejected')) {
                    response.answer += '\n\n*I\'m not fully confident about this result. Let me know if it doesn\'t look right.*';
                }
                response.trustLevel = 'low';
                return response;
            }
        }

        // Fallback to quick response
        const quickResponse = await this.getQuickResponse(classification, request.message, headers);
        return {
            answer: quickResponse,
            intent: guardrailResult.intent,
            processingTimeMs: Date.now() - startTime,
            trustLevel: 'low',
        };
    }

    /**
     * Phase-6: Deterministic Router Shortcuts
     * Bypasses LLM for common greetings, help, and schema browsing
     */
    private checkShortcuts(request: ChatRequest, projectContext: ProjectContext, startTime: number): ChatResponse | null {
        const msg = request.message.trim().toLowerCase();

        // Greeting
        if (/^(hi|hello|hey|greetings|good morning|good afternoon)([.!?]|$)/i.test(msg)) {
            return {
                answer: "Hello! I'm your database assistant. How can I help you explore your data today?",
                intent: 'greeting',
                trustLevel: 'high',
                processingTimeMs: Date.now() - startTime,
                dataStatus: 'no_sql'
            };
        }

        // Schema Question (Simple patterns)
        if (/what\s+(tables?|entities)|list.*tables|describe\s+table/i.test(msg)) {
            return this.handleSchemaQuestion(request, projectContext, startTime);
        }

        // Help
        if (/^help$|what can you do/.test(msg)) {
            return {
                answer: "I can help you query your database! You can ask questions like:\n- Show me the top 10 customers\n- What is the total revenue for last month?\n- List all tables",
                intent: 'help_request',
                trustLevel: 'high',
                processingTimeMs: Date.now() - startTime,
                dataStatus: 'no_sql'
            };
        }

        return null; // No shortcut matched
    }

    /**
     * Phase-6: Semantic Validation via DB EXPLAIN
     */
    private async explainSql(projectId: string, sql: string, headers: Record<string, string> = {}): Promise<{ valid: boolean; error?: string; explainUnavailable?: boolean }> {
        try {
            const response = await axios.post(`${envConfig.services.dbExecutor}/explain`, { projectId, sql }, { headers });
            const result = response.data.data;
            return { valid: result.valid, error: result.error };
        } catch (error) {
            logger.warn('Explain validation skipped due to infrastructure error', {
                error: (error as any).message,
                projectId
            });
            // Fail open (allow execution) but flag it
            return { valid: true, explainUnavailable: true };
        }
    }

    // =========================================================================
    // Project Gates
    // =========================================================================

    private checkProjectGates(
        projectContext: ProjectContext,
        guardrailResult: GuardrailResult,
        tableMetadata: TableMetadataInput[],
        trust: TrustLevel,
        startTime: number,
    ): ChatResponse | null {
        // Check if project has an error status
        if (projectContext.status === 'error' || projectContext.status === 'ai_error') {
            return {
                answer: "AI isn't ready for this project (status: error). Please check the project setup or re-run ingestion from the project settings.",
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Check if schema exists
        if (!projectContext.hasSchema) {
            return {
                answer: "I can't query this project yet—the database schema hasn't been extracted. Please connect a database or upload a schema first.",
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Check if AI is ready (embeddings generated)
        if (projectContext.status !== 'ai_ready') {
            return {
                answer: `AI is still processing this project (status: ${projectContext.status}). Please wait until AI is ready before asking data questions.`,
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
            };
        }

        return null; // All gates passed
    }

    // =========================================================================
    // Data Query Execution
    // =========================================================================

    private async executeDataQuery(
        request: ChatRequest,
        projectContext: ProjectContext,
        guardrailResult: GuardrailResult,
        startTime: number,
        headers: Record<string, string>,
        decisionLog: DecisionLog
    ): Promise<ChatResponse> {
        // Get RAG context
        const ragContext = await this.retrieveContext(request.projectId, request.message, headers).catch(() => []);

        // Build context for SQL generation
        let contextForSql = projectContext.schemaContext;
        if (ragContext.length > 0) {
            contextForSql = `${projectContext.schemaContext}\n\n--- Additional Context ---\n${ragContext.join('\n')}`;
        }

        logger.debug('SQL generation context', {
            hasSchema: !!projectContext.schemaContext,
            schemaLength: projectContext.schemaContext.length,
            ragChunks: ragContext.length,
            likelyTables: guardrailResult.likelyTables,
            traceId: headers['x-trace-id']
        });

        decisionLog.selectedTables = guardrailResult.likelyTables;

        // ===== Step 1: Generate SQL with validation =====
        let sqlResponse: { kind: string; sql?: string | null; reason?: string };
        const sqlStart = Date.now();

        try {
            const response = await axios.post(`${envConfig.services.sqlAgent}/generate`, {
                question: request.message,
                projectId: request.projectId,
                context: contextForSql,
                likelyTables: guardrailResult.likelyTables,
                schemaInfo: projectContext.schemaInfo,
            }, { headers });
            sqlResponse = response.data.data || { kind: 'validation_error', reason: 'No response from SQL agent' };
        } catch (error) {
            logger.error('SQL generation request failed', error);
            sqlResponse = { kind: 'validation_error', reason: 'SQL agent unavailable' };
        }

        // ===== Step 1.5: Semantic Validation & Repair (Phase 6) =====
        if (sqlResponse.kind === 'success' && sqlResponse.sql) {
            decisionLog.generatedSql = sqlResponse.sql || undefined;

            const explain = await this.explainSql(request.projectId, sqlResponse.sql, headers);

            decisionLog.explainResult = {
                unavailable: !!explain.explainUnavailable,
                valid: explain.valid,
                error: explain.error
            };

            if (!explain.valid) {
                logger.warn('Initial SQL failed semantic validation', { error: explain.error, sql: sqlResponse.sql });

                try {
                    // One-shot retry with structured feedback
                    const retryResponse = await axios.post(`${envConfig.services.sqlAgent}/generate`, {
                        question: request.message,
                        projectId: request.projectId,
                        context: contextForSql,
                        likelyTables: guardrailResult.likelyTables,
                        schemaInfo: projectContext.schemaInfo,
                        previousSql: sqlResponse.sql,
                        validationError: explain.error,
                        instruction: "Fix semantic error. Use strictly allowed columns. Simplify query."
                    }, { headers });

                    const retryData = retryResponse.data.data;
                    if (retryData && retryData.kind === 'success' && retryData.sql) {
                        logger.info('SQL repaired successfully');
                        sqlResponse = retryData;
                        // Update decision log with repaired SQL
                        decisionLog.generatedSql = sqlResponse.sql || undefined;
                    } else {
                        // Repair failed to produce valid SQL -> Treat as validation error
                        logger.warn('SQL repair failed', { reason: retryData?.reason });
                        sqlResponse = {
                            kind: 'validation_error',
                            reason: retryData?.reason || `Semantic Error: ${explain.error}`,
                            sql: sqlResponse.sql // Keep original SQL for debugging
                        };
                    }
                } catch (repairError) {
                    logger.error('SQL repair request failed', repairError);
                    sqlResponse = {
                        kind: 'validation_error',
                        reason: `Semantic Error: ${explain.error}`,
                        sql: sqlResponse.sql
                    };
                }
            }
        }

        // Snapshot validation state
        decisionLog.validationResult = {
            valid: sqlResponse.kind === 'success',
            reason: sqlResponse.reason
        };

        // ===== Step 2: Handle validation_error from SQL agent =====
        let dataStatus: 'no_sql' | 'sql_validation_error' | 'db_error' | 'no_rows' | 'single_aggregate' | 'single_row' | 'multi_row' | undefined;
        let metricInfo: { metricValue?: number; metricName?: string; timeWindow?: string } = {};

        if (sqlResponse.kind === 'validation_error') {
            dataStatus = sqlResponse.sql ? 'sql_validation_error' : 'no_sql';
            decisionLog.dataStatus = dataStatus;

            logger.warn('SQL validation failed', { reason: sqlResponse.reason, dataStatus });

            // Call synthesizer with error status
            const synthesisResponse = await axios.post(`${envConfig.services.synthesizer}/synthesize`, {
                question: request.message,
                sql: sqlResponse.sql || '',
                result: null,
                status: 'validation_error', // Legacy
                dataStatus,
                errorMessage: sqlResponse.reason || 'Could not generate a valid SQL query',
            }, { headers }).catch(() => ({ data: { data: { answer: this.getValidationErrorMessage(sqlResponse.reason) } } }));

            return {
                answer: synthesisResponse.data.data?.answer || this.getValidationErrorMessage(sqlResponse.reason),
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
                // Duplicate lines removed
                sqlQuery: sqlResponse.sql || undefined,
                queryResult: { error: sqlResponse.reason, code: 'SQL_VALIDATION_ERROR' },
                dataStatus,
                validationReason: sqlResponse.reason,
            };
        }

        const sql = sqlResponse.sql || '';
        logger.debug('SQL generated', { sql: sql.substring(0, 100) });

        // ===== Step 3: Execute SQL =====
        let queryResult: any = null;
        let dbError: string | null = null;
        let errorCode: ExecutionErrorCode | undefined;
        const execStart = Date.now();

        try {
            const execResponse = await axios.post(`${envConfig.services.dbExecutor}/execute`, {
                projectId: request.projectId,
                sql,
            }, { headers });
            queryResult = execResponse.data.data;
        } catch (error) {
            // Phase-4: Extract structured error from db-executor response
            // Path: error.response.data.error.{message, code}
            const axiosErr = error as any;
            const errorData = axiosErr?.response?.data?.error;

            if (errorData) {
                dbError = errorData.message || 'Database query failed';
                errorCode = errorData.code || 'UNKNOWN';
            } else if (axios.isAxiosError(error) && error.response?.data?.message) {
                // Fallback to legacy format
                dbError = error.response.data.message;
                errorCode = 'UNKNOWN';
            } else {
                dbError = error instanceof Error ? error.message : 'Database query failed';
                errorCode = 'UNKNOWN';
            }

            // Phase-4: Always provide queryResult shape even on error
            queryResult = { error: dbError, code: errorCode };
            logger.error('DB executor error', { error: dbError, errorCode, sql: sql.substring(0, 100) });
            dataStatus = 'db_error';

            decisionLog.executionResult = {
                error: dbError || undefined,
                durationMs: Date.now() - execStart
            };
        }

        // ===== Step 4: Classify Result (if no error so far) =====
        if (!dataStatus) {
            const rowCount = queryResult?.rowCount ?? queryResult?.rows?.length ?? 0;
            const fields: { name: string; dataTypeID?: number }[] = queryResult?.fields || [];

            decisionLog.executionResult = {
                rowCount,
                durationMs: Date.now() - execStart
            };

            if (rowCount === 0) {
                dataStatus = 'no_rows';
            } else if (rowCount === 1 && fields.length === 1) {
                // Check if it's an aggregate (numeric or explicitly mapped)
                // Heuristic: check if column name allows it (count, sum, avg) or type is numeric
                const colName = fields[0].name.toLowerCase();
                // PostgreSQL OIDs for numeric types: 20 (int8), 21 (int2), 23 (int4), 700 (float4), 701 (float8), 1700 (numeric)
                const numericOids = [20, 21, 23, 700, 701, 1700];
                const isNumericType = fields[0].dataTypeID && numericOids.includes(fields[0].dataTypeID);
                const isAggName = /count|sum|avg|max|min|total|revenue|sales|volume/.test(colName);

                if (isNumericType || isAggName) {
                    dataStatus = 'single_aggregate';
                    const row = queryResult.rows[0];
                    const val = Object.values(row)[0];
                    metricInfo.metricValue = Number(val);
                    metricInfo.metricName = this.humanizeMetricName(colName);
                } else {
                    dataStatus = 'single_row';
                }
            } else if (rowCount === 1) {
                dataStatus = 'single_row';
            } else {
                dataStatus = 'multi_row';
            }
        }

        decisionLog.dataStatus = dataStatus;

        // ===== Step 5: Synthesize answer based on outcome =====
        const synthesizePayload = {
            question: request.message,
            sql,
            result: queryResult,
            status: dbError ? 'db_error' : 'success', // Legacy
            dataStatus,
            errorMessage: dbError || undefined,
            ...metricInfo
        };

        try {
            const synthesisResponse = await axios.post(`${envConfig.services.synthesizer}/synthesize`, synthesizePayload, { headers });

            // Phase 7 telemetry: structured log for replay harness + dashboards
            logger.info('Data query completed', {
                intent: 'data_query',
                dataStatus,
                metricName: metricInfo.metricName,
                sqlKind: sqlResponse.kind,
                hasDbError: !!dbError,
                traceId: headers['x-trace-id']
            });

            return {
                answer: synthesisResponse.data.data?.answer || 'Unable to generate an answer.',
                sqlQuery: sql,
                queryResult, // Phase-4: Always return queryResult (error shape or success)
                sources: ragContext.slice(0, 3),
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
                dataStatus,
                dbError: dbError || undefined,
                errorCode, // Phase-4: Include structured error code
            };
        } catch (synthError) {
            logger.error('Synthesizer error', synthError);
            return {
                answer: dbError
                    ? this.getDbErrorMessage(dbError)
                    : `Found results for your query.`,
                sqlQuery: sql,
                queryResult, // Phase-4: Always return queryResult
                sources: ragContext.slice(0, 3),
                intent: 'data_query',
                processingTimeMs: Date.now() - startTime,
                dataStatus,
                dbError: dbError || undefined,
                errorCode, // Phase-4: Include structured error code
            };
        }
    }

    // =========================================================================
    // Phase-4: Schema Question Handler (Direct Return, No LLM)
    // =========================================================================

    /**
     * Handle schema questions directly from project context.
     * No LLM call needed - handler has complete context to answer.
     */
    private handleSchemaQuestion(
        request: ChatRequest,
        projectContext: ProjectContext,
        startTime: number,
        headers: Record<string, string> = {}
    ): ChatResponse {
        const schemaInfo = projectContext.schemaInfo;
        const message = request.message.toLowerCase();

        if (!schemaInfo || schemaInfo.tables.length === 0) {
            return {
                answer: 'No schema information available. Please ensure the database is connected and schema has been ingested.',
                dataStatus: 'no_sql',
                intent: 'schema_question',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // "what tables" -> list all table names
        if (/what\s+(tables?|entities)|list.*tables|show.*tables/.test(message)) {
            const tableList = schemaInfo.tables.map(t => `• **${t.name}** (${t.columns.length} columns)`).join('\n');
            return {
                answer: `The database contains ${schemaInfo.tables.length} tables:\n\n${tableList}`,
                dataStatus: 'no_sql',
                intent: 'schema_question',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // "describe X table" or "columns in X" -> show columns
        const describeMatch = message.match(/(?:describe|columns?\s+(?:in|of|for))\s+(?:the\s+)?(\w+)/);
        if (describeMatch) {
            const tableName = describeMatch[1];
            const table = schemaInfo.tables.find(t => t.name.toLowerCase() === tableName.toLowerCase());
            if (table) {
                return {
                    answer: `**${table.name}** table has ${table.columns.length} columns:\n${table.columns.map(c => `• ${c}`).join('\n')}`,
                    dataStatus: 'no_sql',
                    intent: 'schema_question',
                    processingTimeMs: Date.now() - startTime,
                };
            }
            return {
                answer: `Table "${tableName}" not found. Available tables: ${schemaInfo.tables.map(t => t.name).join(', ')}`,
                dataStatus: 'no_sql',
                intent: 'schema_question',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // "relationships" or "foreign keys" -> show FK info
        if (/relationship|foreign\s*key/.test(message)) {
            const fks = schemaInfo.foreignKeys || [];
            if (fks.length === 0) {
                return {
                    answer: 'No foreign key relationships found in schema.',
                    dataStatus: 'no_sql',
                    intent: 'schema_question',
                    processingTimeMs: Date.now() - startTime,
                };
            }
            const fkList = fks.map(fk => `• ${fk.fromTable}.${fk.fromColumn} → ${fk.toTable}.${fk.toColumn}`).join('\n');
            return {
                answer: `Found ${fks.length} relationships:\n\n${fkList}`,
                dataStatus: 'no_sql',
                intent: 'schema_question',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // "primary key" -> list PKs (infer from column names)
        if (/primary\s*key/.test(message)) {
            const pks = schemaInfo.tables
                .filter(t => t.columns.some(c => c.toLowerCase() === 'id' || c.toLowerCase().endsWith('_id')))
                .map(t => {
                    const pk = t.columns.find(c => c.toLowerCase() === 'id') || t.columns.find(c => c.toLowerCase().endsWith('_id'));
                    return `• ${t.name}: ${pk}`;
                });
            return {
                answer: pks.length > 0
                    ? `Likely primary keys:\n\n${pks.join('\n')}`
                    : 'Could not identify primary keys from column names.',
                dataStatus: 'no_sql',
                intent: 'schema_question',
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Fallback: list tables with brief summary
        return {
            answer: `Database schema has ${schemaInfo.tables.length} tables. Ask "what tables exist?" or "describe [table_name]" for details.`,
            dataStatus: 'no_sql',
            intent: 'schema_question',
            processingTimeMs: Date.now() - startTime,
        };
    }

    /**
     * Human-friendly validation error message
     */
    private getValidationErrorMessage(reason?: string): string {
        return `I tried to generate a SQL query for your question, but I couldn't construct a valid and safe query.

**Reason:** ${reason || 'Unknown validation error'}

I did **not** run any query. You can try:
- Being more specific about which table or metric you want
- For example: "Total gross_amount from orders last month" or "List all customers with at least one order"`;
    }

    /**
     * Human-friendly database error message
     */
    private getDbErrorMessage(error: string): string {
        return `I tried to run a query to answer your question, but the database rejected it.

**Error:** ${error}

I did **not** make any changes to your data. You can try rephrasing your question more specifically.`;
    }

    // =========================================================================
    // Legacy Classification Handler
    // =========================================================================

    private async handleLegacyClassification(
        request: ChatRequest,
        classification: ClassificationResult,
        projectContext: ProjectContext,
        startTime: number,
    ): Promise<ChatResponse> {
        // Quick responses for non-data intents
        if (classification.skipRAG) {
            const quickResponse = await this.getQuickResponse(classification, request.message);
            return {
                answer: quickResponse,
                intent: classification.intent,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Schema check for data queries
        if (classification.intent === 'data_query') {
            if (projectContext.status !== 'ai_ready') {
                return this.simpleAnswer(
                    `AI is still processing this project (status: ${projectContext.status}).`,
                    startTime,
                    classification.intent
                );
            }
        }

        // RAG retrieval + answer
        const ragContext = await this.retrieveContext(request.projectId, request.message);
        const answer = await this.generateAnswer(request.message, ragContext, projectContext.summary);

        return {
            answer,
            sources: ragContext.slice(0, 3),
            intent: classification.intent,
            processingTimeMs: Date.now() - startTime,
        };
    }

    // =========================================================================
    // Service Calls
    // =========================================================================

    private async getTableMetadata(projectId: string): Promise<TableMetadataInput[]> {
        try {
            const response = await axios.get(
                `${envConfig.services.project}/projects/${projectId}/table-metadata`
            );
            return response.data.data || [];
        } catch (error) {
            logger.warn('Failed to fetch table metadata', { projectId, error });
            return [];
        }
    }

    private async classifyMessage(projectId: string, message: string, tableMetadata: TableMetadataInput[], headers: Record<string, string> = {}): Promise<ClassificationResult> {
        try {
            const response = await axios.post(`${envConfig.services.guardrail}/classify`, {
                projectId,
                message,
                tableMetadata,
            }, { headers });
            return response.data.data;
        } catch (error) {
            logger.warn('Guardrail classification failed', { error });
            return {
                intent: 'off_topic',
                confidence: 'low',
                skipRAG: true,
                category: 'default',
            };
        }
    }

    private async getQuickResponse(classification: ClassificationResult, message: string, headers: Record<string, string> = {}): Promise<string> {
        try {
            const response = await axios.post(`${envConfig.services.guardrail}/quick-response`, {
                classification,
                message,
            }, { headers });
            return response.data.data.response;
        } catch {
            return 'Hello! How can I help you with your database today?';
        }
    }

    private humanizeMetricName(colName: string): string {
        // e.g. "total_revenue" -> "Total Revenue"
        // e.g. "count" -> "Count"
        return colName
            .replace(/_/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());
    }

    private async getProjectContext(projectId: string): Promise<ProjectContext> {
        try {
            const response = await axios.get(`${envConfig.services.project}/projects/${projectId}`);
            const project = response.data.data;

            if (project) {
                // Single schema field - no editedSchema to avoid LLM confusion
                const tables = project.schema?.tables || [];
                const relationships = project.schema?.relationships || [];
                const hasSchema = Array.isArray(tables) && tables.length > 0;
                const summary = hasSchema
                    ? `Database: ${project.name}, Tables: ${tables.length}`
                    : `Database: ${project.name}, no schema available`;

                // Build schema context for SQL generation
                let schemaContext = '';
                if (hasSchema) {
                    const schemaLines: string[] = [];
                    for (const table of tables) {
                        const columnDefs = table.columns.map((c: { name: string; type: string; isPrimaryKey?: boolean; isForeignKey?: boolean }) => {
                            let def = `${c.name} ${c.type}`;
                            if (c.isPrimaryKey) def += ' (PK)';
                            if (c.isForeignKey) def += ' (FK)';
                            return def;
                        }).join(', ');
                        schemaLines.push(`Table: ${table.name} - Columns: ${columnDefs}`);
                    }
                    schemaContext = schemaLines.join('\n');
                }

                let schemaInfo: SchemaInfo | undefined;

                return {
                    summary,
                    schemaContext,
                    status: project.status || 'idle',
                    hasSchema,
                    // Gap 3 Fix: Pass relationships array to buildSchemaInfo
                    schemaInfo: hasSchema ? this.buildSchemaInfo(tables, relationships) : undefined,
                };
            }

            return {
                summary: 'Project not found',
                schemaContext: '',
                status: 'error',
                hasSchema: false,
            };
        } catch (error) {
            logger.error('Failed to fetch project context', error);
            return {
                summary: 'Unknown project',
                schemaContext: '',
                status: 'error',
                hasSchema: false,
            };
        }
    }

    private async retrieveContext(projectId: string, query: string, headers: Record<string, string> = {}): Promise<string[]> {
        try {
            const response = await axios.post(`${envConfig.services.rag}/search`, {
                projectId,
                query,
                topK: 5,
            }, { headers });
            return response.data.data.chunks?.map((c: { text: string }) => c.text) || [];
        } catch {
            return [];
        }
    }

    private async generateAnswer(question: string, context: string[], projectContext: string, headers: Record<string, string> = {}): Promise<string> {
        try {
            const prompt = `You are a helpful database assistant. Answer the following question based on the context provided.

Context:
${context.join('\n\n')}

Project Info: ${projectContext}

Question: ${question}

Answer:`;

            const response = await axios.post(`${envConfig.services.llmGateway}/generate`, { prompt }, { headers });
            return response.data.data?.response || 'I apologize, but I could not generate a response.';
        } catch {
            return 'I apologize, but the AI service is currently unavailable.';
        }
    }

    private simpleAnswer(answer: string, startTime: number, intent?: string): ChatResponse {
        return {
            answer,
            intent,
            processingTimeMs: Date.now() - startTime,
        };
    }

    /**
     * Build structured SchemaInfo from project tables and relationships.
     * Uses actual relationships from schema (including user-added manual ones).
     * Priority: Explicit relationships > Column isForeignKey > Heuristic inference
     */
    private buildSchemaInfo(projectTables: any[], projectRelationships: any[] = []): SchemaInfo {
        const tables: SchemaTable[] = projectTables.map((t: any) => ({
            name: t.name,
            columns: t.columns.map((c: any) => c.name),
        }));

        // ===== Priority 1: Use explicit relationships from schema =====
        // These include DB foreign keys AND manual user-added relationships
        const explicitFKs: ForeignKeyInfo[] = (projectRelationships || []).map((rel: any) => ({
            fromTable: rel.fromTable,
            fromColumn: rel.fromColumn,
            toTable: rel.toTable,
            toColumn: rel.toColumn,
        }));

        // Track what we've already added to avoid duplicates
        const seenKeys = new Set(explicitFKs.map(fk =>
            `${fk.fromTable.toLowerCase()}.${fk.fromColumn.toLowerCase()}`
        ));

        // ===== Priority 2: Use column-level isForeignKey metadata =====
        const columnBasedFKs: ForeignKeyInfo[] = [];
        for (const table of projectTables) {
            for (const col of (table.columns || [])) {
                if (col.isForeignKey && !col.isPrimaryKey) {
                    const key = `${table.name.toLowerCase()}.${col.name.toLowerCase()}`;
                    if (!seenKeys.has(key)) {
                        // Infer target using naming convention
                        const colLower = col.name.toLowerCase();
                        if (colLower.endsWith('_id')) {
                            const stem = colLower.slice(0, -3);
                            const targetTable = this.findTargetTable(stem, tables);
                            if (targetTable) {
                                columnBasedFKs.push({
                                    fromTable: table.name,
                                    fromColumn: col.name,
                                    toTable: targetTable,
                                    toColumn: 'id'
                                });
                                seenKeys.add(key);
                            }
                        }
                    }
                }
            }
        }

        // ===== Priority 3: Heuristic inference for remaining _id columns =====
        const heuristicFKs = this.inferForeignKeys(tables).filter(fk => {
            const key = `${fk.fromTable.toLowerCase()}.${fk.fromColumn.toLowerCase()}`;
            return !seenKeys.has(key);
        });

        // Combine all FKs
        const allFKs = [...explicitFKs, ...columnBasedFKs, ...heuristicFKs];

        logger.debug('Built SchemaInfo with relationships', {
            tablesCount: tables.length,
            explicitFKs: explicitFKs.length,
            columnBasedFKs: columnBasedFKs.length,
            heuristicFKs: heuristicFKs.length,
            totalFKs: allFKs.length
        });

        return {
            tables,
            foreignKeys: allFKs,
        };
    }

    /**
     * Find target table by stem name (handles singular/plural)
     */
    private findTargetTable(stem: string, tables: SchemaTable[]): string | null {
        const tableNames = tables.map(t => t.name.toLowerCase());
        const tableSet = new Set(tableNames);

        if (tableSet.has(stem)) {
            return tables.find(t => t.name.toLowerCase() === stem)?.name || stem;
        }
        if (tableSet.has(stem + 's')) {
            return tables.find(t => t.name.toLowerCase() === stem + 's')?.name || stem + 's';
        }
        if (stem.endsWith('s') && tableSet.has(stem.slice(0, -1))) {
            const singular = stem.slice(0, -1);
            return tables.find(t => t.name.toLowerCase() === singular)?.name || singular;
        }
        return null;
    }

    /**
     * Simple heuristic to infer foreign keys based on naming conventions.
     * Rules:
     * - column ends with "_id" (e.g. customer_id)
     * - target table exists (e.g. "customers" or "customer")
     * - target table has "id" column
     */
    private inferForeignKeys(tables: SchemaTable[]): ForeignKeyInfo[] {
        const fks: ForeignKeyInfo[] = [];
        const tableNames = new Set(tables.map(t => t.name.toLowerCase()));

        // Helper to find target table
        const findTarget = (stem: string): string | null => {
            if (tableNames.has(stem)) return stem;
            if (tableNames.has(stem + 's')) return stem + 's'; // plural
            if (stem.endsWith('s') && tableNames.has(stem.slice(0, -1))) return stem.slice(0, -1); // singular
            return null;
        };

        for (const table of tables) {
            for (const col of table.columns) {
                const colLower = col.toLowerCase();
                if (colLower.endsWith('_id') && colLower.length > 3) {
                    const stem = colLower.slice(0, -3); // "customer" from "customer_id"
                    const targetTable = findTarget(stem);

                    if (targetTable) {
                        // meaningful link found
                        // Verify target has 'id' (simplified assumption: primary keys often named id)
                        // In a real system we'd check PKs, but for V1 heuristics this is safe enough.
                        fks.push({
                            fromTable: table.name,
                            fromColumn: col,
                            toTable: targetTable,
                            toColumn: 'id'
                        });
                    }
                }
            }
        }
        return fks;
    }

    // =========================================================================
    // Phase 7: Artifact Persistence
    // =========================================================================

    private async saveChatRun(log: DecisionLog): Promise<void> {
        // DEV: Always log for Phase 7 debugging (restore guard for prod)
        // if (process.env.TRACE_STORE_ENABLED !== 'true') return;

        try {
            const sanitized = sanitizeDecisionLog(log);
            const dateStr = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
            const filename = `${dateStr}.jsonl`;
            const storageDir = path.join(process.cwd(), 'services', 'orchestrator-service', 'storage', 'chat_runs');
            const filePath = path.join(storageDir, filename);

            // Ensure directory exists (once)
            await fs.promises.mkdir(storageDir, { recursive: true });

            const line = JSON.stringify(sanitized) + '\n';
            await fs.promises.appendFile(filePath, line, 'utf8');
        } catch (error) {
            // Non-fatal error
            logger.warn('Failed to save chat run artifact', { error: String(error) });
        }
    }
}
