import axios from 'axios';
import { SynthesizerService, type SynthesizeRequest } from '../services/synthesizer.service.js';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('SynthesizerService - dataStatus behaviors', () => {
    const service = new SynthesizerService();

    afterEach(() => {
        jest.clearAllMocks();
    });

    const baseReq: Omit<SynthesizeRequest, 'dataStatus'> = {
        question: 'Show total revenue',
        sql: 'SELECT SUM(total_amount) AS total_revenue FROM orders;',
        result: null,
    };

    test('db_error → returns error message, NO LLM call', async () => {
        const req: SynthesizeRequest = {
            ...baseReq,
            dataStatus: 'db_error',
            status: 'db_error',
            errorMessage: 'relation "orders" does not exist',
        };

        const { answer } = await service.synthesize(req);

        expect(answer).toContain('relation "orders" does not exist');
        expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    test('sql_validation_error → returns validation explanation, NO LLM call', async () => {
        const req: SynthesizeRequest = {
            ...baseReq,
            dataStatus: 'sql_validation_error',
            status: 'validation_error',
            errorMessage: 'Unknown table "ordres"',
        };

        const { answer } = await service.synthesize(req);

        expect(answer).toContain('Unknown table "ordres"');
        expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    test('no_rows + metricName → metric is 0', async () => {
        const req: SynthesizeRequest = {
            ...baseReq,
            dataStatus: 'no_rows',
            metricName: 'Total Revenue',
        };

        const { answer } = await service.synthesize(req);

        expect(answer).toContain('Total Revenue');
        expect(answer).toContain('0');
        expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    test('single_aggregate → formatted metric sentence via LLM (or fallback)', async () => {
        mockedAxios.post.mockResolvedValueOnce({
            data: { data: { response: 'The Total Revenue is 1,234.56.' } },
        } as any);

        const req: SynthesizeRequest = {
            ...baseReq,
            dataStatus: 'single_aggregate',
            metricName: 'Total Revenue',
            metricValue: 1234.56,
        };

        const { answer } = await service.synthesize(req);

        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(answer).toContain('Total Revenue');
        // Don't assert exact formatting, just that value appears
        expect(answer).toMatch(/1,?234\.56/);
    });

    test('multi_row + hallucinating LLM → validateAnswerConsistency falls back', async () => {
        const rows = [
            { id: 1, customer_name: 'Alice' },
            { id: 2, customer_name: 'Bob' },
            { id: 3, customer_name: 'Charlie' },
        ];

        // LLM hallucinates "no data"
        mockedAxios.post.mockResolvedValueOnce({
            data: { data: { response: 'There are no results for this query.' } },
        } as any);

        const req: SynthesizeRequest = {
            ...baseReq,
            dataStatus: 'multi_row',
            result: {
                rowCount: 3,
                rows,
                fields: [{ name: 'id' }],
            },
        };

        const { answer } = await service.synthesize(req);

        // validateAnswerConsistency should discard the hallucinated "no results"
        // and fall back to generic "Found X result(s)" message
        expect(answer).toContain('Found 3 result(s)');
        expect(answer.toLowerCase()).not.toContain('no results');
    });
});
