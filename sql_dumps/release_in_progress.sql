-- Release in Progress - DB Insight Studio Schema Updates
-- This file contains all pending schema changes
-- Updated: Phase 2 RAG Implementation

-- =============================================================================
-- Extension Installation
-- =============================================================================

-- Enable pgvector extension (required for embeddings)
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =============================================================================
-- Projects Table (Updated for Phase 2)
-- =============================================================================

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL DEFAULT 'Default Project',
  status VARCHAR(50) NOT NULL DEFAULT 'idle' 
    CHECK (status IN ('idle', 'uploading', 'parsing', 'processing', 'ready', 'error')),
  db_type TEXT DEFAULT 'postgres',
  db_version TEXT,
  schema JSONB,
  edited_schema JSONB,
  issues JSONB NOT NULL DEFAULT '[]'::jsonb,
  file_path VARCHAR(500),
  message TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Add new columns if table already exists (migration-safe)
DO $$ 
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                 WHERE table_name = 'projects' AND column_name = 'db_type') THEN
    ALTER TABLE projects ADD COLUMN db_type TEXT DEFAULT 'postgres';
  END IF;
  
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                 WHERE table_name = 'projects' AND column_name = 'db_version') THEN
    ALTER TABLE projects ADD COLUMN db_version TEXT;
  END IF;
END $$;

-- =============================================================================
-- Table Chunks (NEW - Phase 2 RAG)
-- Stores semantic chunks derived from DB structure + data samples
-- =============================================================================

CREATE TABLE IF NOT EXISTS table_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  table_name TEXT,  -- Nullable for global summaries (relationship_summary, issue_summary)
  kind TEXT NOT NULL CHECK (kind IN ('table_schema', 'table_samples', 'relationship_summary', 'issue_summary')),
  text TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding vector(768),  -- nomic-embed-text dimension
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Indexes for table_chunks
CREATE INDEX IF NOT EXISTS idx_table_chunks_project_id 
ON table_chunks(project_id);

CREATE INDEX IF NOT EXISTS idx_table_chunks_kind 
ON table_chunks(kind);

CREATE INDEX IF NOT EXISTS idx_table_chunks_table_name 
ON table_chunks(table_name);

-- Vector similarity search index (IVFFlat for faster approximate nearest neighbor)
-- Note: This index requires at least some data to be present before creation
-- Run this after inserting initial data if the index creation fails
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_table_chunks_embedding') THEN
    CREATE INDEX idx_table_chunks_embedding 
    ON table_chunks USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Could not create IVFFlat index. Will be created after data insertion.';
END $$;

-- =============================================================================
-- Embedding Documents Table (Legacy - kept for backward compatibility)
-- =============================================================================

CREATE TABLE IF NOT EXISTS embedding_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  document_type VARCHAR(50) NOT NULL,
  embedding vector(768),  -- Updated to 768 for nomic-embed-text
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Indexes for embedding_documents
CREATE INDEX IF NOT EXISTS idx_embedding_documents_project 
ON embedding_documents(project_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_embedding_documents_vector') THEN
    CREATE INDEX idx_embedding_documents_vector 
    ON embedding_documents USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Could not create IVFFlat index for embedding_documents.';
END $$;

-- =============================================================================
-- Default Project (for single-user mode)
-- =============================================================================

INSERT INTO projects (id, name, status) 
VALUES ('00000000-0000-0000-0000-000000000001', 'Default Project', 'idle')
ON CONFLICT (id) DO NOTHING;

-- =============================================================================
-- Helper function to update timestamps
-- =============================================================================

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

-- Triggers for auto-updating timestamps
DROP TRIGGER IF EXISTS update_projects_updated_at ON projects;
CREATE TRIGGER update_projects_updated_at 
  BEFORE UPDATE ON projects 
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_table_chunks_updated_at ON table_chunks;
CREATE TRIGGER update_table_chunks_updated_at 
  BEFORE UPDATE ON table_chunks 
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_embedding_documents_updated_at ON embedding_documents;
CREATE TRIGGER update_embedding_documents_updated_at 
  BEFORE UPDATE ON embedding_documents 
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
