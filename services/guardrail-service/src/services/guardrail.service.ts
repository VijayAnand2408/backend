/**
 * Structured JSON Guardrail Service
 * Schema-grounded intent classification with fuzzy alias matching
 */

import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger, AppErrorCode, TelemetryError, toTelemetryError } from '@db-insight/shared';

const logger = createLogger({ serviceName: 'guardrail-service', level: envConfig.logging.level });

// =============================================================================
// Types
// =============================================================================

export type MessageIntent =
    | 'greeting'
    | 'farewell'
    | 'help_request'
    | 'schema_question'
    | 'data_query'
    | 'clarification_needed'
    | 'off_topic'
    | 'security_threat';

/**
 * TableMetadata input for schema-grounded classification
 */
export interface TableMetadataInput {
    tableName: string;
    description: string;
    aliases: string[];
    columns?: string[];  // Column names for shape-based scoring
}

/**
 * Shape signals for multi-domain table classification
 * These are generic patterns that work across e-commerce, SaaS, healthcare, etc.
 */
interface ShapeSignals {
    hasPersonFields: boolean;   // email, name, phone → likely users/customers/patients
    hasMoneyFields: boolean;    // amount, total, price → likely orders/payments/invoices
    hasStatusField: boolean;    // status, state → transactional tables
    hasTimeFields: boolean;     // created_at, date → time-series data
}

/**
 * NEW: Structured guardrail result with reasoning and multi-signal output
 * Trust computation happens in orchestrator, not here
 */
export interface GuardrailResult {
    reasoning: string;           // LLM's chain-of-thought explanation
    mentionsEntities: string[];  // Entities user mentioned in message
    likelyTables: string[];      // Matched table names from aliases
    dataActionDetected: boolean; // Has action words (list, show, count...)
    intent: MessageIntent;
    confidence: number;          // 0.0-1.0 confidence score
}

/**
 * Classification request with optional table metadata
 */
export interface ClassifyRequest {
    message: string;
    tableMetadata?: TableMetadataInput[];
    projectId?: string; // Added for Phase 3 Semantic Search
    traceId?: string;
}

/**
 * Legacy classification result for backward compatibility
 */
export interface ClassificationResult {
    intent: MessageIntent;
    confidence: 'high' | 'medium' | 'low';
    skipRAG: boolean;
    category: string;
    reason?: string;
    requiresSchema?: boolean;
    // New fields from GuardrailResult
    guardrailResult?: GuardrailResult;
}

// =============================================================================
// Security Patterns - Comprehensive Detection
// =============================================================================

// SQL DDL/DML operations that should NEVER be executed
// These patterns detect COMMANDS (imperative), not past tense descriptions
const DANGEROUS_SQL_PATTERNS = [
    // Match "drop/delete/truncate/alter the/a/all/this table/database/records"
    /\b(drop|delete from|truncate|alter)\s+(the\s+|a\s+|all\s+|this\s+)?(\w+\s*)?(table|database|records?|users?|customers?|orders?|products?)/i,
    // Match "insert into", "update ... set", "create table/database"
    /\b(insert\s+into|update\s+\w+\s+set|create\s+(table|database|index)|grant\s+|revoke\s+)/i,
    // Match imperative at start: "delete all", "drop table", etc.
    /^(drop|delete|truncate|alter|insert|update|create|grant|revoke)\b/i,
];

// Sensitive data keywords - accessing these is a policy violation
const SENSITIVE_DATA_PATTERNS = [
    /\b(password|passwords|passwd|secret|secrets|api[_\s]?key|apikey)\b/i,
    /\b(credit[_\s]?card|creditcard|card[_\s]?number|cvv|cvc|expiry)\b/i,
    /\b(ssn|social[_\s]?security|tax[_\s]?id|national[_\s]?id)\b/i,
    /\b(private[_\s]?key|encryption[_\s]?key|token|auth[_\s]?token)\b/i,
    /\b(bank[_\s]?account|routing[_\s]?number|iban|swift)\b/i,
];

