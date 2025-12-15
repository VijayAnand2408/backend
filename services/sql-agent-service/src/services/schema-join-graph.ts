import type { ForeignKeyInfo } from './sql-agent.service.js';

export interface JoinEdge {
    targetTable: string;
    joinCondition: string;
}

/**
 * SchemaJoinGraph builds a simple adjacency list from foreign key metadata.
 * It is intentionally minimal: we only care about "who can join whom and how".
 */
export class SchemaJoinGraph {
    private readonly adjacency: Map<string, JoinEdge[]> = new Map();

    constructor(foreignKeys: ForeignKeyInfo[] | undefined) {
        if (!foreignKeys || foreignKeys.length === 0) {
            return;
        }

        for (const fk of foreignKeys) {
            const from = fk.fromTable.toLowerCase();
            const to = fk.toTable.toLowerCase();

            const forwardCondition = `${from}.${fk.fromColumn} = ${to}.${fk.toColumn}`;
            this.addEdge(from, {
                targetTable: to,
                joinCondition: forwardCondition,
            });

            // Optional reverse edge for convenience in prompts
            const reverseCondition = `${to}.${fk.toColumn} = ${from}.${fk.fromColumn}`;
            this.addEdge(to, {
                targetTable: from,
                joinCondition: reverseCondition,
            });
        }
    }

    private addEdge(table: string, edge: JoinEdge): void {
        const existing = this.adjacency.get(table) ?? [];
        existing.push(edge);
        this.adjacency.set(table, existing);
    }

    /**
     * Get valid direct neighbors for a set of tables (1-hop neighbors).
     */
    getNeighbors(tables: string[]): Map<string, JoinEdge[]> {
        const result = new Map<string, JoinEdge[]>();

        for (const t of tables) {
            const key = t.toLowerCase();
            const edges = this.adjacency.get(key);
            if (edges && edges.length > 0) {
                result.set(key, edges);
            }
        }

        return result;
    }

    /**
     * Factory helper: creates a graph from any object that has foreignKeys?: ForeignKeyInfo[]
     */
    static fromSchema(schema: { foreignKeys?: ForeignKeyInfo[] | undefined }): SchemaJoinGraph {
        return new SchemaJoinGraph(schema.foreignKeys);
    }
}
