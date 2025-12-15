# DB Insight Studio - Backend

A microservices-based backend for DB Insight Studio, a Text-to-SQL chatbot and database schema visualization platform. Built with Express.js and TypeScript in an npm workspaces monorepo.

![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=node.js)
![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql)

---

## 🏗️ Architecture

This backend follows a **microservices architecture** with 14 specialized services communicating via HTTP.

```mermaid
graph TB
    subgraph Client
        FE[Frontend :3100]
    end
    
    subgraph API Layer
        GW[API Gateway :3001]
    end
    
    subgraph Core Services
        AUTH[Auth :3002]
        PROJ[Project :3011]
        CONV[Conversation :3003]
    end
    
    subgraph AI Pipeline
        ORCH[Orchestrator :3004]
        GUARD[Guardrail :3005]
        RAG[RAG :3007]
        SQL[SQL Agent :3006]
        SYN[Synthesizer :3008]
        LLM[LLM Gateway :3009]
    end
    
    subgraph Data Services
        CAT[Catalog :3012]
        ING[Ingestion :3013]
        EXEC[DB Executor :3014]
        LEARN[Learning :3010]
    end
    
    FE --> GW
    GW --> AUTH
    GW --> PROJ
    GW --> CONV
    GW --> ORCH
    ORCH --> GUARD
    ORCH --> RAG
    ORCH --> SQL
    ORCH --> SYN
    ORCH --> LLM
```

---

## 🚀 Tech Stack

| Category | Technology |
|----------|------------|
| **Runtime** | Node.js 20+ |
| **Framework** | Express.js 4.21 |
| **Language** | TypeScript 5.7 |
| **Database** | PostgreSQL 16 + Sequelize ORM |
| **AI/LLM** | Ollama (local LLM) |
| **Embeddings** | Ollama Embeddings API |
| **Package Manager** | npm workspaces (monorepo) |

---

## 📁 Folder Structure

```
backend/
├── services/                       # Microservices
│   ├── api-gateway/               # BFF & routing (port 3001)
│   ├── auth-service/              # Authentication (port 3002)
│   ├── conversation-service/      # Chat history (port 3003)
│   ├── orchestrator-service/      # AI pipeline coordinator (port 3004)
│   ├── guardrail-service/         # Message classification (port 3005)
│   ├── sql-agent-service/         # Text-to-SQL (port 3006)
│   ├── rag-service/               # Retrieval-Augmented Generation (port 3007)
│   ├── synthesizer-service/       # Response synthesis (port 3008)
│   ├── llm-gateway-service/       # Ollama integration (port 3009)
│   ├── learning-service/          # Few-shot learning (port 3010)
│   ├── project-service/           # Project CRUD (port 3011)
│   ├── catalog-service/           # Schema metadata (port 3012)
│   ├── ingestion-service/         # File upload & parsing (port 3013)
│   └── db-executor-service/       # SQL execution (port 3014)
│
├── shared/                         # Shared package
│   └── src/
│       ├── constants/             # Shared constants
│       ├── types/                 # Shared TypeScript types
│       └── utils/
│           ├── logger.ts          # Winston logger
│           ├── errorHandler.ts    # Express error middleware
│           ├── gracefulShutdown.ts # Graceful shutdown utility
│           └── dateUtils.ts       # Date formatting
│
├── scripts/                        # Utility scripts
│   └── start-all.js               # Start all services
│
├── sql_dumps/                      # Sample SQL dumps
├── package.json                    # Root package.json (workspaces)
├── eslint.config.mjs              # ESLint configuration
└── tsconfig.json                   # Base TypeScript config
```

### Service Structure (each service follows this pattern)

```
service-name/
├── src/
│   ├── controllers/        # Request handlers
│   ├── services/          # Business logic
│   ├── routes/            # Express routes
│   ├── middleware/        # Service-specific middleware
│   └── index.ts           # Entry point
├── .env.development       # Development environment
├── .env.uat               # UAT environment
├── .env.production        # Production environment
├── package.json
└── tsconfig.json
```

---

## 🌐 Services Overview

| Port | Service | Description |
|------|---------|-------------|
| 3001 | **api-gateway** | Backend-for-Frontend, proxies all requests, rate limiting |
| 3002 | **auth-service** | JWT-based authentication & user management |
| 3003 | **conversation-service** | Chat history persistence |
| 3004 | **orchestrator-service** | AI chat pipeline coordination |
| 3005 | **guardrail-service** | Message intent classification |
| 3006 | **sql-agent-service** | Natural language to SQL conversion |
| 3007 | **rag-service** | Vector similarity search & context retrieval |
| 3008 | **synthesizer-service** | Final response generation |
| 3009 | **llm-gateway-service** | Ollama LLM integration |
| 3010 | **learning-service** | Few-shot examples management |
| 3011 | **project-service** | Project CRUD operations |
| 3012 | **catalog-service** | Database schema metadata |
| 3013 | **ingestion-service** | SQL dump upload & parsing |
| 3014 | **db-executor-service** | Execute SQL against scratch schema |

