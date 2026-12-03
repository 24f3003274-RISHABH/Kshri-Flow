import crypto from 'crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../server/app';
import { store } from '../../server/storageAdapter';

describe('Webhooks, HMAC Verification, Bidirectional MCP Server & Distributed Locks', () => {
  const app = createApp({ enableRateLimit: false });

  beforeEach(() => {
    store.resetForTests();
  });

  it('executes active webhook triggers, rejects inactive workflows, and enforces HMAC-SHA256 signatures', async () => {
    // 1. Encrypt HMAC secret in Credential Vault
    const hmacSecret = 'whsec_kshri_prod_991122';
    const credRes = await request(app)
      .post('/api/vault/encrypt')
      .send({
        ownerId: 'tenant_hook',
        name: 'Webhook Signing Secret',
        type: 'webhook_secret',
        secrets: { secret: hmacSecret },
      });
    expect(credRes.status).toBe(200);
    const credId = credRes.body.credential.id as string;

    // 2. Create an active workflow with HMAC-verified Webhook Trigger -> Set Fields
    const wfRes = await request(app)
      .post('/api/workflows')
      .send({
        id: 'wf_hook_secure',
        ownerId: 'tenant_hook',
        name: 'Secure Webhook Flow',
        active: true,
        nodes: [
          {
            id: 'wh1',
            type: 'webhook_trigger',
            category: 'trigger',
            label: 'Inbound Hook',
            position: { x: 0, y: 0 },
            credentialId: credId,
            config: {
              httpMethod: 'POST',
              path: 'lead-capture',
              requireHmac: true,
              hmacHeader: 'x-kshri-signature',
            },
          },
          {
            id: 'set1',
            type: 'set_fields',
            category: 'logic',
            label: 'Normalize Lead',
            position: { x: 260, y: 0 },
            config: {
              keepOnlySet: true,
              fields: [{ key: 'leadEmail', value: '{{ $json.email }}' }],
            },
          },
        ],
        edges: [{ id: 'e1', source: 'wh1', sourceHandle: 'main', target: 'set1', targetHandle: 'main' }],
      });
    expect(wfRes.status).toBe(201);

    const payload = JSON.stringify({ email: 'founder@acme.ai', plan: 'pro' });

    // Missing/invalid signature -> 401
    const badSig = await request(app)
      .post('/api/webhooks/wf_hook_secure/lead-capture')
      .set('Content-Type', 'application/json')
      .set('x-kshri-signature', 'sha256=invalid')
      .send(payload);
    expect(badSig.status).toBe(401);

    // Valid HMAC-SHA256 signature -> 200 and executes DAG
    const validSig = crypto.createHmac('sha256', hmacSecret).update(payload, 'utf8').digest('hex');
    const okHook = await request(app)
      .post('/api/webhooks/wf_hook_secure/lead-capture')
      .set('Content-Type', 'application/json')
      .set('x-kshri-signature', `sha256=${validSig}`)
      .send(payload);
    expect(okHook.status).toBe(200);
    expect(okHook.body.status).toBe('success');
    expect(okHook.body.output[0]).toEqual({ leadEmail: 'founder@acme.ai' });
  });

  it('exposes an MCP Server Trigger with Bearer auth supporting initialize, tools/list, and tools/call', async () => {
    const syncRes = await request(app)
      .post('/api/workflows/sync')
      .send({
        workflow: {
          id: 'wf_mcp_demo',
          ownerId: 'tenant_mcp',
          name: 'Lead Scorer MCP',
          description: 'Scores leads via MCP',
          active: true,
          version: 1,
          tags: ['mcp'],
          nodes: [
            {
              id: 'mcp_trig',
              type: 'mcp_server_trigger',
              category: 'mcp',
              label: 'MCP Trigger',
              position: { x: 0, y: 0 },
              config: {
                serverId: 'mcp_lead_scorer',
                serverName: 'Lead Scorer MCP',
                toolName: 'score_lead',
                toolDescription: 'Scores an inbound lead',
                inputSchemaJson:
                  '{"type":"object","properties":{"company":{"type":"string"}},"required":["company"]}',
              },
            },
            {
              id: 'calc',
              type: 'set_fields',
              category: 'logic',
              label: 'Score Output',
              position: { x: 260, y: 0 },
              config: {
                keepInput: false,
                fields: [
                  { key: 'company', value: '{{ $json.company }}' },
                  { key: 'score', value: '95' },
                ],
              },
            },
          ],
          edges: [{ id: 'e1', source: 'mcp_trig', sourceHandle: 'main', target: 'calc', targetHandle: 'main' }],
          settings: { timezone: 'UTC', executionTimeoutMs: 15000, saveExecutionData: true },
        },
      });

    expect(syncRes.status).toBe(200);
    const apiKey = syncRes.body.mcpEndpoints[0]?.generatedApiKey as string;
    expect(apiKey).toBeTruthy();

    // Rejects unauthorized request with 401
    const unauth = await request(app)
      .post('/api/mcp/server/wf_mcp_demo')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(unauth.status).toBe(401);

    // Valid Bearer auth -> tools/list
    const listRes = await request(app)
      .post('/api/mcp/server/wf_mcp_demo')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(listRes.status).toBe(200);
    expect(listRes.text).toContain('score_lead');

    // Valid Bearer auth -> tools/call runs the DAG and returns structured JSON result
    const callRes = await request(app)
      .post('/api/mcp/server/wf_mcp_demo')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'score_lead', arguments: { company: 'Hyperion AI' } },
      });
    expect(callRes.status).toBe(200);
    expect(callRes.text).toContain('Hyperion AI');
    expect(callRes.text).toContain('95');
  });

  it('prevents duplicate trigger firing via persisted distributed locks', async () => {
    const first = await store.acquireDistributedLock('cron:wf1:node1:100', 30_000, 'replica-a');
    const second = await store.acquireDistributedLock('cron:wf1:node1:100', 30_000, 'replica-b');
    expect(first).toBe(true);
    expect(second).toBe(false);

    await store.releaseDistributedLock('cron:wf1:node1:100');
    const third = await store.acquireDistributedLock('cron:wf1:node1:100', 30_000, 'replica-b');
    expect(third).toBe(true);
  });
});
