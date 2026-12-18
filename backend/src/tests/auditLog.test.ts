import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { fakeSupabase } from './helpers/fakeSupabase.js';
import { CLIENT, FREELANCER, ARBITER, OUTSIDER, USERS, bearer } from './helpers/actors.js';

const mockState = vi.hoisted(() => {
  const rows: any[] = [];
  let counter = 0;
  const delegate = {
    findFirst: vi.fn(async ({ where }: any) => {
      const matching = rows
        .filter((r) => r.projectId === where.projectId)
        .sort((a, b) => b.sequence - a.sequence);
      const tip = matching[0];
      return tip ? { sequence: tip.sequence, entryHash: tip.entryHash } : null;
    }),
    findMany: vi.fn(async ({ where }: any) =>
      rows
        .filter((r) => r.projectId === where.projectId)
        .sort((a, b) => a.sequence - b.sequence)
        .map((r) => ({ ...r }))
    ),
    create: vi.fn(async ({ data }: any) => {
      const duplicate = rows.some(
        (r) => r.projectId === data.projectId && r.sequence === data.sequence
      );
      if (duplicate) {
        const err: any = new Error('Unique constraint failed on (project_id, sequence)');
        err.code = 'P2002';
        throw err;
      }
      const row = {
        id: `audit-${++counter}`,
        createdAt: new Date(Date.UTC(2026, 11, 18, 12, 0, counter)),
        ...data,
      };
      rows.push(row);
      return { ...row };
    }),
  };
  return { rows, delegate };
});

vi.mock('../config/prisma.js', () => ({ prisma: { auditLog: mockState.delegate } }));

vi.mock('../config/supabase.js', async () => {
  const { fakeSupabase } = await import('./helpers/fakeSupabase.js');
  return { supabase: fakeSupabase };
});

const { app } = await import('../app.js');
const {
  GENESIS_PREV_HASH,
  appendAuditEntry,
  canonicalJson,
  computeEntryHash,
  getProjectAuditLog,
  verifyAuditChain,
} = await import('../services/auditLog.service.js');

const CHAIN_PROJECT = '11111111-1111-4111-8111-111111111111';

async function appendFive(projectId: string) {
  const entries: any[] = [];
  for (let i = 1; i <= 5; i++) {
    entries.push(
      await appendAuditEntry({
        projectId,
        actorAddress: i % 2 === 0 ? FREELANCER : CLIENT,
        action: i === 1 ? 'project.created' : `milestone.event.${i}`,
        metadata: { index: i, nested: { b: 2, a: 1 }, note: `event ${i}` },
        txHash: i > 3 ? `tx-hash-${i}` : null,
        ledger: i > 3 ? 1000 + i : null,
      })
    );
  }
  return entries;
}

beforeEach(() => {
  mockState.rows.length = 0;
  mockState.delegate.findFirst.mockClear();
  mockState.delegate.findMany.mockClear();
  mockState.delegate.create.mockClear();
});

describe('Hash-chained project audit log service (#479)', () => {
  it('builds a valid SHA-256 chain across 5 sequential events', async () => {
    const entries = await appendFive(CHAIN_PROJECT);

    expect(entries).toHaveLength(5);
    expect(entries.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(entries[0].prevHash).toBe(GENESIS_PREV_HASH);
    expect(entries[0].prevHash).toBe('0'.repeat(64));

    for (let i = 0; i < entries.length; i++) {
      expect(entries[i].entryHash).toMatch(/^[a-f0-9]{64}$/);
      if (i > 0) {
        expect(entries[i].prevHash).toBe(entries[i - 1].entryHash);
      }
      const expected = computeEntryHash({
        projectId: CHAIN_PROJECT,
        sequence: entries[i].sequence,
        prevHash: entries[i].prevHash,
        action: entries[i].action,
        canonicalMetadata: canonicalJson({
          index: i + 1,
          nested: { b: 2, a: 1 },
          note: `event ${i + 1}`,
        }),
        txHash: entries[i].txHash,
      });
      expect(entries[i].entryHash).toBe(expected);
    }

    const log = await getProjectAuditLog(CHAIN_PROJECT);
    expect(log.chainValid).toBe(true);
    expect(log.count).toBe(5);
    expect(log.entries[0].metadata).toEqual({ index: 1, nested: { a: 1, b: 2 }, note: 'event 1' });
    expect(log.entries[4].txHash).toBe('tx-hash-5');
    expect(log.entries[4].ledger).toBe(1005);
  });

  it('canonicalJson is deterministic regardless of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 })
    );
    expect(canonicalJson({ amount: 10n })).toBe('{"amount":"10"}');
  });

  it('flags chainValid === false when a middle record is mutated', async () => {
    await appendFive(CHAIN_PROJECT);
    // Tamper with entry #3's payload after the fact
    mockState.rows[2].action = 'project.tampered';

    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(false);
    const log = await getProjectAuditLog(CHAIN_PROJECT);
    expect(log.chainValid).toBe(false);
    expect(log.count).toBe(5);
  });

  it('flags chainValid === false when stored metadata or entryHash is altered', async () => {
    await appendFive(CHAIN_PROJECT);
    mockState.rows[1].metadataJson = '{"index":2,"tampered":true}';
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(false);

    mockState.rows[1].metadataJson = canonicalJson({ index: 2, nested: { a: 1, b: 2 }, note: 'event 2' });
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(true);

    mockState.rows[3].entryHash = 'f'.repeat(64);
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(false);
  });

  it('flags chainValid === false when a historical entry is deleted (sequence gap / broken link)', async () => {
    await appendFive(CHAIN_PROJECT);
    mockState.rows.splice(2, 1); // delete entry #3

    expect(mockState.rows).toHaveLength(4);
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(false);
    const log = await getProjectAuditLog(CHAIN_PROJECT);
    expect(log.chainValid).toBe(false);
  });

  it('flags chainValid === false when the first entry is deleted or the chain restarts mid-way', async () => {
    await appendFive(CHAIN_PROJECT);
    mockState.rows.shift(); // delete sequence 1
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(false);
  });

  it('retries on concurrent (projectId, sequence) collision without forking the chain', async () => {
    await appendAuditEntry({ projectId: CHAIN_PROJECT, actorAddress: CLIENT, action: 'project.created' });

    // Simulate a racing writer taking sequence 2 once, then our retry recomputes the tip.
    mockState.delegate.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));

    const entry = await appendAuditEntry({
      projectId: CHAIN_PROJECT,
      actorAddress: CLIENT,
      action: 'project.updated',
    });

    expect(mockState.delegate.create).toHaveBeenCalledTimes(3); // create #1, failed racing create, retry
    expect(entry.sequence).toBe(2);
    expect(entry.prevHash).toBe(mockState.rows[0].entryHash);
    expect(verifyAuditChain(mockState.rows, CHAIN_PROJECT)).toBe(true);
  });
});

