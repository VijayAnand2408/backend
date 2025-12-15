/**
 * SQL Agent Service with Validation + Time Templates
 * Phase 2: Validates generated SQL before execution
 */

import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger, AppErrorCode, toTelemetryError, TelemetryError } from '@db-insight/shared';
import { SchemaJoinGraph } from './schema-join-graph.js';
import { DOMAIN_METRICS, METRIC_PATTERNS, COLUMN_SCORE_WEIGHTS, METRIC_CONFIDENCE_THRESHOLD, type SchemaAwareMetric, type ResolvedSchemaMetric } from '../config/domain-metrics.js';

const logger = createLogger({ serviceName: 'sql-agent-service', level: envConfig.logging?.level || 'info' });

// =============================================================================
// Types
// =============================================================================

export interface SchemaTable {
    name: string;
    columns: string[];
}

export interface ForeignKeyInfo {
    fromTable: string;
    fromColumn: string;
    toTable: string;
    toColumn: string;
}

export interface SchemaInfo {
    tables: SchemaTable[];
    /**
     * Optional foreign key metadata for join sanity.
     * Ideally populated by ingestion-service / catalog-service.
     */
    foreignKeys?: ForeignKeyInfo[];
}

export interface GenerateSqlRequest {
    question: string;
    projectId: string;
    context?: string;
    schemaInfo?: SchemaInfo;
    /**
     * Optional list of tables considered relevant for this question.
     * Should come from guardrail-service (Phase 2.5/3).
     */
    likelyTables?: string[];
    // Phase 6: Repair Loop Params
    previousSql?: string;
    validationError?: string;
    instruction?: string;
    traceId?: string;
}

export type SqlValidationResult =
    | { kind: 'success'; sql: string }
    | { kind: 'validation_error'; reason: string; sql: string };

export interface GenerateSqlResponse {
    kind: 'success' | 'validation_error';
    sql: string | null;
    reason?: string;
    explanation?: string;
}

interface LlmGatewayResponse {
    data: { response: string };
}

export interface ResolvedMetric {
    metric: import('../config/domain-metrics.js').MetricDefinition;
}

// =============================================================================
// Phase-5: Semantic Correctness Types
// =============================================================================

/**
 * Time range extracted from question
 */
export interface TimeRange {
    kind: 'last_7_days' | 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'yesterday' | 'today' | 'this_year' | 'last_year' | 'custom';
    description: string;
}

/**
 * Signals extracted from question for semantic validation
 */
export interface QuestionSignals {
    wantsCount: boolean;
    wantsSum: boolean;
    wantsAvg: boolean;
    wantsTopN: boolean;
    wantsBottomN: boolean;
    timeRange?: TimeRange;
    filters: string[]; // e.g., ['active', 'pending', 'completed']
}

/**
 * Date column candidate for time filter validation
 */
export interface DateColumnCandidate {
    table: string;
    column: string;
    score: number; // Higher = better candidate
}

// Time phrase patterns for extraction
const TIME_PATTERNS: Array<{ pattern: RegExp; kind: TimeRange['kind']; desc: string }> = [
    { pattern: /\b(last|past)\s*(7|seven)\s*days?\b/i, kind: 'last_7_days', desc: 'last 7 days' },
    { pattern: /\bthis\s*week\b/i, kind: 'this_week', desc: 'this week' },
    { pattern: /\blast\s*week\b/i, kind: 'last_week', desc: 'last week' },
    { pattern: /\bthis\s*month\b/i, kind: 'this_month', desc: 'this month' },
    { pattern: /\blast\s*month\b/i, kind: 'last_month', desc: 'last month' },
    { pattern: /\byesterday\b/i, kind: 'yesterday', desc: 'yesterday' },
    { pattern: /\btoday\b/i, kind: 'today', desc: 'today' },
    { pattern: /\bthis\s*year\b/i, kind: 'this_year', desc: 'this year' },
    { pattern: /\blast\s*year\b/i, kind: 'last_year', desc: 'last year' },
    { pattern: /\b(last|past)\s*30\s*days?\b/i, kind: 'last_month', desc: 'last 30 days' },
];

// Aggregate intent patterns
const COUNT_PATTERNS = /\b(how many|count|number of|total\s+(?:count|number))\b/i;
const SUM_PATTERNS = /\b(total|sum|overall|revenue|sales|income|gross|amount)\b/i;
const AVG_PATTERNS = /\b(average|avg|mean|per\s+(?:order|customer|user))\b/i;
const TOP_PATTERNS = /\b(top|first|highest|best|most)\s*\d*/i;
const BOTTOM_PATTERNS = /\b(bottom|last|lowest|worst|least)\s*\d*/i;

// Filter token patterns
const FILTER_TOKENS = ['active', 'inactive', 'pending', 'completed', 'cancelled', 'paid', 'unpaid', 'open', 'closed'];

/**
 * Parse question to extract semantic signals
 */
function parseQuestionSignals(question: string): QuestionSignals {
    const lowerQ = question.toLowerCase();

    // Detect aggregate intent
    const wantsCount = COUNT_PATTERNS.test(question);
    const wantsSum = SUM_PATTERNS.test(question) && !wantsCount; // SUM unless COUNT is explicit
    const wantsAvg = AVG_PATTERNS.test(question);
    const wantsTopN = TOP_PATTERNS.test(question);
    const wantsBottomN = BOTTOM_PATTERNS.test(question);

    // Extract time range
    let timeRange: TimeRange | undefined;
    for (const { pattern, kind, desc } of TIME_PATTERNS) {
        if (pattern.test(question)) {
            timeRange = { kind, description: desc };
            break;
        }
    }

    // Extract filter tokens
    const filters = FILTER_TOKENS.filter(token => lowerQ.includes(token));

    return {
        wantsCount,
        wantsSum,
        wantsAvg,
        wantsTopN,
        wantsBottomN,
        timeRange,
        filters,
    };
}

/**
 * Detect candidate date columns from schema
 */
function detectDateColumns(schemaInfo: SchemaInfo, tablesInQuery: Set<string>): DateColumnCandidate[] {
    const datePatterns = /^(created|updated|date|timestamp|order_date|placed_at|purchased_at|modified|deleted)_?(at)?$/i;
    const candidates: DateColumnCandidate[] = [];

    for (const table of schemaInfo.tables) {
        const tableName = table.name.toLowerCase();
        if (tablesInQuery.size > 0 && !tablesInQuery.has(tableName)) continue;

        for (const col of table.columns) {
            const colLower = col.toLowerCase();
            if (datePatterns.test(colLower) || colLower.includes('date') || colLower.includes('time')) {
                // Score based on column name quality
                let score = 50;
                if (colLower === 'created_at' || colLower === 'order_date') score = 100;
                else if (colLower.startsWith('created')) score = 90;
                else if (colLower.includes('date')) score = 80;
                else if (colLower.includes('time')) score = 70;

                candidates.push({ table: tableName, column: col, score });
            }
        }
    }

    // Sort by score descending
    return candidates.sort((a, b) => b.score - a.score);
}

const BLOCKED_KEYWORDS = ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'TRUNCATE', 'ALTER', 'CREATE', 'GRANT', 'REVOKE'];
const LLM_TIMEOUT_MS = 120000; // 120s for slower local models

