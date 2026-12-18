import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';

/**
 * Wraps a (possibly async) Express handler so that any thrown error or rejected
 * Promise is forwarded deterministically to `next(err)`, reaching the
 * centralized JSON error handler in `app.ts` (Express 4 does not do this natively).
 */
export function asyncHandler<Req extends Request = Request>(
  fn: (req: Req, res: Response, next: NextFunction) => unknown,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = fn(req as Req, res, next);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
}

const ROUTER_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head'] as const;

function isRouter(value: unknown): boolean {
  return typeof value === 'function' && !!(value as any).handle && Array.isArray((value as any).stack);
}

function wrapArgument(arg: unknown): unknown {
  if (Array.isArray(arg)) return arg.map(wrapArgument);
  if (isRouter(arg)) return arg;
  if (typeof arg === 'function') {
    // Error-handling middleware (4 args) must keep its arity and is not wrapped.
    if ((arg as Function).length >= 4) return arg;
    return asyncHandler(arg as any);
  }
  return arg;
}

/**
 * Drop-in replacement for `express.Router()` where every handler/middleware
 * registered on the router is wrapped with {@link asyncHandler}. This makes
 * rejected Promises from async controllers and middleware forward to `next(err)`
 * instead of hanging the request or crashing Node with an unhandled rejection.
 */
export function createAsyncRouter(): Router {
  const router = Router();
  for (const method of ROUTER_METHODS) {
    const original = (router as any)[method].bind(router);
    (router as any)[method] = (...args: unknown[]) => original(...args.map(wrapArgument));
  }
  return router;
}

export default asyncHandler;
