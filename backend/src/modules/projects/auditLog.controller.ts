import { Response } from 'express';
import { AuthenticatedRequest } from '../../shared/middleware/auth.js';
import { logger } from '../../shared/utils/logger.js';
import { getProjectParticipants, isPlatformArbiter } from '../../shared/utils/projectAccess.js';
import { getProjectAuditLog } from '../../services/auditLog.service.js';

/**
 * GET /api/projects/:id/audit-log
 * Returns the append-only hash-chained audit trail for a project plus a `chainValid` integrity flag.
 * Private projects are hidden (404) from anyone who is not a participant or platform arbiter.
 */
export const getProjectAuditLogHandler = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const projectId = String(req.params.id);
    const participants = await getProjectParticipants(projectId, ['visibility']);
    if (!participants) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const visibility = String(participants.project.visibility || 'public').toLowerCase();
    if (visibility === 'private') {
      const caller = req.user?.stellar_address?.trim().toUpperCase();
      const isParticipant = Boolean(caller && participants.participantAddresses.includes(caller));
      if (!isParticipant && !isPlatformArbiter(req.user?.role)) {
        // Hide existence of private projects from unauthorized callers.
        res.setHeader('Cache-Control', 'private, no-store');
        return res.status(404).json({ error: 'Project not found' });
      }
      res.setHeader('Cache-Control', 'private, no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=30');
    }

    const log = await getProjectAuditLog(projectId);
    return res.json(log);
  } catch (err: any) {
    logger.error('Unexpected error fetching project audit log:', err);
    return res.status(500).json({ error: 'Failed to fetch audit log' });
  }
};
