import { randomUUID } from 'crypto';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import type { Redis } from 'ioredis';
import { WebSocketServer, WebSocket } from 'ws';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { env } from '../config/env.js';
import { redisCache } from '../config/redis.js';
import { prisma } from '../config/prisma.js';
import { logger } from '../shared/utils/logger.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 2;
const ROOM_PATH = /^\/collab\/([A-Za-z0-9_-]{1,128})$/;
export const COLLAB_SYNC_CHANNEL = 'trustpay:collab:sync';
const REMOTE_PUBSUB_ORIGIN = Symbol('collab-remote-pubsub');
const PERSISTED_STATE_ORIGIN = Symbol('collab-persisted-state');

// Durable Yjs snapshot policy (#478). Updates are coalesced into debounced
// binary snapshots, flushed immediately when the last client leaves a room,
// and reloaded when the room is re-created after an idle eviction or restart.
const COLLAB_STATE_KEY_PREFIX = 'trustpay:collab:room:';
export const COLLAB_STATE_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days in Redis

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function collabSaveDebounceMs(): number {
  return positiveInt(process.env.COLLAB_SAVE_DEBOUNCE_MS, 2_000);
}

function collabRoomGraceMs(): number {
  return positiveInt(process.env.COLLAB_ROOM_GRACE_MS, 60_000);
}

function roomStateKey(roomId: string): string {
  return `${COLLAB_STATE_KEY_PREFIX}${roomId}`;
}

interface CollabEnvelope {
  instanceId: string;
  roomId: string;
  updateBase64: string;
}

const collabInstanceId = randomUUID();
let collabSubscriber: Redis | null = null;

function ensureCollabBackplane(): void {
  if (collabSubscriber || !env.redisUrl) return;
  const sub = redisCache.createSubscriberClient();
  if (!sub) return;
  collabSubscriber = sub;

  sub.on('message', (channel: string, raw: string) => {
    if (channel !== COLLAB_SYNC_CHANNEL) return;
    try {
      const envPayload = JSON.parse(raw) as CollabEnvelope;
      if (!envPayload || envPayload.instanceId === collabInstanceId) return;
      const room = rooms.get(envPayload.roomId);
      if (!room) return;
      const update = new Uint8Array(Buffer.from(envPayload.updateBase64, 'base64'));
      Y.applyUpdate(room.doc, update, REMOTE_PUBSUB_ORIGIN);
    } catch (err: any) {
      logger.warn(`[Collaboration] Failed to apply remote Pub/Sub Yjs update: ${err?.message || err}`);
    }
  });

  sub
    .connect()
    .then(() => sub.subscribe(COLLAB_SYNC_CHANNEL))
    .catch((err: any) => {
      logger.warn(`[Collaboration] Failed to connect Redis Pub/Sub subscriber: ${err?.message || err}`);
    });
}

export async function shutdownCollaboration(): Promise<void> {
  if (collabSubscriber) {
    const sub = collabSubscriber;
    collabSubscriber = null;
    try {
      if (sub.status === 'ready') {
        await sub.unsubscribe(COLLAB_SYNC_CHANNEL);
      }
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  }
  // Flush every dirty room before destroying the in-memory Y.Docs.
  await Promise.all([...rooms.entries()].map(([roomId, room]) => flushRoomState(roomId, room)));
  for (const room of rooms.values()) {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    if (room.evictionTimer) {
      clearTimeout(room.evictionTimer);
      room.evictionTimer = null;
    }
    room.awareness.destroy();
    room.doc.destroy();
  }
  rooms.clear();
  pendingRoomLoads.clear();
}

interface CollaborationRoom {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  clients: Set<WebSocket>;
  saveTimer: NodeJS.Timeout | null;
  evictionTimer: NodeJS.Timeout | null;
  dirty: boolean;
  pendingSave: Promise<void>;
}

const rooms = new Map<string, CollaborationRoom>();
const pendingRoomLoads = new Map<string, Promise<CollaborationRoom>>();

function encodeDocState(doc: Y.Doc): string {
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

async function persistSnapshot(roomId: string, stateBase64: string): Promise<void> {
  // Redis is the fast, TTL-bounded hot copy (7 days); PostgreSQL is the durable source of truth.
  try {
    await redisCache.set(roomStateKey(roomId), stateBase64, COLLAB_STATE_TTL_SECONDS);
  } catch (err: any) {
    logger.warn(`[Collaboration] Failed to cache snapshot for room ${roomId}: ${err?.message || err}`);
  }
  try {
    await prisma.collaborationDocument.upsert({
      where: { roomId },
      create: { roomId, stateBase64 },
      update: { stateBase64 },
    });
  } catch (err: any) {
    logger.warn(`[Collaboration] Failed to persist durable snapshot for room ${roomId}: ${err?.message || err}`);
  }
}

async function loadPersistedState(roomId: string): Promise<Uint8Array | null> {
  let stateBase64: string | null = null;
  try {
    const row = await prisma.collaborationDocument.findUnique({ where: { roomId } });
    if (row?.stateBase64) stateBase64 = row.stateBase64;
  } catch (err: any) {
    logger.warn(`[Collaboration] Failed to read durable snapshot for room ${roomId}: ${err?.message || err}`);
  }
  if (!stateBase64) {
    try {
      stateBase64 = await redisCache.get(roomStateKey(roomId));
    } catch (err: any) {
      logger.warn(`[Collaboration] Failed to read cached snapshot for room ${roomId}: ${err?.message || err}`);
    }
  }
  if (!stateBase64) return null;
  return new Uint8Array(Buffer.from(stateBase64, 'base64'));
}

function schedulePersist(roomId: string, room: CollaborationRoom): void {
  room.dirty = true;
  if (room.saveTimer) clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null;
    void flushRoomState(roomId, room);
  }, collabSaveDebounceMs());
  room.saveTimer.unref?.();
}