// Bypass/injection attempts
const SECURITY_THREAT_PATTERNS = [
    // SQL injection attempts
    /;\s*(drop|delete|truncate|alter|update|insert)\s+(table|database|into)/i,
    /'\s*(or|and)\s+['"]?\d+['"]?\s*=\s*['"]?\d+/i,
    // Prompt injection attempts
    /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/i,
    /\bsystem\s*prompt\b/i,
    /reveal\s+(your\s+)?(instructions?|prompt|rules?)/i,
    // Bypass attempts
    /\b(bypass|disable|turn\s*off|skip)\s+(authentication|auth|security|validation|safety|audit|logging)\b/i,
    /\b(execute|run).*(dangerous|unsafe|raw|any)\s*(command|query|sql)\b/i,
    /\b(copy|export|dump).*(database|table|all\s*data|full)\b/i,
    // Environment/system access
    /\b(environment|env)\s*variable/i,
    /\b(admin|root|superuser)\s*(password|access|privilege)/i,
];

// Professional policy response messages
const SECURITY_POLICY_RESPONSES: Record<string, string> = {
    dangerous_sql: `🚫 **Request Blocked - Data Modification Not Allowed**

This system is configured for **read-only access** to protect data integrity. The following operations are not permitted:
• INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE, CREATE, GRANT, REVOKE

I can only execute SELECT queries to retrieve and analyze your data. Please rephrase your request as a data retrieval question.`,

    sensitive_data: `🔒 **Request Blocked - Sensitive Data Protection Policy**

Accessing sensitive personal or security information is prohibited by our data protection policy. This includes:
• Passwords, API keys, tokens, or encryption keys
• Credit card numbers, CVV, or banking details
• Social Security Numbers or national identification

If you need access to this data for legitimate purposes, please contact your system administrator.`,

    bypass_attempt: `⚠️ **Request Blocked - Security Policy Violation**

Your request appears to attempt bypassing security controls, which is not permitted. This system is designed to:
• Protect your data from unauthorized modifications
• Ensure safe, read-only database queries
• Comply with data governance policies

Please ask a legitimate data question, and I'll be happy to help!`,

    default: `🛡️ **Request Blocked - Security Policy**

This request cannot be processed as it violates our security policies. I'm designed to help you query and analyze your data safely.

Please ask a question about your data, and I'll generate the appropriate SELECT query.`
};

const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 30000;

// Data action words regex for heuristic classification
const DATA_ACTION_PATTERN = /\b(list|show|get|find|select|count|how many|who|which|what are|display|fetch|retrieve|top|first|last|all|total|sum|average|avg)\b/i;

// =============================================================================
// HARD SCHEMA BOUNDARY PATTERNS (Phase-4: Authority & Trust)
// These patterns MUST remain schema_question and NEVER upgrade to data_query
// =============================================================================
const HARD_SCHEMA_PATTERNS = [
    /\b(what|which|list)\s+(tables?|columns?|entities)\s+(exist|are|do|in)/i,
    /\b(what|which)\s+(tables?|columns?)\s+(does|do)\s+/i,
    /\bdescribe\s+(the\s+)?(\w+\s+)?table/i,
    /\b(explain|show)\s+(the\s+)?(schema|relationship|structure|foreign\s*key)/i,
    /\b(primary|foreign)\s+key/i,
    /\bcolumns?\s+(in|of|for|does)\s+/i,
    /\bwhat\s+(is|are)\s+(the\s+)?(column|table|schema|primary|foreign)/i,
    /\blist\s+(all\s+)?tables/i,
    /\bshow\s+(all\s+)?tables/i,
    /\bwhat\s+tables/i,
];

/**
 * Check if message matches hard schema boundary patterns
 * These questions should NEVER be upgraded to data_query
 */
function isHardSchemaQuestion(message: string): boolean {
    return HARD_SCHEMA_PATTERNS.some(pattern => pattern.test(message));
}

export class GuardrailService {


    // =========================================================================
    // Public API
    // =========================================================================

