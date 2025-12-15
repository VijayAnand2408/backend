# DB Insight Studio - System Architecture

This document describes the complete system architecture for DB Insight Studio, a Text-to-SQL chatbot platform.

---

## Architecture Diagram

```mermaid
flowchart TB

%% =======================
%% CLIENT
%% =======================
subgraph CLIENT_LAYER
  UI[Web Chat UI]
end

%% =======================
%% EDGE LAYER
%% =======================
subgraph EDGE_LAYER
  API[API Gateway BFF]
  Auth[Auth and User Service]
  Conv[Conversation Service]
end

UI --> API
API --> Auth
API --> Conv

%% =======================
%% ORCHESTRATION LAYER
%% =======================
subgraph ORCHESTRATION_LAYER
  Orchestrator[Chat Orchestrator Saga]
  Guard[Guardrail Rule Engine]
  SQLAgent[SQL Agent Text to SQL]
  RAG[RAG Retriever Service]
  Synth[Answer Synthesizer]
  LLMGW[LLM Gateway]
  Learning[Learning Service Few Shot Store]
  Obs[Observability and Tracing]
  Cache[Cache Layer Redis]
end

API --> Orchestrator
Orchestrator --> Guard
Orchestrator --> SQLAgent
Orchestrator --> RAG
Orchestrator --> Synth
Orchestrator --> Conv
Orchestrator --> Obs

SQLAgent --> LLMGW
RAG --> LLMGW
Synth --> LLMGW
Guard --> LLMGW

LLMGW --> Cache
SQLAgent --> Cache
RAG --> Cache

%% Learning and Observability
Conv --> Learning
SQLAgent --> Learning
DBExec -. successful queries .-> Learning
Orchestrator --> Obs
LLMGW --> Obs
DBExec --> Obs

%% =======================
%% DATA MANAGEMENT LAYER
%% =======================
subgraph DATA_MANAGEMENT
  ProjectSvc[Project Registry]
  Catalog[Schema Catalog Service]
  Ingest[Ingestion Service]
  JobQueue[Job Queue]
  EmbWorker[Embedding Worker]
  DBExec[DB Executor Read Only]
end

API --> ProjectSvc
ProjectSvc --> Catalog
ProjectSvc --> Ingest

Ingest --> JobQueue
JobQueue --> EmbWorker

EmbWorker --> Catalog
EmbWorker --> EMBEDDINGS

SQLAgent --> Catalog
RAG --> Catalog

SQLAgent --> DBExec
RAG --> DBExec

%% =======================
%% STORAGE LAYER
%% =======================
subgraph STORAGE_LAYER

  %% --- APP DB (metadata and embeddings) ---
  subgraph APP_DB
    USERS[(USERS)]
    PROJECTS[(PROJECTS)]
    DATASOURCES[(DATA_SOURCES)]
    SCHEMATABLES[(SCHEMA_TABLES)]
    SCHEMACOLUMNS[(SCHEMA_COLUMNS)]
    EMBEDDINGS[(EMBEDDINGS)]
    CONVERSATIONS[(CONVERSATIONS)]
    MESSAGES[(MESSAGES)]
    RULEPOLICIES[(RULE_POLICIES)]
  end

  %% --- PER PROJECT DATABASES OR SCHEMAS ---
  subgraph USER_PROJECT_DBS
    PROJECTDB1[(ProjectDB1)]
    PROJECTDB2[(ProjectDB2)]
    PROJECTDBN[(ProjectDBN)]
  end

end

%% Links from services to APP DB tables
ProjectSvc --> USERS
ProjectSvc --> PROJECTS
Ingest --> DATASOURCES
Catalog --> SCHEMATABLES
Catalog --> SCHEMACOLUMNS
Conv --> CONVERSATIONS
Conv --> MESSAGES
Guard --> RULEPOLICIES

%% DBExec only talks to user project DBs
DBExec --> PROJECTDB1
DBExec --> PROJECTDB2
DBExec --> PROJECTDBN

%% =======================
%% ERD RELATIONSHIPS INSIDE APP DB
%% =======================
USERS --> PROJECTS
PROJECTS --> DATASOURCES
PROJECTS --> SCHEMATABLES
SCHEMATABLES --> SCHEMACOLUMNS
PROJECTS --> EMBEDDINGS
USERS --> CONVERSATIONS
PROJECTS --> CONVERSATIONS
CONVERSATIONS --> MESSAGES
USERS --> RULEPOLICIES
```

---

## Layer Descriptions

### Client Layer
| Component | Description |
|-----------|-------------|
| **Web Chat UI** | React.js frontend (port 3100) |

### Edge Layer
| Component | Port | Description |
|-----------|------|-------------|
| **API Gateway BFF** | 3001 | Backend-for-Frontend, routing, rate limiting |
| **Auth Service** | 3002 | JWT authentication, user management |
| **Conversation Service** | 3003 | Chat history persistence |

### Orchestration Layer
| Component | Port | Description |
|-----------|------|-------------|
| **Chat Orchestrator** | 3004 | Saga pattern workflow coordinator |
| **Guardrail Engine** | 3005 | Message classification, policy enforcement |
| **SQL Agent** | 3006 | Natural language to SQL conversion |
| **RAG Retriever** | 3007 | Vector similarity search, context retrieval |
| **Answer Synthesizer** | 3008 | Final response generation |
| **LLM Gateway** | 3009 | Ollama LLM integration |
| **Learning Service** | 3010 | Few-shot examples management |

### Data Management Layer
| Component | Port | Description |
|-----------|------|-------------|
| **Project Registry** | 3011 | Project CRUD operations |
| **Schema Catalog** | 3012 | Database schema metadata |
| **Ingestion Service** | 3013 | SQL dump upload & parsing |
| **DB Executor** | 3014 | Read-only SQL execution |

### Storage Layer

#### Application Database (PostgreSQL)
- `users` - User accounts
- `projects` - Database projects
- `data_sources` - Database connections
- `schema_tables` - Table metadata
- `schema_columns` - Column metadata
- `embeddings` - Vector embeddings
- `conversations` - Chat sessions
- `messages` - Chat messages
- `rule_policies` - Access policies

#### User Project Databases
- Each project can connect to external databases for query execution
- DB Executor uses read-only connections

---

## Data Flow

1. **User sends message** → API Gateway → Orchestrator
2. **Orchestrator** classifies intent via Guardrail
3. **For SQL queries**: SQL Agent generates SQL using LLM + RAG context
4. **DB Executor** runs query on user's project DB
5. **Synthesizer** formats response using LLM
6. **Response** flows back through Orchestrator → API Gateway → UI