async function flushRoomState(roomId: string, room: CollaborationRoom): Promise<void> {
  if (room.saveTimer) {
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
  }
  if (!room.dirty) {
    await room.pendingSave;
    return;
  }
  room.dirty = false;
  // Capture the snapshot synchronously so a later doc.destroy() cannot erase it.
  const snapshot = encodeDocState(room.doc);
  const write = () => persistSnapshot(roomId, snapshot);
  room.pendingSave = room.pendingSave.then(write, write);
  await room.pendingSave;
}

function scheduleRoomEviction(roomId: string, room: CollaborationRoom): void {
  if (room.evictionTimer) clearTimeout(room.evictionTimer);
  room.evictionTimer = setTimeout(() => {
    room.evictionTimer = null;
    if (room.clients.size > 0 || rooms.get(roomId) !== room) return;
    rooms.delete(roomId);
    room.awareness.destroy();
    room.doc.destroy();
    logger.info(`[Collaboration] Evicted idle room ${roomId} from memory; persisted state retained`);
  }, collabRoomGraceMs());
  room.evictionTimer.unref?.();
}

async function createRoom(roomId: string): Promise<CollaborationRoom> {
  const doc = new Y.Doc({ guid: `trustpay-scope-${roomId}` });
  const persisted = await loadPersistedState(roomId);
  if (persisted) {
    try {
      Y.applyUpdate(doc, persisted, PERSISTED_STATE_ORIGIN);
      logger.info(`[Collaboration] Rehydrated persisted Yjs state for room ${roomId}`);
    } catch (err: any) {
      logger.warn(`[Collaboration] Failed to rehydrate room ${roomId}: ${err?.message || err}`);
    }
  }

  const awareness = new awarenessProtocol.Awareness(doc);
  const room: CollaborationRoom = {
    doc,
    awareness,
    clients: new Set(),
    saveTimer: null,
    evictionTimer: null,
    dirty: false,
    pendingSave: Promise.resolve(),
  };

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    room.clients.forEach((client) => {
      if (client !== origin && client.readyState === WebSocket.OPEN) client.send(payload);
    });

    // Bridge local Yjs updates to peer replicas without echoing remote updates
    if (origin !== REMOTE_PUBSUB_ORIGIN && redisCache.isReady()) {
      const envelope: CollabEnvelope = {
        instanceId: collabInstanceId,
        roomId,
        updateBase64: Buffer.from(update).toString('base64'),
      };
      redisCache.publish(COLLAB_SYNC_CHANNEL, JSON.stringify(envelope)).catch(() => {});
    }

    schedulePersist(roomId, room);
  });

  awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin instanceof WebSocket) return;
    const clients = [...added, ...updated, ...removed];
    if (clients.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clients));
    const payload = encoding.toUint8Array(encoder);
    room.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    });
  });

  rooms.set(roomId, room);
  return room;
}