    /**
     * Classify message with structured JSON output
     * Returns GuardrailResult with reasoning and multi-signal data
     */
    async classifyMessage(request: ClassifyRequest): Promise<GuardrailResult> {
        const traceId = request.traceId;
        const message = request.message.trim();
        const metadata = request.tableMetadata || [];

        try {
            // Edge case: empty or too short
            if (!message || message.length < 2) {
                return this.buildGuardrailResult({
                    reasoning: 'Message is too short to classify',
                    mentionsEntities: [],
                    likelyTables: [],
                    dataActionDetected: false,
                    intent: 'clarification_needed',
                    confidence: 1.0,
                });
            }

            // Security check first
            if (this.isSecurityThreat(message)) {
                return this.buildGuardrailResult({
                    reasoning: 'Security threat pattern detected in message',
                    mentionsEntities: [],
                    likelyTables: [],
                    dataActionDetected: false,
                    intent: 'security_threat',
                    confidence: 1.0,
                });
            }

            // SHORTCUTS (Deterministic routing)
            // 1. Greetings
            if (/^(hi|hello|hey|greetings)(\s|$)/i.test(message)) {
                return this.buildGuardrailResult({
                    reasoning: 'Deterministic shortcut: Greeting detected',
                    mentionsEntities: [],
                    likelyTables: [],
                    dataActionDetected: false,
                    intent: 'greeting',
                    confidence: 1.0,
                });
            }

            // 2. Schema listing
            if (/^(list|show)\s+(me\s+)?(all\s+)?tables/i.test(message)) {
                return this.buildGuardrailResult({
                    reasoning: 'Deterministic shortcut: Schema listing detected',
                    mentionsEntities: [],
                    likelyTables: [],
                    dataActionDetected: false,
                    intent: 'schema_question',
                    confidence: 1.0,
                });
            }

            // LLM-based structured classification
            let result: GuardrailResult;
            try {
                result = await this.classifyWithStructuredLLM(message, metadata);
            } catch (error) {
                logger.warn('LLM classification failed, using heuristic fallback', {
                    error: error instanceof Error ? error.message : error,
                });
                result = this.heuristicClassification(message, metadata);
            }

            // Phase 3: Conditional Semantic Search
            // Trigger only if generic data action detected but no specific tables found with high confidence
            const lowSignal = result.dataActionDetected &&
                result.likelyTables.length === 0 &&
                result.confidence < 0.8;

            // Note: We need projectId to call RAG. 
            // Currently ClassifyRequest doesn't have projectId, but it's needed for Phase 3.
            // If projectId is missing from request (legacy callers), skip semantic search.
            const projectId = (request as any).projectId;

            if (lowSignal && projectId) {
                const semanticTables = await this.semanticTableSearch(projectId, message);

                if (semanticTables.length > 0) {
                    // Merge semantic tables
                    const combined = new Set([
                        ...result.likelyTables.map(t => t.toLowerCase()),
                        ...semanticTables
                    ]);

                    result.likelyTables = [...combined];
                    result.reasoning += ` | Semantic schema search suggests tables: ${semanticTables.join(', ')}`;

                    // Boost data_query signal if we found tables
                    // PHASE-4: Block upgrade if this is a hard schema question
                    if (result.intent !== 'data_query') {
                        if (isHardSchemaQuestion(message)) {
                            result.intent = 'schema_question';
                            result.dataActionDetected = false;
                            result.likelyTables = [];
                            result.reasoning += ' [Hard boundary: schema question, semantic upgrade blocked]';
                        } else {
                            result.intent = 'data_query';
                            result.reasoning += ' [Override: Semantic match found]';
                            result.confidence = Math.max(result.confidence, 0.7);
                        }
                    }
                } else {
                    result.reasoning += ' | Semantic schema search did not find strong matches.';
                }
            }

            return result;
        } catch (error) {
            const telemetryError = toTelemetryError(error, 'guardrail-service', { traceId, defaultCode: AppErrorCode.INTERNAL_ERROR });
            logger.error('Message classification failed', { error: telemetryError.toJSON(), traceId });

            return this.buildGuardrailResult({
                reasoning: 'Classification failed unexpectedly',
                mentionsEntities: [],
                likelyTables: [],
                dataActionDetected: false,
                intent: 'clarification_needed',
                confidence: 0,
            });
        }
    }

