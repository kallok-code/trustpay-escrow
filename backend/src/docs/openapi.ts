import { z } from 'zod';
import {
  counterOfferSchema,
  createDisputeSchema,
  disputeEvidenceSchema,
  milestoneArraySchema,
  presignedUploadSchema,
  projectSchema,
  proposalSchema,
  requestRevisionSchema,
  resolveDisputeSchema,
  reviewSchema,
  updateMilestoneStatusSchema,
  updateProjectSchema,
  updateProposalStatusSchema,
} from '../shared/utils/validators.js';

/**
 * OpenAPI 3.1 document generated directly from the shared Zod validators (#482).
 *
 * Request body schemas are never hand-written YAML: they come from `z.toJSONSchema` over
 * `shared/utils/validators.ts` (JSON Schema 2020-12, which is what OpenAPI 3.1 uses).
 */

type JsonRecord = Record<string, any>;

/** Converts a Zod schema into a JSON Schema 2020-12 fragment suitable for components.schemas. */
function toComponentSchema(schema: z.ZodType): JsonRecord {
  try {
    const json = z.toJSONSchema(schema as any, {
      target: 'draft-2020-12',
      io: 'input',
      unrepresentable: 'any',
    }) as JsonRecord;
    delete json.$schema;
    return json;
  } catch {
    // A schema the converter cannot represent still gets a valid (blank) component entry.
    return { type: 'object' };
  }
}

const milestoneCreateSchema = z.object({
  projectId: z.string().min(1),
  milestones: milestoneArraySchema,
});

const authVerifySchema = z.object({
  transaction: z.string().min(1),
  email: z.string().email().optional(),
});

const connectWalletSchema = z.object({
  stellar_address: z.string().min(1),
  email: z.string().email().optional(),
});

const notificationPreferencesSchema = z.object({
  intervals: z.record(z.string(), z.boolean()).optional(),
  channels: z.record(z.string(), z.boolean()).optional(),
  telegramChatId: z.string().optional(),
  email: z.string().optional(),
});

const fieldMap = (obj: JsonRecord): JsonRecord =>
  (obj?.properties as JsonRecord) || {};

export function buildComponentSchemas(): Record<string, JsonRecord> {
  return {
    ProjectCreateRequest: toComponentSchema(projectSchema),
    ProjectUpdateRequest: toComponentSchema(updateProjectSchema),
    MilestoneListCreateRequest: toComponentSchema(milestoneCreateSchema),
    MilestoneStatusUpdateRequest: toComponentSchema(updateMilestoneStatusSchema),
    MilestoneRevisionRequest: toComponentSchema(requestRevisionSchema),
    ProposalCreateRequest: toComponentSchema(proposalSchema),
    ProposalStatusUpdateRequest: toComponentSchema(updateProposalStatusSchema),
    ProposalCounterOfferRequest: toComponentSchema(counterOfferSchema),
    ReviewCreateRequest: toComponentSchema(reviewSchema),
    DisputeCreateRequest: toComponentSchema(createDisputeSchema),
    DisputeEvidenceRequest: toComponentSchema(disputeEvidenceSchema),
    DisputeResolveRequest: toComponentSchema(resolveDisputeSchema),
    PresignedUploadRequest: toComponentSchema(presignedUploadSchema),
    AuthVerifyRequest: toComponentSchema(authVerifySchema),
    ConnectWalletRequest: toComponentSchema(connectWalletSchema),
    NotificationPreferencesUpdateRequest: toComponentSchema(notificationPreferencesSchema),
    ErrorResponse: {
      type: 'object',
      properties: { error: { type: 'string' } },
      required: ['error'],
    },
  };
}

/** Resolves a component schema reference for operation examples/tests. */
export const requestSchemaNames = {
  projectCreate: 'ProjectCreateRequest',
  projectUpdate: 'ProjectUpdateRequest',
  milestoneCreate: 'MilestoneListCreateRequest',
  milestoneStatus: 'MilestoneStatusUpdateRequest',
  milestoneRevision: 'MilestoneRevisionRequest',
  proposalCreate: 'ProposalCreateRequest',
  proposalStatus: 'ProposalStatusUpdateRequest',
  proposalCounterOffer: 'ProposalCounterOfferRequest',
  reviewCreate: 'ReviewCreateRequest',
  disputeCreate: 'DisputeCreateRequest',
  disputeEvidence: 'DisputeEvidenceRequest',
  disputeResolve: 'DisputeResolveRequest',
  presignedUpload: 'PresignedUploadRequest',
  authVerify: 'AuthVerifyRequest',
  connectWallet: 'ConnectWalletRequest',
  notificationPreferences: 'NotificationPreferencesUpdateRequest',
} as const;

