import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_URL = 'http://localhost:3001/api';
const PROJECT_ID = 'e05c3a15-6a50-4be4-9ee3-625032d9a120'; // Correct test project ID

interface TestCase {
    id: string;
    category: string;
    input: string;
    expectedIntent?: string;
    expectedDataStatus?: string;
}

interface TestResult {
    id: string;
    pass: boolean;
    reason?: string;
    actualIntent?: string;
    actualDataStatus?: string;
    traceId?: string;
}

async function runRegression() {
    console.log('Starting Regression Test Suite...');
    const testCasesPath = path.join(__dirname, '../test-cases/regression.json');

    if (!fs.existsSync(testCasesPath)) {
        console.error(`Test cases not found at ${testCasesPath}`);
        process.exit(1);
    }

    const testCases: TestCase[] = JSON.parse(fs.readFileSync(testCasesPath, 'utf8'));
    console.log(`Loaded ${testCases.length} test cases.`);

    const results: TestResult[] = [];
    let passed = 0;
    let failed = 0;

    for (const test of testCases) {
        console.log(`Running ${test.id}: "${test.input}"...`);
        try {
            const response = await axios.post(`${BASE_URL}/chat`, {
                projectId: PROJECT_ID,
                message: test.input
            });

            const data = response.data.data;
            const traceId = data.traceId || response.headers['x-trace-id']; // Check body first, then header

            let pass = true;
            let reason = '';

            // Verify Intent
            if (test.expectedIntent && data.intent !== test.expectedIntent) {
                pass = false;
                reason += `Expected intent '${test.expectedIntent}', got '${data.intent}'. `;
            }

            // Verify Data Status
            if (test.expectedDataStatus) {
                // Map dataStatus from response (it might be undefined if not data query)
                const actual = data.dataStatus || (data.sqlQuery ? 'unknown' : 'no_sql');

                if (actual !== test.expectedDataStatus) {
                    pass = false;
                    reason += `Expected dataStatus '${test.expectedDataStatus}', got '${data.dataStatus}' (mapped: ${actual}). `;
                }
            }

            // Verify Trace ID existence
            if (!traceId) {
                pass = false;
                reason += 'Missing traceId in body or header. ';
            }

            results.push({
                id: test.id,
                pass,
                reason,
                actualIntent: data.intent,
                actualDataStatus: data.dataStatus,
                traceId
            });

            if (pass) {
                console.log(`  PASS`);
                passed++;
            } else {
                console.error(`  FAIL: ${reason}`);
                failed++;
            }

        } catch (error: any) {
            console.error(`  ERROR: ${error.message}`);
            results.push({
                id: test.id,
                pass: false,
                reason: `API Error: ${error.message}`,
                traceId: error.response?.headers['x-trace-id'] || error.response?.data?.data?.traceId
            });
            failed++;
        }
    }

    console.log('\n=======================================');
    console.log(`Total: ${testCases.length}, Passed: ${passed}, Failed: ${failed}`);
    console.log('=======================================');

    // Generate Markdown Report
    const reportPath = path.join(__dirname, '../regression-report.md');
    const timestamp = new Date().toISOString();
    let reportContent = `# Regression Test Report\n\n**Run Date:** ${timestamp}\n**Status:** ${failed === 0 ? '✅ PASS' : '❌ FAIL'}\n\n`;

    reportContent += `| ID | Category | Input | Result | Trace ID | Reason |\n`;
    reportContent += `|---|---|---|---|---|---|\n`;

    for (const r of results) {
        const icon = r.pass ? '✅' : '❌';
        reportContent += `| ${r.id} | ${testCases.find(t => t.id === r.id)?.category} | "${testCases.find(t => t.id === r.id)?.input}" | ${icon} | \`${r.traceId || 'N/A'}\` | ${r.reason || 'Matches expectation'} |\n`;
    }

    reportContent += `\n**Summary:** Total: ${testCases.length}, Passed: ${passed}, Failed: ${failed}\n`;

    fs.writeFileSync(reportPath, reportContent);
    console.log(`\nReport generated at: ${reportPath}`);

    if (failed > 0) {
        process.exit(1);
    }
}

runRegression().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});
