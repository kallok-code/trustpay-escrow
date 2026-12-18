import { createAsyncRouter } from '../../shared/middleware/asyncHandler.js';
import { Router } from 'express';
import { authenticate } from '../../shared/middleware/auth.js';
import { addEvidence, createDispute, getDisputeById, listDisputes, resolveDispute } from './dispute.controller.js';

const router = createAsyncRouter();

// Every dispute endpoint requires a SEP-0010 session; per-project RBAC is enforced in the handlers.
router.use(authenticate);

router.post('/', createDispute);
router.get('/', listDisputes);
router.get('/:id', getDisputeById);
router.post('/:id/evidence', addEvidence);
router.patch('/:id/resolve', resolveDispute);

export default router;
