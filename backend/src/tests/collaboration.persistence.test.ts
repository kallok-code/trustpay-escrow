import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';

const h = vi.hoisted(() => {
  const docs = new Map<string, string>();
  const cache = new Map<string, string>();
  return {
    docs,
    cache,
    prismaMock: {
      collaborationDocument: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (!docs.has(where.roomId)) return null;
          return { roomId: where.roomId, stateBase64: docs.get(where.roomId) };
        }),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const stateBase64 = update?.stateBase64 ?? create?.stateBase64;
          docs.set(where.roomId, stateBase64);
          return { roomId: where.roomId, stateBase64 };
        }),
      },
    },
    redisMock: {
      isReady: () => false,
      get: vi.fn(async (key: string) => cache.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        cache.set(key, value);
      }),
      del: vi.fn(async () => {}),
      publish: vi.fn(async () => 0),
      createSubscriberClient: vi.fn(() => null),
    },
  };
});

vi.mock('../config/prisma.js', () => ({ prisma: h.prismaMock }));
vi.mock('../config/redis.js', () => ({ redisCache: h.redisMock }));

const {
  attachCollaborationWebSocket,
  shutdownCollaboration,
  COLLAB_STATE_TTL_SECONDS,
} = await import('../services/collaboration.service.js');

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface TestClient {
  ws: WebSocket;
  doc: Y.Doc;
  opened: Promise<void>;
  closed: Promise<void>;
}

