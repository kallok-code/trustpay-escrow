import { describe, expect, it } from 'vitest';
import request from 'supertest';
import express from 'express';
import { apiNotFoundHandler } from '../shared/middleware/notFound.js';
import { asyncHandler, createAsyncRouter } from '../shared/middleware/asyncHandler.js';
import { correlationMiddleware } from '../shared/middleware/correlation.js';
import { AppError } from '../shared/utils/errors.js';

function buildTestApp() {
  const testApp = express();
  testApp.use(correlationMiddleware);
  const router = createAsyncRouter();

  router.get('/boom', async () => {
    throw new Error('async explosion');
  });
  router.get(
    '/middleware-boom',
    async (_req, _res, next) => {
      await Promise.resolve();
      next(new AppError('middleware rejected', 418));
    },
    async (_req, res) => {
      res.json({ unreachable: true });
    },
  );
  router.get('/plain-boom', asyncHandler(async () => {
    await Promise.resolve();
    throw new AppError('teapot', 418, 'TEAPOT');
  }));
  router.get('/ok', async (_req, res) => {
    res.json({ ok: true });
  });

  testApp.use('/test', router);
  testApp.use(
    (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const statusCode = err instanceof AppError ? err.statusCode : 500;
      return res.status(statusCode).json({ error: err.message, status: statusCode });
    },
  );
  return testApp;
}

describe('Async error forwarding (#476)', () => {
  it('forwards a rejected async controller Promise to the JSON error handler', async () => {
    const res = await request(buildTestApp()).get('/test/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'async explosion', status: 500 });
  });

  it('forwards a rejected async middleware to the error handler and skips the controller', async () => {
    const res = await request(buildTestApp()).get('/test/middleware-boom');
    expect(res.status).toBe(418);
    expect(res.body).toEqual({ error: 'middleware rejected', status: 418 });
  });

  it('keeps the explicit asyncHandler wrapper forwarding AppError status codes', async () => {
    const res = await request(buildTestApp()).get('/test/plain-boom');
    expect(res.status).toBe(418);
    expect(res.body.error).toBe('teapot');
  });

  it('does not alter successful async handlers', async () => {
    const res = await request(buildTestApp()).get('/test/ok');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('returns structured 404 JSON for unmatched /api/* routes', async () => {
    const notFoundApp = express();
    notFoundApp.use(correlationMiddleware);
    notFoundApp.use('/api', apiNotFoundHandler);
    const res = await request(notFoundApp).get('/api/nonexistent-probe');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Route not found' });
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });
});
