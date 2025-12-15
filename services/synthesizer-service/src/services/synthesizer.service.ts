import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger, AppErrorCode, TelemetryError, toTelemetryError } from '@db-insight/shared';

const logger = createLogger({ serviceName: 'synthesizer-service', level: envConfig.logging?.level || 'info' });


export type DataStatus =
    | 'no_sql'
    | 'sql_validation_error'
    | 'db_error'
    | 'no_rows'
    | 'single_aggregate'
    | 'single_row'
    | 'multi_row';

export interface SynthesizeRequest {
    question: string;
    sql: string;
    result: unknown;
    status?: 'success' | 'db_error' | 'validation_error'; // Legacy, prefer dataStatus
    dataStatus?: DataStatus;
    errorMessage?: string;
    // For single_aggregate deterministic extraction
    metricValue?: number;
    metricName?: string;
    timeWindow?: string;
    traceId?: string;
}

interface QueryResult {
    rows?: unknown[];
    rowCount?: number;
    fields?: { name: string }[];
}

export class SynthesizerService {
    async synthesize(request: SynthesizeRequest): Promise<{ answer: string }> {
        const { status, errorMessage, question, dataStatus, metricValue, metricName, timeWindow, traceId } = request;

        // Log the incoming request for debugging
        logger.debug('Synthesize request', { dataStatus, status, errorMessage: errorMessage?.substring(0, 100), question: question?.substring(0, 50), traceId });

        // ===== Strict UX Rules based on DataStatus (Phase 6) =====

        // 1. Error States - DO NOT Attempt to Answer
        if (dataStatus === 'db_error' || status === 'db_error') {
            const answer = `The generated query looks valid, but the database returned an error while executing it.
Error: ${errorMessage ?? 'Unknown database error'}
You may need to run ingestion/sync again or check your DB connection.`;
            return { answer };
        }

        if (dataStatus === 'sql_validation_error' || status === 'validation_error') {
            const answer = `I couldn't generate a safe SQL query for this question.
Reason: ${errorMessage ?? 'Unknown validation error'}
You can try rephrasing your question, or checking the schema.`;
            return { answer };
        }

        if (dataStatus === 'no_sql') {
            return { answer: "I couldn't understand your question well enough to generate a query. Please try to be more specific." };
        }

        // 2. No Rows - Deterministic Answer
        if (dataStatus === 'no_rows') {
            if (metricName) {
                // Metric question with no data -> 0
                return { answer: `There are no matching records for this query, so the **${metricName}** is **0**.` };
            }
            return { answer: this.formatEmptyResult(question) };
        }

        // 3. Single Aggregate - Deterministic Calculation (LLM only formats)
        if (dataStatus === 'single_aggregate') {
            const value = metricValue !== undefined ? metricValue : this.extractAggregateValue(request.result);

            // Format number (simple heuristic for now)
            const formattedValue = typeof value === 'number'
                ? value.toLocaleString(undefined, { maximumFractionDigits: 2 })
                : value;

            const prompt = `You are a paraphrasing assistant.
Question: "${question}"
Metric: "${metricName || 'Result'}"
Value: ${formattedValue}
Time window: "${timeWindow || ''}"
Write ONE short sentence stating this numeric answer.
Do NOT change or guess the value.
Do NOT add "based on the data".`;

            // Call LLM just for phrasing, or fallback to template
            try {
                const response = await axios.post(
                    `${envConfig.services.llmGateway}/generate`,
                    { prompt },
                    { timeout: 5000 }
                );
                return { answer: response.data.data?.response?.trim() || `The ${metricName || 'result'} is ${formattedValue}.` };
            } catch (e) {
                return { answer: `The ${metricName || 'result'} is ${formattedValue}.` };
            }
        }

        // 4. Single/Multi Row - Summarize but don't hallucinate
        // Fallback to existing logic for now, but ensure we don't invent data
        if (dataStatus === 'single_row' || dataStatus === 'multi_row' || !dataStatus) {
            return this.synthesizeFromRows(request);
        }

        return { answer: "Unable to process query result." };
    }

