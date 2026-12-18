/**
 * Canonical backend API base URL resolution.
 *
 * Kept in its own dependency-free module so components, hooks and stores can
 * import it without creating a cycle with `@/lib/api` (which imports the
 * wallet store and SEP-0010 auth).
 */

export const DEFAULT_API_BASE_URL = 'http://localhost:3001';

/** Removes trailing slashes so callers can safely append `/api/...`. */
export function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Returns the configured API origin without a trailing slash.
 * Falls back to the local backend only when `NEXT_PUBLIC_API_URL` is unset
 * or blank. This is the single place the localhost fallback may live.
 */
export function getApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.NEXT_PUBLIC_API_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return stripTrailingSlashes(configured.trim());
  }
  return DEFAULT_API_BASE_URL;
}

/** Joins the API base URL with an absolute API path (e.g. `/api/projects`). */
export function buildApiUrl(path: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = getApiBaseUrl(env);
  if (!path) return base;
  return path.startsWith('/') ? `${base}${path}` : `${base}/${path}`;
}
