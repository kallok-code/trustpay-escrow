import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';

import { logger, stream, redactString } from './shared/utils/logger.js';
import { env } from './config/env.js';
import { buildOpenApiDocument, renderApiDocsHtml } from './docs/openapi.js';
import { correlationMiddleware, getRequestId } from './shared/middleware/correlation.js';
import { AppError } from './shared/utils/errors.js';
import analyticsRouter from './modules/analytics/analytics.routes.js';
import authRouter from './modules/auth/auth.routes.js';
import projectsRouter from './modules/projects/project.routes.js';
import milestonesRouter from './modules/milestones/milestone.routes.js';
import usersRouter from './modules/users/user.routes.js';
import proposalsRouter from './modules/proposals/proposal.routes.js';
import notificationsRouter from './modules/notifications/notification.routes.js';
import messageRouter from './modules/messages/message.router.js';
import disputesRouter from './modules/disputes/dispute.routes.js';
import blendRouter from './modules/blend/blend.routes.js';
import { redisCache } from './config/redis.js';

morgan.token('redacted-url', (req: any) => redactString(req.originalUrl || req.url || ''));
const MORGAN_REDACTED_COMBINED =
  ':remote-addr - :remote-user [:date[clf]] ":method :redacted-url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" :response-time ms';

export const app = express();
app.set('trust proxy', 1);

const corsOptions = {
  origin: ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3001', 'http://127.0.0.1:3001'],
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
  credentials: true,
};

app.use(correlationMiddleware);
app.use(cors(corsOptions));
app.use(cookieParser());
app.use(morgan(MORGAN_REDACTED_COMBINED, { stream }));
app.use(helmet());

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: 'Too many requests from this IP, please try again after 15 minutes',
  standardHeaders: true,
  legacyHeaders: false,
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(limiter);
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// OpenAPI 3.1 specification derived from shared Zod schemas (#482)
app.get('/api/openapi.json', (_req, res) => {
  res.json(buildOpenApiDocument());
});
if (env.nodeEnv !== 'production') {
  app.get('/api/docs', (_req, res) => {
    res.type('html').send(renderApiDocsHtml());
  });
}

// Feature Domain Module Routes
app.use('/api/analytics', analyticsRouter);
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/milestones', milestonesRouter);
app.use('/api/users', usersRouter);
app.use('/api/proposals', proposalsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/disputes', disputesRouter);
app.use('/api/blend', blendRouter);
app.use('/api', messageRouter);

// Health Check Endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    architecture: 'Modular Domain Architecture',
    cache: redisCache.isReady() ? 'connected' : 'bypassed',
    message: 'TrustPay Escrow API is running securely'
  });
});

// Centralized Catch-All Error Handler Middleware
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  const requestId = getRequestId();
  const statusCode = err instanceof AppError ? err.statusCode : err.status || err.statusCode || 500;
  logger.error(`Unhandled error: ${err.message}`, {
    requestId,
    statusCode,
    stack: err.stack,
  });

  if (statusCode < 500) {
    return res.status(statusCode).json({
      error: err.message || 'Bad request',
      ...(err.details !== undefined ? { details: err.details } : {}),
      ...(requestId ? { requestId } : {}),
    });
  }

  if (process.env.NODE_ENV === 'production') {
    return res.status(statusCode).json({
      error: 'Internal server error',
      ...(requestId ? { requestId } : {}),
    });
  }

  return res.status(statusCode).json({
    error: err.message || 'Something went wrong on the server!',
    details: err.type || err.name || 'ServerError',
    ...(requestId ? { requestId } : {}),
  });
});
