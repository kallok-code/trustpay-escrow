-- Migration: 0002_audit_log
-- Append-only SHA-256 hash-chained project audit trail (#479).
-- Safe to run against existing Supabase PostgreSQL databases.

CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  sequence integer NOT NULL,
  actor_address text NOT NULL,
  action text NOT NULL,
  metadata_json text,
  tx_hash text,
  ledger bigint,
  prev_hash text NOT NULL,
  entry_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_log_project_sequence
  ON public.audit_log (project_id, sequence);

CREATE INDEX IF NOT EXISTS idx_audit_log_project_created
  ON public.audit_log (project_id, created_at);