// =============================================================================
// SQL Agent Service
// =============================================================================

export class SqlAgentService {
    /**
     * Resolve valid metrics from the question once to ensure consistency
     */
    private resolveMetrics(question: string): ResolvedMetric[] {
        const lowerQ = question.toLowerCase();
        const matches: ResolvedMetric[] = [];

        for (const metric of DOMAIN_METRICS) {
            const hit = metric.keywords.some(kw => lowerQ.includes(kw.toLowerCase()));
            if (hit) {
                matches.push({ metric });
            }
        }
        return matches;
    }

    /**
     * Phase-5: Resolve metrics from schema with confidence scoring
     * Falls back to legacy resolveMetrics if confidence is below threshold
     */
    private resolveMetricsFromSchema(
        question: string,
        schemaInfo: SchemaInfo
    ): ResolvedSchemaMetric[] {
        const lowerQ = question.toLowerCase();
        const results: ResolvedSchemaMetric[] = [];

        for (const pattern of METRIC_PATTERNS) {
            // Check if question matches any keywords
            const hit = pattern.keywords.some(kw => lowerQ.includes(kw.toLowerCase()));
            if (!hit) continue;

            // Find best matching column
            let bestCandidate: { table: string; column: string; score: number; reasons: string[] } | null = null;

            for (const table of schemaInfo.tables) {
                const tableName = table.name.toLowerCase();
                const tableMatchScore = pattern.tablePatterns.some(tp => tp.test(tableName))
                    ? COLUMN_SCORE_WEIGHTS.TABLE_MATCH
                    : 0;

                for (const colName of table.columns) {
                    const colLower = colName.toLowerCase();
                    const columnMatchScore = pattern.columnPatterns.some(cp => cp.test(colLower))
                        ? COLUMN_SCORE_WEIGHTS.NAME_MATCH
                        : 0;

                    if (columnMatchScore === 0) continue; // Skip if column doesn't match

                    const score = columnMatchScore + tableMatchScore;
                    const reasons: string[] = [];
                    if (columnMatchScore > 0) reasons.push(`column '${colName}' matches pattern`);
                    if (tableMatchScore > 0) reasons.push(`table '${table.name}' matches preferred pattern`);

                    if (!bestCandidate || score > bestCandidate.score) {
                        bestCandidate = { table: table.name, column: colName, score, reasons };
                    }
                }
            }

            if (bestCandidate && bestCandidate.score >= METRIC_CONFIDENCE_THRESHOLD) {
                // Build SQL expression based on pattern type
                let sqlExpression: string;
                const fullColumn = `${bestCandidate.table}.${bestCandidate.column}`;

                switch (pattern.pattern) {
                    case 'sum_amount':
                        sqlExpression = `SUM(${fullColumn})`;
                        break;
                    case 'count_distinct':
                        sqlExpression = `COUNT(DISTINCT ${fullColumn})`;
                        break;
                    case 'avg_field':
                        sqlExpression = `AVG(${fullColumn})`;
                        break;
                    case 'max_field':
                        sqlExpression = `MAX(${fullColumn})`;
                        break;
                    case 'min_field':
                        sqlExpression = `MIN(${fullColumn})`;
                        break;
                }

                results.push({
                    pattern,
                    table: bestCandidate.table,
                    column: bestCandidate.column,
                    sqlExpression,
                    confidence: bestCandidate.score,
                    reason: bestCandidate.reasons.join(', '),
                });

                logger.debug('Resolved schema-aware metric', {
                    metric: pattern.name,
                    table: bestCandidate.table,
                    column: bestCandidate.column,
                    confidence: bestCandidate.score,
                    reason: bestCandidate.reasons.join(', '),
                });
            }
        }

        return results;
    }

    /**
     * Generate SQL with validation and self-correction
     */
    async generateSql(request: GenerateSqlRequest): Promise<GenerateSqlResponse> {
        const traceId = request.traceId;
        // Phase 6: Orchestrator-driven Repair Loop
        if (request.previousSql && request.validationError) {
            logger.info('Executing Orchestrator-requested repair', { projectId: request.projectId, traceId });
            const schemaInfo = request.schemaInfo || this.parseSchemaFromContext(request.context || '');

            const corrected = await this.selfCorrectSql({
                question: request.question,
                invalidSql: request.previousSql,
                reason: request.validationError + (request.instruction ? ` Instructions: ${request.instruction}` : ''),
                schemaInfo
            });

            if (corrected) {
                return { kind: 'success', sql: corrected, explanation: 'Repaired SQL based on feedback' };
            } else {
                return { kind: 'validation_error', sql: request.previousSql, reason: 'Repair failed' };
            }
        }

        try {
            const schemaInfo = request.schemaInfo || this.parseSchemaFromContext(request.context || '');
            const resolvedMetrics = this.resolveMetrics(request.question);

            const prompt = this.buildSqlPrompt(
                request.question,
                request.context || '',
                schemaInfo,
                request.likelyTables,
                resolvedMetrics
            );

            logger.debug('Generating SQL', {
                projectId: request.projectId,
                question: request.question,
                contextLength: request.context?.length,
                metrics: resolvedMetrics.map(m => m.metric.name)
            });

            const rawSql = await this.callLlmForSql(prompt);
            logger.debug('LLM response', { projectId: request.projectId, rawSql: rawSql.substring(0, 200) });

            const sql = this.extractSql(rawSql);

            if (!sql) {
                logger.warn('Could not extract SQL from response', {
                    projectId: request.projectId,
                    rawSql: rawSql.substring(0, 500),
                });
                return { kind: 'validation_error', sql: null, reason: 'Could not extract a valid SQL query from LLM response' };
            }

            // Check for blocked keywords
            const blockedKeyword = this.findBlockedKeyword(sql);
            if (blockedKeyword) {
                logger.warn(`SQL blocked: contains keyword "${blockedKeyword}"`, {
                    projectId: request.projectId,
                    sql: sql.substring(0, 100),
                });
                return { kind: 'validation_error', sql: null, reason: `Query contains disallowed operation: ${blockedKeyword}` };
            }

            // Validate aliases and tables
            const firstValidation = this.validateGeneratedSql(sql, schemaInfo, request.question, resolvedMetrics);

            if (firstValidation.kind === 'success') {
                logger.debug('SQL generated successfully', { projectId: request.projectId, sql });
                return { kind: 'success', sql: firstValidation.sql, explanation: 'Query generated and validated successfully' };
            }

            // One self-correction attempt
            logger.info('SQL validation failed, attempting self-correction', {
                projectId: request.projectId,
                reason: firstValidation.reason,
            });

            const correctedSql = await this.selfCorrectSql({
                question: request.question,
                invalidSql: sql,
                reason: firstValidation.reason,
                schemaInfo,
            });

            if (!correctedSql) {
                return { kind: 'validation_error', sql, reason: firstValidation.reason };
            }

            const secondValidation = this.validateGeneratedSql(correctedSql, schemaInfo, request.question, resolvedMetrics);

            if (secondValidation.kind === 'success') {
                logger.info('SQL self-correction succeeded', { projectId: request.projectId, sql: correctedSql });
                return { kind: 'success', sql: secondValidation.sql, explanation: 'Query corrected and validated' };
            }

            // Phase-4: Second self-correction attempt for SCHEMA-RELATED failures AND SEMANTIC MISMATCHES
            // Schema-related: unknown column, table, alias
            // Semantic: missing time filter, wrong aggregation, missing GROUP BY
            const isSchemaRelatedError = /unknown (table|column|alias)|does not exist|not defined|not in schema|semantic mismatch|metric rule violation/i.test(secondValidation.reason);

            if (isSchemaRelatedError) {
                logger.info('Second self-correction attempt for schema error', {
                    projectId: request.projectId,
                    reason: secondValidation.reason,
                });

                const secondCorrectedSql = await this.selfCorrectSql({
                    question: request.question,
                    invalidSql: correctedSql,
                    reason: `${secondValidation.reason}. CRITICAL: Use ONLY schema columns; do not invent names; do not invent aliases; ensure all aliases are defined.`,
                    schemaInfo,
                });

                if (secondCorrectedSql) {
                    const thirdValidation = this.validateGeneratedSql(secondCorrectedSql, schemaInfo, request.question, resolvedMetrics);
                    if (thirdValidation.kind === 'success') {
                        logger.info('Second self-correction succeeded', { projectId: request.projectId, sql: secondCorrectedSql });
                        return { kind: 'success', sql: thirdValidation.sql, explanation: 'Query corrected after second attempt' };
                    }
                    logger.warn('Second self-correction failed', { projectId: request.projectId, reason: thirdValidation.reason });
                    return { kind: 'validation_error', sql: secondCorrectedSql, reason: thirdValidation.reason };
                }
            }

            logger.warn('SQL self-correction failed', { projectId: request.projectId, reason: secondValidation.reason });
            return { kind: 'validation_error', sql: correctedSql, reason: secondValidation.reason };

        } catch (error) {
            const telemetryError = toTelemetryError(error, 'sql-agent-service', { traceId, defaultCode: AppErrorCode.SQL_GENERATION_FAILED });

            logger.error('SQL generation failed', {
                projectId: request.projectId,
                error: telemetryError.toJSON(),
                traceId
            });

            const reason = axios.isAxiosError(error)
                ? `LLM gateway error: ${error.response?.status ?? 'timeout'} ${error.response?.statusText ?? ''}`.trim()
                : 'Failed to generate SQL';

            return { kind: 'validation_error', sql: null, reason };
        }
    }