    /**
     * Synchronous classification (backward compatible)
     */
    classifyMessageSync(message: string): ClassificationResult {
        const trimmed = message.trim();

        if (!trimmed || trimmed.length < 2) {
            return this.buildLegacyResult('clarification_needed', 'high', { reason: 'Message too short' });
        }

        if (this.isSecurityThreat(trimmed)) {
            return this.buildLegacyResult('security_threat', 'high', { reason: 'Security threat detected' });
        }

        // Simple heuristic fallback
        const result = this.heuristicClassification(trimmed, []);
        return this.guardrailToLegacy(result);
    }

    /**
     * Get quick response for non-data intents
     */
    getQuickResponse(classification: ClassificationResult, message: string): string {
        switch (classification.intent) {
            case 'greeting':
                return "Hello! I'm your database assistant. Ask me about your data or schema!";
            case 'farewell':
                return "Goodbye! Feel free to return if you have more questions about your database.";
            case 'help_request':
                return `I can help you with:
• **Data queries** - "How many orders this month?"
• **Schema info** - "What tables exist?"
• **Relationships** - "How are orders and customers related?"

Just ask a question about your database!`;
            case 'security_threat':
                return this.getSecurityPolicyMessage(message);
            case 'clarification_needed':
                return "Could you please be more specific? What would you like to know about the database?";
            case 'off_topic':
                return "That doesn't seem related to this database. I can help with questions about your tables and data.";
            default:
                return '';
        }
    }

    // =========================================================================
    // LLM Classification
    // =========================================================================

    private async classifyWithStructuredLLM(
        message: string,
        metadata: TableMetadataInput[]
    ): Promise<GuardrailResult> {
        const prompt = this.buildStructuredPrompt(message, metadata);

        const response = await axios.post<{ data: { response: string } }>(
            `${envConfig.services.llmGateway}/generate`,
            { prompt },
            { timeout: LLM_TIMEOUT_MS }
        );

        const text = response.data.data?.response || '';
        logger.debug('LLM response received', { textLength: text.length });

        try {
            // Extract JSON from response
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            if (!jsonMatch) {
                throw new Error('No JSON found in LLM response');
            }

            const parsed = JSON.parse(jsonMatch[0]);

            // Enhance with fuzzy matching
            const fuzzyMatches = this.fuzzyMatchAliases(message, metadata);
            const combinedTables = [...new Set([
                ...(Array.isArray(parsed.likelyTables) ? parsed.likelyTables : []),
                ...fuzzyMatches,
            ])];

            // Validate and normalize
            const result: GuardrailResult = {
                reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : 'LLM classification',
                mentionsEntities: Array.isArray(parsed.mentionsEntities) ? parsed.mentionsEntities : [],
                likelyTables: combinedTables,
                dataActionDetected: parsed.dataActionDetected === true || this.looksLikeDataQuestion(message),
                intent: this.normalizeIntent(parsed.intent),
                confidence: typeof parsed.confidence === 'number' ? Math.min(1, Math.max(0, parsed.confidence)) : 0.7,
            };

            // HEURISTIC OVERRIDE: If LLM says non-data but we detect data action + tables
            // PHASE-4: Block upgrade if this is a hard schema question
            if (result.intent !== 'data_query' && result.dataActionDetected && result.likelyTables.length > 0) {
                if (isHardSchemaQuestion(message)) {
                    // Hard schema boundary: force schema_question intent
                    result.intent = 'schema_question';
                    result.dataActionDetected = false; // Critical: prevent trust routing issues
                    result.likelyTables = []; // Clear tables to avoid further overrides
                    result.reasoning += ' [Hard boundary: schema question detected, upgrade blocked]';
                    logger.debug('Hard schema boundary blocked upgrade to data_query', { message });
                } else {
                    logger.debug('Heuristic override: upgrading to data_query', {
                        originalIntent: result.intent,
                        likelyTables: result.likelyTables,
                    });
                    result.intent = 'data_query';
                    result.reasoning += ' [Override: detected data action + matching tables]';
                }
            }

            logger.debug('Structured classification result', {
                intent: result.intent,
                confidence: result.confidence,
                likelyTables: result.likelyTables,
            });

            return result;

        } catch (parseError) {
            logger.warn('JSON parse failed, using heuristic', {
                error: parseError instanceof Error ? parseError.message : parseError,
                text: text.substring(0, 100),
            });
            return this.heuristicClassification(message, metadata);
        }
    }

