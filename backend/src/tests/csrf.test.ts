import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { env } from '../config/env.js';
import { authenticate } from '../shared/middleware/auth.js';
import {
  CSRF_COOKIE_NAME,
  CSRF_ERROR_MESSAGE,
  DEFAULT_ALLOWED_ORIGINS,
  createCsrfProtection,
  normalizeOrigin,
  resolveAllowedOrigins,
  setCsrfCookie,
} from '../shared/middleware/csrf.js';

const TRUSTED_ORIGIN = 'http://localhost:3000';
const ALLOWED_ORIGINS = [TRUSTED_ORIGIN];

const sessionToken = jwt.sign(
  { sub: 'GCLIENTADDRESS', role: 'client', is_client: true, is_freelancer: true },
  env.jwtSecret,
  { expiresIn: '1h' },
);
const sessionCookie = `token=${sessionToken}`;

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(createCsrfProtection({ allowedOrigins: ALLOWED_ORIGINS }));

  app.get('/api/auth/me', authenticate, (req: any, res) => res.json({ user: req.user }));
  app.all('/api/mutate', authenticate, (req: any, res) =>
    res.json({ ok: true, method: req.method, user: req.user }),
  );
  app.get('/api/csrf', (_req, res) => {
    const token = setCsrfCookie(res, false);
    res.json({ token });
  });
  return app;
}

const app = buildApp();

