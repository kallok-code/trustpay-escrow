import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';

/**
 * Server-side Supabase client.
 *
 * The backend uses the `service_role` key from a trusted Node.js process, so the
 * client is configured for stateless, non-interactive usage:
 *  - `persistSession: false` avoids reading/writing session state to storage
 *    (which would bleed between requests in a shared singleton),
 *  - `autoRefreshToken: false` disables background refresh timers that would
 *    otherwise keep the event loop alive and refresh a service-role token,
 *  - `detectSessionInUrl: false` skips browser-only URL session detection.
 *
 * Realtime is not used by the backend, so no custom WebSocket transport is
 * registered. All HTTP calls go through a bounded fetch wrapper so a stalled
 * Supabase request cannot hang a request handler indefinitely.
 */

export const DEFAULT_SUPABASE_REQUEST_TIMEOUT_MS = 15_000;

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

/**
 * Wraps the global fetch with a request deadline. The timeout aborts the
 * underlying request via an AbortController; a caller-provided `signal` is
 * still honoured and linked to the same controller.
 */
export function createSupabaseFetch(
  timeoutMs: number = DEFAULT_SUPABASE_REQUEST_TIMEOUT_MS,
): typeof fetch {
  return (async (input: FetchInput, init?: FetchInit): Promise<Response> => {
    const controller = new AbortController();
    const externalSignal = init?.signal ?? undefined;

    if (externalSignal?.aborted) {
      throw externalSignal.reason ?? new DOMException('The operation was aborted', 'AbortError');
    }

    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(
      () => controller.abort(new Error(`Supabase request timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );

    try {
      return await fetch(input, { ...(init ?? {}), signal: controller.signal });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }) as typeof fetch;
}

export const supabase = createClient(env.supabaseUrl, env.supabaseServiceKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
  global: {
    fetch: createSupabaseFetch(env.supabaseRequestTimeoutMs),
  },
});