    private extractAggregateValue(result: unknown): any {
        const qr = result as QueryResult;
        if (!qr?.rows || qr.rows.length === 0) return 0;
        const row = qr.rows[0] as Record<string, any>;
        return Object.values(row)[0];
    }

    private async synthesizeFromRows(request: SynthesizeRequest): Promise<{ answer: string }> {
        // ... Original logic for normal row results ...
        const result = request.result as QueryResult;
        const rowCount = result?.rowCount ?? result?.rows?.length ?? 0;

        if (rowCount === 0) return { answer: this.formatEmptyResult(request.question) };

        const cleanedResult = this.prepareResultForLLM(result, rowCount);
        const resultStr = JSON.stringify(cleanedResult, null, 2);

        const prompt = `You are a helpful business assistant. Answer the user's question based ONLY on the data provided.

STRICT RULES:
1. Be CONCISE - 1-3 sentences maximum
2. Use SIMPLE language a non-technical person would understand
3. Answer the question DIRECTLY with actual values from the data
4. For lists: show max 5 items by name/key info, then say "and X more" if there are more
5. For counts: just give the number clearly
6. For "who" questions: give names, not IDs

FORBIDDEN (never include these):
- Technical jargon: SQL, query, schema, JSON, UUID, rowCount
- Raw IDs or UUIDs
- Code blocks or SQL queries
- "How-to" explanations
- Phrases like "according to the data"

VALIDATION:
- The data shows ${rowCount} result(s). Your answer MUST reflect this.
- Do NOT say "no results" or "no data" when there ARE results.
- Do NOT make up data that isn't in the provided results.

User Question: ${request.question}

Data (${rowCount} results):
${resultStr}

Your concise business answer:`;

        try {
            const response = await axios.post(
                `${envConfig.services.llmGateway}/generate`,
                { prompt },
                { timeout: 15000 }
            );
            let answer = response.data.data?.response || this.formatFallback(request);
            answer = this.cleanAnswer(answer);
            answer = this.validateAnswerConsistency(answer, result, request.question);
            return { answer };
        } catch (error) {
            const traceId = request.traceId;
            const telemetryError = toTelemetryError(error, 'synthesizer-service', { traceId, defaultCode: AppErrorCode.LLM_PROVIDER_ERROR });
            logger.error('Synthesis failed', { error: telemetryError.toJSON(), traceId });
            return { answer: this.formatFallback(request) };
        }
    }

    private prepareResultForLLM(result: QueryResult, rowCount: number): unknown {
        if (!result?.rows || result.rows.length === 0) {
            return { message: 'No results' };
        }

        // Get unique rows (deduplicate)
        const uniqueRows = this.deduplicateRows(result.rows);

        // Special handling for aggregate queries (COUNT, SUM, AVG, etc.)
        // These return a single row with the aggregate value
        if (uniqueRows.length === 1) {
            const row = uniqueRows[0] as Record<string, unknown>;
            const keys = Object.keys(row);

            // Check if this looks like an aggregate result (single row with count/sum/avg/min/max)
            // Use partial match to catch aliases like total_customers, count_orders, avg_score
            const aggregateKey = keys.find(k =>
                /count|sum|avg|average|min|max|total/i.test(k)
            );

            if (aggregateKey) {
                // This is an aggregate query - return the value directly
                const value = row[aggregateKey];
                return {
                    type: 'aggregate',
                    field: aggregateKey,
                    value: typeof value === 'string' ? parseInt(value, 10) || value : value,
                };
            }
        }

        // Clean each row: remove internal IDs where possible, keep human-readable fields
        const cleanedRows = uniqueRows.map(row => {
            if (typeof row !== 'object' || row === null) return row;

            const cleaned: Record<string, unknown> = {};
            const rowObj = row as Record<string, unknown>;

            for (const [key, value] of Object.entries(rowObj)) {
                // Skip internal fields
                if (['password_hash', 'created_by', 'updated_by', 'executionTimeMs'].includes(key)) {
                    continue;
                }

                // Mask UUIDs unless it's the only identifier
                if (typeof value === 'string' && this.isUUID(value)) {
                    // Keep ID if there's no better identifier
                    const hasBetterIdentifier = Object.keys(rowObj).some(k =>
                        ['name', 'email', 'title', 'full_name', 'username', 'order_number', 'invoice_number'].includes(k)
                    );
                    if (hasBetterIdentifier && key.includes('id')) {
                        continue; // Skip the ID field
                    }
                    cleaned[key] = '[ID]'; // Mask the UUID
                } else {
                    cleaned[key] = value;
                }
            }
            return cleaned;
        });

        return {
            totalCount: rowCount,
            uniqueCount: uniqueRows.length,
            items: cleanedRows.slice(0, 10) // Limit to 10 items for prompt
        };
    }