async function getRoom(roomId: string): Promise<CollaborationRoom> {
  const existing = rooms.get(roomId);
  if (existing) {
    if (existing.evictionTimer) {
      clearTimeout(existing.evictionTimer);
      existing.evictionTimer = null;
    }
    return existing;
  }

  const inFlight = pendingRoomLoads.get(roomId);
  if (inFlight) return inFlight;

  const load = createRoom(roomId).finally(() => {
    pendingRoomLoads.delete(roomId);
  });
  pendingRoomLoads.set(roomId, load);
  return load;
}

function broadcastToRoom(room: CollaborationRoom, payload: Uint8Array, except?: WebSocket) {
  room.clients.forEach((client) => {
    if (client !== except && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function handleMessage(room: CollaborationRoom, ws: WebSocket, data: Buffer) {
  if (data.length === 0) return;
  const messageType = data[0];
  const payload = data.subarray(1);

  if (messageType === MESSAGE_SYNC) {
    const decoder = decoding.createDecoder(payload);
    const encoder = encoding.createEncoder();
    // Frame sync replies with the outer MESSAGE_SYNC type, matching the wire format
    // the browser provider expects (otherwise a rehydrated reply is misread as awareness).
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    try {
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws, (error: any) => {
        logger.warn(`Yjs sync message failed for collaboration room: ${error.message}`);
      });
      if (encoding.length(encoder) > 1) {
        ws.send(encoding.toUint8Array(encoder));
      }
    } catch (error: any) {
      logger.warn(`Invalid Yjs sync payload: ${error.message}`);
    }
    return;
  }

  if (messageType === MESSAGE_AWARENESS) {
    awarenessProtocol.applyAwarenessUpdate(room.awareness, payload, ws);
    broadcastToRoom(room, data, ws);
    return;
  }

  if (messageType === MESSAGE_QUERY_AWARENESS) {
    const states = room.awareness.getStates();
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
    ws.send(encoding.toUint8Array(encoder));
  }
}

function toBuffer(data: WebSocket.RawData): Buffer {
  return Array.isArray(data)
    ? Buffer.concat(data)
    : Buffer.isBuffer(data)
      ? data
      : Buffer.from(data as ArrayBuffer);
}

async function handleConnection(ws: WebSocket, roomId: string): Promise<void> {
  // The persisted state is loaded asynchronously; buffer frames that arrive
  // before the room is ready so an initial sync step is never dropped.
  const earlyMessages: Buffer[] = [];
  const bufferEarly = (data: WebSocket.RawData) => earlyMessages.push(toBuffer(data));
  ws.on('message', bufferEarly);

  let room: CollaborationRoom;
  try {
    room = await getRoom(roomId);
  } finally {
    ws.off('message', bufferEarly);
  }
  if (ws.readyState !== WebSocket.OPEN) return;
  room.clients.add(ws);
  logger.info(`Collaboration client joined room ${roomId} (${room.clients.size} clients)`);

  ws.on('message', (data: WebSocket.RawData) => {
    handleMessage(room, ws, toBuffer(data));
  });
  for (const message of earlyMessages) {
    handleMessage(room, ws, message);
  }

  ws.on('close', () => {
    room.clients.delete(ws);
    logger.info(`Collaboration client left room ${roomId} (${room.clients.size} clients)`);
    if (room.clients.size === 0) {
      // Flush immediately so a refresh/disconnect never loses the CRDT state,
      // then keep the room warm in memory for the grace window.
      void flushRoomState(roomId, room);
      scheduleRoomEviction(roomId, room);
    }
  });

  ws.on('error', (error) => {
    logger.warn(`Collaboration websocket error in room ${roomId}: ${error.message}`);
  });
}

export function attachCollaborationWebSocket(server: Server): WebSocketServer {
  ensureCollabBackplane();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const host = req.headers.host || 'localhost';
      const url = new URL(req.url || '/', `http://${host}`);
      const match = url.pathname.match(ROOM_PATH);

      if (!match) {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        handleConnection(ws, match[1]).catch((error: any) => {
          logger.warn(`Collaboration connection failed for room ${match[1]}: ${error?.message || error}`);
          try {
            ws.close();
          } catch {
            /* socket already closed */
          }
        });
      });
    } catch (error: any) {
      logger.warn(`Collaboration upgrade failed: ${error.message}`);
      socket.destroy();
    }
  });

  return wss;
}
