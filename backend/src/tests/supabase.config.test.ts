import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { createClientCalls, mockedClient } = vi.hoisted(() => ({
  createClientCalls: [] as unknown[][],
  mockedClient: { mocked: true },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => {
    createClientCalls.push(args);
    return mockedClient;
  },
}));

import { env } from '../config/env.js';
import {
  createSupabaseFetch,
  DEFAULT_SUPABASE_REQUEST_TIMEOUT_MS,
  supabase,
} from '../config/supabase.js';

describe('server-side Supabase client config (#483)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a single stateless service-role client with session persistence disabled', () => {
    expect(supabase).toEqual({ mocked: true });
    expect(createClientCalls).toHaveLength(1);

    const [url, key, options] = createClientCalls[0] as [string, string, any];
    expect(url).toBe(env.supabaseUrl);
    expect(key).toBe(env.supabaseServiceKey);
    expect(options.auth).toEqual({
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
  });

  it('does not register a custom Realtime WebSocket transport and wires a bounded fetch', () => {
    const [, , options] = createClientCalls[0] as [string, string, any];
    expect(options.realtime).toBeUndefined();
    expect(typeof options.global.fetch).toBe('function');
    expect(options.global.fetch).not.toBe(globalThis.fetch);
  });

  it('aborts a stalled request when the timeout elapses', async () => {
    const stalledFetch = vi.fn(
      (_input: any, init: any) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', stalledFetch);

    const boundedFetch = createSupabaseFetch(10);
    await expect(boundedFetch('https://example.supabase.co/rest/v1/users')).rejects.toThrow(
      /timed out after 10ms/,
    );
    expect(stalledFetch).toHaveBeenCalledTimes(1);
    expect(stalledFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('propagates a caller-provided abort signal to the underlying fetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: any, init: any) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal.reason));
          }),
      ),
    );

    const boundedFetch = createSupabaseFetch(5_000);
    const callerController = new AbortController();
    const pending = boundedFetch('https://example.supabase.co/rest/v1/users', {
      signal: callerController.signal,
    });
    callerController.abort(new Error('caller cancelled'));
    await expect(pending).rejects.toThrow(/caller cancelled/);
  });

  it('honours an already-aborted caller signal before issuing the request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const boundedFetch = createSupabaseFetch(5_000);
    const callerController = new AbortController();
    callerController.abort(new Error('already aborted'));

    await expect(
      boundedFetch('https://example.supabase.co/rest/v1/users', { signal: callerController.signal }),
    ).rejects.toThrow(/already aborted/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the upstream response and clears the deadline on success', async () => {
    const fetchMock = vi.fn(async (_input: any, _init: any) => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const boundedFetch = createSupabaseFetch(5_000);
    const response = await boundedFetch('https://example.supabase.co/rest/v1/users');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('uses a positive bounded default timeout', () => {
    expect(DEFAULT_SUPABASE_REQUEST_TIMEOUT_MS).toBeGreaterThan(0);
    expect(env.supabaseRequestTimeoutMs).toBeGreaterThan(0);
  });

  it('points package.json main at the compiled server entrypoint', () => {
    const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    expect(pkg.main).toBe('dist/server.js');
    expect(pkg.scripts.start).toBe('node dist/server.js');
  });
});
