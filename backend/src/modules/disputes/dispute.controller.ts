import { Response } from 'express';
import { supabase } from '../../config/supabase.js';
import { AuthenticatedRequest } from '../../shared/middleware/auth.js';
import { invalidateCache } from '../../shared/middleware/cache.js';
import { logger } from '../../shared/utils/logger.js';
import {
  auditDenied,
  getProjectParticipants,
  getProjectRoles,
  isPlatformArbiter,
  isUserAuthorizedForProject,
  ProjectParticipantsInfo,
} from '../../shared/utils/projectAccess.js';
import { createDisputeSchema, disputeEvidenceSchema, resolveDisputeSchema } from '../../shared/utils/validators.js';
import { notifyDisputeParties } from './dispute.service.js';
import { recordAuditEvent } from '../../services/auditLog.service.js';

const UNIQUE_VIOLATION = '23505';

function forbid(
  req: AuthenticatedRequest,
  res: Response,
  action: string,
  resource: string,
  resourceId: string,
  reason: string
) {
  auditDenied({ action, actor: req.user?.stellar_address, resource, resourceId, reason });
  return res.status(403).json({ error: `Forbidden: ${reason}` });
}

function fail(res: Response, context: string, err: unknown) {
  logger.error(`${context}:`, err);
  return res.status(500).json({ error: context });
}

/** Loads a dispute with its project participants, or answers the request with 404/500. */
async function loadDispute(
  id: string,
  res: Response
): Promise<{ dispute: any; participants: ProjectParticipantsInfo } | null> {
  const { data: dispute, error } = await supabase.from('disputes').select('*').eq('id', id).maybeSingle();
  // 22P02: the id is not a UUID, so it cannot exist
  if (error && error.code !== '22P02') {
    fail(res, 'Failed to load dispute', error);
    return null;
  }
  const participants = dispute ? await getProjectParticipants(dispute.project_id, ['status']) : null;
  if (!dispute || !participants) {
    res.status(404).json({ error: 'Dispute not found' });
    return null;
  }
  return { dispute, participants };
}

/** POST /api/disputes: the project's client or freelancer opens a dispute. */
export const createDispute = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const validation = createDisputeSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Validation failed', details: validation.error.issues });
    }
    const { project_id, milestone_id, reason } = validation.data;
    const actor = req.user!.stellar_address;

    const participants = await getProjectParticipants(project_id, ['status']);
    if (!participants) return res.status(404).json({ error: 'Project not found' });

    const roles = getProjectRoles(actor, participants);
    if (!roles.includes('client') && !roles.includes('freelancer')) {
      return forbid(req, res, 'dispute.create', 'project', project_id, 'only the project client or freelancer may open a dispute');
    }

    const status = participants.project.status;
    if (status !== 'in_progress' && status !== 'disputed') {
      return res.status(409).json({ error: `A dispute cannot be opened while the project is '${status}'` });
    }

    if (milestone_id) {
      const { data: milestone, error } = await supabase
        .from('milestones')
        .select('id')
        .eq('id', milestone_id)
        .eq('project_id', project_id)
        .maybeSingle();
      if (error && error.code !== '22P02') return fail(res, 'Failed to create dispute', error);
      if (!milestone) return res.status(400).json({ error: 'milestone_id does not belong to this project' });
    }

    const { data: existing, error: existingError } = await supabase
      .from('disputes')
      .select('id, status')
      .eq('project_id', project_id);
    if (existingError) return fail(res, 'Failed to create dispute', existingError);

    const open = (existing || []).find((d: any) => d.status === 'open');
    if (open) {
      return res.status(409).json({ error: 'This project already has an open dispute', dispute_id: open.id });
    }
    // Ruled on, but still 'disputed': the ruling is waiting for on-chain settlement.
    if (status === 'disputed' && existing && existing.length > 0) {
      return res.status(409).json({ error: 'This dispute was already ruled on and is awaiting on-chain settlement' });
    }

    const { data: dispute, error } = await supabase
      .from('disputes')
      .insert([
        {
          project_id,
          milestone_id: milestone_id || null,
          raised_by: roles.includes('client') ? participants.clientAddress : participants.freelancerAddress,
          reason,
          status: 'open',
        },
      ])
      .select('*')
      .single();
    if (error?.code === UNIQUE_VIOLATION) {
      return res.status(409).json({ error: 'This project already has an open dispute' });
    }
    if (error || !dispute) return fail(res, 'Failed to create dispute', error);

    // Same in_progress -> disputed transition either party may make via PATCH /api/projects/:id.
    // The indexer applies it as well once project.disputed is seen, so a failure here is not fatal.
    if (status === 'in_progress') {
      const { error: statusError } = await supabase
        .from('projects')
        .update({ status: 'disputed' })
        .eq('id', project_id)
        .eq('status', 'in_progress');
      if (statusError) logger.warn(`Could not mark project ${project_id} as disputed:`, statusError);
      await invalidateCache(['cache:/api/projects*']);
    }

    await notifyDisputeParties(participants, dispute, {
      type: 'dispute_opened',
      title: 'Dispute Opened ⚖️',
      message: `A dispute was opened on '${participants.project.title}': ${reason.slice(0, 200)}`,
      sender: actor,
    });

    await recordAuditEvent({
      projectId: project_id,
      actorAddress: actor,
      action: 'dispute.opened',
      metadata: {
        dispute_id: dispute.id,
        milestone_id: dispute.milestone_id ?? null,
        reason,
      },
    });

    return res.status(201).json({ message: 'Dispute opened successfully', dispute: { ...dispute, evidence: [] } });
  } catch (err) {
    return fail(res, 'Failed to create dispute', err);
  }
};

