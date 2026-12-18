import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from '../shared/utils/logger.js';

let client: Redis | null = null;
let isConnected = false;
let degradedLogged = false;

/**
 * Capped exponential backoff with jitter for ioredis reconnection.
 * Never returns null: a transient Redis outage can no longer permanently
 * disable the client until the Node process is restarted.
 */
export function computeRedisRetryDelay(times: number): number {
  const base = Math.min(500 * Math.pow(2, Math.max(times - 1, 0)), 30_000);
  return base + Math.floor(Math.random() * 250);
}

if (env.redisUrl) {
  try {
    client = new Redis(env.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      retryStrategy: (times) => computeRedisRetryDelay(times),
    });

    client.on('connect', () => {
      isConnected = true;
      degradedLogged = false;
      logger.info('[Redis] Successfully connected to Redis cache server');
    });

    client.on('ready', () => {
      isConnected = true;
      degradedLogged = false;
      logger.info('[Redis] Redis client is ready to process requests');
    });

    client.on('error', (err) => {
      isConnected = false;
      if (!degradedLogged) {
        degradedLogged = true;
        logger.warn(`[Redis] Connection error: ${err.message} (repeated connection errors suppressed until reconnect)`);
      }
    });

    client.on('close', () => {
      isConnected = false;
      logger.info('[Redis] Connection closed');
    });

    // Attempt initial connect asynchronously
    client.connect().catch((err) => {
      logger.warn(`[Redis] Initial connection failed (${err.message}). Operating in graceful cache bypass mode.`);
    });
  } catch (error: any) {
    logger.warn(`[Redis] Failed to initialize Redis client: ${error.message}`);
  }
} else {
  logger.info('[Redis] No REDIS_URL provided. In-memory cache bypass enabled.');
}

// KEYS[1] = key, ARGV[1] = new value, ARGV[2..n] = accepted current values.
// Returns {1, previous} on swap, {0, current-or-empty-string} otherwise. Preserves the key's TTL.
const COMPARE_AND_SWAP_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then return {0, ''} end
for i = 2, #ARGV do
  if current == ARGV[i] then
    local ttl = redis.call('PTTL', KEYS[1])
    if ttl > 0 then
      redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
    else
      redis.call('SET', KEYS[1], ARGV[1])
    end
    return {1, current}
  end