---

## ⚙️ Prerequisites

- **Node.js** >= 20.0.0
- **npm** >= 10.0.0
- **PostgreSQL** 16+ running locally or remotely
- **Ollama** running locally (for LLM features)

---

## 🛠️ Setup & Installation

### 1. Clone the repository
```bash
git clone <repository-url>
cd backend
```

### 2. Install all dependencies
```bash
npm install
```
This single command installs dependencies for all services using npm workspaces.

### 3. Configure environment variables

Each service has `.env.development`, `.env.uat`, and `.env.production` files.

**Common variables:**
```env
PORT=3011
NODE_ENV=development
DATABASE_URL=postgresql://username:password@localhost:5432/db_insight_studio
JWT_SECRET=your-secret-key
```

### 4. Set up the database
```bash
# Create PostgreSQL database
createdb db_insight_studio

# Tables are auto-created by Sequelize on first run
```

### 5. Build shared libraries
```bash
npm run build:libs
```

---

## 🚀 Running the Application

### Start All Services (Recommended)
```bash
npm run start:all
```

### Start Individual Services
```bash
npm run dev:gateway      # api-gateway (3001)
npm run dev:auth         # auth-service (3002)
npm run dev:conversation # conversation-service (3003)
npm run dev:orchestrator # orchestrator-service (3004)
npm run dev:guardrail    # guardrail-service (3005)
npm run dev:sql-agent    # sql-agent-service (3006)
npm run dev:rag          # rag-service (3007)
npm run dev:synthesizer  # synthesizer-service (3008)
npm run dev:llm-gateway  # llm-gateway-service (3009)
npm run dev:learning     # learning-service (3010)
npm run dev:project      # project-service (3011)
npm run dev:catalog      # catalog-service (3012)
npm run dev:ingestion    # ingestion-service (3013)
npm run dev:executor     # db-executor-service (3014)
```

---

## 📜 Available Scripts

| Script | Description |
|--------|-------------|
| `npm install` | Install all workspace dependencies |
| `npm run build:libs` | Build db-library and shared packages |
| `npm run build` | Build all packages and services |
| `npm run start:all` | Start all services concurrently |
| `npm run dev:<service>` | Start specific service in dev mode |
| `npm run lint` | Run ESLint on all packages |
| `npm run lint:fix` | Auto-fix ESLint errors |
| `npm run clean` | Remove node_modules from all packages |

---

## 🔧 Shared Package (@db-insight/shared)

Provides common utilities used by all services:

| Utility | Description |
|---------|-------------|
| `logger` | Winston logger with custom formatting |
| `errorHandler` | Express error handling middleware |
| `gracefulShutdown` | Graceful shutdown with cleanup |
| `dateUtils` | Date formatting utilities |

**Usage:**
```typescript
import { logger, errorHandler } from '@db-insight/shared';

logger.info('Starting service...');
app.use(errorHandler);
```

---

## 💾 Database Models (@db-insight/db-library)

The data models are in a separate repository at `../db-library`. Contains 11 Sequelize models:

| Model | Description |
|-------|-------------|
| `User` | User accounts |
| `Project` | Database projects |
| `DataSource` | Database connections |
| `SchemaTable` | Table metadata |
| `SchemaColumn` | Column metadata |
| `Embedding` | Vector embeddings |
| `Conversation` | Chat sessions |
| `Message` | Chat messages |
| `RulePolicy` | Access policies |
| `LearningExample` | Few-shot examples |
| `SchemaVersion` | Schema versions |

---

## 🧪 Code Quality

```bash
# Run ESLint
npm run lint

# Fix ESLint errors
npm run lint:fix

# Type check all packages
npm run build
```

---

## 🐳 Docker (Coming Soon)

Docker Compose configuration for running all services in containers.

---

## 🔌 API Endpoints

### api-gateway (3001)
Main entry point for all API requests.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Health check |
| `POST` | `/api/auth/*` | Auth routes (proxy) |
| `GET/POST` | `/api/projects/*` | Project routes (proxy) |
| `POST` | `/api/chat/*` | Chat routes (proxy) |

---

## 🤝 Related Repositories

| Repository | Description | Port |
|------------|-------------|------|
| [frontend](../frontend) | React.js frontend | 3100 |
| [db-library](../db-library) | Data model service | 3010 |

---

## 📄 License

Private - All rights reserved.