    // =========================================================================
    // Validation
    // =========================================================================

    /**
     * Validate SQL for undefined aliases, unknown tables, AND invalid columns
     */
    private validateGeneratedSql(
        sql: string,
        schemaInfo: SchemaInfo,
        question: string,
        resolvedMetrics: ResolvedMetric[]
    ): SqlValidationResult {
        const trimmed = sql.trim();

        // ===== Step 1: Check it's a SELECT =====
        if (!trimmed.toLowerCase().startsWith('select')) {
            return { kind: 'validation_error', reason: 'Only SELECT queries are allowed.', sql };
        }

        // ===== Step 2: Check for forbidden patterns =====
        const forbiddenPatterns = [
            { pattern: /\bstrftime\s*\(/i, reason: 'strftime is SQLite syntax, not PostgreSQL. Use date_trunc() instead.' },
            { pattern: /EXTRACT\s*\(\s*MONTH\s+FROM\s+\w+\)\s*=\s*\d+/i, reason: 'Hardcoded month numbers are not allowed for relative time queries. Use date_trunc() instead.' },
            { pattern: /EXTRACT\s*\(\s*YEAR\s+FROM\s+\w+\)\s*=\s*['"]?\d{4}['"]?/i, reason: 'Hardcoded year is not allowed for relative time queries. Use date_trunc() instead.' },
            { pattern: /=\s*['"]20\d{2}-\d{2}['"]/i, reason: 'Hardcoded year-month string detected. Use date_trunc() for relative dates.' },
        ];

        for (const { pattern, reason } of forbiddenPatterns) {
            if (pattern.test(trimmed)) {
                return { kind: 'validation_error', reason, sql };
            }
        }

        // ===== Step 3: Build table→columns lookup from schema =====
        const tableColumns = new Map<string, Set<string>>();
        for (const table of schemaInfo.tables) {
            tableColumns.set(
                table.name.toLowerCase(),
                new Set(table.columns.map(c => c.toLowerCase()))
            );
        }

        // ===== Step 4: Extract tables and aliases from FROM/JOIN =====
        const fromJoinPattern = /\b(?:from|join)\s+([a-zA-Z0-9_"]+)(?:\s+(?:as\s+)?([a-zA-Z0-9_"]+))?/gi;
        const matches = [...trimmed.matchAll(fromJoinPattern)];

        const aliasToTable = new Map<string, string>();
        const tableSet = new Set<string>();
        const explicitAliases = new Set<string>();

        for (const match of matches) {
            const tableNameRaw = match[1].replace(/"/g, '').toLowerCase();
            const aliasRaw = match[2]?.replace(/"/g, '').toLowerCase();

            tableSet.add(tableNameRaw);

            if (aliasRaw) {
                aliasToTable.set(aliasRaw, tableNameRaw);
                explicitAliases.add(aliasRaw);
            }
            // Also allow bare table name as alias
            aliasToTable.set(tableNameRaw, tableNameRaw);
        }

        // ===== Step 4b: Extract CTEs (WITH x AS (...)) to avoid false "unknown table" errors =====
        const cteNames = new Set<string>();
        const ctePattern = /\bWITH\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi;
        let cteMatch;
        while ((cteMatch = ctePattern.exec(trimmed)) !== null) {
            cteNames.add(cteMatch[1].toLowerCase());
        }
        // Also handle comma-separated CTEs: WITH a AS (...), b AS (...)
        const multiCtePattern = /,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi;
        while ((cteMatch = multiCtePattern.exec(trimmed)) !== null) {
            cteNames.add(cteMatch[1].toLowerCase());
        }

        // ===== Step 4c: Block numbered aliases (T1, T2, T3) =====
        const numberedAliasPattern = /\bT\d+\b/gi;
        const numberedMatches = trimmed.match(numberedAliasPattern);
        if (numberedMatches && numberedMatches.length > 0) {
            const uniqueNumbered = [...new Set(numberedMatches.map(m => m.toUpperCase()))];
            return {
                kind: 'validation_error',
                reason: `Numbered aliases are forbidden: ${uniqueNumbered.join(', ')}. Use descriptive aliases like "c" for customers, "o" for orders.`,
                sql,
            };
        }

        if (aliasToTable.size === 0) {
            return { kind: 'validation_error', reason: 'No FROM/JOIN clauses found in query.', sql };
        }

        // ===== Step 5: Validate table names exist in schema (skip CTEs) =====
        if (schemaInfo.tables.length > 0) {
            const schemaTableNames = new Set(schemaInfo.tables.map(t => t.name.toLowerCase()));
            for (const tableName of tableSet) {
                // Skip CTE names - they are pseudo-tables defined in the query
                if (cteNames.has(tableName)) continue;

                if (!schemaTableNames.has(tableName)) {
                    const availableTables = [...schemaTableNames].slice(0, 5).join(', ');
                    return {
                        kind: 'validation_error',
                        reason: `Unknown table "${tableName}" - not in schema. Available tables: ${availableTables}...`,
                        sql,
                    };
                }
            }
        }

        // ===== Step 6: Validate alias usage (undefined aliases) =====
        const aliasUsagePattern = /\b([a-zA-Z][a-zA-Z0-9_]*)\s*\./g;
        const usageMatches = [...trimmed.matchAll(aliasUsagePattern)];

        // SQL keywords/functions to skip
        const sqlKeywords = new Set(['date_trunc', 'current_date', 'current_timestamp', 'extract', 'interval', 'sum', 'count', 'avg', 'max', 'min']);

        for (const match of usageMatches) {
            const usedAlias = match[1].toLowerCase();
            if (sqlKeywords.has(usedAlias)) continue;

            if (!aliasToTable.has(usedAlias)) {
                return {
                    kind: 'validation_error',
                    reason: `Unknown table alias "${match[1]}" - not defined in FROM/JOIN.`,
                    sql,
                };
            }
        }

        // ===== Step 7: Validate column references (alias.column) =====
        const columnRefPattern = /\b([a-zA-Z][a-zA-Z0-9_]*)\.([a-zA-Z][a-zA-Z0-9_]*)\b/g;
        const columnMatches = [...trimmed.matchAll(columnRefPattern)];

        for (const match of columnMatches) {
            const alias = match[1].toLowerCase();
            const column = match[2].toLowerCase();

            // Skip SQL keywords/functions
            if (sqlKeywords.has(alias)) continue;

            const tableName = aliasToTable.get(alias);
            if (!tableName) continue; // Already caught by alias validation

            const columns = tableColumns.get(tableName);
            if (columns && columns.size > 0 && !columns.has(column)) {
                return {
                    kind: 'validation_error',
                    reason: `Column "${column}" does not exist in table "${tableName}". Available columns: ${[...columns].slice(0, 8).join(', ')}...`,
                    sql,
                };
            }
        }

        // ===== Step 8: Validate bare column references (single table ONLY) =====
        const bareColumnResult = this.validateBareColumns(trimmed, tableSet, tableColumns, explicitAliases);
        if (!bareColumnResult.ok) {
            return {
                kind: 'validation_error',
                reason: bareColumnResult.reason,
                sql,
            };
        }

        // ===== Step 9: Validate Join Paths (Connectivity Check) =====
        const joinPathResult = this.validateJoinPaths(trimmed, schemaInfo, aliasToTable, tableSet);
        if (!joinPathResult.ok) {
            return {
                kind: 'validation_error',
                reason: joinPathResult.reason,
                sql,
            };
        }

        // ===== Step 10: Validate Domain Metrics (Semantic Enforcement) =====
        const metricResult = this.validateDomainMetrics(question, trimmed, tableSet, resolvedMetrics);
        if (!metricResult.ok) {
            return {
                kind: 'validation_error',
                reason: metricResult.reason,
                sql,
            };
        }

        // ===== Step 11: Validate Aggregate Rules (Aggregate without GROUP BY) =====
        const aggregateResult = this.validateAggregateRule(trimmed);
        if (!aggregateResult.ok) {
            return {
                kind: 'validation_error',
                reason: aggregateResult.reason,
                sql,
            };
        }

        // ===== Step 12: Phase-5 Semantic Aggregation Validation =====
        const signals = parseQuestionSignals(question);
        const semanticAggResult = this.validateSemanticAggregation(trimmed, signals);
        if (!semanticAggResult.ok) {
            return {
                kind: 'validation_error',
                reason: semanticAggResult.reason,
                sql,
            };
        }

        // ===== Step 13: Phase-5 Time Filter Validation =====
        if (signals.timeRange) {
            const dateCandidates = detectDateColumns(schemaInfo, tableSet);
            const timeResult = this.validateSemanticTimeFilter(trimmed, signals, dateCandidates);
            if (!timeResult.ok) {
                return {
                    kind: 'validation_error',
                    reason: timeResult.reason,
                    sql,
                };
            }
        }

        // ===== Step 14: Phase-9 Semantic Grouping Validation =====
        // Checks if "per day", "by category" implies GROUP BY
        const groupingResult = this.validateSemanticGrouping(trimmed, question);
        if (!groupingResult.ok) {
            return {
                kind: 'validation_error',
                reason: groupingResult.reason,
                sql,
            };
        }

        return { kind: 'success', sql };
    }

    /**
     * Validate that questions implying grouping (e.g. "per day", "by category")
     * actually have a GROUP BY clause.
     */
    private validateSemanticGrouping(
        sql: string,
        question: string
    ): { ok: true } | { ok: false; reason: string } {
        const lowerQ = question.toLowerCase();
        const lowerSql = sql.toLowerCase();

        // Keywords that strongly imply grouping
        // "per day", "per month", "by customer", "by category"
        const groupingPatterns = [
            { pattern: /\bper\s+(day|week|month|year|category|customer|user|product)\b/i, desc: 'per ...' },
            { pattern: /\bby\s+(day|week|month|year|category|customer|user|product)\b/i, desc: 'by ...' }
        ];

        for (const { pattern, desc } of groupingPatterns) {
            if (pattern.test(lowerQ)) {
                // Check if GROUP BY exists
                if (!lowerSql.includes('group by')) {
                    return {
                        ok: false,
                        reason: `Semantic mismatch: Question asks for aggregation "${desc}" but SQL is missing GROUP BY clause. Add GROUP BY to bucket results.`
                    };
                }
            }
        }

        return { ok: true };
    }

    /**
     * Helper to validate aggregate queries don't ORDER BY non-aggregated columns without GROUP BY
     */
    private validateAggregateRule(sql: string): { ok: true } | { ok: false; reason: string } {
        const lower = sql.toLowerCase();

        // 1. Check if aggregates exist
        const aggFunctions = ['sum', 'count', 'avg', 'min', 'max'];
        const hasAgg = aggFunctions.some(fn => lower.includes(`${fn}(`));
        if (!hasAgg) return { ok: true };

        // 2. Check if GROUP BY exists
        if (/\bgroup\s+by\b/i.test(lower)) return { ok: true };

        // 3. Extract ORDER BY clause
        const orderByMatch = /\border\s+by\b([\s\S]+?)(?:\blimit\b|\boffset\b|$)/i.exec(lower);
        if (!orderByMatch) return { ok: true };

        const orderByClause = orderByMatch[1];

        // Split by comma
        const items = orderByClause.split(',').map(s => s.trim()).filter(s => s.length > 0);

        // Acceptable items: numeric (1, 2), or aggregate functions (sum(x))
        const aggPattern = new RegExp(`^(${aggFunctions.join('|')})\\s*\\(`, 'i');

        for (const item of items) {
            const firstToken = item.split(/\s+/)[0]; // split off DESC/ASC

            if (/^\d+$/.test(firstToken)) continue; // "ORDER BY 1" OK
            if (aggPattern.test(firstToken)) continue; // "ORDER BY SUM(x)" OK

            // If we are here, it's likely "ORDER BY created_at"
            return {
                ok: false,
                reason: 'Aggregate query without GROUP BY must not ORDER BY a non-aggregated column. Either add GROUP BY or order by an aggregate expression.'
            };
        }

        return { ok: true };
    }

    // =========================================================================
    // Phase-5: Semantic Correctness Validation
    // =========================================================================

    /**
     * Validate that SQL aggregate type matches question intent
     * e.g., "how many" should use COUNT, not SUM
     */
    private validateSemanticAggregation(
        sql: string,
        signals: QuestionSignals
    ): { ok: true } | { ok: false; reason: string } {
        const lower = sql.toLowerCase();

        const hasCount = /\bcount\s*\(/i.test(lower);
        const hasSum = /\bsum\s*\(/i.test(lower);
        const hasAvg = /\bavg\s*\(/i.test(lower);

        const question = signals.filters.join(' ').toLowerCase();

        // STRICT RULE: "Turnover", "Revenue", "Gross" -> MUST use SUM, NEVER COUNT
        if (question.includes('turnover') || question.includes('revenue') || question.includes('gross')) {
            if (hasCount && !hasSum) {
                return {
                    ok: false,
                    reason: 'Semantic mismatch: Question asks for "revenue/turnover". You used COUNT (counting rows), but must use SUM (totaling amounts).',
                };
            }
            if (!hasSum && !lower.includes('limit')) {
                // Allow simple selects if LIMIT is small (e.g. "show me revenue" -> might just list it)
                // But generally should be SUM.
            }
        }

        // Rule 1: "count", "how many", "number of" -> COUNT
        if (signals.wantsCount && !hasCount && (hasSum || hasAvg)) {
            // Exception: "total number of items sold" might imply SUM(quantity)
            if (question.includes('item') || question.includes('product') || question.includes('sold')) {
                // Ambiguous, let it pass if it uses SUM(quantity)
            } else {
                return {
                    ok: false,
                    reason: 'Semantic mismatch: Question asks "how many" but SQL uses SUM/AVG instead of COUNT. Use COUNT() for counting items.',
                };
            }
        }

        // Rule 2: "total" -> generally SUM, unless "total users", "total orders"
        if (signals.wantsSum && hasCount && !hasSum && !hasAvg) {
            // Check context. "Total users" = COUNT. "Total sales" = SUM.
            const isCountableEntity = /total\s+(users|customers|orders|clients|employees|transactions)/i.test(question);

            if (!isCountableEntity) {
                return {
                    ok: false,
                    reason: 'Semantic mismatch: Question asks for "total" (implied amount) but SQL uses COUNT. Use SUM() for monetary/quantity totals unless counting distinct entities.',
                };
            }
        }

        // Rule 3: "average" questions should use AVG
        if (signals.wantsAvg && !hasAvg && (hasSum || hasCount)) {
            return {
                ok: false,
                reason: 'Semantic mismatch: Question asks for average but SQL uses SUM/COUNT instead of AVG. Use AVG() for averages.',
            };
        }

        return { ok: true };
    }

    /**
     * Validate SQL has time filter when question mentions time range
     */
    private validateSemanticTimeFilter(
        sql: string,
        signals: QuestionSignals,
        dateCandidates: DateColumnCandidate[]
    ): { ok: true } | { ok: false; reason: string } {
        if (!signals.timeRange) return { ok: true };

        const lower = sql.toLowerCase();

        // Check if WHERE clause exists
        if (!/\bwhere\b/i.test(lower)) {
            return {
                ok: false,
                reason: `Semantic mismatch: Question mentions "${signals.timeRange.description}" but SQL has no WHERE clause. Add a date filter.`,
            };
        }

        // Check if any date column candidate is referenced in WHERE
        const whereMatch = /\bwhere\b([\s\S]+?)(?:\bgroup\b|\border\b|\blimit\b|$)/i.exec(lower);
        if (!whereMatch) {
            return {
                ok: false,
                reason: `Semantic mismatch: Question mentions "${signals.timeRange.description}" but WHERE clause could not be parsed.`,
            };
        }

        const whereClause = whereMatch[1].toLowerCase();

        // Look for date-related patterns in WHERE
        const hasDateReference = dateCandidates.length === 0 || // No date columns → skip check
            dateCandidates.some(dc => whereClause.includes(dc.column.toLowerCase())) ||
            /\b(date|time|created|updated|at)\b/i.test(whereClause) ||
            /\b(interval|now|current_date|current_timestamp|date_trunc)\b/i.test(whereClause);

        if (!hasDateReference) {
            const suggestedColumns = dateCandidates.slice(0, 3).map(dc => `${dc.table}.${dc.column}`).join(', ');
            return {
                ok: false,
                reason: `Semantic mismatch: Question mentions "${signals.timeRange.description}" but WHERE clause doesn't filter by date. ${suggestedColumns ? `Consider using: ${suggestedColumns}` : 'Add a date filter.'}`,
            };
        }

        // Logic check for "next month/week" - common hallucination is assuming current date
        if (signals.timeRange.description.includes('next')) {
            if (!whereClause.includes('>=') && !whereClause.includes('>')) {
                return {
                    ok: false,
                    reason: `Semantic mismatch: Question asks for "next" period (future), but SQL doesn't seem to look forward (missing > or >= for date). Check your logic.`,
                };
            }
        }

        return { ok: true };
    }

    /**
     * Validate that all joined tables are connected via the Join Graph.
     * Prevents "hallucinated joins" (joining unrelated tables).
     */
    private validateJoinPaths(
        sql: string,
        schemaInfo: SchemaInfo,
        aliasToTable: Map<string, string>,
        allTablesInQuery: Set<string>
    ): { ok: true } | { ok: false; reason: string } {
        // Skip if no FKs or single table query
        if (!schemaInfo.foreignKeys || schemaInfo.foreignKeys.length === 0) return { ok: true };
        if (allTablesInQuery.size <= 1) return { ok: true };

        const graph = SchemaJoinGraph.fromSchema(schemaInfo);
        const lowerSql = sql.toLowerCase();

        // 1. Identify the "base" table (the one in FROM clause)
        // We look for "FROM table alias" or "FROM table"
        const fromMatch = /\bfrom\s+([a-zA-Z0-9_"]+)(?:\s+(?:as\s+)?([a-zA-Z0-9_"]+))?/i.exec(lowerSql);
        if (!fromMatch) return { ok: true }; // Should be caught by earlier validation

        const baseTableRaw = fromMatch[1].replace(/"/g, '').toLowerCase();
        // The "reachable" set starts with the base table
        const reachableTables = new Set<string>([baseTableRaw]);

        // 2. Scan JOIN clauses in order
        // pattern: JOIN table alias ON ...
        const joinPattern = /\bjoin\s+([a-zA-Z0-9_"]+)(?:\s+(?:as\s+)?([a-zA-Z0-9_"]+))?/gi;
        const joins = [...lowerSql.matchAll(joinPattern)];

        for (const match of joins) {
            const joinedTable = match[1].replace(/"/g, '').toLowerCase();

            // Check if 'joinedTable' is a neighbor of ANY table currently in 'reachableTables'
            // We use the graph's getNeighbors on the ENTIRE reachable set
            const neighborsMap = graph.getNeighbors([...reachableTables]);

            let isConnected = false;
            // flatten all neighbors of all reachable tables
            const allValidNeighbors = new Set<string>();
            for (const edges of neighborsMap.values()) {
                for (const edge of edges) {
                    allValidNeighbors.add(edge.targetTable.toLowerCase());
                }
            }

            if (allValidNeighbors.has(joinedTable)) {
                isConnected = true;
            }

            if (!isConnected) {
                // Check if it's a self-join or already reachable (edge case)
                if (reachableTables.has(joinedTable)) {
                    isConnected = true;
                }
            }

            if (!isConnected) {
                return {
                    ok: false,
                    reason: `Invalid join path: Table "${joinedTable}" cannot be joined directly to the previous tables (${[...reachableTables].join(', ')}). No foreign key relationship found.`
                };
            }

            // If valid, add to reachable set so subsequent tables can join to IT
            reachableTables.add(joinedTable);
        }

        return { ok: true };
    }



    /**
     * Validate that the SQL respects domain rules if specific metrics were requested.
     * e.g., if user asked for "revenue", SQL must contain "SUM(orders.total_amount)"
     */
    private validateDomainMetrics(
        _question: string, // Unused but kept for signature compatibility
        sql: string,
        fromTables: Set<string>,
        resolvedMetrics: ResolvedMetric[]
    ): { ok: true } | { ok: false; reason: string } {
        const lowerSql = sql.toLowerCase();

        for (const { metric } of resolvedMetrics) {
            // 1. Metric is known to be relevant (resolved upstream)

            // 2. Check if SQL template is present (Strict Regex)
            // Template: "SUM(orders.total_amount)"
            // Regex: /SUM\s*\(\s*([a-z0-9_]+\.)?total_amount\s*\)/i

            // Build the regex pattern dynamically from the template
            const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

            // Allow flexible whitespace: Replace spaces in template with \s+
            let patternStr = escapeRegExp(metric.sqlTemplate)
                .replace(/\\\s/g, '\\s+')
                .replace(/\\\(/g, '\\s*\\(\\s*')
                .replace(/\\\)/g, '\\s*\\)');

            // Handle optional table aliases: "orders.total_amount" -> "(?:[a-z0-9_]+\\.)?total_amount"
            // We strip "orders." from the literal template part and make any table reference optional/wildcarded?
            // Actually, if we just look for ".total_amount", we capture the column. 
            // Better: Replace any "word\." sequence with alias pattern.
            patternStr = patternStr.replace(/[a-z0-9_]+\\\./gi, '(?:[a-z0-9_]+\\.)?');

            const regex = new RegExp(patternStr, 'i');

            if (!regex.test(lowerSql)) {
                return {
                    ok: false,
                    reason: `Metric rule violation: Queries for "${metric.name}" must matches pattern: ${metric.sqlTemplate}. Your query generally lacks the required structure.`
                };
            }

            // 3. Strict Required Joins Enforcement
            if (metric.requiredJoins && metric.requiredJoins.length > 0) {
                for (const table of metric.requiredJoins) {
                    if (!fromTables.has(table.toLowerCase())) {
                        return {
                            ok: false,
                            reason: `Metric rule violation: Queries for "${metric.name}" must source data from the "${table}" table.`
                        };
                    }
                }
            }

            // 4. Check filters if defined (Existing Logic)
            if (metric.filters) {
                const filterRaw = metric.filters.toLowerCase();
                const requiredValues = filterRaw.match(/'([^']+)'/g);

                if (requiredValues) {
                    const missingValue = requiredValues.find(val => !lowerSql.includes(val));
                    if (missingValue) {
                        return {
                            ok: false,
                            reason: `Metric rule violation: Queries for "${metric.name}" must apply filter "${metric.filters}". Your query is missing the value ${missingValue}.`
                        };
                    }
                }
            }
        }

        return { ok: true };
    }

    private validateBareColumns(
        sql: string,
        fromTables: Set<string>,
        tableColumns: Map<string, Set<string>>,
        explicitAliases: Set<string>,
    ): { ok: true } | { ok: false; reason: string } {
        if (fromTables.size !== 1) {
            // We only dare validate bare columns when exactly one table is in play
            return { ok: true };
        }

        // Phase 6 Check: If aliases are used, skip bare column checks entirely to avoid false positives
        if (explicitAliases.size > 0) {
            return { ok: true };
        }

        // Restrict to SELECT clause only per user feedback
        const selectMatch = sql.match(/SELECT\s+(.+?)\s+FROM/is);
        if (!selectMatch) return { ok: true };

        const onlyTable = [...fromTables][0];
        const validColumns = tableColumns.get(onlyTable);
        if (!validColumns) return { ok: true };

        // Simple tokenizer: split by non-word chars
        const tokens = selectMatch[1]
            .replace(/['"].*?['"]/g, '') // remove quoted strings
            .split(/[\s,()=<>!+\-*/%]+/) // split by operators
            .map(t => t.trim().toLowerCase())
            .filter(t => t.length > 0);

        const sqlKeywords = new Set([
            'select', 'from', 'where', 'group', 'by', 'order', 'limit', 'offset',
            'having', 'join', 'on', 'as', 'and', 'or', 'not', 'in', 'is', 'null',
            'count', 'sum', 'avg', 'min', 'max', 'distinct',
            'desc', 'asc', 'between', 'like', 'ilike', 'true', 'false',
            'date_trunc', 'extract', 'interval', 'now', 'current_date',
            'case', 'when', 'then', 'else', 'end', 'coalesce', 'cast'
        ]);

        for (const ident of tokens) {
            if (sqlKeywords.has(ident)) continue;
            if (ident.includes('.')) continue; // Qualified
            if (!/^[a-z_][a-z0-9_]*$/.test(ident)) continue; // Not identifier

            if (validColumns.has(ident)) continue;

            // If we are here, it's a bare identifier not in schema and not a keyword.
            // It could be an alias (SELECT col AS alias). 
            // We can't distinguish easily without a parser.
            // Conservative: If it looks exactly like a column name (no special chars), flag it?

            // To be safe per feedback "false-fail", let's ONLY fail if we are VERY sure.
            // Ensuring we don't flag "unknown" functions or aliases is impossible with regex.
            // So we return OK for now. 
            // Re-enabling strict check ONLY if we can filter aliases.
            // For now, let's keep it safe.
            // return {
            //     ok: false,
            //     reason: `Column "${ident}" does not exist in table "${onlyTable}".`,
            // };
        }

        return { ok: true };
    }






    /**
     * Attempt one self-correction with LLM
     */
    protected async selfCorrectSql(params: {
        question: string;
        invalidSql: string;
        reason: string;
        schemaInfo: SchemaInfo;
    }): Promise<string | null> {
        const { question, invalidSql, reason, schemaInfo } = params;

        // Build strict schema format
        const tableNames = schemaInfo.tables.map(t => typeof t === 'string' ? t : t.name);
        const allowedTables = tableNames.join(', ');

        const schemaSummary = schemaInfo.tables
            .map(t => {
                const tableName = typeof t === 'string' ? t : t.name;
                const columns = (typeof t === 'string' || !t.columns) ? [] : t.columns;
                return `TABLE: ${tableName}\n  COLUMNS: ${columns.join(', ')}`;
            })
            .join('\n\n');

        // Extract specific hints based on error type
        let specificHints = '';

        // Handle unknown table errors
        if (reason.toLowerCase().includes('unknown table')) {
            const tableMatch = reason.match(/unknown table "([^"]+)"/i);
            if (tableMatch) {
                const badTable = tableMatch[1];
                specificHints += `\nThe table "${badTable}" does NOT exist. Pick the closest match from: ${allowedTables}\n`;
            }
        }

        // Handle unknown column errors
        if (reason.toLowerCase().includes('does not exist in table') || reason.toLowerCase().includes('unknown column')) {
            const colMatch = reason.match(/column "([^"]+)" does not exist in table "([^"]+)"/i);
            if (colMatch) {
                const badColumn = colMatch[1];
                const tableName = colMatch[2];
                const table = schemaInfo.tables.find(t => t.name.toLowerCase() === tableName.toLowerCase());
                if (table && table.columns) {
                    specificHints += `\nColumn "${badColumn}" does NOT exist in "${tableName}". Use one of these columns ONLY: ${table.columns.join(', ')}\n`;
                }
            }
        }

        // Handle numbered alias errors
        if (reason.toLowerCase().includes('numbered aliases are forbidden')) {
            specificHints += `\nDo NOT use T1, T2, T3 as aliases. Use descriptive aliases: c for customers, o for orders, p for products, oi for order_items.\n`;
        }

        const prompt = `You are a SQL expert.

You previously generated the following SQL for the question:

Question:
${question}

SQL:
${invalidSql}

This SQL is INVALID because:
${reason}
${specificHints}

ALLOWED TABLES (use ONLY these):
${allowedTables}

ALIAS RULES:
- Use descriptive aliases: c for customers, o for orders, p for products
- NEVER use T1, T2, T3 numbered aliases

DATABASE SCHEMA (use ONLY these columns):
${schemaSummary}

Please return a CORRECTED SQL query that:
1. Answers the question correctly
2. Uses ONLY tables from ALLOWED TABLES list
3. Uses ONLY columns listed for each table
4. Uses descriptive aliases (c, o, p), NOT numbered aliases (T1, T2)
5. Defines ALL aliases in FROM/JOIN BEFORE using them

Return ONLY the SQL. No explanation, no markdown, no backticks.`;

        try {
            const response = await axios.post<LlmGatewayResponse>(
                `${envConfig.services.llmGateway}/generate`,
                { prompt },
                { timeout: Number(process.env.LLM_TIMEOUT_MS) || 60000 },
            );

            const candidate = response.data.data?.response?.trim() || '';
            const extracted = this.extractSql(candidate);

            if (!extracted || !extracted.toLowerCase().startsWith('select')) {
                return null;
            }

            return extracted;
        } catch (error) {
            logger.warn('SQL self-correction LLM call failed', {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    // =========================================================================
    // Prompt Building with Time Templates
    // =========================================================================

    private buildSqlPrompt(
        question: string,
        ragContext: string,
        schemaInfo: SchemaInfo,
        likelyTables: string[] | undefined,
        resolvedMetrics: ResolvedMetric[]
    ): string {
        // Build STRICT schema format with per-table column whitelist
        const tableNames = schemaInfo.tables.map(t => typeof t === 'string' ? t : t.name);
        const allowedTablesBlock = `ALLOWED TABLES (ONLY use these - any other table name is INVALID):
${tableNames.join(', ')}`;

        const strictSchema = schemaInfo.tables
            .map(t => {
                const tableName = typeof t === 'string' ? t : t.name;
                const columns = (typeof t === 'string' || !t.columns) ? [] : t.columns;
                return `TABLE: ${tableName}
  COLUMNS: ${columns.join(', ')}
  (NO other columns exist for this table)`;
            })
            .join('\n\n');

        // Existing dynamic revenue hint
        const revenueHint = this.getRevenueMetricHint(schemaInfo);
        const joinHints = this.buildJoinHints(schemaInfo, likelyTables);
        const invalidJoinHints = this.buildInvalidJoinHints(schemaInfo, likelyTables);

        // Detect Date Column for Time Templates
        const dateCandidates = detectDateColumns(schemaInfo, new Set(likelyTables || []));
        const dateCol = dateCandidates.length > 0 ? dateCandidates[0].column : 'created_at';

        // Domain metric rules
        const metricRules = this.resolveMetricHintsFromResolved(resolvedMetrics);

        return `You are an expert PostgreSQL query generator.

${allowedTablesBlock}

CRITICAL RULES:
1. Return ONLY the SQL query - no explanations, no markdown, no code blocks.
2. Only SELECT queries - no INSERT, UPDATE, DELETE, or DDL statements.
3. Use ONLY tables from the ALLOWED TABLES list above.
4. Use ONLY columns listed for each table below - DO NOT invent columns.
5. If a table or column doesn't exist, return: SELECT 'Table or column not found' AS error

ALIAS RULES (MANDATORY):
- Use descriptive aliases: c for customers, o for orders, p for products, oi for order_items
- NEVER use numbered aliases like T1, T2, T3 - these are FORBIDDEN
- ALWAYS declare alias in FROM/JOIN BEFORE using it in SELECT/WHERE/GROUP BY
- Example: SELECT c.email FROM customers c (correct)
- Example: SELECT T1.email FROM customers T1 (WRONG - no numbered aliases)
- DO NOT use alias "oi" (order_items) unless you explicitly JOIN order_items
- DO NOT use alias "c" (customers) unless you explicitly JOIN customers

AGGREGATE RULES:
- COUNT, SUM, AVG with other columns REQUIRE GROUP BY
- "top N by X" → ORDER BY X DESC LIMIT N
- "who spent the most" → GROUP BY customer_id ORDER BY SUM(amount) DESC LIMIT 1

TIME FILTER RULES (MANDATORY - use these exact patterns):

For "last month":
WHERE ${dateCol} >= date_trunc('month', CURRENT_DATE - INTERVAL '1 month')
  AND ${dateCol} <  date_trunc('month', CURRENT_DATE)

For "this month":
WHERE ${dateCol} >= date_trunc('month', CURRENT_DATE)

For "yesterday":
WHERE ${dateCol} >= date_trunc('day', CURRENT_DATE - INTERVAL '1 day')
  AND ${dateCol} <  date_trunc('day', CURRENT_DATE)

For "last 7 days":
WHERE ${dateCol} >= CURRENT_DATE - INTERVAL '7 days'

For "next month":
WHERE ${dateCol} >= date_trunc('month', CURRENT_DATE + INTERVAL '1 month')
  AND ${dateCol} <  date_trunc('month', CURRENT_DATE + INTERVAL '2 months')

FORBIDDEN (these will cause validation failure):
- Numbered aliases (T1, T2, T3)
- Tables not in ALLOWED TABLES list
- Columns not listed for a table
- Undefined aliases used before declaration
- EXTRACT(MONTH FROM date) = 1 for relative time queries

${joinHints ? `${joinHints}\n` : ''}
${invalidJoinHints ? `${invalidJoinHints}\n` : ''}

${metricRules
                ? `DOMAIN RULES (Always use these expressions for specific metrics):\n${metricRules}\n`
                : ''
            }

${revenueHint ? `METRIC HINTS:\n${revenueHint}\n` : ''}

DATABASE SCHEMA (strict column definitions):
${strictSchema || 'No schema available.'}

ADDITIONAL CONTEXT:
${ragContext || 'No additional context.'}

USER QUESTION:
${question}

SQL:`;
    }

    /**
     * Build invalid join hints to warn LLM about join paths that don't exist
     */
    private buildInvalidJoinHints(schemaInfo: SchemaInfo, likelyTables?: string[]): string {
        if (!schemaInfo.foreignKeys || schemaInfo.foreignKeys.length === 0 || !likelyTables || likelyTables.length < 2) {
            return '';
        }

        // Build set of valid join pairs
        const validPairs = new Set<string>();
        for (const fk of schemaInfo.foreignKeys) {
            const pair1 = `${fk.fromTable.toLowerCase()}-${fk.toTable.toLowerCase()}`;
            const pair2 = `${fk.toTable.toLowerCase()}-${fk.fromTable.toLowerCase()}`;
            validPairs.add(pair1);
            validPairs.add(pair2);
        }

        // Find likely table pairs that CANNOT be joined directly
        const invalidExamples: string[] = [];
        for (let i = 0; i < likelyTables.length; i++) {
            for (let j = i + 1; j < likelyTables.length; j++) {
                const t1 = likelyTables[i].toLowerCase();
                const t2 = likelyTables[j].toLowerCase();
                const pair = `${t1}-${t2}`;
                if (!validPairs.has(pair)) {
                    invalidExamples.push(`- ${t1} CANNOT join directly to ${t2}`);
                }
            }
        }

        if (invalidExamples.length === 0) {
            return '';
        }

        return `INVALID JOINS (these will FAIL - do NOT attempt):
${invalidExamples.slice(0, 5).join('\n')}`;
    }

    private resolveMetricHintsFromResolved(resolvedMetrics: ResolvedMetric[]): string {
        if (!resolvedMetrics.length) return '';

        const lines = resolvedMetrics.map(({ metric }) => {
            let rule = `- For "${metric.name}": Use ${metric.sqlTemplate}`;
            // If strict filters exist, append them to the hint
            if (metric.filters?.trim()) {
                rule += ` WHERE ${metric.filters}`;
            }
            return rule;
        });

        const unique = [...new Set(lines)]; // dedupe
        return unique.join('\n');
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    protected async callLlmForSql(prompt: string): Promise<string> {
        const response = await axios.post<LlmGatewayResponse>(
            `${envConfig.services.llmGateway}/generate`,
            { prompt },
            { timeout: LLM_TIMEOUT_MS },
        );

        return response.data.data?.response?.trim() || '';
    }

    private extractSql(text: string): string | null {
        const cleaned = text.trim();

        // 1. Entire response is SQL (no code block markers)
        if (/^SELECT\s/i.test(cleaned) && !cleaned.includes('```')) {
            return cleaned.replace(/;$/, '').trim();
        }

        // 2. Fenced ```sql``` or ```postgresql``` block
        const fenced = cleaned.match(/```sql\s*([\s\S]*?)```/i)
            || cleaned.match(/```(?:postgresql|pgsql)?\s*([\s\S]*?)```/i);
        if (fenced && fenced[1]) {
            const sql = fenced[1].trim();
            if (/^SELECT\s/i.test(sql)) {
                return sql.replace(/;$/, '').trim();
            }
        }

        // 3. First SELECT...; or SELECT... (end of text)
        const selectMatch = cleaned.match(/SELECT[\s\S]+?;/im)
            || cleaned.match(/SELECT[^;]+$/im);
        if (selectMatch && selectMatch[0]) {
            return selectMatch[0].trim().replace(/;$/, '').trim();
        }

        return null;
    }

    private findBlockedKeyword(sql: string): string | null {
        for (const keyword of BLOCKED_KEYWORDS) {
            const pattern = new RegExp(`\\b${keyword}\\b`, 'i');
            if (pattern.test(sql)) {
                return keyword;
            }
        }
        return null;
    }

    /**
     * Parse schema info from context string (fallback when schemaInfo not provided)
     */
    private parseSchemaFromContext(context: string): SchemaInfo {
        const tables: SchemaTable[] = [];

        // Pattern: Table: table_name - Columns: col1 type, col2 type, ...
        const tablePattern = /Table:\s*(\w+)\s*-\s*Columns:\s*([^\n]+)/gi;
        let match;

        while ((match = tablePattern.exec(context)) !== null) {
            const tableName = match[1];
            const columnsStr = match[2];

            // Extract column names (ignore types)
            const columns = columnsStr.split(',').map(c => {
                const parts = c.trim().split(/\s+/);
                return parts[0]; // Just the column name
            }).filter(c => c.length > 0);

            tables.push({ name: tableName, columns });
        }

        return { tables };
    }

    /**
     * Legacy validation method for backward compatibility
     */
    async validateSql(sql: string, traceId?: string): Promise<{ valid: boolean; error?: string }> {
        const keyword = this.findBlockedKeyword(sql);
        if (keyword) {
            return { valid: false, error: `Blocked keyword: ${keyword}` };
        }
        return { valid: true };
    }

    private getRevenueMetricHint(schemaInfo: SchemaInfo): string | null {
        const ordersTable = schemaInfo.tables.find(
            (t) => t.name.toLowerCase() === 'orders'
        );
        if (!ordersTable) return null;

        const colNames = ordersTable.columns.map((c) => c.toLowerCase());

        const hasTotal = colNames.includes('total_amount');
        const hasGross = colNames.includes('gross_amount');

        if (!hasTotal && !hasGross) return null;

        const preferredMetric = hasTotal ? 'total_amount' : 'gross_amount';

        return `For revenue/sales/purchase questions:
- Prefer using the "orders" table.
- Use "orders.${preferredMetric}" as the revenue metric.
- Do NOT join "order_items" or "products" unless specific product details are requested.
- Do NOT invent generic columns like "amount".`;
    }

    /**
     * Build join hints to steer the LLM towards valid join paths.
     * Uses foreignKeys + likelyTables (from guardrail) to keep hints focused.
     */
    private buildJoinHints(schemaInfo: SchemaInfo, likelyTables?: string[]): string {
        if (!schemaInfo.foreignKeys || schemaInfo.foreignKeys.length === 0) {
            return '';
        }

        if (!likelyTables || likelyTables.length === 0) {
            return '';
        }

        const graph = SchemaJoinGraph.fromSchema(schemaInfo);

        // Get neighbors for the likely tables
        const neighborMap = graph.getNeighbors(likelyTables);

        const lines: string[] = [];

        for (const [table, edges] of neighborMap.entries()) {
            for (const edge of edges) {
                // Only add join hints that are at least somewhat relevant:
                // - Neighbor is either in likelyTables or we don't care, but we avoid duplicates.
                const neighbor = edge.targetTable;
                lines.push(
                    `- ${table} CAN JOIN ${neighbor} ON ${edge.joinCondition}`,
                );
            }
        }

        if (lines.length === 0) {
            return '';
        }

        // Deduplicate lines while preserving order
        const seen = new Set<string>();
        const uniqueLines: string[] = [];
        for (const line of lines) {
            if (seen.has(line)) continue;
            seen.add(line);
            uniqueLines.push(line);
        }

        return [
            'VALID JOINS (prefer these relationships, do NOT invent new join paths):',
            ...uniqueLines,
        ].join('\n');
    }
}
