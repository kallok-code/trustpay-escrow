import { createHash } from 'node:crypto';
import { prisma } from '../config/prisma.js';
import { env } from '../config/env.js';
import { logger } from '../shared/utils/logger.js';

/**
 * Append-only SHA-256 hash-chained audit log for project lifecycle events (#479).
 *
 * Every entry commits to the previous one:
 *   entryHash = SHA256(projectId + sequence + prevHash + action + canonicalJson(metadata) + txHash)
 * The first entry of a project uses a zero-filled genesis prevHash and sequence = 1, so deleting,
 * inserting, reordering or editing any historical row breaks verification of every later entry.
 */

export const GENESIS_PREV_HASH = '0'.repeat(64);
const MAX_APPEND_ATTEMPTS = 5;

export interface AuditLogEntryInput {
  projectId: string;
  actorAddress?: string | null;
  action: string;
  metadata?: unknown;
  txHash?: string | null;
  ledger?: number | bigint | null;
}

export interface AuditLogRecord {
  id: string;
  projectId: string;
  sequence: number;
  actorAddress: string;
  action: string;
  metadataJson: string | null;
  txHash: string | null;
  ledger: bigint | number | null;
  prevHash: string;
  entryHash: string;
  createdAt: Date | string;
}

export interface AuditLogEntryResponse {
  id: string;
  projectId: string;
  sequence: number;
  actorAddress: string;
  action: string;
  metadata: unknown;
  metadataJson: string | null;
  txHash: string | null;
  ledger: number | null;
  prevHash: string;
  entryHash: string;
  createdAt: string;
}

export interface ProjectAuditLogResponse {
  projectId: string;
  chainValid: boolean;
  count: number;
  entries: AuditLogEntryResponse[];
}

/** Canonical JSON: object keys sorted recursively, undefined fields dropped, deterministic output. */
export function canonicalJson(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((key) => obj[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`).join(',')}}`;
  }
  return 'null';
}

export function computeEntryHash(params: {
  projectId: string;
  sequence: number;
  prevHash: string;
  action: string;
  canonicalMetadata: string;
  txHash?: string | null;
}): string {
  const payload =
    `${params.projectId}` +
    `${params.sequence}` +
    `${params.prevHash}` +
    `${params.action}` +
    `${params.canonicalMetadata}` +
    `${params.txHash ?? ''}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function safeParseMetadata(raw: string | null): unknown {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function toEntryResponse(row: AuditLogRecord): AuditLogEntryResponse {
  const createdAt = row.createdAt instanceof Date ? row.createdAt.toISOString() : new Date(row.createdAt).toISOString();
  let ledger: number | null = null;
  if (row.ledger !== null && row.ledger !== undefined) {
    const numeric = typeof row.ledger === 'bigint' ? Number(row.ledger) : Number(row.ledger);
    ledger = Number.isFinite(numeric) ? numeric : null;
  }
  return {
    id: row.id,
    projectId: row.projectId,
    sequence: Number(row.sequence),
    actorAddress: row.actorAddress,
    action: row.action,
    metadata: safeParseMetadata(row.metadataJson ?? null),
    metadataJson: row.metadataJson ?? null,
    txHash: row.txHash ?? null,
    ledger,
    prevHash: row.prevHash,
    entryHash: row.entryHash,
    createdAt,
  };
}

/**
 * Verifies a project's audit chain: sequences must be contiguous from 1, every entry must link to
 * the previous entry's hash (genesis for sequence 1), and every stored hash must recompute.
 */
export function verifyAuditChain(entries: AuditLogRecord[], expectedProjectId?: string): boolean {
  if (!Array.isArray(entries) || entries.length === 0) return true;

  const sorted = [...entries].sort((a, b) => Number(a.sequence) - Number(b.sequence));
  let prevHash = GENESIS_PREV_HASH;

  for (let index = 0; index < sorted.length; index++) {
    const row = sorted[index];
    if (expectedProjectId && row.projectId !== expectedProjectId) return false;
    if (Number(row.sequence) !== index + 1) return false;
    if (row.prevHash !== prevHash) return false;

    const recomputed = computeEntryHash({
      projectId: row.projectId,
      sequence: Number(row.sequence),
      prevHash: row.prevHash,
      action: row.action,
      canonicalMetadata: row.metadataJson ?? '',
      txHash: row.txHash ?? null,
    });
    if (recomputed !== row.entryHash) return false;
    prevHash = row.entryHash;
  }

  return true;
}

/**
 * Appends one entry: reads the current tip, computes the chained hash, and inserts with the next
 * sequence number. Retries on unique-constraint collisions so concurrent writers still form a
 * linear chain (the `(projectId, sequence)` unique index rejects any fork).
 */
export async function appendAuditEntry(input: AuditLogEntryInput): Promise<AuditLogRecord> {
  const projectId = input.projectId;
  const canonicalMetadata =
    input.metadata === undefined || input.metadata === null ? '' : canonicalJson(input.metadata);
  const txHash = input.txHash ?? null;
  const actorAddress = input.actorAddress || 'system';
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS; attempt++) {
    const tip = await prisma.auditLog.findFirst({
      where: { projectId },
      orderBy: { sequence: 'desc' },
      select: { sequence: true, entryHash: true },
    });
    const sequence = (tip?.sequence ?? 0) + 1;
    const prevHash = tip?.entryHash ?? GENESIS_PREV_HASH;
    const entryHash = computeEntryHash({
      projectId,
      sequence,
      prevHash,
      action: input.action,
      canonicalMetadata,
      txHash,
    });

    try {
      return (await prisma.auditLog.create({
        data: {
          projectId,
          sequence,
          actorAddress,
          action: input.action,
          metadataJson: canonicalMetadata === '' ? null : canonicalMetadata,
          txHash,
          ledger:
            input.ledger === undefined || input.ledger === null ? null : BigInt(input.ledger),
          prevHash,
          entryHash,
        },
      })) as AuditLogRecord;
    } catch (err: any) {
      lastError = err;
      // P2002 = unique constraint violation on (project_id, sequence): another writer raced us.
      if (err?.code === 'P2002') continue;
      throw err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to append audit log entry after concurrent write retries');
}

export async function getProjectAuditLog(projectId: string): Promise<ProjectAuditLogResponse> {
  const rows = (await prisma.auditLog.findMany({
    where: { projectId },
    orderBy: { sequence: 'asc' },
  })) as AuditLogRecord[];

  return {
    projectId,
    chainValid: verifyAuditChain(rows, projectId),
    count: rows.length,
    entries: rows.map(toEntryResponse),
  };
}

/**
 * Best-effort hook used by controllers and the indexer. Never throws into the caller's mutation
 * path and stays inert in unit tests / when no database is configured.
 */
export async function recordAuditEvent(input: AuditLogEntryInput): Promise<void> {
  if (!input.projectId) return;
  if (env.nodeEnv === 'test' || !env.databaseUrl) return;
  const delegate = (prisma as any)?.auditLog;
  if (!delegate || typeof delegate.findFirst !== 'function' || typeof delegate.create !== 'function') {
    return;
  }
  try {
    await appendAuditEntry(input);
  } catch (err: any) {
    logger.warn(`[AuditLog] Failed to append '${input.action}' for project ${input.projectId}: ${err?.message || err}`);
  }
}
