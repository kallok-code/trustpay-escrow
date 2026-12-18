import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { logger } from '../shared/utils/logger.js';
import { env } from './env.js';

/** Bounded pool timeouts (issue #475) */
export const DB_IDLE_TIMEOUT_MS = 30_000;
export const DB_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Builds the pg.Pool configuration from the environment.
 * - No hardcoded default credentials: when DATABASE_URL is empty no connection
 *   string is injected (pg will not be handed dummy local credentials).
 * - Bounded `max`, `idleTimeoutMillis` and `connectionTimeoutMillis`.
 */
export function buildPoolConfig(connectionString: string = env.databaseUrl): pg.PoolConfig {
  const config: pg.PoolConfig = {
    max: env.dbPoolMax,
    idleTimeoutMillis: DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
  };

  if (connectionString) {
    config.connectionString = connectionString;
    const requiresSsl = /[?&]sslmode=(require|verify-ca|verify-full)/i.test(connectionString);
    const disablesSsl = /[?&]sslmode=disable/i.test(connectionString);
    if (requiresSsl || (env.nodeEnv === 'production' && !disablesSsl)) {
      config.ssl = { rejectUnauthorized: false };
    }
  }

  return config;
}

/**
 * Creates a bounded pg.Pool with an `error` listener attached, so idle clients
 * dropped by PgBouncer/cloud PostgreSQL never surface as an uncaught exception
 * that crashes the Node process.
 */
export function createPool(connectionString: string = env.databaseUrl): pg.Pool {
  const pool = new pg.Pool(buildPoolConfig(connectionString));
  pool.on('error', (err: Error & { code?: string }) => {
    logger.error('Unexpected error on idle PostgreSQL client (pool remains alive)', {
      message: err.message,
      code: err.code,
    });
  });
  return pool;
}

interface PrismaGlobals {
  prisma?: PrismaClient;
  pool?: pg.Pool;
}

// Cache both the pg.Pool and the PrismaClient on globalThis so `tsx watch`
// reloads reuse one pool instead of leaking a new one on every reload.
const globalForPrisma = globalThis as unknown as PrismaGlobals;

export const pool: pg.Pool = globalForPrisma.pool ?? createPool();

if (!globalForPrisma.pool) {
  globalForPrisma.pool = pool;
}

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter: new PrismaPg(pool),
    log: env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  });

if (!globalForPrisma.prisma) {
  globalForPrisma.prisma = prisma;
}

/**
 * Health check helper to verify database connectivity via Prisma
 */
export async function checkPrismaConnection(): Promise<boolean> {
  try {
    if (!env.databaseUrl) {
      return false;
    }
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (error) {
    logger.warn('Prisma database connection check warning:', error);
    return false;
  }
}

/**
 * Graceful shutdown helper
 */
export async function disconnectPrisma(): Promise<void> {
  try {
    await prisma.$disconnect();
    if (!pool.ended) {
      await pool.end();
    }
    logger.info('Prisma client and connection pool disconnected successfully.');
  } catch (error) {
    logger.error('Error disconnecting Prisma client:', error);
  }
}

export default prisma;