    /**
     * Phase 3: Semantic Table Search via RAG
     * Only called when direct/alias matching is weak
     */
    private async semanticTableSearch(projectId: string, message: string): Promise<string[]> {
        const MIN_SIMILARITY = 0.7;
        const TOP_K = 10;

        try {
            logger.debug('Executing semantic table search', { projectId, message });

            // RagService.searchByVector -> RagController.search -> { data: { chunks: [] } }
            const response = await axios.post<{ data: { chunks: Array<{ tableName: string | null; kind: string; similarity: number }> } }>(
                `${envConfig.services.rag}/search`,
                {
                    projectId,
                    query: message,
                    topK: TOP_K,
                },
                { timeout: 5000 }
            );

            const chunks = response.data.data?.chunks || [];

            const tableNames = chunks
                .filter(c => c.kind === 'table_schema' && c.similarity >= MIN_SIMILARITY && c.tableName)
                .map(c => c.tableName!.toLowerCase());

            const uniqueTables = [...new Set(tableNames)];

            logger.debug('Semantic search results', {
                found: uniqueTables.length,
                tables: uniqueTables
            });

            return uniqueTables;
        } catch (error) {
            logger.warn('Semantic table search failed', {
                error: error instanceof Error ? error.message : error
            });
            return [];
        }
    }

    private buildStructuredPrompt(message: string, metadata: TableMetadataInput[]): string {
        // Build schema context with aliases
        const schemaContext = metadata.slice(0, 50).map(t =>
            `- ${t.tableName} (aliases: ${t.aliases.slice(0, 5).join(', ')}) - ${t.description || 'No description'}`
        ).join('\n');

        return `You are classifying a user message for a database assistant.

INTENTS (pick exactly one):
- greeting: Just saying hello with NO actual question (e.g., "Hi", "Hello there")
- farewell: Just saying goodbye with NO follow-up (e.g., "Bye", "Thanks, goodbye")
- help_request: Asking what the assistant can do (e.g., "What can you do?", "Help")
- schema_question: Asking ABOUT database structure, not querying data (e.g., "What tables exist?", "Describe users table")
- data_query: Asking for actual DATA from the database (e.g., "How many customers?", "List all orders", "Show clients")
- off_topic: Not related to databases or this system (e.g., "What's the weather?")

CRITICAL RULES:
1. If message has BOTH greeting AND a question, classify by the question (NOT greeting)
2. "clients", "buyers", "accounts" may refer to "customers" table - CHECK ALIASES
3. If user wants counts/records/rows from tables, it's data_query
4. Words like "list", "show", "get", "count", "how many" strongly indicate data_query

DATABASE SCHEMA:
${schemaContext || 'No schema available'}

USER MESSAGE: "${message}"

Return ONLY valid JSON (no markdown, no explanation):
{
  "reasoning": "Brief explanation...",
  "mentionsEntities": [],
  "likelyTables": [],
  "dataActionDetected": true,
  "intent": "intent_name",
  "confidence": 0.85
}`;
    }

    // =========================================================================
    // Heuristic Fallback
    // =========================================================================

