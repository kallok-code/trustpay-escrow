import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prisma, pool, buildPoolConfig, createPool, DB_IDLE_TIMEOUT_MS, DB_CONNECTION_TIMEOUT_MS } from '../config/prisma.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRISMA_SOURCE = path.resolve(__dirname, '../config/prisma.ts');

describe('pg.Pool singleton, error listener and bounded timeouts (#475)', () => {
  it('configures bounded max, idleTimeoutMillis and connectionTimeoutMillis', () => {
    const config = buildPoolConfig('postgresql://user:pass@db.example.com:5432/escrow');
    expect(typeof config.max).toBe('number');
    expect(config.max).toBeGreaterThan(0);
    expect(config.max).toBeLessThanOrEqual(10);
    expect(config.idleTimeoutMillis).toBe(DB_IDLE_TIMEOUT_MS);
    expect(config.idleTimeoutMillis).toBe(30_000);
    expect(config.connectionTimeoutMillis).toBe(DB_CONNECTION_TIMEOUT_MS);
    expect(config.connectionTimeoutMillis).toBe(5_000);
  });

  it('never injects the hardcoded postgres:postgres@localhost fallback', () => {
    const source = readFileSync(PRISMA_SOURCE, 'utf8');
    expect(source).not.toContain('postgres:postgres');
    expect(source).not.toContain('localhost:5432');
    expect(buildPoolConfig('').connectionString).toBeUndefined();
  });

  it('caches the pg.Pool singleton on globalThis alongside the PrismaClient', () => {
    const g = globalThis as unknown as { pool?: unknown; prisma?: unknown };
    expect(g.pool).toBe(pool);
    expect(g.prisma).toBe(prisma);
  });

  it('handles a synthetic idle-client error event without throwing', async () => {
    const testPool = createPool('postgresql://user:pass@localhost:5432/escrow');
    expect(() => testPool.emit('error', Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }))).not.toThrow();
    // Pool must remain usable (not crashed) after the error event
    expect(testPool.ended).toBe(false);
    await testPool.end();
  });
});