end
return {0, current}
`;

export const redisCache = {
  isReady(): boolean {
    return isConnected && client !== null && client.status === 'ready';
  },

  async get(key: string): Promise<string | null> {
    if (!this.isReady() || !client) return null;
    try {
      return await client.get(key);
    } catch (err: any) {
      logger.warn(`[Redis] GET error for key ${key}: ${err.message}`);
      return null;
    }
  },

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await client.set(key, value, 'EX', ttlSeconds);
      } else {
        await client.set(key, value);
      }
    } catch (err: any) {
      logger.warn(`[Redis] SET error for key ${key}: ${err.message}`);
    }
  },

  async del(key: string | string[]): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.length > 0) {
        await client.del(...keys);
      }
    } catch (err: any) {
      logger.warn(`[Redis] DEL error: ${err.message}`);
    }
  },

  async delByPattern(pattern: string): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      const stream = client.scanStream({
        match: pattern,
        count: 100,
      });

      const keysToDelete: string[] = [];
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (resultKeys: string[]) => {
          keysToDelete.push(...resultKeys);
        });
        stream.on('error', reject);
        stream.on('end', async () => {
          try {
            if (keysToDelete.length > 0 && client) {
              await client.del(...keysToDelete);
              logger.debug(`[Redis] Invalidated ${keysToDelete.length} keys matching pattern: ${pattern}`);
            }
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
    } catch (err: any) {
      logger.warn(`[Redis] delByPattern error for pattern ${pattern}: ${err.message}`);
    }
  },

  /**
   * Atomically moves `key` to `toValue` if its current value is one of `fromValues`, keeping the
   * remaining TTL. Runs as a single Lua script so concurrent callers cannot both succeed.
   *
   * Returns `{ swapped, previous }` (previous is null when the key does not exist), or `undefined`
   * when Redis is unavailable so callers can fall back to another store.
   */
  async compareAndSwap(
    key: string,
    fromValues: string[],
    toValue: string
  ): Promise<{ swapped: boolean; previous: string | null } | undefined> {
    if (!this.isReady() || !client) return undefined;
    try {
      const result = (await client.eval(
        COMPARE_AND_SWAP_SCRIPT,
        1,
        key,
        toValue,
        ...fromValues
      )) as [number, string];
      const [swapped, previous] = result;
      return { swapped: swapped === 1, previous: previous === '' ? null : previous };
    } catch (err: any) {
      logger.warn(`[Redis] compareAndSwap error for key ${key}: ${err.message}`);
      return undefined;
    }
  },

  /**
   * Atomically fetches and deletes `key` in a single Lua script so single-use tickets
   * cannot be redeemed twice concurrently. Returns `undefined` if Redis is unavailable.
   */
  async getAndDelete(key: string): Promise<string | null | undefined> {
    if (!this.isReady() || !client) return undefined;
    try {
      const result = await client.eval(GET_AND_DELETE_SCRIPT, 1, key);
      return result === null || result === undefined ? null : String(result);
    } catch (err: any) {
      logger.warn(`[Redis] getAndDelete error for key ${key}: ${err.message}`);
      return undefined;
    }
  },

  /**
   * Publishes a message to a Redis Pub/Sub channel when connected.
   */
  async publish(channel: string, message: string): Promise<number> {
    if (!this.isReady() || !client) return 0;
    try {
      return await client.publish(channel, message);
    } catch (err: any) {
      logger.warn(`[Redis] PUBLISH error on channel ${channel}: ${err.message}`);
      return 0;
    }
  },

  /**
   * Creates a dedicated Redis connection for Pub/Sub subscriptions.
   * Returns null when REDIS_URL is not configured.
   */
  createSubscriberClient(): Redis | null {
    if (!env.redisUrl) return null;
    try {
      const sub = new Redis(env.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 2,
        retryStrategy: (times) => {
          if (times > 3) {
            logger.warn(`[Redis:Sub] Connection retry limit reached (${times}). Pausing retries.`);
            return null;
          }
          return Math.min(times * 500, 2000);
        },
      });
      sub.on('error', (err) => {
        logger.warn(`[Redis:Sub] Subscriber connection error: ${err.message}`);
      });
      return sub;
    } catch (err: any) {
      logger.warn(`[Redis:Sub] Failed to create subscriber client: ${err.message}`);
      return null;
    }
  },

  /**
   * Atomically moves `key` to `toValue` if its current value is one of `fromValues`, keeping the
   * remaining TTL. Runs as a single Lua script so concurrent callers cannot both succeed.
   *
   * Returns `{ swapped, previous }` (previous is null when the key does not exist), or `undefined`
   * when Redis is unavailable so callers can fall back to another store.
   */
  async compareAndSwap(
    key: string,
    fromValues: string[],
    toValue: string
  ): Promise<{ swapped: boolean; previous: string | null } | undefined> {
    if (!this.isReady() || !client) return undefined;
    try {
      const result = (await client.eval(
        COMPARE_AND_SWAP_SCRIPT,
        1,
        key,
        toValue,
        ...fromValues
      )) as [number, string];
      const [swapped, previous] = result;
      return { swapped: swapped === 1, previous: previous === '' ? null : previous };
    } catch (err: any) {
      logger.warn(`[Redis] compareAndSwap error for key ${key}: ${err.message}`);
      return undefined;
    }
  },

  getClient(): Redis | null {
    return client;
  },

  async disconnect(): Promise<void> {
    if (client) {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }
  },
};