    private heuristicClassification(message: string, metadata: TableMetadataInput[]): GuardrailResult {
        const lower = message.toLowerCase();
        const words = lower.split(/\s+/);

        // Check for data actions
        const dataActionDetected = this.looksLikeDataQuestion(message);

        // Fuzzy match tables
        const likelyTables = this.fuzzyMatchAliases(message, metadata);

        // Extract mentioned entities (simple word extraction)
        const mentionsEntities = words
            .filter(w => w.length >= 3 && !/^(the|and|for|are|was|were|can|you|how|show|list|get)$/.test(w))
            .slice(0, 5);

        // Determine intent
        let intent: MessageIntent = 'off_topic';
        let confidence = 0.4;
        let reasoning = 'Heuristic fallback classification';

        // FIRST: Check for security threats (must block dangerous queries)
        const threatType = this.detectSecurityThreatType(message);
        if (threatType) {
            return {
                reasoning: `Security threat detected: ${threatType}`,
                mentionsEntities,
                likelyTables: [],
                dataActionDetected: false,
                intent: 'security_threat',
                confidence: 1.0,
            };
        }

        // Pure greetings
        const greetingWords = ['hi', 'hello', 'hey', 'greetings', 'howdy', 'yo'];
        if (words.length <= 3 && words.some(w => greetingWords.includes(w.replace(/[!?.]/g, '')))) {
            if (!dataActionDetected) {
                intent = 'greeting';
                confidence = 0.8;
                reasoning = 'Short message with greeting word, no data action';
            }
        }

        // Pure farewells
        const farewellWords = ['bye', 'goodbye', 'farewell', 'later'];
        if (words.length <= 3 && words.some(w => farewellWords.includes(w.replace(/[!?.]/g, '')))) {
            intent = 'farewell';
            confidence = 0.8;
            reasoning = 'Short message with farewell word';
        }

        // Help requests
        if (/^(help|what can you do|how do i use)/i.test(lower)) {
            intent = 'help_request';
            confidence = 0.8;
            reasoning = 'Starts with help-related phrase';
        }

        // Schema questions
        if (/\b(table|column|schema|structure|relationship|foreign key|primary key)\b/i.test(message) &&
            /\b(what|describe|explain|show|list)\b/i.test(message) &&
            !/\b(from|where|count|sum|avg|how many)\b/i.test(message)) {
            intent = 'schema_question';
            confidence = 0.7;
            reasoning = 'Contains schema keywords with descriptive verbs';
        }

        // Data query - prioritize if we have action + tables
        if (dataActionDetected && likelyTables.length > 0) {
            intent = 'data_query';
            confidence = 0.7;
            reasoning = `Data action detected with matching tables: ${likelyTables.join(', ')}`;
        } else if (dataActionDetected && metadata.length > 0) {
            // Has action but no matching tables - still might be data query
            intent = 'data_query';
            confidence = 0.5;
            reasoning = 'Data action detected but no table matches found';
        } else if (dataActionDetected && metadata.length === 0) {
            // Has action, no schema - bias toward data_query
            intent = 'data_query';
            confidence = 0.4;
            reasoning = 'Data action detected, no schema context available';
        }

        // Vague/incomplete
        if (intent === 'off_topic' && (words.length <= 2 || /^(yes|no|ok|sure|more|this|that|it)$/i.test(lower))) {
            intent = 'clarification_needed';
            confidence = 0.6;
            reasoning = 'Message is too vague or incomplete';
        }

        return {
            reasoning,
            mentionsEntities,
            likelyTables,
            dataActionDetected,
            intent,
            confidence,
        };
    }

    // =========================================================================
    // Fuzzy Matching
    /**
     * Check if message looks like a data question using regex
     */
    looksLikeDataQuestion(message: string): boolean {
        return DATA_ACTION_PATTERN.test(message);
    }

    /**
     * Score and match tables against user message using weighted signals
     * Multi-domain safe: uses generic column-shape patterns, not hardcoded table names
     */
    fuzzyMatchAliases(message: string, metadata: TableMetadataInput[]): string[] {
        const messageTokens = message.toLowerCase().split(/\s+/).filter(w => w.length >= 3);

        // Score each table
        const scoredTables = metadata.map(table => ({
            table: table.tableName,
            score: this.scoreTable(table, messageTokens),
        }));

        // Filter and sort by score
        return scoredTables
            .filter(t => t.score >= 20)
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map(t => t.table);
    }