    private deduplicateRows(rows: unknown[]): unknown[] {
        const seen = new Set<string>();
        return rows.filter(row => {
            const key = JSON.stringify(row);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    private isUUID(value: string): boolean {
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    }

    private formatEmptyResult(question: string): string {
        // Extract the subject from the question for a contextual empty message
        const lowerQ = question.toLowerCase();

        if (lowerQ.includes('customer')) return 'No customers found matching your criteria.';
        if (lowerQ.includes('order')) return 'No orders found matching your criteria.';
        if (lowerQ.includes('product')) return 'No products found matching your criteria.';
        if (lowerQ.includes('user')) return 'No users found matching your criteria.';
        if (lowerQ.includes('invoice')) return 'No invoices found matching your criteria.';
        if (lowerQ.includes('employee')) return 'No employees found matching your criteria.';
        if (lowerQ.includes('transaction')) return 'No transactions found matching your criteria.';
        if (lowerQ.includes('payment')) return 'No payments found matching your criteria.';

        return 'No matching records found for your query.';
    }

    private formatFallback(request: SynthesizeRequest): string {
        const result = request.result as QueryResult;
        const rowCount = result?.rowCount ?? result?.rows?.length ?? 0;

        if (rowCount === 0) {
            return this.formatEmptyResult(request.question);
        }

        return `Found ${rowCount} result(s) for your query.`;
    }

    private cleanAnswer(answer: string): string {
        return answer
            // Remove SQL code blocks
            .replace(/```sql[\s\S]*?```/gi, '')
            .replace(/```[\s\S]*?```/gi, '')
            // Remove inline SQL
            .replace(/SELECT[\s\S]*?(?:FROM|;)/gi, '')
            // Remove technical terms (but be careful not to break sentences)
            .replace(/\b(rowCount|executionTimeMs|JSON|array|object|schema)\b/gi, '')
            // Mask any remaining UUIDs with readable text
            .replace(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi, 'an identifier')
            // Replace [ID] placeholders with readable text (don't remove completely)
            .replace(/\[\s*ID\s*\]/g, 'an identifier')
            // Clean up multiple spaces and newlines
            .replace(/\s+/g, ' ')
            // Clean up duplicate "an identifier" phrases
            .replace(/(an identifier[,\s]*)+/g, 'an identifier ')
            .trim();
    }

    private validateAnswerConsistency(answer: string, result: QueryResult, question: string): string {
        const rowCount = result?.rowCount ?? result?.rows?.length ?? 0;

        // Check for contradiction: data exists but answer says it doesn't
        if (rowCount > 0 && /\b(no|don'?t have (any)?|zero|none|empty|couldn'?t find)\b.*\b(data|results?|records?|items?|entries|customers?|users?|orders?|products?)/i.test(answer)) {
            logger.warn('Answer contradicts data - has results but says none', { rowCount, answer });
            // Use safe fallback instead of risky text replacement
            return this.formatFallback({ question, sql: '', result });
        }

        // Check for "how-to" style answer when we have actual data
        if (rowCount > 0 && /\b(you can use|here'?s how|to find|example query|try this)\b/i.test(answer)) {
            logger.warn('Answer is how-to style instead of direct answer', { answer });
            return this.formatFallback({ question, sql: '', result });
        }

        return answer;
    }
}