function connectClient(port: number, roomId: string): TestClient {
  const doc = new Y.Doc();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/collab/${roomId}`);
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === ws || ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  });

  ws.on('message', (data: Buffer) => {
    const raw = new Uint8Array(data);
    if (raw.length === 0 || raw[0] !== 0) return;
    const decoder = decoding.createDecoder(raw.subarray(1));
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.readSyncMessage(decoder, encoder, doc, ws);
    if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
      ws.send(encoding.toUint8Array(encoder));
    }
  });

  void opened.then(() => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeSyncStep1(encoder, doc);
    ws.send(encoding.toUint8Array(encoder));
  });

  return { ws, doc, opened, closed };
}

function decodeSnapshot(roomId: string): Y.Doc {
  const snapshot = h.docs.get(roomId);
  if (!snapshot) throw new Error(`No persisted snapshot for room ${roomId}`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(Buffer.from(snapshot, 'base64')));
  return doc;
}

describe('Yjs collaboration persistence (#478)', () => {
  let server: http.Server;
  let wss: WebSocketServer;
  let port: number;

  beforeEach(async () => {
    h.docs.clear();
    h.cache.clear();
    vi.clearAllMocks();
    process.env.COLLAB_SAVE_DEBOUNCE_MS = '60';
    process.env.COLLAB_ROOM_GRACE_MS = '80';
    server = http.createServer();
    wss = attachCollaborationWebSocket(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const client of wss.clients) client.terminate();
    await shutdownCollaboration();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('persists Yjs map and array state across a full disconnect and rehydrates it for the next client', async () => {
    const roomId = 'scope-room-persist';
    const clientA = connectClient(port, roomId);
    await clientA.opened;

    clientA.doc.getMap('scope').set('title', 'Persisted project scope');
    clientA.doc.getMap('scope').set('budget', 12500);
    clientA.doc.getArray('milestones').push([{ name: 'Discovery' }, { name: 'Delivery' }]);

    await waitFor(() => h.docs.has(roomId));

    // Disconnect Client A completely and wait for the server-side close handler.
    clientA.ws.close();
    await clientA.closed;
    await waitFor(() => h.docs.has(roomId) && h.cache.has(`trustpay:collab:room:${roomId}`));

    const saved = decodeSnapshot(roomId);
    expect(saved.getMap('scope').get('title')).toBe('Persisted project scope');
    expect(saved.getMap('scope').get('budget')).toBe(12500);
    expect(saved.getArray('milestones').toArray()).toEqual([{ name: 'Discovery' }, { name: 'Delivery' }]);

    // Reconnect as a brand new client after the room had zero clients.
    const clientB = connectClient(port, roomId);
    await clientB.opened;
    await waitFor(() => clientB.doc.getMap('scope').get('title') === 'Persisted project scope');

    expect(clientB.doc.getMap('scope').get('budget')).toBe(12500);
    expect(clientB.doc.getArray('milestones').toArray()).toEqual([{ name: 'Discovery' }, { name: 'Delivery' }]);

    clientB.ws.close();
    await clientB.closed;
  });

  it('flushes immediately on last-client disconnect without waiting for the debounce window', async () => {
    process.env.COLLAB_SAVE_DEBOUNCE_MS = '5000';
    const roomId = 'scope-room-flush';
    const client = connectClient(port, roomId);
    await client.opened;

    client.doc.getMap('scope').set('note', 'must survive refresh');
    await sleep(60);
    // Debounce (5s) has not fired yet.
    expect(h.docs.has(roomId)).toBe(false);

    client.ws.close();
    await client.closed;
    await waitFor(() => h.docs.has(roomId), 1000);

    const saved = decodeSnapshot(roomId);
    expect(saved.getMap('scope').get('note')).toBe('must survive refresh');
  });

  it('debounces snapshot writes while clients stay connected', async () => {
    process.env.COLLAB_SAVE_DEBOUNCE_MS = '80';
    const roomId = 'scope-room-debounce';
    const client = connectClient(port, roomId);
    await client.opened;

    const map = client.doc.getMap('scope');
    map.set('step', 1);
    map.set('step', 2);
    map.set('step', 3);
    await sleep(20);
    expect(h.docs.has(roomId)).toBe(false);

    await waitFor(() => h.docs.has(roomId));
    expect(decodeSnapshot(roomId).getMap('scope').get('step')).toBe(3);
    expect(h.prismaMock.collaborationDocument.upsert).toHaveBeenCalledTimes(1);

    client.ws.close();
    await client.closed;
  });

  it('evicts idle in-memory rooms after the grace timeout without losing persisted state', async () => {
    process.env.COLLAB_ROOM_GRACE_MS = '40';
    const roomId = 'scope-room-evict';
    const clientA = connectClient(port, roomId);
    await clientA.opened;

    clientA.doc.getMap('scope').set('owner', 'client-a');
    clientA.ws.close();
    await clientA.closed;
    await waitFor(() => h.docs.has(roomId));

    // Wait past the grace window so the room is evicted from memory.
    await sleep(150);

    const clientB = connectClient(port, roomId);
    await clientB.opened;
    await waitFor(() => clientB.doc.getMap('scope').get('owner') === 'client-a');
    expect(h.docs.get(roomId)).toBeTruthy();

    clientB.ws.close();
    await clientB.closed;
  });

  it('rehydrates persisted state after a server restart (shutdown clears in-memory rooms)', async () => {
    const roomId = 'scope-room-restart';
    process.env.COLLAB_SAVE_DEBOUNCE_MS = '60000';
    const clientA = connectClient(port, roomId);
    await clientA.opened;

    clientA.doc.getArray('milestones').push(['persisted-before-restart']);
    await sleep(40);

    // Graceful shutdown flushes dirty rooms even though the debounce timer never fired.
    await shutdownCollaboration();
    expect(h.docs.has(roomId)).toBe(true);

    clientA.ws.terminate();
    await clientA.closed;
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));

    // New server instance (no in-memory rooms left).
    server = http.createServer();
    wss = attachCollaborationWebSocket(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;

    const clientB = connectClient(port, roomId);
    await clientB.opened;
    await waitFor(() => clientB.doc.getArray('milestones').length === 1);
    expect(clientB.doc.getArray('milestones').toArray()).toEqual(['persisted-before-restart']);

    clientB.ws.close();
    await clientB.closed;
  });

  it('falls back to the Redis snapshot (7-day TTL) when no durable row exists', async () => {
    const roomId = 'scope-room-redis-fallback';
    const clientA = connectClient(port, roomId);
    await clientA.opened;

    clientA.doc.getMap('scope').set('source', 'redis');
    await waitFor(() => h.cache.has(`trustpay:collab:room:${roomId}`));
    expect(h.redisMock.set).toHaveBeenCalledWith(
      `trustpay:collab:room:${roomId}`,
      expect.any(String),
      COLLAB_STATE_TTL_SECONDS
    );

    // Simulate the durable store being unavailable/empty: only the Redis copy remains.
    const cached = h.cache.get(`trustpay:collab:room:${roomId}`)!;
    h.docs.clear();
    h.cache.clear();
    h.cache.set(`trustpay:collab:room:${roomId}`, cached);

    clientA.ws.close();
    await clientA.closed;
    await sleep(150); // let the grace eviction drop the in-memory room

    // After eviction, keep only the Redis copy again (close flush re-wrote the DB row).
    h.docs.clear();
    h.cache.set(`trustpay:collab:room:${roomId}`, cached);

    const clientB = connectClient(port, roomId);
    await clientB.opened;
    await waitFor(() => clientB.doc.getMap('scope').get('source') === 'redis');
    clientB.ws.close();
    await clientB.closed;
  });
});
