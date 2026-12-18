import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../app.js';
import { buildOpenApiDocument, buildComponentSchemas, requestSchemaNames } from '../docs/openapi.js';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Walks the live Express router stack to enumerate every mounted METHOD + path. */
function extractMountedRoutes(expressApp: any): string[] {
  const out: string[] = [];
  const join = (prefix: string, path: string): string => {
    const joined = `${prefix}/${path}`.replace(/\/+/g, '/');
    return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
  };
  const normalize = (path: string): string => path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

  const extractMount = (layer: any): string => {
    const src: string = layer.regexp?.source || '';
    const cleaned = src.replace(/^\^/, '').replace(/\\\//g, '/');
    const cut = cleaned.indexOf('/?(');
    const mount = cut >= 0 ? cleaned.slice(0, cut) : cleaned;
    return mount === '/' ? '' : mount;
  };

  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        const routePath = typeof layer.route.path === 'string' ? layer.route.path : String(layer.route.path);
        const full = normalize(join(prefix, routePath));
        for (const [method, enabled] of Object.entries(layer.route.methods || {})) {
          if (enabled) out.push(`${method.toUpperCase()} ${full}`);
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        const mount = extractMount(layer);
        walk(layer.handle.stack, join(prefix, mount));
      }
    }
  };

  const rootStack = expressApp._router?.stack || expressApp.router?.stack || [];
  walk(rootStack, '');
  return out;
}

