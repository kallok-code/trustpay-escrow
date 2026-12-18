-- Migration: 0002_collaboration_documents
-- Durable Yjs CRDT snapshots for collaborative project scope rooms (#478).
CREATE TABLE IF NOT EXISTS public.collaboration_documents (
  room_id text PRIMARY KEY,
  state_base64 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