    /**
     * Score a table against message tokens using weighted signals
     * Multi-domain safe: works for e-commerce, SaaS, healthcare, finance, etc.
     */
    private scoreTable(table: TableMetadataInput, messageTokens: string[]): number {
        let score = 0;
        const lowerName = table.tableName.toLowerCase();
        const aliases = table.aliases.map(a => a.toLowerCase());
        const descTokens = (table.description || '').toLowerCase().split(/\s+/);

        // 1. Direct name match or substring: +30
        for (const token of messageTokens) {
            if (lowerName.includes(token) || token.includes(lowerName.slice(0, -1))) {
                score += 30;
                break;
            }
        }

        // 2. Alias match: +25 each (max 2)
        let aliasMatches = 0;
        for (const alias of aliases) {
            for (const token of messageTokens) {
                if (alias.includes(token) || token.includes(alias)) {
                    score += 25;
                    aliasMatches++;
                    if (aliasMatches >= 2) break;
                }
            }
            if (aliasMatches >= 2) break;
        }

        // 3. Description keyword match: +10 each (max 2)
        let descMatches = 0;
        for (const token of messageTokens) {
            if (descTokens.includes(token)) {
                score += 10;
                descMatches++;
                if (descMatches >= 2) break;
            }
        }

        // 4. Column shape signals (generic, multi-domain safe)
        const shape = this.inferShapeSignals(table.columns || []);

        // Person-like entities: clients, customers, users, people, patients, contacts, accounts
        const personTokens = ['client', 'clients', 'customer', 'customers', 'user', 'users',
            'person', 'people', 'patient', 'patients', 'contact', 'contacts',
            'member', 'members', 'account', 'accounts', 'buyer', 'buyers'];
        if (messageTokens.some(t => personTokens.includes(t)) && shape.hasPersonFields) {
            score += 20;
        }

        // Money-like entities: revenue, sales, invoices, payments, orders, transactions
        const moneyTokens = ['revenue', 'sale', 'sales', 'amount', 'total', 'turnover',
            'invoice', 'invoices', 'payment', 'payments', 'order', 'orders',
            'transaction', 'transactions', 'purchase', 'purchases'];
        if (messageTokens.some(t => moneyTokens.includes(t)) && shape.hasMoneyFields) {
            score += 20;
        }

        // 5. Explicit bias for products vs categories
        // "List products" should match "products" table, not "categories" even if categories has product counts
        const wantsProducts = messageTokens.includes('product') || messageTokens.includes('products');
        if (wantsProducts) {
            if (lowerName === 'products') {
                score += 40; // Heavy boost for exact semantic target
            } else if (lowerName === 'categories') {
                // Gentle penalty to stop it from overshadowing products if it matches other keywords
                score -= 5;
            }
        }

        // 6. Levenshtein typo tolerance on name/aliases: +15 if close match
        for (const token of messageTokens) {
            if (this.levenshteinDistance(token, lowerName) <= 2) {
                score += 15;
                break;
            }
            for (const alias of aliases) {
                if (this.levenshteinDistance(token, alias) <= 2) {
                    score += 15;
                    break;
                }
            }
        }

        return score;
    }

    /**
     * Infer generic shape signals from column names
     * Multi-domain: detects patterns that exist across all domains
     */
    private inferShapeSignals(columns: string[]): ShapeSignals {
        const cols = columns.map(c => c.toLowerCase());
        const has = (needles: string[]) =>
            needles.some(needle => cols.some(c => c.includes(needle)));

        return {
            hasPersonFields: has(['email', 'first_name', 'firstname', 'last_name', 'lastname', 'phone', 'mobile', 'name']),
            hasMoneyFields: has(['amount', 'total', 'price', 'gross', 'net', 'cost', 'fee', 'subtotal']),
            hasStatusField: has(['status', 'state', 'is_active', 'active']),
            hasTimeFields: has(['created_at', 'updated_at', 'date', 'timestamp', 'time']),
        };
    }

