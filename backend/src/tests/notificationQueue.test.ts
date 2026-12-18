import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotificationDispatchQueue } from '../modules/notifications/notificationQueue.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('NotificationDispatchQueue (#477)', () => {
  it('retries transient failures with exponential backoff and succeeds on attempt 3', async () => {
    const delays: number[] = [];
    const queue = new NotificationDispatchQueue({
      maxAttempts: 3,
      baseDelayMs: 10,
      maxDelayMs: 1_000,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    let attempts = 0;
    const result = queue.enqueue('test.transient', async () => {
      attempts += 1;
      if (attempts < 3) throw new Error(`transient DB failure #${attempts}`);
      return 'ok';
    });

    await result;
    await queue.drain();

    expect(attempts).toBe(3);
    expect(delays).toEqual([10, 20]);
    expect(queue.stats).toMatchObject({ enqueued: 1, succeeded: 1, retried: 2, deadLettered: 0 });
  });

  it('dead-letters a task after max attempts without throwing', async () => {
    const queue = new NotificationDispatchQueue({ maxAttempts: 3, baseDelayMs: 0, sleep: async () => {} });
    let attempts = 0;
    await queue.enqueue('test.permanent', async () => {
      attempts += 1;
      throw new Error('permanent failure');
    });
    await queue.drain();
    expect(attempts).toBe(3);
    expect(queue.stats.deadLettered).toBe(1);
    expect(queue.stats.succeeded).toBe(0);
  });

  it('drain() waits for in-flight dispatches to complete', async () => {
    const queue = new NotificationDispatchQueue({ concurrency: 1, sleep: async () => {} });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let done = false;

    void queue.enqueue('test.slow', async () => {
      await gate;
      done = true;
    });

    let drained = false;
    const drainPromise = queue.drain().then(() => {
      drained = true;
    });

    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await drainPromise;
    expect(drained).toBe(true);
    expect(done).toBe(true);
    expect(queue.size).toBe(0);
  });

  it('bounds concurrency to the configured maximum', async () => {
    const queue = new NotificationDispatchQueue({ concurrency: 2, sleep: async () => {} });
    let inFlight = 0;
    let peak = 0;
    const tasks = Array.from({ length: 6 }, (_, i) =>
      queue.enqueue(`test.task-${i}`, async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        await Promise.resolve();
        inFlight -= 1;
      }),
    );
    await Promise.all(tasks);
    await queue.drain();
    expect(peak).toBeLessThanOrEqual(2);
    expect(queue.stats.succeeded).toBe(6);
  });

  it('controllers no longer use detached async IIFEs', () => {
    const milestoneSource = readFileSync(
      path.resolve(__dirname, '../modules/milestones/milestone.controller.ts'),
      'utf8',
    );
    const proposalSource = readFileSync(
      path.resolve(__dirname, '../modules/proposals/proposal.controller.ts'),
      'utf8',
    );
    for (const source of [milestoneSource, proposalSource]) {
      expect(source).not.toMatch(/\(async \(\) => \{/);
      expect(source).toContain('notificationQueue.enqueue(');
    }
  });
});