/**
 * GET /api/disputes?status=open|resolved&page=&limit=
 * Platform arbiters see the whole queue; everyone else sees disputes on projects they take part in,
 * including those they are the assigned arbiter of.
 */
export const listDisputes = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page), 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(String(req.query.limit), 10) || 20));
    const status = req.query.status;
    if (status !== undefined && status !== 'open' && status !== 'resolved') {
      return res.status(400).json({ error: "status must be 'open' or 'resolved'" });
    }

    let projectIds: string[] | null = null;
    if (!isPlatformArbiter(req.user?.role)) {
      const { data: user, error: userError } = await supabase
        .from('users')
        .select('id')
        .eq('stellar_address', req.user!.stellar_address)
        .maybeSingle();
      if (userError) return fail(res, 'Failed to list disputes', userError);

      projectIds = [];
      if (user) {
        const { data: projects, error: projectsError } = await supabase
          .from('projects')
          .select('id')
          .or(`client_id.eq.${user.id},freelancer_id.eq.${user.id},arbiter_id.eq.${user.id}`);
        if (projectsError) return fail(res, 'Failed to list disputes', projectsError);
        projectIds = (projects || []).map((p: any) => p.id);
      }
    }

    let disputes: any[] = [];
    let total = 0;
    if (projectIds === null || projectIds.length > 0) {
      let query = supabase
        .from('disputes')
        .select('*, project:project_id(id, title, status, budget, token, project_id_onchain)', { count: 'exact' });
      if (projectIds) query = query.in('project_id', projectIds);
      if (status) query = query.eq('status', status);

      const offset = (page - 1) * limit;
      const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) return fail(res, 'Failed to list disputes', error);
      disputes = data || [];
      total = count ?? disputes.length;
    }

    return res.json({
      disputes,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    return fail(res, 'Failed to list disputes', err);
  }
};

/** GET /api/disputes/:id: visible to project participants and platform arbiters. */
export const getDisputeById = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const id = String(req.params.id);
    const loaded = await loadDispute(id, res);
    if (!loaded) return;
    const { dispute, participants } = loaded;

    if (!isUserAuthorizedForProject(req.user!.stellar_address, req.user!.role, participants)) {
      return forbid(req, res, 'dispute.read', 'dispute', id, 'you are not a participant or arbiter of this dispute');
    }

    const { data: evidence, error } = await supabase
      .from('dispute_evidence')
      .select('*')
      .eq('dispute_id', id)
      .order('created_at', { ascending: true });
    if (error) return fail(res, 'Failed to load dispute evidence', error);

    return res.json({
      dispute: {
        ...dispute,
        project: {
          id: participants.project.id,
          title: participants.project.title,
          status: participants.project.status,
          client_address: participants.clientAddress || null,
          freelancer_address: participants.freelancerAddress || null,
          arbiter_address: participants.arbiterAddress || null,
        },
        evidence: evidence || [],
      },
    });
  } catch (err) {
    return fail(res, 'Failed to load dispute', err);
  }
};

