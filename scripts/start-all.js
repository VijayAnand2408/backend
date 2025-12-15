/**
 * Script to start all backend services in development mode
 * Usage: node scripts/start-all.js
 */

import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = join(__dirname, '..');

const services = [
  { name: 'api-gateway', port: 3001 },
  { name: 'auth-service', port: 3002 },
  { name: 'conversation-service', port: 3003 },
  { name: 'orchestrator-service', port: 3004 },
  { name: 'guardrail-service', port: 3005 },
  { name: 'sql-agent-service', port: 3006 },
  { name: 'rag-service', port: 3007 },
  { name: 'synthesizer-service', port: 3008 },
  { name: 'llm-gateway-service', port: 3009 },
  { name: 'learning-service', port: 3010 },
  { name: 'project-service', port: 3011 },
  { name: 'catalog-service', port: 3012 },
  { name: 'ingestion-service', port: 3013 },
  { name: 'db-executor-service', port: 3014 },
];

const colors = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

const colorList = [colors.green, colors.yellow, colors.blue, colors.magenta, colors.cyan];

console.log(`${colors.green}Starting all ${services.length} services...${colors.reset}\n`);

const processes = [];

services.forEach((service, index) => {
  const color = colorList[index % colorList.length];
  const serviceDir = join(rootDir, 'services', service.name);
  
  const proc = spawn('npm', ['run', 'dev'], {
    cwd: serviceDir,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stdout.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    lines.forEach(line => {
      console.log(`${color}[${service.name}:${service.port}]${colors.reset} ${line}`);
    });
  });

  proc.stderr.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    lines.forEach(line => {
      console.log(`${colors.red}[${service.name}:${service.port}]${colors.reset} ${line}`);
    });
  });

  proc.on('close', (code) => {
    console.log(`${colors.red}[${service.name}] exited with code ${code}${colors.reset}`);
  });

  processes.push(proc);
});

// Handle SIGINT (Ctrl+C) to gracefully shutdown all services
process.on('SIGINT', () => {
  console.log(`\n${colors.yellow}Shutting down all services...${colors.reset}`);
  processes.forEach(proc => proc.kill('SIGTERM'));
  process.exit(0);
});

console.log(`\n${colors.green}All services started. Press Ctrl+C to stop.${colors.reset}\n`);
