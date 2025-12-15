import axios from 'axios';
import { OrchestratorService } from '../services/orchestrator.service.js';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('OrchestratorService - dataStatus classification', () => {
    const service = new OrchestratorService();

    // Helper to call the private executeDataQuery method
    const callExecuteDataQuery = async (queryResultPayload: {
        sqlResponse?: { kind: string; sql?: string | null; reason?: string };
        dbResult?: { rowCount?: number; rows?: any[]; fields?: { name: string; dataTypeID?: number }[] };
        dbError?: string | null;
    }) => {
        const request = {
            projectId: 'project-1',
            message: 'Test question',
        };

        const projectContext = {
            summary: 'Test project',
            schemaContext: 'Table: orders - Columns: id uuid, total_amount numeric, created_at timestamp',
            status: 'ai_ready',
            hasSchema: true,
            schemaInfo: {
                tables: [{ name: 'orders', columns: ['id', 'total_amount', 'created_at'] }],
                foreignKeys: [],
            },
        };

        const guardrailResult = {
            reasoning: 'test',
            mentionsEntities: [],
            likelyTables: ['orders'],
            dataActionDetected: true,
            intent: 'data_query',
            confidence: 0.95,
        };

        // Reset mocks for each call
        mockedAxios.post.mockReset();

        // 1) RAG search -> ignore, just return empty chunks
        mockedAxios.post.mockResolvedValueOnce({
            data: { data: { chunks: [] } },
        } as any);

        // 2) SQL Agent /generate
        const sqlResponse =
            queryResultPayload.sqlResponse ??
            ({ kind: 'success', sql: 'SELECT 1 as value' } as const);

        mockedAxios.post.mockResolvedValueOnce({
            data: { data: sqlResponse },
        } as any);

        if (sqlResponse.kind === 'validation_error') {
            // 3) Synthesizer /synthesize (no DB call in this branch)
            mockedAxios.post.mockResolvedValueOnce({
                data: { data: { answer: 'Validation error synthesized.' } },
            } as any);
        } else {
            // 3) DB Executor /execute
            if (queryResultPayload.dbError) {
                mockedAxios.post.mockRejectedValueOnce(
                    new Error(queryResultPayload.dbError),
                );
            } else {
                mockedAxios.post.mockResolvedValueOnce({
                    data: { data: queryResultPayload.dbResult ?? { rowCount: 0, rows: [], fields: [] } },
                } as any);
            }

            // 4) Synthesizer /synthesize
            mockedAxios.post.mockResolvedValueOnce({
                data: { data: { answer: 'Synthesized answer.' } },
            } as any);
        }

        const startTime = Date.now();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (service as any).executeDataQuery(
            request,
            projectContext,
            guardrailResult,
            startTime,
        );

        return result;
    };

    afterEach(() => {
        jest.clearAllMocks();
    });

    test('validation_error with no SQL → dataStatus=no_sql', async () => {
        const result = await callExecuteDataQuery({
            sqlResponse: { kind: 'validation_error', sql: null, reason: 'No valid SQL' },
        });

        expect(result.dataStatus).toBe('no_sql');
        expect(result.answer).toContain('Validation error');
    });

    test('validation_error with SQL → dataStatus=sql_validation_error', async () => {
        const result = await callExecuteDataQuery({
            sqlResponse: {
                kind: 'validation_error',
                sql: 'SELECT * FROM orders',
                reason: 'Unsafe query',
            },
        });

        expect(result.dataStatus).toBe('sql_validation_error');
        expect(result.sqlQuery).toBe('SELECT * FROM orders');
    });

    test('DB executor throws error → dataStatus=db_error', async () => {
        const result = await callExecuteDataQuery({
            dbError: 'DB connection failed',
        });

        expect(result.dataStatus).toBe('db_error');
        expect(result.dbError).toContain('DB connection failed');
    });

    test('rowCount=0 → dataStatus=no_rows', async () => {
        const result = await callExecuteDataQuery({
            dbResult: { rowCount: 0, rows: [], fields: [] },
        });

        expect(result.dataStatus).toBe('no_rows');
    });

    test('rowCount=1, fields=1, numeric OID → single_aggregate + metricValue populated', async () => {
        const dbResult = {
            rowCount: 1,
            rows: [{ total_amount: 1234.56 }],
            fields: [{ name: 'total_amount', dataTypeID: 23 }], // int4 / numeric OID
        };

        const result = await callExecuteDataQuery({ dbResult });

        expect(result.dataStatus).toBe('single_aggregate');

        // Ensure metricValue was passed to synthesizer
        const synthCall = mockedAxios.post.mock.calls.find(
            ([url]) => typeof url === 'string' && url.includes('/synthesize'),
        );
        expect(synthCall).toBeDefined();
        const synthPayload = synthCall?.[1] as any;
        expect(synthPayload.metricValue).toBe(1234.56);
        expect(synthPayload.metricName).toBe('Total Amount');
    });

    test('rowCount=1, fields=1, non-numeric → single_row', async () => {
        const dbResult = {
            rowCount: 1,
            rows: [{ name: 'Alice' }],
            fields: [{ name: 'name', dataTypeID: 1043 }], // varchar
        };

        const result = await callExecuteDataQuery({ dbResult });

        expect(result.dataStatus).toBe('single_row');
    });

    test('rowCount=1, fields>1 → single_row', async () => {
        const dbResult = {
            rowCount: 1,
            rows: [{ id: 1, name: 'Alice' }],
            fields: [
                { name: 'id', dataTypeID: 23 },
                { name: 'name', dataTypeID: 1043 },
            ],
        };

        const result = await callExecuteDataQuery({ dbResult });

        expect(result.dataStatus).toBe('single_row');
    });

    test('rowCount>1 → multi_row', async () => {
        const dbResult = {
            rowCount: 3,
            rows: [{ id: 1 }, { id: 2 }, { id: 3 }],
            fields: [{ name: 'id', dataTypeID: 23 }],
        };

        const result = await callExecuteDataQuery({ dbResult });

        expect(result.dataStatus).toBe('multi_row');
    });
});