const AUTH_SECURITY = [{ bearerAuth: [] }, { cookieAuth: [] }];
const PUBLIC_SECURITY: any[] = [];

const pathParam = (name: string, description?: string): JsonRecord => ({
  name,
  in: 'path',
  required: true,
  ...(description ? { description } : {}),
  schema: { type: 'string' },
});

const queryParam = (name: string, description: string, required = false): JsonRecord => ({
  name,
  in: 'query',
  required,
  description,
  schema: { type: 'string' },
});

const jsonResponse = (description: string, schema?: JsonRecord): JsonRecord => ({
  description,
  ...(schema
    ? {
        content: {
          'application/json': { schema },
        },
      }
    : {}),
});

const errorResponse = (description: string): JsonRecord => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
});

function jsonBody(componentName: string, required = true): JsonRecord {
  return {
    required,
    content: {
      'application/json': { schema: { $ref: `#/components/schemas/${componentName}` } },
    },
  };
}

interface OperationInput {
  tag: string;
  summary: string;
  description?: string;
  operationId: string;
  parameters?: JsonRecord[];
  requestBody?: JsonRecord;
  responses?: JsonRecord;
  security?: any[];
}

function op(input: OperationInput): JsonRecord {
  return {
    tags: [input.tag],
    summary: input.summary,
    ...(input.description ? { description: input.description } : {}),
    operationId: input.operationId,
    ...(input.parameters && input.parameters.length > 0 ? { parameters: input.parameters } : {}),
    ...(input.requestBody ? { requestBody: input.requestBody } : {}),
    ...(input.security !== undefined ? { security: input.security } : {}),
    responses: input.responses || {
      200: jsonResponse('Success'),
      400: errorResponse('Validation error'),
      401: errorResponse('Authentication required'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  };
}

export function buildPaths(): Record<string, JsonRecord> {
  return {
    '/api/auth/challenge': {
      get: op({
        tag: 'auth',
        summary: 'Request a SEP-0010 challenge transaction',
        operationId: 'getAuthChallenge',
        parameters: [queryParam('account', 'Stellar G... public key', true)],
        security: PUBLIC_SECURITY,
        responses: { 200: jsonResponse('SEP-0010 challenge XDR'), 400: errorResponse('Invalid account') },
      }),
    },
    '/api/auth/verify': {
      post: op({
        tag: 'auth',
        summary: 'Verify a signed SEP-0010 challenge and issue a session JWT',
        operationId: 'verifyAuthChallenge',
        requestBody: jsonBody(requestSchemaNames.authVerify),
        security: PUBLIC_SECURITY,
        responses: {
          200: jsonResponse('Session issued (Bearer token and HttpOnly cookie)'),
          401: errorResponse('Invalid or replayed challenge'),
        },
      }),
    },
    '/api/auth/me': {
      get: op({
        tag: 'auth',
        summary: 'Return the authenticated SEP-0010 session',
        operationId: 'getAuthMe',
        security: AUTH_SECURITY,
      }),
    },
    '/api/auth/sse-ticket': {
      post: op({
        tag: 'auth',
        summary: 'Mint a short-lived single-use SSE ticket',
        operationId: 'createSseTicket',
        security: AUTH_SECURITY,
      }),
    },
    '/api/auth/logout': {
      post: op({
        tag: 'auth',
        summary: 'Clear the session cookie',
        operationId: 'logout',
        security: PUBLIC_SECURITY,
      }),
    },

    '/api/projects': {
      get: op({
        tag: 'projects',
        summary: 'List projects (public + caller-visible private)',
        operationId: 'listProjects',
        parameters: [
          queryParam('page', 'Page number (default 1)'),
          queryParam('limit', 'Page size (default 6, max 100)'),
          queryParam('client_address', 'Filter by client Stellar address'),
        ],
        security: PUBLIC_SECURITY,
        responses: {
          200: jsonResponse('Paginated projects', {
            type: 'object',
            properties: {
              projects: { type: 'array', items: { type: 'object' } },
              pagination: { type: 'object' },
            },
          }),
        },
      }),
      post: op({
        tag: 'projects',
        summary: 'Create an escrow project',
        operationId: 'createProject',
        requestBody: jsonBody(requestSchemaNames.projectCreate),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Project created'), 400: errorResponse('Validation failed'), 401: errorResponse('Authentication required') },
      }),
    },
    '/api/projects/{id}': {
      get: op({
        tag: 'projects',
        summary: 'Get a project with milestones, files and proposals',
        operationId: 'getProjectById',
        parameters: [pathParam('id', 'Project UUID')],
        security: PUBLIC_SECURITY,
        responses: { 200: jsonResponse('Project detail'), 404: errorResponse('Project not found') },
      }),
      patch: op({
        tag: 'projects',
        summary: 'Update project status or write-once on-chain bindings',
        operationId: 'updateProject',
        parameters: [pathParam('id', 'Project UUID')],
        requestBody: jsonBody(requestSchemaNames.projectUpdate),
        security: AUTH_SECURITY,
      }),
    },
    '/api/projects/{id}/files/upload-url': {
      post: op({
        tag: 'projects',
        summary: 'Create a presigned project file upload URL with SHA-256 commitment',
        operationId: 'createProjectFileUploadUrl',
        parameters: [pathParam('id', 'Project UUID')],
        requestBody: jsonBody(requestSchemaNames.presignedUpload),
        security: AUTH_SECURITY,
        responses: { 200: jsonResponse('Presigned upload URL'), 201: jsonResponse('Presigned upload URL') },
      }),
    },
    '/api/projects/{id}/reviews': {
      get: op({
        tag: 'reviews',
        summary: 'List mutual reviews for a project',
        operationId: 'getProjectReviews',
        parameters: [pathParam('id', 'Project UUID')],
        security: PUBLIC_SECURITY,
      }),
      post: op({
        tag: 'reviews',
        summary: 'Submit a mutual review for a completed project',
        operationId: 'createReview',
        parameters: [pathParam('id', 'Project UUID')],
        requestBody: jsonBody(requestSchemaNames.reviewCreate),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Review created') },
      }),
    },
    '/api/milestones': {
      post: op({
        tag: 'milestones',
        summary: 'Create milestones for a project',
        operationId: 'createMilestones',
        requestBody: jsonBody(requestSchemaNames.milestoneCreate),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Milestones created') },
      }),
    },
    '/api/milestones/{id}/status': {
      patch: op({
        tag: 'milestones',
        summary: 'Transition a milestone status',
        operationId: 'updateMilestoneStatus',
        parameters: [pathParam('id', 'Milestone UUID')],
        requestBody: jsonBody(requestSchemaNames.milestoneStatus),
        security: AUTH_SECURITY,
      }),
    },
    '/api/milestones/{id}/request-revision': {
      post: op({
        tag: 'milestones',
        summary: 'Request a structured revision on a submitted milestone',
        operationId: 'requestMilestoneRevision',
        parameters: [pathParam('id', 'Milestone UUID')],
        requestBody: jsonBody(requestSchemaNames.milestoneRevision),
        security: AUTH_SECURITY,
      }),
    },

    '/api/users/connect': {
      post: op({
        tag: 'users',
        summary: 'Connect a Stellar wallet to a user record',
        operationId: 'connectWallet',
        requestBody: jsonBody(requestSchemaNames.connectWallet),
        security: AUTH_SECURITY,
      }),
    },
    '/api/users/me/notification-preferences': {
      get: op({
        tag: 'users',
        summary: 'Read the caller notification preferences',
        operationId: 'getNotificationPreferences',
        security: AUTH_SECURITY,
      }),
      put: op({
        tag: 'users',
        summary: 'Update the caller notification preferences',
        operationId: 'updateNotificationPreferences',
        requestBody: jsonBody(requestSchemaNames.notificationPreferences),
        security: AUTH_SECURITY,
      }),
    },
    '/api/users/{address}/reputation': {
      get: op({
        tag: 'users',
        summary: 'Get a public reputation scorecard for a Stellar address',
        operationId: 'getUserReputation',
        parameters: [pathParam('address', 'Stellar G... address')],
        security: PUBLIC_SECURITY,
      }),
    },

    '/api/proposals': {
      post: op({
        tag: 'proposals',
        summary: 'Submit a proposal for a project',
        operationId: 'createProposal',
        requestBody: jsonBody(requestSchemaNames.proposalCreate),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Proposal created') },
      }),
    },
    '/api/proposals/project/{projectId}': {
      get: op({
        tag: 'proposals',
        summary: 'List proposals for a project',
        operationId: 'getProposalsByProject',
        parameters: [pathParam('projectId', 'Project UUID')],
        security: PUBLIC_SECURITY,
      }),
    },
    '/api/proposals/freelancer/{address}': {
      get: op({
        tag: 'proposals',
        summary: 'List proposals submitted by a freelancer wallet',
        operationId: 'getProposalsByFreelancer',
        parameters: [pathParam('address', 'Stellar G... address')],
        security: PUBLIC_SECURITY,
      }),
    },
    '/api/proposals/{id}/counter-offer': {
      patch: op({
        tag: 'proposals',
        summary: 'Send, accept or decline a counter-offer',
        operationId: 'counterOfferProposal',
        parameters: [pathParam('id', 'Proposal UUID')],
        requestBody: jsonBody(requestSchemaNames.proposalCounterOffer),
        security: AUTH_SECURITY,
      }),
    },
    '/api/proposals/{id}/status': {
      patch: op({
        tag: 'proposals',
        summary: 'Accept, deny or reset a proposal',
        operationId: 'updateProposalStatus',
        parameters: [pathParam('id', 'Proposal UUID')],
        requestBody: jsonBody(requestSchemaNames.proposalStatus),
        security: AUTH_SECURITY,
      }),
    },

    '/api/notifications/stream': {
      get: op({
        tag: 'notifications',
        summary: 'Server-Sent Events stream of notifications for the authenticated session',
        operationId: 'streamNotifications',
        security: AUTH_SECURITY,
        responses: { 200: { description: 'text/event-stream' } },
      }),
    },
    '/api/notifications/stream/{address}': {
      get: op({
        tag: 'notifications',
        summary: 'Server-Sent Events stream of notifications for an address',
        operationId: 'streamNotificationsForAddress',
        parameters: [pathParam('address', 'Stellar G... address')],
        security: AUTH_SECURITY,
        responses: { 200: { description: 'text/event-stream' } },
      }),
    },
    '/api/notifications/{address}': {
      get: op({
        tag: 'notifications',
        summary: 'List notifications for the authenticated address',
        operationId: 'getNotifications',
        parameters: [pathParam('address', 'Stellar G... address')],
        security: AUTH_SECURITY,
      }),
    },
    '/api/notifications/{id}/read': {
      patch: op({
        tag: 'notifications',
        summary: 'Mark a notification as read',
        operationId: 'markNotificationAsRead',
        parameters: [pathParam('id', 'Notification UUID')],
        security: AUTH_SECURITY,
      }),
    },
    '/api/notifications/read-all/{address}': {
      patch: op({
        tag: 'notifications',
        summary: 'Mark all notifications for an address as read',
        operationId: 'markAllNotificationsAsRead',
        parameters: [pathParam('address', 'Stellar G... address')],
        security: AUTH_SECURITY,
      }),
    },
    '/api/notifications/{id}': {
      delete: op({
        tag: 'notifications',
        summary: 'Delete a notification',
        operationId: 'deleteNotification',
        parameters: [pathParam('id', 'Notification UUID')],
        security: AUTH_SECURITY,
      }),
    },

    '/api/disputes': {
      post: op({
        tag: 'disputes',
        summary: 'Open a dispute on a project or milestone',
        operationId: 'createDispute',
        requestBody: jsonBody(requestSchemaNames.disputeCreate),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Dispute opened') },
      }),
      get: op({
        tag: 'disputes',
        summary: 'List disputes visible to the caller',
        operationId: 'listDisputes',
        parameters: [queryParam('status', "Filter by 'open' or 'resolved'")],
        security: AUTH_SECURITY,
      }),
    },
    '/api/disputes/{id}': {
      get: op({
        tag: 'disputes',
        summary: 'Get a dispute with its evidence',
        operationId: 'getDisputeById',
        parameters: [pathParam('id', 'Dispute UUID')],
        security: AUTH_SECURITY,
      }),
    },
    '/api/disputes/{id}/evidence': {
      post: op({
        tag: 'disputes',
        summary: 'Submit evidence for an open dispute',
        operationId: 'addDisputeEvidence',
        parameters: [pathParam('id', 'Dispute UUID')],
        requestBody: jsonBody(requestSchemaNames.disputeEvidence),
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Evidence submitted') },
      }),
    },
    '/api/disputes/{id}/resolve': {
      patch: op({
        tag: 'disputes',
        summary: 'Record an arbiter ruling on a dispute',
        operationId: 'resolveDispute',
        parameters: [pathParam('id', 'Dispute UUID')],
        requestBody: jsonBody(requestSchemaNames.disputeResolve),
        security: AUTH_SECURITY,
      }),
    },

    '/api/blend/pools': {
      get: op({
        tag: 'blend',
        summary: 'List cached Blend Protocol pools with APY and utilization',
        operationId: 'getBlendPools',
        security: PUBLIC_SECURITY,
      }),
    },

    '/api/projects/{projectId}/messages': {
      get: op({
        tag: 'messages',
        summary: 'List project messages',
        operationId: 'getProjectMessages',
        parameters: [pathParam('projectId', 'Project UUID')],
        security: AUTH_SECURITY,
      }),
      post: op({
        tag: 'messages',
        summary: 'Send a project message',
        operationId: 'sendProjectMessage',
        parameters: [pathParam('projectId', 'Project UUID')],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  content: { type: 'string', minLength: 1 },
                  receiver_address: { type: 'string' },
                },
                required: ['content'],
              },
            },
          },
        },
        security: AUTH_SECURITY,
        responses: { 201: jsonResponse('Message sent'), 200: jsonResponse('Message sent') },
      }),
    },
    '/api/projects/{projectId}/messages/stream': {
      get: op({
        tag: 'messages',
        summary: 'Server-Sent Events stream of project messages',
        operationId: 'streamProjectMessages',
        parameters: [pathParam('projectId', 'Project UUID')],
        security: AUTH_SECURITY,
        responses: { 200: { description: 'text/event-stream' } },
      }),
    },

    '/api/analytics': {
      get: op({
        tag: 'analytics',
        summary: 'Public escrow analytics (locked capital and daily settlements)',
        operationId: 'getAnalytics',
        security: PUBLIC_SECURITY,
      }),
    },

    '/health': {
      get: op({
        tag: 'health',
        summary: 'Liveness probe',
        operationId: 'getHealth',
        security: PUBLIC_SECURITY,
        responses: { 200: jsonResponse('Service health') },
      }),
    },
    '/api/openapi.json': {
      get: op({
        tag: 'docs',
        summary: 'This OpenAPI 3.1 document',
        operationId: 'getOpenApiDocument',
        security: PUBLIC_SECURITY,
        responses: { 200: jsonResponse('OpenAPI 3.1 document') },
      }),
    },
    '/api/docs': {
      get: op({
        tag: 'docs',
        summary: 'Interactive API reference (non-production only)',
        operationId: 'getApiDocs',
        security: PUBLIC_SECURITY,
        responses: { 200: { description: 'HTML API reference' } },
      }),
    },
  };
}