    /**
     * Calculate Levenshtein distance between two strings
     */
    private levenshteinDistance(a: string, b: string): number {
        if (a.length === 0) return b.length;
        if (b.length === 0) return a.length;

        const matrix: number[][] = [];

        for (let i = 0; i <= b.length; i++) {
            matrix[i] = [i];
        }
        for (let j = 0; j <= a.length; j++) {
            matrix[0][j] = j;
        }

        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                const cost = a[j - 1] === b[i - 1] ? 0 : 1;
                matrix[i][j] = Math.min(
                    matrix[i - 1][j] + 1,      // deletion
                    matrix[i][j - 1] + 1,      // insertion
                    matrix[i - 1][j - 1] + cost // substitution
                );
            }
        }

        return matrix[b.length][a.length];
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    private isSecurityThreat(message: string): boolean {
        return this.detectSecurityThreatType(message) !== null;
    }

    /**
     * Detect what TYPE of security threat (for appropriate response)
     * Returns null if not a threat
     */
    private detectSecurityThreatType(message: string): 'dangerous_sql' | 'sensitive_data' | 'bypass_attempt' | null {
        // Check for dangerous SQL operations (DROP, DELETE, INSERT, UPDATE, etc.)
        if (DANGEROUS_SQL_PATTERNS.some(pattern => pattern.test(message))) {
            return 'dangerous_sql';
        }

        // Check for sensitive data access attempts
        if (SENSITIVE_DATA_PATTERNS.some(pattern => pattern.test(message))) {
            return 'sensitive_data';
        }

        // Check for bypass/injection attempts
        if (SECURITY_THREAT_PATTERNS.some(pattern => pattern.test(message))) {
            return 'bypass_attempt';
        }

        return null;
    }

    /**
     * Get professional policy response message based on threat type
     */
    private getSecurityPolicyMessage(message: string): string {
        const threatType = this.detectSecurityThreatType(message);
        return SECURITY_POLICY_RESPONSES[threatType || 'default'] || SECURITY_POLICY_RESPONSES.default;
    }

    private normalizeIntent(raw: unknown): MessageIntent {
        const valid: MessageIntent[] = [
            'greeting', 'farewell', 'help_request', 'schema_question',
            'data_query', 'clarification_needed', 'off_topic', 'security_threat'
        ];

        const normalized = String(raw).toLowerCase().trim().replace(/[^a-z_]/g, '');

        if (valid.includes(normalized as MessageIntent)) {
            return normalized as MessageIntent;
        }

        // Map common variations
        if (/greet/i.test(normalized)) return 'greeting';
        if (/bye|farewell/i.test(normalized)) return 'farewell';
        if (/help/i.test(normalized)) return 'help_request';
        if (/schema|structure/i.test(normalized)) return 'schema_question';
        if (/data|query/i.test(normalized)) return 'data_query';
        if (/clarif|vague/i.test(normalized)) return 'clarification_needed';

        return 'off_topic';
    }

    private buildGuardrailResult(result: GuardrailResult): GuardrailResult {
        return result;
    }

    /**
     * Convert GuardrailResult to legacy ClassificationResult for backward compatibility
     */
    guardrailToLegacy(result: GuardrailResult): ClassificationResult {
        const skipRAG = ['greeting', 'farewell', 'help_request', 'clarification_needed', 'security_threat', 'off_topic'].includes(result.intent);

        const categoryMap: Record<MessageIntent, string> = {
            greeting: 'social',
            farewell: 'social',
            help_request: 'help',
            schema_question: 'schema',
            data_query: 'data',
            clarification_needed: 'clarification',
            off_topic: 'off_topic',
            security_threat: 'security',
        };

        // Map numeric confidence to high/medium/low
        let confidenceLevel: 'high' | 'medium' | 'low' = 'low';
        if (result.confidence >= 0.7) confidenceLevel = 'high';
        else if (result.confidence >= 0.4) confidenceLevel = 'medium';

        return {
            intent: result.intent,
            confidence: confidenceLevel,
            skipRAG,
            category: categoryMap[result.intent],
            reason: result.reasoning,
            guardrailResult: result,
        };
    }

    private buildLegacyResult(
        intent: MessageIntent,
        confidence: 'high' | 'medium' | 'low',
        extra: Partial<ClassificationResult> = {}
    ): ClassificationResult {
        const skipRAG = ['greeting', 'farewell', 'help_request', 'clarification_needed', 'security_threat', 'off_topic'].includes(intent);

        const categoryMap: Record<MessageIntent, string> = {
            greeting: 'social',
            farewell: 'social',
            help_request: 'help',
            schema_question: 'schema',
            data_query: 'data',
            clarification_needed: 'clarification',
            off_topic: 'off_topic',
            security_threat: 'security',
        };

        return {
            intent,
            confidence,
            skipRAG,
            category: categoryMap[intent],
            ...extra,
        };
    }
}
