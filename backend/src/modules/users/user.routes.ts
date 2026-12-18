import { createAsyncRouter } from '../../shared/middleware/asyncHandler.js';
import { Router } from 'express';
import {
  connectWallet,
  getNotificationPreferences,
  updateNotificationPreferences,
} from './user.controller.js';
import { getUserReputation } from '../reviews/review.controller.js';
import { authenticate } from '../../shared/middleware/auth.js';

const router = createAsyncRouter();

router.post('/connect', connectWallet);
router.get('/me/notification-preferences', authenticate, getNotificationPreferences);
router.put('/me/notification-preferences', authenticate, updateNotificationPreferences);

// Public reputation scorecard (#356)
router.get('/:address/reputation', getUserReputation);

export default router;
