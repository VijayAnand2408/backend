/**
 * Alias Generation Service
 * Generates table aliases for schema-grounded intent classification
 * OPTIMIZED: Batch LLM calls + increased timeout + better JSON parsing
 */

import axios from 'axios';
import { envConfig } from '../config/env.config.js';
import { createLogger } from '@db-insight/shared';

const logger = createLogger({ serviceName: 'alias-service', level: envConfig.logging.level });

// Increased timeout for slower LLMs
const LLM_TIMEOUT_MS = 520000; // 60s

// Batch size for LLM calls (process multiple tables at once)
const BATCH_SIZE = 8;

export interface TableInfo {
    name: string;
    columns: { name: string; type: string }[];
}

export interface TableAliasResult {
    tableName: string;
    description: string;
    aliases: string[];
}

export class AliasService {
    /**
     * Generate aliases for tables: deterministic + batched LLM refinement
     */
    async generateAliases(tables: TableInfo[]): Promise<TableAliasResult[]> {
        const results: TableAliasResult[] = [];

        // 1. Generate deterministic aliases for ALL tables first (instant)
        const deterministicMap = new Map<string, string[]>();
        for (const table of tables) {
            deterministicMap.set(table.name, this.generateDeterministicAliases(table.name));
        }

        // 2. Batch LLM refinement (optional enhancement)
        const llmResults = new Map<string, { aliases: string[]; description: string }>();

        try {
            // Process tables in batches
            for (let i = 0; i < tables.length; i += BATCH_SIZE) {
                const batch = tables.slice(i, i + BATCH_SIZE);
                const batchResults = await this.getBatchLLMRefinement(batch);

                for (const [tableName, result] of Object.entries(batchResults)) {
                    llmResults.set(tableName, result);
                }
            }
            logger.info(`LLM alias refinement completed for ${llmResults.size} tables`);
        } catch (error) {
            logger.warn('LLM batch alias generation failed, using deterministic only', {
                error: error instanceof Error ? error.message : error,
            });
        }

        // 3. Merge results
        for (const table of tables) {
            const deterministicAliases = deterministicMap.get(table.name) || [];
            const llmResult = llmResults.get(table.name);

            const allAliases = [...new Set([
                ...deterministicAliases,
                ...(llmResult?.aliases || []),
            ])];

            results.push({
                tableName: table.name,
                description: llmResult?.description || `Table storing ${table.name.replace(/_/g, ' ')} data`,
                aliases: allAliases,
            });
        }

        return results;
    }

    /**
     * Generate deterministic aliases from table name
     */
    generateDeterministicAliases(tableName: string): string[] {
        const aliases: string[] = [];
        const lower = tableName.toLowerCase();

        // Remove common prefixes/suffixes
        const cleaned = lower
            .replace(/^(tbl_|t_|tb_|dim_|fact_)/, '')
            .replace(/(_table|_tbl|_data|_info)$/, '');
        aliases.push(cleaned);

        // Singular/plural variants
        if (cleaned.endsWith('ies')) {
            aliases.push(cleaned.slice(0, -3) + 'y'); // categories -> category
        } else if (cleaned.endsWith('es') && cleaned.length > 3) {
            if (cleaned.endsWith('sses') || cleaned.endsWith('xes') || cleaned.endsWith('ches') || cleaned.endsWith('shes')) {
                aliases.push(cleaned.slice(0, -2)); // classes -> class
            }
        } else if (cleaned.endsWith('s') && !cleaned.endsWith('ss')) {
            aliases.push(cleaned.slice(0, -1)); // customers -> customer
        } else {
            aliases.push(cleaned + 's'); // order -> orders
        }

        // Word splits (snake_case -> separate words)
        if (cleaned.includes('_')) {
            const words = cleaned.split('_');
            aliases.push(words.join(' ')); // customer_orders -> customer orders
            words.forEach(w => {
                if (w.length >= 3) {
                    aliases.push(w);
                }
            });
        }

        // CamelCase splits
        const camelSplit = cleaned.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
        if (camelSplit !== cleaned) {
            aliases.push(camelSplit);
            camelSplit.split(' ').forEach(w => {
                if (w.length >= 3) aliases.push(w);
            });
        }

        return [...new Set(aliases)].filter(a => a.length >= 2);
    }

    /**
     * Batch LLM refinement - process multiple tables in one call
     */
    private async getBatchLLMRefinement(
        tables: TableInfo[]
    ): Promise<Record<string, { aliases: string[]; description: string }>> {
        const tableList = tables.map(t => {
            const cols = t.columns.slice(0, 5).map(c => c.name).join(', ');
            return `- ${t.name}: ${cols}`;
        }).join('\n');

        const prompt = `For each database table below, suggest business-friendly aliases and a 1-line description.

Tables:
${tableList}

Return ONLY valid JSON (no markdown, no backticks, no explanation):
{
  "${tables[0]?.name || 'example'}": {"aliases": ["alias1", "alias2"], "description": "Description here"},
  ...
}`;

        const response = await axios.post(
            `${envConfig.services.llmGateway}/generate`,
            { prompt },
            { timeout: LLM_TIMEOUT_MS }
        );

        const text = response.data.data?.response || '';
        const parsed = this.parseJsonResponse(text);

        // Validate and normalize each table's result
        const results: Record<string, { aliases: string[]; description: string }> = {};

        for (const table of tables) {
            const tableResult = parsed[table.name];
            if (tableResult && typeof tableResult === 'object') {
                results[table.name] = {
                    aliases: Array.isArray(tableResult.aliases)
                        ? tableResult.aliases.map((a: unknown) => String(a).toLowerCase()).filter((a: string) => a.length >= 2)
                        : [],
                    description: typeof tableResult.description === 'string'
                        ? tableResult.description.slice(0, 500)
                        : `Table storing ${table.name} data`,
                };
            }
        }

        return results;
    }

    /**
     * Parse JSON from LLM response with cleanup
     */
    private parseJsonResponse(text: string): Record<string, unknown> {
        // Remove markdown code blocks
        let cleaned = text.replace(/```json?\s*/gi, '').replace(/```/g, '');

        // Find JSON object
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error('No JSON object in response');
        }

        let jsonStr = jsonMatch[0];

        // Clean up common LLM JSON mistakes
        jsonStr = jsonStr
            // Remove trailing commas before } or ]
            .replace(/,\s*([}\]])/g, '$1')
            // Fix unquoted keys (simple cases)
            .replace(/([{,]\s*)(\w+)(\s*:)/g, '$1"$2"$3')
            // Remove comments
            .replace(/\/\/[^\n]*/g, '')
            .replace(/\/\*[\s\S]*?\*\//g, '');

        try {
            return JSON.parse(jsonStr);
        } catch (e) {
            // Try one more time with even more aggressive cleanup
            jsonStr = jsonStr.replace(/[\x00-\x1F\x7F]/g, ''); // Remove control chars
            return JSON.parse(jsonStr);
        }
    }
}
