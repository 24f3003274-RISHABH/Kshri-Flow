import 'dotenv/config';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  CredentialRecord,
  CredentialType,
  ExecutionItem,
  LiveExecutionEvent,
  McpEndpointRecord,
  WorkflowGraph,
} from './src/shared/types';
import {
  decryptSecretPayload,
  encryptSecretPayload,
  generateApiKey,
  maskSecretValue,
  verifyHmacSha256,
} from './server/cryptoVault';
import { store } from './server/storageAdapter';
import { executionBus, workflowRunner } from './server/workflowRunner';
import { cronManager } from './server/cronManager';
import { webhookRegistry } from './server/webhookRegistry';
import { formsPoller } from './server/formsPoller';
import {
  createGoogleOAuthUrl,
  fetchGoogleFormResponses,
  getGoogleFormSchema,
  handleGoogleOAuthCallback,
  listGoogleForms,
  resolveGoogleAuth,
  saveGoogleWorkspaceSessionCredential,
} from './server/googleWorkspace';
import { evaluateExpressionString, type NodeLineageRecord } from './server/expressionEngine';
import {
  discoverExternalMcpTools,
  extractMcpToolsFromWorkflow,
  handleBuiltInDemoMcpServer,
  handleWorkflowMcpServerRequest,
  invokeExternalMcpTool,
} from './server/mcpEngine';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Webhook "Listen for Test Event" active listener registry
const webhookTestListeners = new Map<string, { workflowId: string; path: string; expiresAt: number }>();