let cachedDocument: JsonRecord | null = null;

export function buildOpenApiDocument(): JsonRecord {
  if (cachedDocument) return cachedDocument;

  cachedDocument = {
    openapi: '3.1.0',
    info: {
      title: 'TrustPay Escrow API',
      version: '1.0.0',
      description:
        'TrustPay Escrow backend API. Request schemas are generated from the shared Zod validators in `shared/utils/validators.ts`. Authentication follows SEP-0010 (`cookieAuth` session cookie or `bearerAuth` JWT).',
    },
    servers: [{ url: '/', description: 'Current host' }],
    tags: [
      { name: 'health', description: 'Liveness and readiness' },
      { name: 'docs', description: 'API specification' },
      { name: 'auth', description: 'SEP-0010 Stellar authentication' },
      { name: 'projects', description: 'Escrow projects' },
      { name: 'milestones', description: 'Milestone lifecycle' },
      { name: 'proposals', description: 'Freelancer proposals and counter-offers' },
      { name: 'disputes', description: 'Dispute resolution' },
      { name: 'reviews', description: 'Mutual reviews' },
      { name: 'messages', description: 'Project messaging' },
      { name: 'notifications', description: 'Notifications and SSE streams' },
      { name: 'users', description: 'Users and preferences' },
      { name: 'blend', description: 'Blend Protocol yields' },
      { name: 'analytics', description: 'Public escrow analytics' },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'token',
          description: 'HttpOnly SEP-0010 session cookie (`token` or `trustpay_session`).',
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'SEP-0010 session JWT in the Authorization header.',
        },
      },
      schemas: buildComponentSchemas(),
    },
    paths: buildPaths(),
  };

  return cachedDocument;
}

/** Minimal self-contained viewer; pulls Scalar from a CDN for the interactive UI. */
export function renderApiDocsHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>TrustPay Escrow API Docs</title>
  </head>
  <body>
    <script id="api-reference" data-url="/api/openapi.json"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
    <noscript>
      <p>OpenAPI 3.1 specification: <a href="/api/openapi.json">/api/openapi.json</a></p>
    </noscript>
  </body>
</html>`;
}

/** Test helper: exposes the underlying component property names for assertions. */
export function listSchemaPropertyNames(componentName: string): string[] {
  const schemas = buildComponentSchemas();
  return Object.keys(fieldMap(schemas[componentName] || {}));
}
