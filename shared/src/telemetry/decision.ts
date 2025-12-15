
/**
 * Decision Object for Reproducibility & Debugging
 * Stores the full chain-of-thought and execution path for a single request.
 */
export interface DecisionLog {
    // Context
    version: string; // Schema version (e.g., '1.0.0')
    traceId: string;
    projectId: string;
    timestamp: string;
    durationMs: number;

    // Input
    userMessage: string; // Masked if necessary

    // Decisions
    intent: string; // e.g., 'data_query', 'greeting'
    route: 'shortcut' | 'llm' | 'hybrid';

    // Data State
    dataStatus: string; // e.g., 'no_sql', 'has_rows'

    // Artifacts
    selectedTables?: string[];
    generatedSql?: string; // Final SQL

    // Outcomes
    validationResult?: {
        valid: boolean;
        reason?: string;
    };
    explainResult?: {
        unavailable: boolean;
        valid?: boolean;
        error?: string;
        planSummary?: string;
    };
    executionResult?: {
        rowCount?: number;
        durationMs?: number;
        error?: string;
    };

    // Final Response
    finalAnswer?: string;
    error?: string; // Top-level error if failed
}

/**
 * Remove PII from Decision Log
 * Masks emails and phone numbers.
 */
export function sanitizeDecisionLog(log: DecisionLog): DecisionLog {
    const clone = JSON.parse(JSON.stringify(log)); // Deep copy simple object

    if (clone.userMessage) {
        // Mask Emails
        clone.userMessage = clone.userMessage.replace(
            /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g,
            '[EMAIL]'
        );
        // Mask Phone Numbers (simple international format)
        clone.userMessage = clone.userMessage.replace(
            /\b\+?[0-9]{1,4}[-.\s]?[0-9]{1,14}\b/g,
            '[PHONE]'
        );
    }

    return clone;
}