describe('CSRF protection on cookie-authenticated mutating endpoints (#480)', () => {
  it.each(['post', 'put', 'patch', 'delete'] as const)(
    'blocks a cookie-authenticated %s from an untrusted Origin with 403',
    async (method) => {
      const res = await request(app)
        [method]('/api/mutate')
        .set('Cookie', sessionCookie)
        .set('Origin', 'https://evil.example')
        .send({ hacked: true });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: CSRF_ERROR_MESSAGE });
    },
  );

  it('allows a cookie-authenticated JSON POST from a trusted Origin', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('Content-Type', 'application/json')
      .send({ hello: 'world' });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.user.stellar_address).toBe('GCLIENTADDRESS');
  });

  it('accepts a JSON content type with parameters or a +json suffix', async () => {
    const withCharset = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('Content-Type', 'application/json; charset=utf-8')
      .send('{"a":1}');
    expect(withCharset.status).toBe(200);

    const vendorJson = await request(app)
      .patch('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('Content-Type', 'application/vnd.api+json')
      .send('{"a":1}');
    expect(vendorJson.status).toBe(200);
  });

  it('does not block API clients authenticating with an explicit Authorization Bearer header', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Authorization', `Bearer ${sessionToken}`)
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'text/plain')
      .send('not-json');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('falls back to Referer when Origin is absent and accepts a trusted Referer', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Referer', `${TRUSTED_ORIGIN}/projects/123`)
      .set('Content-Type', 'application/json')
      .send({ a: 1 });

    expect(res.status).toBe(200);
  });

  it('rejects an untrusted Referer when Origin is absent', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Referer', 'https://evil.example/attack')
      .set('Content-Type', 'application/json')
      .send({ a: 1 });

    expect(res.status).toBe(403);
  });

  it('rejects an opaque Origin: null even when Referer is trusted', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', 'null')
      .set('Referer', `${TRUSTED_ORIGIN}/projects`)
      .set('Content-Type', 'application/json')
      .send({ a: 1 });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: CSRF_ERROR_MESSAGE });
  });

  it('rejects cookie-authenticated mutations with neither Origin nor Referer', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Content-Type', 'application/json')
      .send({ a: 1 });

    expect(res.status).toBe(403);
  });

  it('rejects a simple form POST from a trusted Origin without script headers', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('amount=1000&to=attacker');

    expect(res.status).toBe(403);
  });

  it('accepts X-Requested-With: XMLHttpRequest from a trusted Origin', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Content-Type', 'text/plain')
      .send('payload');

    expect(res.status).toBe(200);
  });

  it('rejects a non-XMLHttpRequest X-Requested-With value', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('X-Requested-With', 'fetch')
      .set('Content-Type', 'text/plain')
      .send('payload');

    expect(res.status).toBe(403);
  });

  it('accepts a matching double-submit X-CSRF-Token header and csrf_token cookie', async () => {
    const csrfToken = 'csrf-token-abc123';
    const res = await request(app)
      .post('/api/mutate')
      .set('Cookie', [`${sessionCookie}`, `${CSRF_COOKIE_NAME}=${csrfToken}`])
      .set('Origin', TRUSTED_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .set('Content-Type', 'text/plain')
      .send('payload');

    expect(res.status).toBe(200);
  });

  it('rejects a mismatched or missing double-submit token', async () => {
    const mismatched = await request(app)
      .post('/api/mutate')
      .set('Cookie', [`${sessionCookie}`, `${CSRF_COOKIE_NAME}=expected`])
      .set('Origin', TRUSTED_ORIGIN)
      .set('X-CSRF-Token', 'forged')
      .set('Content-Type', 'text/plain')
      .send('payload');
    expect(mismatched.status).toBe(403);

    const missingCookie = await request(app)
      .post('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN)
      .set('X-CSRF-Token', 'forged')
      .set('Content-Type', 'text/plain')
      .send('payload');
    expect(missingCookie.status).toBe(403);
  });

  it('allows bodyless authFetch-style PATCH and DELETE from a trusted Origin', async () => {
    const patchRes = await request(app)
      .patch('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN);
    expect(patchRes.status).toBe(200);

    const deleteRes = await request(app)
      .delete('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', TRUSTED_ORIGIN);
    expect(deleteRes.status).toBe(200);
  });

  it('still blocks bodyless mutations from an untrusted Origin', async () => {
    const res = await request(app)
      .delete('/api/mutate')
      .set('Cookie', sessionCookie)
      .set('Origin', 'https://evil.example');

    expect(res.status).toBe(403);
  });

  it('ignores safe methods even with an untrusted Origin', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', sessionCookie)
      .set('Origin', 'https://evil.example');

    expect(res.status).toBe(200);
  });

  it('ignores cookie-authenticated unsafe requests that carry no session cookie', async () => {
    const res = await request(app)
      .post('/api/mutate')
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send({ anonymous: true });

    // Reaches authenticate, which rejects with 401 rather than the CSRF 403.
    expect(res.status).toBe(401);
  });

  it('issues a readable csrf_token cookie that clients can echo back', async () => {
    const res = await request(app).get('/api/csrf');
    expect(res.status).toBe(200);
    const setCookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [] as any);
    const csrfCookie = setCookie.find((c: string) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
    expect(csrfCookie).toBeDefined();
    expect(csrfCookie).toContain('SameSite=Lax');
    expect(csrfCookie).not.toMatch(/HttpOnly/i);
    expect(res.body.token).toBeTruthy();
  });
});

describe('CSRF allowlist resolution (#480)', () => {
  it('normalizes origins and rejects non-http schemes', () => {
    expect(normalizeOrigin('https://Example.com:443/path?x=1')).toBe('https://example.com');
    expect(normalizeOrigin('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(normalizeOrigin('null')).toBeNull();
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
  });

  it('parses CORS_ORIGINS into a deduplicated allowlist', () => {
    expect(resolveAllowedOrigins('https://app.example.com, https://app.example.com/, invalid')).toEqual([
      'https://app.example.com',
    ]);
  });

  it('falls back to the built-in localhost origins when CORS_ORIGINS is unset', () => {
    expect(resolveAllowedOrigins(undefined)).toEqual(DEFAULT_ALLOWED_ORIGINS);
    expect(resolveAllowedOrigins('   ')).toEqual(DEFAULT_ALLOWED_ORIGINS);
  });
});
