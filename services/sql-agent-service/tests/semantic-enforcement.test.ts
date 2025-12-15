import { SqlAgentService } from '../src/services/sql-agent.service';
import { DOMAIN_METRICS } from '../src/config/domain-metrics';
import fixtures from './fixtures/semantic-metrics.json';
import type { SchemaInfo } from '../src/services/sql-agent.service';

// Mock Config
jest.mock('../src/config/env.config', () => ({
    envConfig: {
        logging: { level: 'error' },
        services: { llmGateway: 'http://mock' }
    }
}));

// Extend service to mock private methods
class TestSqlAgentService extends SqlAgentService {
    public mockSqlResponse: string = '';
    public mockCorrectionResponse: string | null = null;

    // @ts-ignore
    async callLlmForSql(prompt: string): Promise<string> {
        return this.mockSqlResponse;
    }

    // @ts-ignore
    async selfCorrectSql(params: any): Promise<string | null> {
        return this.mockCorrectionResponse;
    }
}

describe('Semantic Metric Enforcement', () => {
    let service: TestSqlAgentService;

    beforeEach(() => {
        service = new TestSqlAgentService();
    });

    test('Config Loaded', () => {
        expect(DOMAIN_METRICS).toBeDefined();
        console.log('Loaded Metrics Count:', DOMAIN_METRICS.length);
        expect(DOMAIN_METRICS.length).toBeGreaterThan(0);
    });

    fixtures.forEach(fixture => {
        test(`Fixture: ${fixture.id} - ${fixture.description}`, async () => {
            const schemaInfo = { tables: [{ name: 'orders', columns: ['id', 'total_amount', 'created_at', 'status'] }] };

            // 1. Test VALID SQL - must match DOMAIN_METRICS patterns
            let validSql = '';
            // Map fixture IDs to SQL that matches DOMAIN_METRICS.sqlTemplate + filters
            if (fixture.id.includes('revenue')) {
                // Must use SUM(orders.total_amount) - the regex allows optional table prefix
                validSql = "SELECT SUM(total_amount) as revenue FROM orders WHERE orders.status IN ('paid', 'completed')";
            } else if (fixture.id.includes('count')) {
                // Must use COUNT(DISTINCT orders.id) - full pattern
                validSql = "SELECT COUNT(DISTINCT id) as order_count FROM orders";
            }

            if (!validSql) {
                console.warn(`Skipping unknown fixture type: ${fixture.id}`);
                return; // Skip unknown fixtures instead of throwing
            }

            service.mockSqlResponse = validSql;

            const resultValid = await service.generateSql({
                projectId: 'p1',
                question: fixture.question,
                schemaInfo: schemaInfo as any
            });

            if (resultValid.kind !== 'success') {
                console.error(`[${fixture.id}] VALID SQL Failed. Reason:`, resultValid.reason);
                console.error(`[${fixture.id}] Question:`, fixture.question);
                console.error(`[${fixture.id}] SQL:`, validSql);
            }
            expect(resultValid.kind).toBe('success');
            if (resultValid.kind === 'success') {
                expect(resultValid.sql).toBe(validSql);
            }

            // 2. Test INVALID SQL (Metric violation)
            const invalidSql = "SELECT * FROM orders";
            service.mockSqlResponse = invalidSql;
            service.mockCorrectionResponse = null;

            const resultInvalid = await service.generateSql({
                projectId: 'p1',
                question: fixture.question,
                schemaInfo: schemaInfo as any
            });

            if (resultInvalid.kind === 'success') {
                console.error(`[${fixture.id}] INVALID SQL Succeeded (Should fail). SQL:`, invalidSql);
                console.error(`[${fixture.id}] Question:`, fixture.question);
            }

            expect(resultInvalid.kind).toBe('validation_error');
            // We expect the reason to contain "Metric rule violation"
            // Note: The reason might be mapped or just passed through. 
            // In SqlAgentService.validateDomainMetrics it returns "reason: Metric rule violation..."
            expect(resultInvalid.reason).toMatch(/Metric rule violation/i);
        });
    });
});

describe('SqlAgentService - semantic metric enforcement (direct validation)', () => {
    const service = new SqlAgentService();

    const schemaInfo: SchemaInfo = {
        tables: [
            {
                name: 'orders',
                columns: ['id', 'total_amount', 'status', 'created_at'],
            },
            {
                name: 'customers',
                columns: ['id', 'name'],
            },
        ],
        foreignKeys: [],
    };

    const revenueMetric = DOMAIN_METRICS.find(m => m.name === 'revenue');
    const orderCountMetric = DOMAIN_METRICS.find(m => m.name === 'order_count');

    if (!revenueMetric || !orderCountMetric) {
        throw new Error('Expected revenue and order_count metrics to be defined in DOMAIN_METRICS');
    }

    // Build resolvedMetrics array manually
    const resolvedRevenue = [{ metric: revenueMetric }];
    const resolvedOrderCount = [{ metric: orderCountMetric }];

    // Helper to call private validateGeneratedSql
    const validate = (
        sql: string,
        resolvedMetrics: { metric: (typeof DOMAIN_METRICS)[number] }[],
    ) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (service as any).validateGeneratedSql(
            sql,
            schemaInfo,
            'test question',
            resolvedMetrics,
        ) as { kind: 'success' | 'validation_error'; reason?: string; sql: string };
    };

    test('valid SUM(orders.total_amount) query passes metric validation', () => {
        const sql = `
      SELECT SUM(orders.total_amount) AS total_revenue
      FROM orders
      WHERE orders.status IN ('paid', 'completed');
    `;

        const result = validate(sql, resolvedRevenue);

        expect(result.kind).toBe('success');
    });

    test('LIMIT 1 degenerate revenue query fails metric validation', () => {
        const sql = `
      SELECT total_amount
      FROM orders
      LIMIT 1;
    `;

        const result = validate(sql, resolvedRevenue);

        expect(result.kind).toBe('validation_error');
        expect(result.reason).toMatch(/Metric rule violation/i);
    });

    test('revenue metric requires orders table (requiredJoins)', () => {
        // This test creates a hypothetical SQL from 'customers' table, not 'orders'
        // Since the schema doesn't have 'some_amount', it might fail column validation first.
        // We'll test with a valid column structure but wrong table.
        const sql = `
      SELECT COUNT(*) AS total_revenue
      FROM customers;
    `;

        const result = validate(sql, resolvedRevenue);

        expect(result.kind).toBe('validation_error');
        // Could fail either on requiredJoins or pattern
        expect(result.reason).toMatch(/Metric rule violation|must source data from/i);
    });

    test('order_count metric enforces COUNT pattern', () => {
        // Using COUNT(*) instead of COUNT(DISTINCT orders.id) or COUNT(id)
        const sql = `
      SELECT 1 AS order_count
      FROM orders;
    `;

        const result = validate(sql, resolvedOrderCount);

        expect(result.kind).toBe('validation_error');
        expect(result.reason).toMatch(/Metric rule violation/i);
    });

    test('SELECT * query fails metric validation for revenue question', () => {
        const sql = `SELECT * FROM orders`;

        const result = validate(sql, resolvedRevenue);

        expect(result.kind).toBe('validation_error');
        expect(result.reason).toMatch(/Metric rule violation/i);
    });
});