async function syncWorkflowMcpEndpoints(
  workflow: WorkflowGraph
): Promise<Array<McpEndpointRecord & { generatedApiKey?: string }>> {
  const mcpTriggers = workflow.nodes.filter((n) => n.type === 'mcp_server_trigger');
  const tools = extractMcpToolsFromWorkflow(workflow);
  const syncedEndpoints: Array<McpEndpointRecord & { generatedApiKey?: string }> = [];

  for (const trig of mcpTriggers) {
    const serverId = String(trig.config.serverId || `mcp_${workflow.id}`).replace(/[^a-zA-Z0-9_-]/g, '-');
    const existing = await store.getMcpEndpoint(serverId);
    let generatedApiKey: string | undefined;
    let apiKeyHash = existing?.apiKeyHash || '';
    let keyPrefix = existing?.keyPrefix || '';

    if (!apiKeyHash) {
      const generated = generateApiKey('kf_mcp');
      generatedApiKey = generated.plaintext;
      apiKeyHash = generated.hash;
      keyPrefix = generated.keyPrefix;
    }

    const record: McpEndpointRecord = {
      id: serverId,
      ownerId: workflow.ownerId,
      workflowId: workflow.id,
      name: String(trig.config.serverName || workflow.name),
      description: String(trig.config.toolDescription || workflow.description || ''),
      active: workflow.active,
      apiKeyHash,
      keyPrefix,
      tools,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await store.upsertMcpEndpoint(record);
    syncedEndpoints.push(generatedApiKey ? { ...record, generatedApiKey } : record);
  }

  return syncedEndpoints;
}

async function bootstrap(): Promise<void> {
  // Hydrate persistent database and automatically restore all active Cron schedules,
  // live Webhook listeners, and MCP Server endpoints so active workflows survive restarts.
  await store.init();
  formsPoller.init();
  const activeWorkflows = await store.listAllActiveWorkflows();
  let restoredMcpCount = 0;
  for (const wf of activeWorkflows) {
    cronManager.syncWorkflow(wf);
    webhookRegistry.syncWorkflow(wf);
    formsPoller.syncWorkflow(wf);
    const eps = await syncWorkflowMcpEndpoints(wf);
    restoredMcpCount += eps.length;
  }
  console.log(
    `[Kshri Flow] Restored ${activeWorkflows.length} active workflow(s) (${cronManager.getActiveJobCount()} cron schedules, ${webhookRegistry.getActiveCount()} webhooks, ${formsPoller.getActiveCount()} form pollers, ${restoredMcpCount} MCP endpoints)`
  );

  const app = express();
  const server = http.createServer(app);

  // Kshri Flow platform API headers
  app.use((_req, res, next) => {
    res.setHeader('X-Powered-By', 'Kshri-Flow/1.0');
    res.setHeader('X-Kshri-Flow-Version', '1.0.0');
    next();
  });

  // Capture raw body for HMAC webhook verification alongside parsed JSON
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  // ---------------------------------------------------------------------------
  // WebSocket Live Telemetry Hub (/ws/telemetry)
  // ---------------------------------------------------------------------------
  const wss = new WebSocketServer({ server, path: '/ws/telemetry' });
  const wsClients = new Set<WebSocket>();

  wss.on('connection', (ws) => {
    wsClients.add(ws);
    ws.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
    ws.on('close', () => {
      wsClients.delete(ws);
    });
  });

  executionBus.on('telemetry', (event: LiveExecutionEvent) => {
    const serialized = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // SSE Live Execution Stream (/api/executions/stream/:executionId)
  // ---------------------------------------------------------------------------
  app.get('/api/executions/stream/:executionId', (req: Request, res: Response) => {
    const { executionId } = req.params;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (ev: LiveExecutionEvent) => {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
      if (ev.type === 'execution:complete' || ev.type === 'execution:error') {
        cleanup();
        res.end();
      }
    };

    const channel = `execution:${executionId}`;
    executionBus.on(channel, sendEvent);

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      executionBus.off(channel, sendEvent);
    };

    req.on('close', cleanup);
  });

  // ---------------------------------------------------------------------------
  // Workflow Sync & Arming (Webhooks, Crons, MCP Server Triggers)
  // ---------------------------------------------------------------------------
  app.post('/api/workflows/sync', async (req: Request, res: Response) => {
    try {
      const { workflow } = req.body as { workflow?: WorkflowGraph };
      if (!workflow || !workflow.id || !workflow.ownerId) {
        res.status(400).json({ error: 'Valid workflow with id and ownerId is required.' });
        return;
      }

      await store.upsertWorkflow(workflow);
      cronManager.syncWorkflow(workflow);
      webhookRegistry.syncWorkflow(workflow);
      formsPoller.syncWorkflow(workflow);
      const syncedEndpoints = await syncWorkflowMcpEndpoints(workflow);

      res.json({
        synced: true,
        activeCronJobs: cronManager.getActiveJobCount(),
        activeWebhooks: webhookRegistry.getActiveCount(),
        activeFormPollers: formsPoller.getActiveCount(),
        mcpEndpoints: syncedEndpoints,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/workflows/:workflowId', async (req: Request, res: Response) => {
    try {
      const { workflowId } = req.params;
      cronManager.disarmWorkflow(workflowId);
      webhookRegistry.disarmWorkflow(workflowId);
      formsPoller.disarmWorkflow(workflowId);
      await store.deleteWorkflow(workflowId);
      res.json({ deleted: true, workflowId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Live Persistent Cron, Webhook & Google Forms Poller Registry Inspection
  app.get('/api/system/registry', (req: Request, res: Response) => {
    const ownerId = String(req.query.ownerId || '').trim();
    res.json({
      platform: 'Kshri Flow',
      version: '1.0.0',
      storageDriver: store.driverName,
      activeCronJobs: ownerId ? cronManager.listJobsByOwner(ownerId) : cronManager.listAll(),
      activeWebhooks: ownerId ? webhookRegistry.listByOwner(ownerId) : webhookRegistry.listAll(),
      activeFormPollers: formsPoller.listActivePollers(ownerId || undefined),
    });
  });

  // Sandboxed VM Expression Evaluator (n8n parity verification endpoint)
  app.post('/api/expressions/evaluate', (req: Request, res: Response) => {
    try {
      const {
        template,
        inputItems,
        itemIndex,
        nodeOutputs,
        lineageById,
        parentNodeId,
        variables,
      } = req.body as {
        template?: string;
        inputItems?: ExecutionItem[];
        itemIndex?: number;
        nodeOutputs?: Record<string, ExecutionItem[]>;
        lineageById?: Record<string, NodeLineageRecord>;
        parentNodeId?: string;
        variables?: Record<string, string>;
      };

      if (typeof template !== 'string') {
        res.status(400).json({ ok: false, error: 'template string is required.' });
        return;
      }

      const items = Array.isArray(inputItems) && inputItems.length > 0 ? inputItems : [{ json: {} }];
      const idx = Math.max(0, Math.min(Number(itemIndex || 0), items.length - 1));
      const nowIso = new Date().toISOString();

      const value = evaluateExpressionString(template, {
        $json: items[idx]?.json || {},
        $binary: items[idx]?.binary,
        $items: items,
        $itemIndex: idx,
        parentNodeId,
        lineageById,
        nodeOutputs: nodeOutputs || {},
        $now: nowIso,
        $today: nowIso.slice(0, 10),
        $vars: variables || {},
      });

      const preview =
        value === undefined
          ? 'undefined'
          : value === null
            ? 'null'
            : typeof value === 'object'
              ? JSON.stringify(value)
              : String(value);

      res.json({ ok: true, value, preview });
    } catch (err) {
      res.status(200).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Execute Full DAG Workflow (Returns executionId immediately or awaits result)
  // ---------------------------------------------------------------------------
  app.post('/api/workflows/execute', async (req: Request, res: Response) => {
    try {
      const { workflow, ownerId, triggerNodeId, triggerType, triggerPayload, credentials, asyncMode, demoDryRun } =
        req.body as {
          workflow?: WorkflowGraph;
          ownerId?: string;
          triggerNodeId?: string;
          triggerType?: string;
          triggerPayload?: Record<string, unknown>;
          credentials?: CredentialRecord[];
          asyncMode?: boolean;
          demoDryRun?: boolean;
        };

      if (!workflow || !ownerId) {
        res.status(400).json({ error: 'workflow and ownerId are required.' });
        return;
      }

      await store.upsertWorkflow(workflow);
      if (Array.isArray(credentials)) {
        for (const cred of credentials) {
          if (cred.ownerId === ownerId) {
            await store.upsertCredential(cred);
          }
        }
      }

      const authHeader = String(req.headers['x-workspace-token'] || '');
      const workspaceAccessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim() || undefined;

      const executionId = `exec_${crypto.randomBytes(6).toString('hex')}`;
      res.setHeader('X-Kshri-Flow-Execution-Id', executionId);

      if (asyncMode) {
        workflowRunner
          .execute({
            workflow,
            ownerId,
            triggerNodeId,
            triggerType: triggerType || 'manual',
            triggerPayload: triggerPayload || {},
            workspaceAccessToken,
            executionId,
            demoDryRun: Boolean(demoDryRun),
          })
          .catch((err) => console.error('[Kshri Flow WorkflowRunner] Async execution failed:', err));
        res.json({ executionId, status: 'running' });
        return;
      }

      const result = await workflowRunner.execute({
        workflow,
        ownerId,
        triggerNodeId,
        triggerType: triggerType || 'manual',
        triggerPayload: triggerPayload || {},
        workspaceAccessToken,
        executionId,
        demoDryRun: Boolean(demoDryRun),
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Test Single Node Step (3-Column Inspector "Test Step")
  // ---------------------------------------------------------------------------
  app.post('/api/nodes/test-step', async (req: Request, res: Response) => {
    try {
      const { workflow, nodeId, ownerId, inputItems, nodeOutputs, lineageById, parentNodeId, credentials } = req.body as {
        workflow?: WorkflowGraph;
        nodeId?: string;
        ownerId?: string;
        inputItems?: ExecutionItem[];
        nodeOutputs?: Record<string, ExecutionItem[]>;
        lineageById?: Record<string, NodeLineageRecord>;
        parentNodeId?: string;
        credentials?: CredentialRecord[];
      };

      if (!workflow || !nodeId || !ownerId) {
        res.status(400).json({ error: 'workflow, nodeId, and ownerId are required.' });
        return;
      }

      if (Array.isArray(credentials)) {
        for (const cred of credentials) {
          if (cred.ownerId === ownerId) {
            await store.upsertCredential(cred);
          }
        }
      }

      const authHeader = String(req.headers['x-workspace-token'] || '');
      const workspaceAccessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim() || undefined;

      const log = await workflowRunner.testSingleNode({
        workflow,
        nodeId,
        ownerId,
        inputItems: inputItems || [{ json: {} }],
        nodeOutputs: nodeOutputs || {},
        lineageById,
        parentNodeId,
        workspaceAccessToken,
      });

      res.json(log);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Execution History & Replay
  // ---------------------------------------------------------------------------
  app.get('/api/executions', async (req: Request, res: Response) => {
    const ownerId = String(req.query.ownerId || '').trim();
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param is required.' });
      return;
    }
    const list = await store.listExecutionsByOwner(ownerId, 50);
    res.json({ executions: list });
  });

  // ---------------------------------------------------------------------------
  // AES-256-GCM Credential Vault API (Plaintext NEVER returned to browser)
  // ---------------------------------------------------------------------------
  app.post('/api/vault/encrypt', async (req: Request, res: Response) => {
    try {
      const { id, ownerId, name, type, secrets } = req.body as {
        id?: string;
        ownerId?: string;
        name?: string;
        type?: CredentialType;
        secrets?: Record<string, string>;
      };

      if (!ownerId || !name || !type || !secrets || typeof secrets !== 'object') {
        res.status(400).json({ error: 'ownerId, name, type, and secrets object are required.' });
        return;
      }

      const encryptedPayload = encryptSecretPayload(secrets);
      const firstSecretVal = Object.values(secrets).find((v) => typeof v === 'string' && v.trim().length > 0) || '';
      const keyHint = maskSecretValue(firstSecretVal);

      const record: CredentialRecord = {
        id: id || `cred_${crypto.randomBytes(6).toString('hex')}`,
        ownerId,
        name: name.trim().slice(0, 120),
        type,
        encryptedPayload,
        keyHint,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await store.upsertCredential(record);
      res.json({ credential: record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/vault/sync', async (req: Request, res: Response) => {
    const { ownerId, credentials } = req.body as { ownerId?: string; credentials?: CredentialRecord[] };
    if (!ownerId || !Array.isArray(credentials)) {
      res.status(400).json({ error: 'ownerId and credentials[] required.' });
      return;
    }
    for (const cred of credentials) {
      if (cred.ownerId === ownerId) {
        await store.upsertCredential(cred);
      }
    }
    res.json({ synced: credentials.length });
  });

  // ---------------------------------------------------------------------------
  // Google OAuth 2.0 Credential Integration (/api/oauth/google + callback + session sync)
  // ---------------------------------------------------------------------------
  app.get('/api/oauth/google', (req: Request, res: Response) => {
    const ownerId = String(req.query.ownerId || 'local_studio_operator').trim();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`);
    const reqOrigin = `${proto}://${host}`;
    const result = createGoogleOAuthUrl(ownerId, reqOrigin);

    if (req.query.redirect === '1' && result.configured && result.url) {
      res.redirect(result.url);
      return;
    }

    res.json({
      ...result,
      mode: result.configured ? 'custom_oauth2_offline' : 'firebase_workspace_popup',
    });
  });

  app.get(['/api/oauth/google/callback', '/api/oauth/google/callback/'], async (req: Request, res: Response) => {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    const oauthErr = String(req.query.error || '');

    const renderPopupCloseHtml = (payload: Record<string, unknown>, heading: string, subtitle: string) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Kshri Flow — Google OAuth</title></head>
  <body style="background:#0B0F17;color:#E6EDF7;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;max-width:420px;padding:24px;border:1px solid #232D42;border-radius:12px;background:#131926;">
      <h2 style="margin:0 0 8px;font-size:16px;">${heading}</h2>
      <p style="margin:0;font-size:13px;color:#94A3B8;">${subtitle}</p>
    </div>
    <script>
      try {
        if (window.opener) {
          window.opener.postMessage(${safeJson}, '*');
        }
      } catch (e) {}
      setTimeout(function () { window.close(); }, 600);
    </script>
  </body>
</html>`;
    };

    if (oauthErr || !code || !state) {
      res
        .status(400)
        .type('html')
        .send(
          renderPopupCloseHtml(
            { type: 'KSHRI_GOOGLE_OAUTH_ERROR', error: oauthErr || 'Missing authorization code or state.' },
            'Google Authorization Cancelled',
            'You can close this window and retry from Kshri Flow Credentials Manager.'
          )
        );
      return;
    }

    try {
      const { credential, email } = await handleGoogleOAuthCallback(code, state);
      res
        .status(200)
        .type('html')
        .send(
          renderPopupCloseHtml(
            { type: 'KSHRI_GOOGLE_OAUTH_SUCCESS', credential, email },
            'Google Account Connected',
            `Encrypted OAuth tokens for ${email} saved to Kshri Flow Vault. Closing window...`
          )
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res
        .status(400)
        .type('html')
        .send(
          renderPopupCloseHtml(
            { type: 'KSHRI_GOOGLE_OAUTH_ERROR', error: msg },
            'Google OAuth Error',
            msg.replace(/[<>&]/g, '')
          )
        );
    }
  });

  app.post('/api/oauth/google/session', async (req: Request, res: Response) => {
    try {
      const { ownerId, email } = req.body as { ownerId?: string; email?: string };
      const authHeader = String(req.headers['x-workspace-token'] || '');
      const accessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim();

      if (!ownerId || !accessToken) {
        res.status(400).json({ error: 'ownerId and x-workspace-token header are required.' });
        return;
      }

      const credential = await saveGoogleWorkspaceSessionCredential({
        ownerId,
        email: email || 'Google Workspace',
        accessToken,
      });
      res.json({ credential });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Real Google Forms Discovery, Question Mapping & Test Submission Fetch
  // ---------------------------------------------------------------------------
  app.get('/api/google/forms', async (req: Request, res: Response) => {
    try {
      const ownerId = String(req.query.ownerId || 'local_studio_operator').trim();
      const credentialId = String(req.query.credentialId || '').trim() || undefined;
      const authHeader = String(req.headers['x-workspace-token'] || '');
      const workspaceAccessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim() || undefined;

      const auth = await resolveGoogleAuth({ ownerId, credentialId, workspaceAccessToken });
      if (!auth || auth.mode !== 'oauth2') {
        res.status(401).json({
          error: 'Google Account not connected. Click "Sign in with Google" in Credentials Manager to load your Google Forms.',
        });
        return;
      }

      const forms = await listGoogleForms(auth.client);
      res.json({ forms });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/google/forms/:formId/schema', async (req: Request, res: Response) => {
    try {
      const { formId } = req.params;
      const ownerId = String(req.query.ownerId || 'local_studio_operator').trim();
      const credentialId = String(req.query.credentialId || '').trim() || undefined;
      const authHeader = String(req.headers['x-workspace-token'] || '');
      const workspaceAccessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim() || undefined;

      const auth = await resolveGoogleAuth({ ownerId, credentialId, workspaceAccessToken });
      if (!auth || auth.mode !== 'oauth2') {
        res.status(401).json({ error: 'Google Account OAuth required to inspect Google Form schema.' });
        return;
      }

      const schema = await getGoogleFormSchema(auth.client, formId);
      res.json({ schema });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/google/forms/:formId/fetch-test', async (req: Request, res: Response) => {
    try {
      const { formId } = req.params;
      const { ownerId, credentialId } = req.body as { ownerId?: string; credentialId?: string };
      const authHeader = String(req.headers['x-workspace-token'] || '');
      const workspaceAccessToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim() || undefined;

      const cleanId = (formId || '').trim();
      const auth = await resolveGoogleAuth({
        ownerId: ownerId || 'local_studio_operator',
        credentialId,
        workspaceAccessToken,
      });

      if (cleanId && cleanId !== 'demo' && auth && auth.mode === 'oauth2') {
        const { schema, submissions } = await fetchGoogleFormResponses(auth.client, cleanId);
        if (submissions.length > 0) {
          const latest = submissions[submissions.length - 1];
          res.json({
            source: 'live_google_form',
            schema,
            totalResponses: submissions.length,
            submission: latest.fields,
          });
          return;
        }
        // Connected real form exists, but has 0 responses yet: build realistic test item matching real form questions!
        const syntheticFields: Record<string, unknown> = {
          'Response ID': `sample_${crypto.randomBytes(5).toString('hex')}`,
          'Submitted At': new Date().toISOString(),
          'Form Title': schema.title,
          formId: schema.formId,
        };
        for (const q of schema.questions) {
          const lower = q.title.toLowerCase();
          if (lower.includes('email')) syntheticFields[q.title] = 'aarav.sharma@vertexcloud.io';
          else if (lower.includes('name')) syntheticFields[q.title] = 'Aarav Sharma';
          else if (lower.includes('company') || lower.includes('org')) syntheticFields[q.title] = 'Vertex Cloud Labs';
          else syntheticFields[q.title] = `Sample response for ${q.title}`;
        }
        res.json({
          source: 'sample_from_live_schema',
          schema,
          totalResponses: 0,
          submission: syntheticFields,
        });
        return;
      }

      // No live formId or Google account connected yet: return rich demo submission for instant testing
      res.json({
        source: 'sample_submission',
        totalResponses: 1,
        schema: {
          formId: cleanId || 'demo',
          title: 'Product Launch Early Access Registration',
          description: 'Sample form schema for instant pipeline testing',
          questions: [
            { questionId: 'q_full_name', title: 'Full Name', type: 'text' },
            { questionId: 'q_email', title: 'Email Address', type: 'text' },
            { questionId: 'q_company', title: 'Company', type: 'text' },
            { questionId: 'q_use_case', title: 'Primary Use Case', type: 'text' },
          ],
          questionMap: {
            q_full_name: 'Full Name',
            q_email: 'Email Address',
            q_company: 'Company',
            q_use_case: 'Primary Use Case',
          },
        },
        submission: {
          'Response ID': `ACYDBNh8k2_${crypto.randomBytes(4).toString('hex')}`,
          'Submitted At': new Date().toISOString(),
          'Form Title': 'Product Launch Early Access Registration',
          'Full Name': 'Aarav Sharma',
          'Email Address': 'aarav.sharma@vertexcloud.io',
          Company: 'Vertex Cloud Labs',
          'Primary Use Case': 'Automate onboarding emails and CRM lead logging',
        },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Live Webhook Trigger Receiver (/api/webhooks/:workflowId/:path)
  // ---------------------------------------------------------------------------
  app.post('/api/webhooks/listen-test', (req: Request, res: Response) => {
    const { workflowId, path: hookPath } = req.body as { workflowId?: string; path?: string };
    if (!workflowId || !hookPath) {
      res.status(400).json({ error: 'workflowId and path are required.' });
      return;
    }
    const cleanPath = hookPath.replace(/^\/+/, '');
    const key = `${workflowId}:${cleanPath}`;
    webhookTestListeners.set(key, {
      workflowId,
      path: cleanPath,
      expiresAt: Date.now() + 120000,
    });
    res.json({ listening: true, expiresInMs: 120000, key });
  });

  app.all('/api/webhooks/:workflowId/:hookPath', async (req: Request, res: Response) => {
    try {
      const { workflowId, hookPath } = req.params;
      const cleanPath = hookPath.replace(/^\/+/, '');
      const registeredListener = webhookRegistry.getListener(workflowId, cleanPath);
      const workflow = await store.getWorkflow(workflowId);
      if (!workflow) {
        res.status(404).json({ error: `Workflow "${workflowId}" not found.` });
        return;
      }

      const hookNode = workflow.nodes.find(
        (n) =>
          n.type === 'webhook_trigger' &&
          String(n.config.path || 'incoming-hook').replace(/^\/+/, '') === cleanPath
      );

      if (!hookNode) {
        res.status(404).json({ error: `No Webhook Trigger matching path "/${cleanPath}" found.` });
        return;
      }

      const expectedMethod = String(hookNode.config.httpMethod || 'POST').toUpperCase();
      if (expectedMethod !== 'ALL' && req.method.toUpperCase() !== expectedMethod) {
        res.status(405).json({ error: `Method ${req.method} not allowed; expected ${expectedMethod}.` });
        return;
      }

      // Optional HMAC SHA-256 signature verification
      if (hookNode.config.requireHmac && hookNode.credentialId) {
        const cred = await store.getCredential(hookNode.credentialId, workflow.ownerId);
        if (!cred) {
          res.status(401).json({ error: 'Configured HMAC secret credential not found.' });
          return;
        }
        const secrets = decryptSecretPayload(cred.encryptedPayload);
        const secret = secrets.secret || secrets.apiKey || secrets.token || '';
        const sigHeaderName = String(hookNode.config.hmacHeader || 'x-kshri-signature').toLowerCase();
        const sigHeader = String(req.headers[sigHeaderName] || '');
        const rawBody = (req as Request & { rawBody?: string }).rawBody || JSON.stringify(req.body || {});
        if (!sigHeader || !verifyHmacSha256(rawBody, sigHeader, secret)) {
          res.status(401).json({ error: 'Invalid HMAC signature.' });
          return;
        }
      }

      const payload: Record<string, unknown> = {
        method: req.method,
        path: cleanPath,
        headers: req.headers,
        query: req.query,
        body: req.body && typeof req.body === 'object' ? req.body : {},
        ...(req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}),
        receivedAt: new Date().toISOString(),
      };

      const testKey = `${workflowId}:${cleanPath}`;
      const listener = webhookTestListeners.get(testKey);
      const isTestListen = listener && listener.expiresAt > Date.now();

      if (isTestListen) {
        webhookTestListeners.delete(testKey);
        executionBus.emit('telemetry', {
          type: 'webhook:test_captured',
          executionId: 'test_capture',
          workflowId,
          nodeId: hookNode.id,
          payload,
          timestamp: new Date().toISOString(),
        } satisfies LiveExecutionEvent);
      }

      if (!workflow.active && !registeredListener && !isTestListen) {
        res.status(503).json({
          error: 'Workflow is currently Inactive. Toggle Active or enable "Listen for Test Event" in the Webhook Trigger node.',
        });
        return;
      }

      const execution = await workflowRunner.execute({
        workflow,
        ownerId: workflow.ownerId,
        triggerNodeId: hookNode.id,
        triggerType: `webhook:${req.method}`,
        triggerPayload: payload,
      });

      res.setHeader('X-Kshri-Flow-Execution-Id', execution.id);
      const lastLog = execution.nodeLogs[execution.nodeLogs.length - 1];
      res.status(execution.status === 'error' ? 500 : 200).json({
        executionId: execution.id,
        status: execution.status,
        durationMs: execution.durationMs,
        output: lastLog?.outputItems?.map((i) => i.json) || [],
        error: execution.error,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Live Chat Trigger Endpoint (/api/chat/:workflowId)
  // ---------------------------------------------------------------------------
  app.post('/api/chat/:workflowId', async (req: Request, res: Response) => {
    try {
      const { workflowId } = req.params;
      const { message, sessionId, workflow: inlineWorkflow, ownerId } = req.body as {
        message?: string;
        sessionId?: string;
        workflow?: WorkflowGraph;
        ownerId?: string;
      };

      const workflow = inlineWorkflow || (await store.getWorkflow(workflowId));
      if (!workflow) {
        res.status(404).json({ error: 'Workflow not found.' });
        return;
      }
      if (inlineWorkflow) await store.upsertWorkflow(inlineWorkflow);

      const chatNode =
        workflow.nodes.find((n) => n.type === 'chat_trigger') ||
        workflow.nodes.find((n) => n.category === 'trigger');

      const execution = await workflowRunner.execute({
        workflow,
        ownerId: ownerId || workflow.ownerId,
        triggerNodeId: chatNode?.id,
        triggerType: 'chat',
        triggerPayload: {
          message: String(message || ''),
          query: String(message || ''),
          sessionId: sessionId || 'chat-default',
          sentAt: new Date().toISOString(),
        },
      });

      const lastLog = execution.nodeLogs[execution.nodeLogs.length - 1];
      const finalJson = lastLog?.outputItems?.[0]?.json || {};
      const reply =
        typeof finalJson.output === 'string'
          ? finalJson.output
          : typeof finalJson.summary === 'string'
            ? finalJson.summary
            : JSON.stringify(finalJson, null, 2);

      res.json({
        executionId: execution.id,
        status: execution.status,
        reply,
        durationMs: execution.durationMs,
        nodeLogs: execution.nodeLogs,
        error: execution.error,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Bidirectional MCP Protocol Routes
  // ---------------------------------------------------------------------------
  // 1. Built-in Live Reference MCP Server (Streamable HTTP)
  app.all('/api/mcp/demo-tools', async (req: Request, res: Response) => {
    try {
      await handleBuiltInDemoMcpServer(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          id: null,
        });
      }
    }
  });

  // 2. Dynamic Per-Workflow MCP Server Endpoint (/api/mcp/server/:serverId)
  app.all('/api/mcp/server/:serverId', async (req: Request, res: Response) => {
    try {
      await handleWorkflowMcpServerRequest(req, res, async (workflow, triggerNodeId, payload, triggerType) => {
        const execution = await workflowRunner.execute({
          workflow,
          ownerId: workflow.ownerId,
          triggerNodeId,
          triggerType,
          triggerPayload: payload,
        });
        const lastLog = execution.nodeLogs[execution.nodeLogs.length - 1];
        return {
          status: execution.status,
          executionId: execution.id,
          output: lastLog?.outputItems?.map((i) => i.json) || [],
          error: execution.error,
        };
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          id: null,
        });
      }
    }
  });

  // 3. MCP Server Management (List / Rotate API Key / Test Call)
  app.post('/api/mcp/server/:serverId/rotate-key', async (req: Request, res: Response) => {
    const { serverId } = req.params;
    const { ownerId } = req.body as { ownerId?: string };
    const existing = await store.getMcpEndpoint(serverId);
    if (!existing || (ownerId && existing.ownerId !== ownerId)) {
      res.status(404).json({ error: 'MCP Server endpoint not found.' });
      return;
    }
    const generated = generateApiKey('kf_mcp');
    const updated: McpEndpointRecord = {
      ...existing,
      apiKeyHash: generated.hash,
      keyPrefix: generated.keyPrefix,
      updatedAt: new Date().toISOString(),
    };
    await store.upsertMcpEndpoint(updated);
    res.json({ endpoint: updated, plaintextApiKey: generated.plaintext });
  });

  app.get('/api/mcp/endpoints', async (req: Request, res: Response) => {
    const ownerId = String(req.query.ownerId || '').trim();
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param required.' });
      return;
    }
    const endpoints = await store.listMcpEndpointsByOwner(ownerId);
    res.json({ endpoints });
  });

  // 4. MCP Client Tool Discovery & Test Invocation
  app.post('/api/mcp/client/discover', async (req: Request, res: Response) => {
    try {
      const { serverUrl, transport, credentialId, ownerId, authHeaderName, bearerToken } = req.body as {
        serverUrl?: string;
        transport?: 'streamable_http' | 'sse';
        credentialId?: string;
        ownerId?: string;
        authHeaderName?: string;
        bearerToken?: string;
      };
      if (!serverUrl) {
        res.status(400).json({ error: 'serverUrl is required.' });
        return;
      }

      const headers: Record<string, string> = {};
      const headerName = authHeaderName || 'Authorization';
      if (bearerToken) {
        headers[headerName] = bearerToken.startsWith('Bearer ') ? bearerToken : `Bearer ${bearerToken}`;
      } else if (credentialId && ownerId) {
        const cred = await store.getCredential(credentialId, ownerId);
        if (cred) {
          const secrets = decryptSecretPayload(cred.encryptedPayload);
          if (secrets.token) headers[headerName] = `Bearer ${secrets.token}`;
          else if (secrets.apiKey) headers[headerName] = secrets.apiKey;
          else if (secrets.headerValue) headers[secrets.headerName || headerName] = secrets.headerValue;
        }
      }

      const tools = await discoverExternalMcpTools({
        serverUrl,
        transport: transport || 'streamable_http',
        headers,
      });
      res.json({ tools });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/mcp/client/call', async (req: Request, res: Response) => {
    try {
      const { serverUrl, transport, toolName, args, bearerToken, authHeaderName } = req.body as {
        serverUrl?: string;
        transport?: 'streamable_http' | 'sse';
        toolName?: string;
        args?: Record<string, unknown>;
        bearerToken?: string;
        authHeaderName?: string;
      };
      if (!serverUrl || !toolName) {
        res.status(400).json({ error: 'serverUrl and toolName are required.' });
        return;
      }
      const headers: Record<string, string> = {};
      if (bearerToken) {
        headers[authHeaderName || 'Authorization'] = bearerToken.startsWith('Bearer ')
          ? bearerToken
          : `Bearer ${bearerToken}`;
      }
      const result = await invokeExternalMcpTool({
        serverUrl,
        transport: transport || 'streamable_http',
        headers,
        toolName,
        args: args || {},
      });
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Vite Dev Middleware / Production Static Bundle
  // ---------------------------------------------------------------------------
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Kshri Flow] Full-stack engine listening on http://0.0.0.0:${PORT} (storage: ${store.driverName})`);
  });
}

bootstrap().catch((err) => {
  console.error('[Kshri Flow] Fatal boot error:', err);
  process.exit(1);
});
