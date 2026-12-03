import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../server/app';
import { store } from '../../server/storageAdapter';

describe('Workflows REST API, Multi-Tenant Isolation, Pagination & Runtime Config', () => {
  const app = createApp({ enableRateLimit: false });

  beforeEach(() => {
    store.resetForTests();
  });

  it('serves /api/health, /api/ready, and auto-detects live base URL from proxy headers', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.service).toBe('kshri-flow');

    const ready = await request(app).get('/api/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
    expect(ready.body.storage.ok).toBe(true);

    const prevAppBase = process.env.APP_BASE_URL;
    const prevAppUrl = process.env.APP_URL;
    const prevStripe = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.APP_BASE_URL = 'http://localhost:3000';
    process.env.APP_URL = 'not_configured';
    process.env.STRIPE_WEBHOOK_SECRET = 'not_configured';

    try {
      const cfg = await request(app)
        .get('/api/config/runtime')
        .set('x-forwarded-proto', 'https')
        .set('x-forwarded-host', 'ais-dev-kshri.us-west1.run.app');

      expect(cfg.status).toBe(200);
      expect(cfg.body.detectedBaseUrl).toBe('https://ais-dev-kshri.us-west1.run.app');
      expect(cfg.body.oauthCallbackUrl).toBe('https://ais-dev-kshri.us-west1.run.app/api/oauth/google/callback');
      expect(cfg.body.optionalFeatures.stripeWebhook).toBe(false);
    } finally {
      process.env.APP_BASE_URL = prevAppBase;
      process.env.APP_URL = prevAppUrl;
      process.env.STRIPE_WEBHOOK_SECRET = prevStripe;
    }
  });

  it('validates malformed requests with Zod and returns 400 with field-level issues', async () => {
    const badCreate = await request(app).post('/api/workflows').send({
      ownerId: '',
      name: '',
      nodes: [{ id: '', type: 'manual_trigger', category: 'invalid_category' }],
    });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(badCreate.body.issues)).toBe(true);
    expect(badCreate.body.issues.length).toBeGreaterThan(0);

    const badVault = await request(app).post('/api/vault/encrypt').send({
      ownerId: 'user_a',
      name: 'Empty Secret',
      type: 'bearer_token',
      secrets: {},
    });
    expect(badVault.status).toBe(400);
    expect(badVault.body.code).toBe('VALIDATION_ERROR');
  });

  it('enforces strict multi-tenant ownerId isolation across CRUD and execution history', async () => {
    // User A creates a workflow
    const created = await request(app)
      .post('/api/workflows')
      .send({
        id: 'wf_user_a_private',
        ownerId: 'user_a',
        name: 'User A Confidential Pipeline',
        nodes: [
          {
            id: 'n1',
            type: 'manual_trigger',
            category: 'trigger',
            label: 'Manual Trigger',
            position: { x: 0, y: 0 },
            config: { payloadJson: '{"secret":"alpha"}' },
          },
        ],
        edges: [],
      });
    expect(created.status).toBe(201);
    expect(created.body.workflow.ownerId).toBe('user_a');

    // User B attempts to read User A's workflow -> 403 Forbidden
    const crossRead = await request(app).get('/api/workflows/wf_user_a_private?ownerId=user_b');
    expect(crossRead.status).toBe(403);
    expect(crossRead.body.code).toBe('FORBIDDEN_TENANT_ACCESS');

    // User B attempts to update User A's workflow -> 403 Forbidden
    const crossUpdate = await request(app)
      .put('/api/workflows/wf_user_a_private')
      .send({ ownerId: 'user_b', name: 'Hijacked Name' });
    expect(crossUpdate.status).toBe(403);

    // User B attempts to delete User A's workflow -> 403 Forbidden
    const crossDelete = await request(app)
      .delete('/api/workflows/wf_user_a_private?ownerId=user_b')
      .set('x-owner-id', 'user_b');
    expect(crossDelete.status).toBe(403);

    // User A executes workflow and checks executions isolation
    const execRes = await request(app)
      .post('/api/workflows/execute')
      .send({
        workflow: created.body.workflow,
        ownerId: 'user_a',
      });
    expect(execRes.status).toBe(200);
    expect(execRes.body.status).toBe('success');

    const userBExecs = await request(app).get('/api/executions?ownerId=user_b');
    expect(userBExecs.status).toBe(200);
    expect(userBExecs.body.items).toHaveLength(0);

    const crossExecRead = await request(app).get(`/api/executions/${execRes.body.id}?ownerId=user_b`);
    expect(crossExecRead.status).toBe(403);

    // User A updates and deletes cleanly
    const updateOk = await request(app)
      .put('/api/workflows/wf_user_a_private')
      .send({ ownerId: 'user_a', name: 'Updated Pipeline' });
    expect(updateOk.status).toBe(200);
    expect(updateOk.body.workflow.name).toBe('Updated Pipeline');

    const deleteOk = await request(app).delete('/api/workflows/wf_user_a_private?ownerId=user_a');
    expect(deleteOk.status).toBe(200);
    expect(deleteOk.body.deleted).toBe(true);
  });

  it('paginates workflows and executions with limit & offset bounds', async () => {
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/api/workflows')
        .send({
          id: `wf_page_${i}`,
          ownerId: 'tenant_page',
          name: `Paginated Workflow ${i}`,
          nodes: [],
          edges: [],
        });
    }

    const page1 = await request(app).get('/api/workflows?ownerId=tenant_page&limit=2&offset=0');
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.total).toBe(5);
    expect(page1.body.hasMore).toBe(true);

    const page3 = await request(app).get('/api/workflows?ownerId=tenant_page&limit=2&offset=4');
    expect(page3.status).toBe(200);
    expect(page3.body.items).toHaveLength(1);
    expect(page3.body.hasMore).toBe(false);

    // Limit > 50 rejected by Zod schema
    const overLimit = await request(app).get('/api/workflows?ownerId=tenant_page&limit=500');
    expect(overLimit.status).toBe(400);
  });
});
