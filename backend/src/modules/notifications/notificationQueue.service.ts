import { logger } from '../../shared/utils/logger.js';

export interface NotificationQueueOptions {
  /** Maximum number of dispatches running at the same time. */
  concurrency?: number;
  /** Total attempts per task (initial try + retries). */
  maxAttempts?: number;
  /** Base delay for exponential backoff between attempts. */
  baseDelayMs?: number;
  /** Upper bound for the backoff delay. */
  maxDelayMs?: number;
  /** Injectable sleep for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface NotificationQueueStats {
  enqueued: number;
  succeeded: number;
  retried: number;
  deadLettered: number;
}

interface QueueEntry {
  id: number;
  label: string;
  task: () => Promise<unknown>;
  resolve: () => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Durable-ish in-process dispatch queue for notification side effects (#477).
 *
 * Replaces detached `(async () => { ... })()` fire-and-forget blocks:
 * - bounded concurrency;
 * - exponential backoff retries (up to `maxAttempts`, default 3);
 * - structured dead-letter log when all attempts fail (never an unhandled rejection);
 * - `drain()` so tests and SIGTERM shutdown can wait for in-flight dispatches.
 */
export class NotificationDispatchQueue {
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly pending: QueueEntry[] = [];
  private readonly idleWaiters: Array<() => void> = [];
  private active = 0;
  private nextId = 1;

  readonly stats: NotificationQueueStats = { enqueued: 0, succeeded: 0, retried: 0, deadLettered: 0 };

  constructor(options: NotificationQueueOptions = {}) {
    this.concurrency = Math.max(1, options.concurrency ?? 5);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? 100);
    this.maxDelayMs = Math.max(this.baseDelayMs, options.maxDelayMs ?? 5_000);
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** Number of tasks waiting or running (for tests/diagnostics). */
  get size(): number {
    return this.pending.length + this.active;
  }

  /**
   * Enqueues a notification side effect. The returned Promise always resolves
   * (never rejects) once the task succeeded or was dead-lettered.
   */
  enqueue(label: string, task: () => Promise<unknown>): Promise<void> {
    this.stats.enqueued += 1;
    return new Promise<void>((resolve) => {
      this.pending.push({ id: this.nextId++, label, task, resolve });
      this.pump();
    });
  }

  /** Resolves when no task is pending or running. */
  drain(): Promise<void> {
    if (this.size === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private pump(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const entry = this.pending.shift()!;
      this.active += 1;
      void this.run(entry);
    }
  }

  private backoffDelay(attempt: number): number {
    return Math.min(this.baseDelayMs * 2 ** (attempt - 1), this.maxDelayMs);
  }

  private async run(entry: QueueEntry): Promise<void> {
    try {
      for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
        try {
          await entry.task();
          this.stats.succeeded += 1;
          return;
        } catch (err) {
          if (attempt >= this.maxAttempts) {
            this.stats.deadLettered += 1;
            logger.error('Notification dispatch dead-lettered after max attempts', {
              label: entry.label,
              attempts: attempt,
              error: err instanceof Error ? err.message : String(err),
            });
            return;
          }
          this.stats.retried += 1;
          const delay = this.backoffDelay(attempt);
          logger.warn('Notification dispatch failed; retrying with backoff', {
            label: entry.label,
            attempt,
            delayMs: delay,
            error: err instanceof Error ? err.message : String(err),
          });
          await this.sleep(delay);
        }
      }
    } finally {
      entry.resolve();
      this.active -= 1;
      this.pump();
      if (this.size === 0) {
        const waiters = this.idleWaiters.splice(0);
        for (const resolve of waiters) resolve();
      }
    }
  }
}

/** Shared application-wide notification queue. */
export const notificationQueue = new NotificationDispatchQueue();

export default notificationQueue;
