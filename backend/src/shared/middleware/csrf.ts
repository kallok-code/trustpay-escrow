import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';

/**
 * CSRF protection for cookie-authenticated mutating requests (#480).
 *
 * Session cookies are ambient credentials: the browser attaches them to any
 * request, including cross-site ones. This middleware therefore enforces two
 * independent conditions on unsafe methods (POST/PUT/PATCH/DELETE) whenever a
 * session cookie is present:
 *
 *  1. The request Origin (or Referer fallback when Origin is absent) must
 *     exactly match the CORS allowlist. An explicit `Origin: null` is treated
 *     as untrusted and never falls back to Referer.
 *  2. The request must prove it was issued by a script rather than a simple
 *     HTML form: `Content-Type: application/json` (or `+json`), or
 *     `X-Requested-With: XMLHttpRequest`, or a valid double-submit
 *     `X-CSRF-Token` matching the readable `csrf_token` cookie.
 *     Bodyless requests (no Content-Type, no payload) are accepted once the
 *     Origin is trusted: HTML forms always attach a Content-Type, so a
 *     content-type-less request can only come from fetch/XHR (which cannot
 *     cross origins without CORS approval) or same-origin clients such as the
 *     frontend `authFetch` PATCH/DELETE helpers.
 *
 * Requests authenticated explicitly with `Authorization: Bearer <jwt>` (and
 * no session cookie) are not affected, and `authenticate` prefers the cookie
 * when both are present, so the guard also covers that case.
 */

export const CSRF_ERROR_MESSAGE = 'CSRF validation failed';
export const CSRF_COOKIE_NAME = 'csrf_token';
export const CSRF_HEADER_NAME = 'x-csrf-token';
export const CSRF_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE_NAMES = ['token', 'trustpay_session'] as const;
export const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

/** Default browser origins kept in sync with the backend CORS configuration. */
export const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
];

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readCookie(req: Request, name: string): string | undefined {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  if (!cookies || typeof cookies !== 'object') return undefined;
  const value = cookies[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Normalizes a URL or origin string to its serialized origin (`scheme://host[:port]`). */
export function normalizeOrigin(value: string | undefined | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the allowlist from `CORS_ORIGINS` (comma-separated) when set,
 * falling back to the built-in localhost development origins.
 */
export function resolveAllowedOrigins(raw: string | undefined = process.env.CORS_ORIGINS): string[] {
  if (raw && raw.trim()) {
    const parsed = raw
      .split(',')
      .map((entry) => normalizeOrigin(entry))
      .filter((entry): entry is string => Boolean(entry));
    if (parsed.length > 0) return Array.from(new Set(parsed));
  }
  return [...DEFAULT_ALLOWED_ORIGINS];
}

export function hasSessionCookie(req: Request): boolean {
  return SESSION_COOKIE_NAMES.some((name) => Boolean(readCookie(req, name)));
}

/**
 * Returns the request origin. An explicit Origin header is authoritative
 * (including the opaque `null` value, which yields null and is rejected);
 * Referer is only consulted when Origin is absent.
 */
export function getRequestOrigin(req: Request): string | null {
  const origin = firstHeader(req.headers.origin);
  if (origin !== undefined) return normalizeOrigin(origin);
  const referer = firstHeader(req.headers.referer);
  if (referer !== undefined) return normalizeOrigin(referer);
  return null;
}

export function hasJsonContentType(req: Request): boolean {
  const contentType = firstHeader(req.headers['content-type']);
  if (!contentType) return false;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  return mime === 'application/json' || mime.endsWith('+json');
}

export function hasRequestedWithHeader(req: Request): boolean {
  const value = firstHeader(req.headers['x-requested-with']);
  return typeof value === 'string' && value.trim().toLowerCase() === 'xmlhttprequest';
}

export function hasValidDoubleSubmitToken(req: Request): boolean {
  const headerToken = firstHeader(req.headers[CSRF_HEADER_NAME]);
  const cookieToken = readCookie(req, CSRF_COOKIE_NAME);
  if (!headerToken || !cookieToken) return false;
  const headerBuf = Buffer.from(headerToken, 'utf8');
  const cookieBuf = Buffer.from(cookieToken, 'utf8');
  if (headerBuf.length !== cookieBuf.length) return false;
  return timingSafeEqual(headerBuf, cookieBuf);
}

export function isBodylessRequest(req: Request): boolean {
  const contentType = firstHeader(req.headers['content-type']);
  if (contentType && contentType.trim() !== '') return false;
  const transferEncoding = firstHeader(req.headers['transfer-encoding']);
  if (transferEncoding && transferEncoding.trim() !== '') return false;
  const contentLength = firstHeader(req.headers['content-length']);
  if (contentLength !== undefined && contentLength.trim() !== '' && contentLength.trim() !== '0') {
    return false;
  }
  return true;
}

export interface CsrfProtectionOptions {
  allowedOrigins?: Iterable<string>;
}

export type CsrfMiddleware = (req: Request, res: Response, next: NextFunction) => void | Response;

export function createCsrfProtection(options: CsrfProtectionOptions = {}): CsrfMiddleware {
  const allowed = new Set(
    Array.from(options.allowedOrigins ?? resolveAllowedOrigins())
      .map((origin) => normalizeOrigin(origin))
      .filter((origin): origin is string => Boolean(origin)),
  );

  return function csrfProtection(req: Request, res: Response, next: NextFunction) {
    try {
      const method = req.method.toUpperCase();
      if (SAFE_METHODS.has(method) || !UNSAFE_METHODS.has(method)) return next();

      // No session cookie means the request is anonymous or authenticates with an
      // explicit Authorization: Bearer header, which browsers do not attach ambiently.
      if (!hasSessionCookie(req)) return next();

      const requestOrigin = getRequestOrigin(req);
      if (!requestOrigin || !allowed.has(requestOrigin)) {
        return res.status(403).json({ error: CSRF_ERROR_MESSAGE });
      }

      const hasScriptSignal =
        hasJsonContentType(req) ||
        hasRequestedWithHeader(req) ||
        hasValidDoubleSubmitToken(req) ||
        isBodylessRequest(req);

      if (!hasScriptSignal) {
        return res.status(403).json({ error: CSRF_ERROR_MESSAGE });
      }

      return next();
    } catch {
      return res.status(403).json({ error: CSRF_ERROR_MESSAGE });
    }
  };
}

/** Default instance configured from the environment/CORS allowlist. */
export const csrfProtection = createCsrfProtection();

/**
 * Issues a readable (non-HttpOnly) random CSRF token cookie so browser clients
 * can echo it back via `X-CSRF-Token` (double-submit validation).
 */
export function setCsrfCookie(
  res: Response,
  secure: boolean = env.nodeEnv === 'production',
): string {
  const token = randomBytes(32).toString('base64url');
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false,
    secure,
    sameSite: 'lax',
    maxAge: CSRF_COOKIE_MAX_AGE_MS,
    path: '/',
  });
  return token;
}

export function clearCsrfCookie(
  res: Response,
  secure: boolean = env.nodeEnv === 'production',
): void {
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure,
    sameSite: 'lax',
    path: '/',
  });
}

export default csrfProtection;