describe('OpenAPI 3.1 specification derived from shared Zod schemas (#482)', () => {
  it('GET /api/openapi.json returns a valid OpenAPI 3.1 document with SEP-0010 security schemes', async () => {
    const res = await request(app).get('/api/openapi.json');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.openapi).toMatch(/^3\.1\.\d+$/);
    expect(res.body.info).toMatchObject({ title: expect.any(String), version: expect.any(String) });
    expect(Array.isArray(res.body.servers)).toBe(true);
    expect(res.body.paths).toBeTypeOf('object');

    const schemes = res.body.components?.securitySchemes || {};
    expect(schemes.cookieAuth).toBeDefined();
    expect(schemes.cookieAuth.in).toBe('cookie');
    expect(schemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });

    // Every operation has a unique operationId, a response map, and only declared security schemes.
    const operationIds = new Set<string>();
    for (const [path, pathItem] of Object.entries<any>(res.body.paths)) {
      for (const method of HTTP_METHODS) {
        const operation = pathItem[method];
        if (!operation) continue;
        expect(operation.operationId, `${method} ${path} operationId`).toBeTruthy();
        expect(operationIds.has(operation.operationId), `duplicate operationId ${operation.operationId}`).toBe(false);
        operationIds.add(operation.operationId);
        expect(operation.summary, `${method} ${path} summary`).toBeTruthy();
        expect(Object.keys(operation.responses || {}).length).toBeGreaterThan(0);
        for (const requirement of operation.security || []) {
          for (const schemeName of Object.keys(requirement)) {
            expect(schemes[schemeName], `unknown security scheme ${schemeName}`).toBeDefined();
          }
        }
      }
    }
  });

  it('covers every mounted Express route, and documents no phantom routes', async () => {
    const res = await request(app).get('/api/openapi.json');
    const doc = res.body;
    const mounted = extractMountedRoutes(app);
    expect(mounted.length).toBeGreaterThan(25);

    const documented: string[] = [];
    for (const pathItem of Object.values<any>(doc.paths)) {
      for (const method of HTTP_METHODS) {
        if (pathItem[method]) documented.push(`${method.toUpperCase()} ${pathItem.__path || ''}`);
      }
    }

    const docPathMethods = new Set<string>();
    for (const [path, pathItem] of Object.entries<any>(doc.paths)) {
      for (const method of HTTP_METHODS) {
        if (pathItem[method]) docPathMethods.add(`${method.toUpperCase()} ${path}`);
      }
    }

    const missing = mounted.filter((route) => !docPathMethods.has(route));
    expect(missing, `Undocumented mounted routes: ${missing.join(', ')}`).toEqual([]);

    // Everything documented exists on the Express app (no stale/phantom paths).
    const mountedSet = new Set(mounted);
    const phantom = Array.from(docPathMethods).filter((route) => !mountedSet.has(route));
    expect(phantom, `Documented routes not mounted: ${phantom.join(', ')}`).toEqual([]);
  });

  it('declares parameters for every {param} placeholder in documented paths', async () => {
    const res = await request(app).get('/api/openapi.json');
    for (const [path, pathItem] of Object.entries<any>(res.body.paths)) {
      const placeholders = Array.from(path.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
      for (const method of HTTP_METHODS) {
        const operation = pathItem[method];
        if (!operation) continue;
        const declared = (operation.parameters || [])
          .filter((p: any) => p.in === 'path')
          .map((p: any) => p.name);
        for (const placeholder of placeholders) {
          expect(declared, `${method.toUpperCase()} ${path} missing path param ${placeholder}`).toContain(placeholder);
        }
      }
    }
  });

  it('derives request body schemas directly from shared Zod validators (not hand-duplicated YAML)', async () => {
    const res = await request(app).get('/api/openapi.json');
    const doc = res.body;
    const schemas = doc.components.schemas;

    const refFor = (operation: any): string => operation.requestBody.content['application/json'].schema.$ref;
    const expectRef = (operation: any, name: string) => {
      expect(refFor(operation)).toBe(`#/components/schemas/${name}`);
      expect(schemas[name], `component ${name} missing`).toBeDefined();
    };

    expectRef(doc.paths['/api/projects'].post, requestSchemaNames.projectCreate);
    expectRef(doc.paths['/api/projects/{id}'].patch, requestSchemaNames.projectUpdate);
    expectRef(doc.paths['/api/milestones'].post, requestSchemaNames.milestoneCreate);
    expectRef(doc.paths['/api/milestones/{id}/status'].patch, requestSchemaNames.milestoneStatus);
    expectRef(doc.paths['/api/milestones/{id}/request-revision'].post, requestSchemaNames.milestoneRevision);
    expectRef(doc.paths['/api/proposals'].post, requestSchemaNames.proposalCreate);
    expectRef(doc.paths['/api/proposals/{id}/status'].patch, requestSchemaNames.proposalStatus);
    expectRef(doc.paths['/api/proposals/{id}/counter-offer'].patch, requestSchemaNames.proposalCounterOffer);
    expectRef(doc.paths['/api/projects/{id}/reviews'].post, requestSchemaNames.reviewCreate);
    expectRef(doc.paths['/api/disputes'].post, requestSchemaNames.disputeCreate);
    expectRef(doc.paths['/api/disputes/{id}/evidence'].post, requestSchemaNames.disputeEvidence);
    expectRef(doc.paths['/api/disputes/{id}/resolve'].patch, requestSchemaNames.disputeResolve);
    expectRef(doc.paths['/api/projects/{id}/files/upload-url'].post, requestSchemaNames.presignedUpload);

    // Field-level assertions prove the schemas came from the real Zod definitions.
    const projectCreate = schemas.ProjectCreateRequest;
    expect(projectCreate.type).toBe('object');
    expect(Object.keys(projectCreate.properties)).toEqual(
      expect.arrayContaining(['title', 'description', 'category', 'budget', 'visibility', 'client_address', 'freelancer_address', 'token', 'milestones'])
    );
    expect(projectCreate.required).toEqual(expect.arrayContaining(['title', 'category', 'budget']));

    const projectUpdate = schemas.ProjectUpdateRequest;
    expect(projectUpdate.properties.status.enum).toEqual([
      'draft',
      'open',
      'in_progress',
      'disputed',
      'completed',
      'cancelled',
    ]);

    const milestoneStatus = schemas.MilestoneStatusUpdateRequest;
    const milestoneStatusValues =
      milestoneStatus.properties.status.enum ||
      (milestoneStatus.properties.status.anyOf || []).map((variant: any) => variant.const);
    expect(milestoneStatusValues).toEqual(
      expect.arrayContaining(['submitted', 'in_revision', 'approved', 'disputed'])
    );
    expect(milestoneStatus.properties.deliverable_hash).toBeDefined();

    const counterOffer = schemas.ProposalCounterOfferRequest;
    expect(counterOffer.properties.action.enum).toEqual(['counter', 'accept', 'decline']);
    expect(counterOffer.properties.milestones).toBeDefined();

    const review = schemas.ReviewCreateRequest;
    expect(Object.keys(review.properties)).toEqual(
      expect.arrayContaining(['rating', 'quality', 'communication', 'timeliness', 'comment', 'skills', 'signature'])
    );

    const dispute = schemas.DisputeCreateRequest;
    expect(dispute.properties.reason.minLength).toBe(10);

    const evidence = schemas.DisputeEvidenceRequest;
    expect(Object.keys(evidence.properties)).toEqual(
      expect.arrayContaining(['file_name', 'file_url', 'file_type', 'file_size', 'content_hash', 'description'])
    );

    // No schema carries the standalone $schema keyword inside components.
    for (const [name, schema] of Object.entries<any>(buildComponentSchemas())) {
      expect(schema.$schema, `${name} should not embed $schema`).toBeUndefined();
    }
    expect(schemaSanity(buildComponentSchemas())).toBe(true);
  });

  it('serves interactive API docs outside production', async () => {
    const res = await request(app).get('/api/docs');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('/api/openapi.json');
  });

  it('builds the same document from the exported builder (stable JSON, no BigInt)', () => {
    const doc = buildOpenApiDocument();
    expect(() => JSON.stringify(doc)).not.toThrow();
    expect(doc.openapi).toBe('3.1.0');
    expect(buildOpenApiDocument()).toBe(doc); // cached
  });
});

function schemaSanity(schemas: Record<string, any>): boolean {
  return Object.values(schemas).every((schema) => schema === null || typeof schema === 'object');
}