describe('GET /api/projects/:id/audit-log (#479)', () => {
  const PUBLIC_ID = 'pub-1';
  const PRIVATE_ID = 'priv-1';
  const TAMPERED_ID = 'tamper-1';

  beforeEach(async () => {
    fakeSupabase.reset({
      users: USERS,
      projects: [
        { id: PUBLIC_ID, title: 'Public', visibility: 'public', client_id: 'user-client', freelancer_id: null, arbiter_id: null },
        { id: PRIVATE_ID, title: 'Private', visibility: 'private', client_id: 'user-client', freelancer_id: 'user-freelancer', arbiter_id: 'user-arbiter' },
        { id: TAMPERED_ID, title: 'Tampered', visibility: 'public', client_id: 'user-client', freelancer_id: null, arbiter_id: null },
      ],
    });

    for (const projectId of [PUBLIC_ID, PRIVATE_ID, TAMPERED_ID]) {
      await appendFive(projectId);
    }
    // Tamper with the public test project's chain for the verification route test
    const tampered = mockState.rows.find((r) => r.projectId === TAMPERED_ID && r.sequence === 3);
    tampered.action = 'tampered.action';
  });

  it('returns the ordered chain with chainValid=true for a public project', async () => {
    const res = await request(app).get(`/api/projects/${PUBLIC_ID}/audit-log`);

    expect(res.status).toBe(200);
    expect(res.body.projectId).toBe(PUBLIC_ID);
    expect(res.body.chainValid).toBe(true);
    expect(res.body.count).toBe(5);
    expect(res.body.entries.map((e: any) => e.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(res.body.entries[0].prevHash).toBe(GENESIS_PREV_HASH);
    expect(res.body.entries[1].prevHash).toBe(res.body.entries[0].entryHash);
    expect(res.body.entries[0].action).toBe('project.created');
    expect(res.body.entries[0].metadata).toBeTruthy();
  });

  it('reports chainValid=false for a tampered public project chain', async () => {
    const res = await request(app).get(`/api/projects/${TAMPERED_ID}/audit-log`);
    expect(res.status).toBe(200);
    expect(res.body.chainValid).toBe(false);
    expect(res.body.count).toBe(5);
  });

  it('enforces participant-only access on private projects (404 for anonymous/outsider, 200 for participants)', async () => {
    const anon = await request(app).get(`/api/projects/${PRIVATE_ID}/audit-log`);
    expect(anon.status).toBe(404);
    expect(anon.body.entries).toBeUndefined();

    const outsider = await request(app)
      .get(`/api/projects/${PRIVATE_ID}/audit-log`)
      .set('Authorization', bearer(OUTSIDER));
    expect(outsider.status).toBe(404);
    expect(outsider.body.entries).toBeUndefined();

    const client = await request(app)
      .get(`/api/projects/${PRIVATE_ID}/audit-log`)
      .set('Authorization', bearer(CLIENT));
    expect(client.status).toBe(200);
    expect(client.body.chainValid).toBe(true);
    expect(client.headers['cache-control']).toContain('private');

    const freelancer = await request(app)
      .get(`/api/projects/${PRIVATE_ID}/audit-log`)
      .set('Authorization', bearer(FREELANCER));
    expect(freelancer.status).toBe(200);

    const arbiter = await request(app)
      .get(`/api/projects/${PRIVATE_ID}/audit-log`)
      .set('Authorization', bearer(ARBITER));
    expect(arbiter.status).toBe(200);
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(app).get('/api/projects/does-not-exist/audit-log');
    expect(res.status).toBe(404);
  });
});
