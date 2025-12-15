// services/sql-agent-service/src/config/domain-metrics.ts

export interface MetricDefinition {
    /** Internal name, e.g. "revenue", "order_count" */
    name: string;
    /** Keywords/phrases that should trigger this metric in the user question */
    keywords: string[];
    /** Human description (for future use / docs) */
    description: string;
    /** SQL expression to use for this metric, e.g. "SUM(orders.total_amount)" */
    sqlTemplate: string;
    /**
     * Optional list of tables that *must* be involved for this metric
     * (can be used later to bias joins / likelyTables).
     */
    requiredJoins?: string[];
    /**
     * Optional filter clause that should be applied whenever this metric is used,
     * e.g. "orders.status IN ('paid', 'completed')"
     */
    filters?: string;
}

// Legacy hardcoded metrics (for backwards compatibility)
export const DOMAIN_METRICS: MetricDefinition[] = [
    {
        name: 'revenue',
        keywords: ['revenue', 'sales', 'income', 'gross'],
        description: 'Total revenue from completed orders',
        sqlTemplate: 'SUM(orders.total_amount)',
        filters: "orders.status IN ('paid', 'completed')",
        requiredJoins: ['orders'],
    },
    {
        name: 'order_count',
        keywords: ['how many orders', 'number of orders', 'order count'],
        description: 'Count of distinct orders',
        sqlTemplate: 'COUNT(DISTINCT orders.id)',
        requiredJoins: ['orders'],
    },
];

// =============================================================================
// Phase-5: Schema-Aware Metric Patterns
// =============================================================================

/**
 * Schema-aware metric that adapts to the actual database schema
 */
export interface SchemaAwareMetric {
    name: string;
    keywords: string[];
    pattern: 'sum_amount' | 'count_distinct' | 'avg_field' | 'max_field' | 'min_field';
    /** Column name patterns to search for (regex) */
    columnPatterns: RegExp[];
    /** Preferred table patterns (regex) - higher weight if matched */
    tablePatterns: RegExp[];
    /** Required data type hint */
    preferredType?: 'numeric' | 'integer' | 'any';
}

/**
 * Generic metric patterns that will be resolved against actual schema
 */
export const METRIC_PATTERNS: SchemaAwareMetric[] = [
    {
        name: 'revenue',
        keywords: ['revenue', 'sales', 'income', 'gross', 'turnover'],
        pattern: 'sum_amount',
        columnPatterns: [
            /^(total|gross|net|sub)?_?(amount|total|price|revenue|sales|income|value)$/i,
            /^(order|invoice|payment)_?(amount|total|value)$/i,
        ],
        tablePatterns: [/^(order|invoice|payment|sale|transaction|ledger)s?$/i],
        preferredType: 'numeric',
    },
    {
        name: 'count',
        keywords: ['how many', 'count', 'number of', 'total count'],
        pattern: 'count_distinct',
        columnPatterns: [/^id$/i, /^[a-z_]+_id$/i],
        tablePatterns: [], // Any table
        preferredType: 'any',
    },
    {
        name: 'average',
        keywords: ['average', 'avg', 'mean', 'per order', 'per customer'],
        pattern: 'avg_field',
        columnPatterns: [
            /^(total|gross|net)?_?(amount|total|price|value|rating|score)$/i,
            /^(average|avg)_/i,
        ],
        tablePatterns: [],
        preferredType: 'numeric',
    },
    {
        name: 'maximum',
        keywords: ['maximum', 'max', 'highest', 'largest', 'biggest'],
        pattern: 'max_field',
        columnPatterns: [/^(amount|total|price|value|quantity|count)$/i],
        tablePatterns: [],
        preferredType: 'numeric',
    },
    {
        name: 'minimum',
        keywords: ['minimum', 'min', 'lowest', 'smallest', 'cheapest'],
        pattern: 'min_field',
        columnPatterns: [/^(amount|total|price|value|quantity|count)$/i],
        tablePatterns: [],
        preferredType: 'numeric',
    },
];

/**
 * Candidate column scoring criteria
 */
export const COLUMN_SCORE_WEIGHTS = {
    NAME_MATCH: 40,          // Column name matches pattern
    TABLE_MATCH: 30,         // Table name matches preferred pattern
    TYPE_MATCH: 20,          // Data type is preferred type
    HAS_FK_OUT: 10,          // Table has foreign keys out (fact table indicator)
};

/**
 * Minimum confidence threshold to apply a metric template
 * Below this, fall back to generic SQL generation
 */
export const METRIC_CONFIDENCE_THRESHOLD = 70;

/**
 * Resolved metric with confidence scoring
 */
export interface ResolvedSchemaMetric {
    pattern: SchemaAwareMetric;
    table: string;
    column: string;
    sqlExpression: string;
    confidence: number;
    reason: string;
}
