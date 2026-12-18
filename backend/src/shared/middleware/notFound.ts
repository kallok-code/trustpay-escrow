import type { Request, Response } from 'express';

/**
 * Structured 404 handler for unmatched `/api/*` routes so clients receive JSON
 * (`{ error: 'Route not found' }`) instead of the default Express HTML page.
 */
export function apiNotFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'Route not found' });
}