/** POST /api/disputes/:id/evidence: either disputing party attaches evidence metadata. */
export const addEvidence = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const id = String(req.params.id);
    const validation = disputeEvidenceSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Validation failed', details: validation.error.issues });
    }

    const loaded = await loadDispute(id, res);
    if (!loaded) return;
    const { dispute, participants } = loaded;
    const actor = req.user!.stellar_address;

    const roles = getProjectRoles(actor, participants);
    if (!roles.includes('client') && !roles.includes('freelancer')) {
      return forbid(req, res, 'dispute.evidence', 'dispute', id, 'only the project client or freelancer may submit evidence');
    }
    if (dispute.status !== 'open') {
      return res.status(409).json({ error: 'Evidence can only be added while the dispute is open' });
    }

    const { data: evidence, error } = await supabase
      .from('dispute_evidence')
      .insert([{ dispute_id: id, submitted_by: actor, ...validation.data }])
      .select('*')
      .single();
    if (error || !evidence) return fail(res, 'Failed to store evidence', error);

    await notifyDisputeParties(participants, dispute, {
      type: 'dispute_evidence',
      title: 'New Dispute Evidence 📎',
      message: `'${validation.data.file_name}' was added to the dispute on '${participants.project.title}'.`,
      sender: actor,
    });

    await recordAuditEvent({
      projectId: dispute.project_id ?? dispute.projectId ?? (participants.project as any).id,
      actorAddress: actor,
      action: 'dispute.evidence_added',
      metadata: {
        dispute_id: id,
        evidence_id: evidence.id,
        file_name: evidence.file_name ?? validation.data.file_name,
        content_hash: evidence.content_hash ?? null,
      },
    });

    return res.status(201).json({ message: 'Evidence submitted successfully', evidence });
  } catch (err) {
    return fail(res, 'Failed to store evidence', err);
  }
};

/**
 * PATCH /api/disputes/:id/resolve: records the arbiter's ruling and rationale.
 * Funds only move on-chain, so the project stays 'disputed' until the indexer sees the settlement.
 */
export const resolveDispute = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const id = String(req.params.id);
    const validation = resolveDisputeSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Validation failed', details: validation.error.issues });
    }

    const loaded = await loadDispute(id, res);
    if (!loaded) return;
    const { participants } = loaded;
    const actor = req.user!.stellar_address;

    const roles = getProjectRoles(actor, participants);
    // A platform arbiter must not rule on a dispute they are a party to.
    if (roles.includes('client') || roles.includes('freelancer')) {
      return forbid(req, res, 'dispute.resolve', 'dispute', id, 'a party to the dispute may not resolve it');
    }
    if (!roles.includes('arbiter') && !isPlatformArbiter(req.user!.role)) {
      return forbid(req, res, 'dispute.resolve', 'dispute', id, 'only an authorized arbiter may resolve a dispute');
    }

    // Filtering on 'open' makes concurrent rulings (or an indexed settlement) resolve exactly once.
    const { data: resolved, error } = await supabase
      .from('disputes')
      .update({
        status: 'resolved',
        resolution_details: validation.data.resolution_details,
        resolved_by: actor,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('status', 'open')
      .select('*')
      .maybeSingle();
    if (error) return fail(res, 'Failed to resolve dispute', error);
    if (!resolved) return res.status(409).json({ error: 'Dispute is already resolved' });

    await notifyDisputeParties(participants, resolved, {
      type: 'dispute_resolved',
      title: 'Dispute Ruling Issued ⚖️',
      message: `An arbiter ruled on the dispute for '${participants.project.title}'.`,
      sender: actor,
    });

    await recordAuditEvent({
      projectId: resolved.project_id ?? (participants.project as any).id ?? '',
      actorAddress: actor,
      action: 'dispute.resolved',
      metadata: {
        dispute_id: id,
        resolution_details: validation.data.resolution_details,
        resolved_by: actor,
      },
    });

    return res.json({ message: 'Dispute resolved successfully', dispute: resolved });
  } catch (err) {
    return fail(res, 'Failed to resolve dispute', err);
  }
};
