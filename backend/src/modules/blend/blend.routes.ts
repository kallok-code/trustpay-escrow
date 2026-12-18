import { createAsyncRouter } from '../../shared/middleware/asyncHandler.js';
import { Router, Request, Response } from 'express';
import { getBlendPools } from './blend.service.js';
import { env } from '../../config/env.js';
import { logger } from '../../shared/utils/logger.js';

const router = createAsyncRouter();

/**
 * GET /api/blend/pools
 * Returns cached Blend Protocol pool APY, utilization, contract address, and supported token metadata.
 */
router.get('/pools', async (_req: Request, res: Response) => {
  try {
    const { payload, cached } = await getBlendPools();
    const ttl = Math.max(1, env.blendCacheTtlSeconds || 300);
    res.setHeader('Cache-Control', `public, max-age=${ttl}`);
    res.setHeader('X-Cache', cached ? 'HIT' : 'MISS');
    return res.status(200).json({
      ...payload,
      cached,
    });
  } catch (err: any) {
    logger.error('Unexpected error in GET /api/blend/pools:', err);
    return res.status(500).json({ error: 'Failed to retrieve Blend pool rates' });
  }
});

export default router;
