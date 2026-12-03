import crypto from 'crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import type {
  CredentialRecord,
  ExecutionItem,
  LiveExecutionEvent,
  McpEndpointRecord,
  PlanTier,
  WorkflowGraph,
} from '../src/shared/types';
import { isValidPlanTier, PLAN_CATALOG } from '../src/shared/plans';
import {
  decryptSecretPayload,
  encryptSecretPayload,
  generateApiKey,
  maskSecretValue,
  verifyHmacSha256,
  verifyStripeWebhookSignature,
} from './cryptoVault';
import { store } from './storageAdapter';
import { executionBus, workflowRunner } from './workflowRunner';
import { cronManager } from './cronManager';
import { webhookRegistry } from './webhookRegistry';
import { formsPoller } from './formsPoller';
import {
  createGoogleOAuthUrl,
  fetchGoogleFormResponses,
  getGoogleFormSchema,
  getGoogleOAuthCallbackUrl,
  handleGoogleOAuthCallback,
  isConfiguredEnv,
  isCustomGoogleOAuthConfigured,
  listGoogleForms,
  resolveBaseUrl,
  resolveGoogleAuth,
  saveGoogleWorkspaceSessionCredential,
} from './googleWorkspace';
import { evaluateExpressionString, type NodeLineageRecord } from './expressionEngine';
import {
  discoverExternalMcpTools,
  extractMcpToolsFromWorkflow,
  handleBuiltInDemoMcpServer,
  handleWorkflowMcpServerRequest,
  handleWorkflowMcpSseConnect,
  handleWorkflowMcpSseMessage,
  invokeExternalMcpTool,
} from './mcpEngine';
import {
  BillingPlanSchema,
  CreateWorkflowSchema,
  EvaluateExpressionSchema,
  formatZodError,
  McpCallSchema,
  McpDiscoverSchema,
  PaginationQuerySchema,
  TestStepSchema,
  UpdateWorkflowSchema,
  VaultEncryptSchema,
  VaultSyncSchema,
  WebhookListenTestSchema,
  WorkflowExecuteSchema,
  WorkflowSyncSchema,
} from './validators';

export interface CreateAppOptions {
  enableRateLimit?: boolean;
  bootedAtMs?: number;
}

// Webhook "Listen for Test Event" active listener registry
const webhookTestListeners = new Map<string, { workflowId: string; path: string; expiresAt: number }>();

/**
 * Extracts the active public origin (`https://host`) from incoming request headers,
 * respecting reverse proxies (`x-forwarded-proto` + `x-forwarded-host`).
 */
export function getRequestOrigin(req: Request): string {
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http');
  const proto = rawProto.split(',')[0].trim() || 'http';
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${Number(process.env.PORT) || 3000}`);
  const host = rawHost.split(',')[0].trim();
  return `${proto}://${host}`;
}

function resolveActorOwnerId(req: Request): string {
  const fromHeader = String(req.headers['x-owner-id'] || '').trim();
  const fromQuery = String(req.query.ownerId || '').trim();
  const fromBody =
    req.body && typeof req.body === 'object' && typeof (req.body as { ownerId?: unknown }).ownerId === 'string'
      ? (req.body as { ownerId: string }).ownerId.trim()
      : '';
  return fromHeader || fromQuery || fromBody;
}

function buildAllowedOriginChecker() {
  const configuredOrigins = new Set<string>();
  for (const raw of [process.env.APP_BASE_URL, process.env.APP_URL, process.env.CORS_ALLOWED_ORIGINS]) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim().replace(/\/+$/, '');
      if (isConfiguredEnv(trimmed)) {
        configuredOrigins.add(trimmed);
      }
    }
  }

  return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // Allow non-browser requests (curl, server-to-server webhooks, MCP clients, same-origin requests)
    if (!origin) {
      callback(null, true);
      return;
    }
    const normalized = origin.replace(/\/+$/, '');
    if (configuredOrigins.has(normalized)) {
      callback(null, true);
      return;
    }
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.endsWith('.run.app') ||
        host.endsWith('.web.app') ||
        host.endsWith('.firebaseapp.com') ||
        host.endsWith('.aistudio.google.com')
      ) {
        callback(null, true);
        return;
      }
    } catch {
      // Invalid Origin header
    }
    callback(new Error(`CORS policy blocked origin "${origin}". Configure APP_BASE_URL or CORS_ALLOWED_ORIGINS.`));
  };
}

export async function syncWorkflowMcpEndpoints(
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

export function createApp(options?: CreateAppOptions): Express {
  const app = express();
  app.set('trust proxy', 1);
  const bootedAtMs = options?.bootedAtMs ?? Date.now();
  const enableRateLimit = options?.enableRateLimit ?? process.env.NODE_ENV !== 'test';

  // ---------------------------------------------------------------------------
  // Security Middleware: Helmet + Strict Dynamic CORS + Rate Limiting
  // ---------------------------------------------------------------------------
  app.use(
    helmet({
      // Allow iframe preview embedding in Google AI Studio & Vite SPA inline styles/scripts
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin: buildAllowedOriginChecker(),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Owner-Id',
        'X-Workspace-Token',
        'X-Kshri-Signature',
        'Mcp-Session-Id',
      ],
      exposedHeaders: ['X-Kshri-Flow-Version', 'X-Kshri-Flow-Execution-Id', 'Mcp-Session-Id'],
    })
  );

  // Kshri Flow platform API headers
  app.use((_req, res, next) => {
    res.setHeader('X-Powered-By', 'Kshri-Flow/1.0');
    res.setHeader('X-Kshri-Flow-Version', '1.0.0');
    next();
  });

  // Capture raw body for HMAC webhook & billing signature verification alongside parsed JSON
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  const noopLimiter = (_req: Request, _res: Response, next: NextFunction) => next();

  // 100 req/min per IP on general /api/* routes (skipping health, webhooks, and MCP endpoints which have dedicated limits)
  const apiRateLimiter = enableRateLimit
    ? rateLimit({
        windowMs: 60 * 1000,
        max: 100,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        skip: (req) =>
          req.path === '/health' ||
          req.path === '/ready' ||
          req.path.startsWith('/webhooks/') ||
          req.path.startsWith('/mcp/server/'),
        message: {
          error: 'API rate limit exceeded (100 requests/min). Please retry shortly.',
          code: 'API_RATE_LIMITED',
        },
      })
    : noopLimiter;

  // 300 req/min per workflow on public webhooks
  const webhookRateLimiter = enableRateLimit
    ? rateLimit({
        windowMs: 60 * 1000,
        max: 300,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        keyGenerator: (req) => `webhook:${req.params.workflowId || 'unknown'}`,
        message: {
          error: 'Too many webhook requests for this workflow (300/min limit). Please retry shortly.',
          code: 'WEBHOOK_RATE_LIMITED',
        },
      })
    : noopLimiter;

  const mcpServerRateLimiter = enableRateLimit
    ? rateLimit({
        windowMs: 60 * 1000,
        max: 120,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
          jsonrpc: '2.0',
          error: { code: -32029, message: 'Rate limit exceeded on MCP server endpoint. Retry shortly.' },
          id: null,
        },
      })
    : noopLimiter;

  app.use('/api', apiRateLimiter);

  // ---------------------------------------------------------------------------
  // Liveness (/api/health), Readiness (/api/ready) & Runtime Config (/api/config/runtime)
  // ---------------------------------------------------------------------------
  app.get('/api/health', async (_req: Request, res: Response) => {
    const allMcp = await store.listAllMcpEndpoints();
    res.json({
      status: 'ok',
      service: 'kshri-flow',
      version: '1.0.0',
      uptimeSec: Math.floor((Date.now() - bootedAtMs) / 1000),
      storageDriver: store.driverName,
      activeCronJobs: cronManager.getActiveJobCount(),
      activeWebhooks: webhookRegistry.getActiveCount(),
      activeFormPollers: formsPoller.getActiveCount(),
      activeMcpEndpoints: allMcp.filter((e) => e.active).length,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', async (_req: Request, res: Response) => {
    const storageHealth = await store.checkHealth();
    if (!storageHealth.ok) {
      res.status(503).json({
        status: 'degraded',
        service: 'kshri-flow',
        storage: storageHealth,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    res.status(200).json({
      status: 'ready',
      service: 'kshri-flow',
      storage: storageHealth,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/config/runtime', (req: Request, res: Response) => {
    const reqOrigin = getRequestOrigin(req);
    const detectedBaseUrl = resolveBaseUrl(reqOrigin);
    const oauthCallbackUrl = getGoogleOAuthCallbackUrl(reqOrigin);
    res.json({
      platform: 'Kshri Flow',
      version: '1.0.0',
      detectedBaseUrl,
      oauthCallbackUrl,
      optionalFeatures: {
        customGoogleOAuth: isCustomGoogleOAuthConfigured(),
        stripeWebhook: isConfiguredEnv(process.env.STRIPE_WEBHOOK_SECRET),
        razorpayWebhook: isConfiguredEnv(process.env.RAZORPAY_WEBHOOK_SECRET),
        geminiConfigured: isConfiguredEnv(process.env.GEMINI_API_KEY),
      },
    });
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
  // Multi-Tenant Workflow REST CRUD (/api/workflows) with Strict ownerId Isolation & Pagination
  // ---------------------------------------------------------------------------
  app.get('/api/workflows', async (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req);
    const parsed = PaginationQuerySchema.safeParse({
      ownerId,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const page = await store.listWorkflowsPaginated(parsed.data.ownerId, {
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
    res.json({
      workflows: page.items,
      ...page,
    });
  });

  app.post('/api/workflows', async (req: Request, res: Response) => {
    const parsed = CreateWorkflowSchema.safeParse({
      ...req.body,
      ownerId: resolveActorOwnerId(req) || req.body?.ownerId,
    });
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const nowIso = new Date().toISOString();
    const id = parsed.data.id || `wf_${crypto.randomBytes(6).toString('hex')}`;
    const existing = await store.getWorkflow(id);
    if (existing && existing.ownerId !== parsed.data.ownerId) {
      res.status(403).json({
        error: 'Forbidden: workflow ID belongs to another workspace.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    if (parsed.data.active && !existing?.active) {
      const usage = await store.getWorkspaceUsage(parsed.data.ownerId);
      if (usage.activeWorkflowCount >= usage.limits.maxActiveWorkflows) {
        res.status(402).json({
          error: `Active workflow limit reached (${usage.activeWorkflowCount}/${usage.limits.maxActiveWorkflows}) on the ${usage.plan.toUpperCase()} plan.`,
          code: 'PLAN_ACTIVE_WORKFLOW_LIMIT',
          usage,
        });
        return;
      }
    }

    const workflow: WorkflowGraph = {
      id,
      ownerId: parsed.data.ownerId,
      name: parsed.data.name,
      description: parsed.data.description,
      active: parsed.data.active,
      version: parsed.data.version,
      tags: parsed.data.tags,
      nodes: parsed.data.nodes as WorkflowGraph['nodes'],
      edges: parsed.data.edges as WorkflowGraph['edges'],
      settings: parsed.data.settings || {
        timezone: 'UTC',
        executionTimeoutMs: 60000,
        saveExecutionData: true,
      },
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    await store.upsertWorkflow(workflow);
    cronManager.syncWorkflow(workflow);
    webhookRegistry.syncWorkflow(workflow);
    formsPoller.syncWorkflow(workflow);
    const mcpEndpoints = await syncWorkflowMcpEndpoints(workflow);

    res.status(201).json({ workflow, mcpEndpoints });
  });

  app.get('/api/workflows/:workflowId', async (req: Request, res: Response) => {
    const { workflowId } = req.params;
    const ownerId = resolveActorOwnerId(req);
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param or x-owner-id header is required.' });
      return;
    }
    const workflow = await store.getWorkflow(workflowId);
    if (!workflow) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (workflow.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: you do not have permission to access this workflow.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }
    res.json({ workflow });
  });

  app.put('/api/workflows/:workflowId', async (req: Request, res: Response) => {
    const { workflowId } = req.params;
    const parsed = UpdateWorkflowSchema.safeParse({
      ...req.body,
      ownerId: resolveActorOwnerId(req) || req.body?.ownerId,
    });
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const existing = await store.getWorkflow(workflowId);
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (existing.ownerId !== parsed.data.ownerId) {
      res.status(403).json({
        error: 'Forbidden: you cannot modify another workspace’s workflow.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    const nextActive = parsed.data.active ?? existing.active;
    if (nextActive && !existing.active) {
      const usage = await store.getWorkspaceUsage(existing.ownerId);
      if (usage.activeWorkflowCount >= usage.limits.maxActiveWorkflows) {
        res.status(402).json({
          error: `Active workflow limit reached (${usage.activeWorkflowCount}/${usage.limits.maxActiveWorkflows}) on the ${usage.plan.toUpperCase()} plan.`,
          code: 'PLAN_ACTIVE_WORKFLOW_LIMIT',
          usage,
        });
        return;
      }
    }

    const updated: WorkflowGraph = {
      ...existing,
      name: parsed.data.name ?? existing.name,
      description: parsed.data.description ?? existing.description,
      active: nextActive,
      version: parsed.data.version ?? existing.version + 1,
      tags: parsed.data.tags ?? existing.tags,
      nodes: (parsed.data.nodes as WorkflowGraph['nodes']) ?? existing.nodes,
      edges: (parsed.data.edges as WorkflowGraph['edges']) ?? existing.edges,
      settings: parsed.data.settings ?? existing.settings,
      updatedAt: new Date().toISOString(),
    };

    await store.upsertWorkflow(updated);
    cronManager.syncWorkflow(updated);
    webhookRegistry.syncWorkflow(updated);
    formsPoller.syncWorkflow(updated);
    const mcpEndpoints = await syncWorkflowMcpEndpoints(updated);

    res.json({ workflow: updated, mcpEndpoints });
  });

  // ---------------------------------------------------------------------------
  // Workflow Sync & Arming (Webhooks, Crons, MCP Server Triggers)
  // ---------------------------------------------------------------------------
  app.post('/api/workflows/sync', async (req: Request, res: Response) => {
    const parsed = WorkflowSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const workflow = parsed.data.workflow as WorkflowGraph;

    // Strict tenant ownership check: prevent overwriting another tenant's workflow
    const existingWf = await store.getWorkflow(workflow.id);
    if (existingWf && existingWf.ownerId !== workflow.ownerId) {
      res.status(403).json({
        error: 'Forbidden: workflow ID belongs to another workspace.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    // Enforce per-plan active workflow cap when arming a workflow
    if (workflow.active) {
      const wasAlreadyActive = Boolean(existingWf?.active);
      if (!wasAlreadyActive) {
        const usage = await store.getWorkspaceUsage(workflow.ownerId);
        if (usage.activeWorkflowCount >= usage.limits.maxActiveWorkflows) {
          res.status(402).json({
            error: `Active workflow limit reached (${usage.activeWorkflowCount}/${usage.limits.maxActiveWorkflows}) on the ${usage.plan.toUpperCase()} plan. Upgrade your plan in Billing to arm more workflows.`,
            code: 'PLAN_ACTIVE_WORKFLOW_LIMIT',
            usage,
          });
          return;
        }
      }
    }

    await store.upsertWorkflow(workflow);
    cronManager.syncWorkflow(workflow);
    webhookRegistry.syncWorkflow(workflow);
    formsPoller.syncWorkflow(workflow);
    const syncedEndpoints = await syncWorkflowMcpEndpoints(workflow);
    const usage = await store.getWorkspaceUsage(workflow.ownerId);

    res.json({
      synced: true,
      activeCronJobs: cronManager.getActiveJobCount(),
      activeWebhooks: webhookRegistry.getActiveCount(),
      activeFormPollers: formsPoller.getActiveCount(),
      mcpEndpoints: syncedEndpoints,
      usage,
    });
  });

  app.delete('/api/workflows/:workflowId', async (req: Request, res: Response) => {
    const { workflowId } = req.params;
    const ownerId = resolveActorOwnerId(req);
    const existing = await store.getWorkflow(workflowId);

    if (existing && ownerId && existing.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: you cannot delete another workspace’s workflow.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    if (!existing && ownerId) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }

    cronManager.disarmWorkflow(workflowId);
    webhookRegistry.disarmWorkflow(workflowId);
    formsPoller.disarmWorkflow(workflowId);
    await store.deleteWorkflow(workflowId);
    res.json({ deleted: true, workflowId });
  });

  // Live Persistent Cron, Webhook & Google Forms Poller Registry Inspection
  app.get('/api/system/registry', (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req);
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
    const parsed = EvaluateExpressionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, ...formatZodError(parsed.error) });
      return;
    }

    try {
      const { template, inputItems, itemIndex, nodeOutputs, lineageById, parentNodeId, variables } = parsed.data;
      const items =
        Array.isArray(inputItems) && inputItems.length > 0 ? (inputItems as ExecutionItem[]) : [{ json: {} }];
      const idx = Math.max(0, Math.min(Number(itemIndex || 0), items.length - 1));
      const nowIso = new Date().toISOString();

      const value = evaluateExpressionString(template, {
        $json: items[idx]?.json || {},
        $binary: items[idx]?.binary,
        $items: items,
        $itemIndex: idx,
        parentNodeId,
        lineageById: lineageById as Record<string, NodeLineageRecord> | undefined,
        nodeOutputs: (nodeOutputs as Record<string, ExecutionItem[]>) || {},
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
    const parsed = WorkflowExecuteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const { workflow: rawWorkflow, ownerId, triggerNodeId, triggerType, triggerPayload, credentials, asyncMode, demoDryRun } =
      parsed.data;
    const workflow = rawWorkflow as WorkflowGraph;

    if (workflow.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: workflow ownerId does not match executing actor.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    if (!demoDryRun) {
      const usage = await store.getWorkspaceUsage(ownerId);
      if (usage.executionsThisMonth >= usage.limits.maxExecutionsPerMonth) {
        res.status(402).json({
          error: `Monthly execution quota reached (${usage.executionsThisMonth}/${usage.limits.maxExecutionsPerMonth}) on the ${usage.plan.toUpperCase()} plan. Upgrade in Billing to continue.`,
          code: 'PLAN_EXECUTION_LIMIT',
          usage,
        });
        return;
      }
    }

    await store.upsertWorkflow(workflow);
    if (Array.isArray(credentials)) {
      for (const cred of credentials as unknown as CredentialRecord[]) {
        if (cred && cred.ownerId === ownerId && cred.id) {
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
  });

  // ---------------------------------------------------------------------------
  // Test Single Node Step (3-Column Inspector "Test Step")
  // ---------------------------------------------------------------------------
  app.post('/api/nodes/test-step', async (req: Request, res: Response) => {
    const parsed = TestStepSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const { workflow: rawWorkflow, nodeId, ownerId, inputItems, nodeOutputs, lineageById, parentNodeId, credentials } =
      parsed.data;
    const workflow = rawWorkflow as WorkflowGraph;

    if (workflow.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: workflow ownerId does not match actor.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }

    if (Array.isArray(credentials)) {
      for (const cred of credentials as unknown as CredentialRecord[]) {
        if (cred && cred.ownerId === ownerId && cred.id) {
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
      inputItems: (inputItems as ExecutionItem[]) || [{ json: {} }],
      nodeOutputs: (nodeOutputs as Record<string, ExecutionItem[]>) || {},
      lineageById: lineageById as Record<string, NodeLineageRecord> | undefined,
      parentNodeId,
      workspaceAccessToken,
    });

    res.json(log);
  });

  // ---------------------------------------------------------------------------
  // Execution History & Replay (Paginated, max 50 per page, strict ownerId isolation)
  // ---------------------------------------------------------------------------
  app.get('/api/executions', async (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req);
    const parsed = PaginationQuerySchema.safeParse({
      ownerId,
      limit: req.query.limit,
      offset: req.query.offset,
      workflowId: req.query.workflowId,
      status: req.query.status,
    });
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const page = await store.listExecutionsPaginated(parsed.data.ownerId, {
      limit: parsed.data.limit,
      offset: parsed.data.offset,
      workflowId: parsed.data.workflowId,
      status: parsed.data.status,
    });

    res.json({
      executions: page.items,
      ...page,
    });
  });

  app.get('/api/executions/:executionId', async (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req);
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param or x-owner-id header is required.' });
      return;
    }
    const exec = await store.getExecution(req.params.executionId);
    if (!exec) {
      res.status(404).json({ error: 'Execution not found.' });
      return;
    }
    if (exec.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: execution belongs to another workspace.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
      return;
    }
    res.json({ execution: exec });
  });

  // ---------------------------------------------------------------------------
  // AES-256-GCM Credential Vault API (Plaintext NEVER returned to browser)
  // ---------------------------------------------------------------------------
  app.post('/api/vault/encrypt', async (req: Request, res: Response) => {
    const parsed = VaultEncryptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }

    const { id, ownerId, name, type, secrets } = parsed.data;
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
  });

  app.post('/api/vault/sync', async (req: Request, res: Response) => {
    const parsed = VaultSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const { ownerId, credentials } = parsed.data;
    let syncedCount = 0;
    for (const cred of credentials as unknown as CredentialRecord[]) {
      if (cred && cred.ownerId === ownerId && cred.id) {
        await store.upsertCredential(cred);
        syncedCount++;
      }
    }
    res.json({ synced: syncedCount });
  });

  // ---------------------------------------------------------------------------
  // Google OAuth 2.0 Credential Integration (/api/oauth/google + callback + session sync)
  // ---------------------------------------------------------------------------
  app.get('/api/oauth/google', (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req) || 'local_studio_operator';
    const reqOrigin = getRequestOrigin(req);
    const result = createGoogleOAuthUrl(ownerId, reqOrigin);

    if (req.query.redirect === '1' && result.configured && result.url) {
      res.redirect(result.url);
      return;
    }

    res.json({
      ...result,
      detectedBaseUrl: resolveBaseUrl(reqOrigin),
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
  });

  // ---------------------------------------------------------------------------
  // Real Google Forms Discovery, Question Mapping & Test Submission Fetch
  // ---------------------------------------------------------------------------
  app.get('/api/google/forms', async (req: Request, res: Response) => {
    try {
      const ownerId = resolveActorOwnerId(req) || 'local_studio_operator';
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
      const ownerId = resolveActorOwnerId(req) || 'local_studio_operator';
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
    const parsed = WebhookListenTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const { workflowId, path: hookPath } = parsed.data;
    const cleanPath = hookPath.replace(/^\/+/, '');
    const key = `${workflowId}:${cleanPath}`;
    webhookTestListeners.set(key, {
      workflowId,
      path: cleanPath,
      expiresAt: Date.now() + 120000,
    });
    res.json({ listening: true, expiresInMs: 120000, key });
  });

  app.all('/api/webhooks/:workflowId/:hookPath', webhookRateLimiter, async (req: Request, res: Response) => {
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
  });

  // ---------------------------------------------------------------------------
  // Live Chat Trigger Endpoint (/api/chat/:workflowId)
  // ---------------------------------------------------------------------------
  app.post('/api/chat/:workflowId', async (req: Request, res: Response) => {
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
  });

  // ---------------------------------------------------------------------------
  // Bidirectional MCP Protocol Routes
  // ---------------------------------------------------------------------------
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

  const executeMcpBackedWorkflow = async (
    workflow: WorkflowGraph,
    triggerNodeId: string,
    payload: Record<string, unknown>,
    triggerType: string
  ) => {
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
  };

  app.all('/api/mcp/server/:serverId', mcpServerRateLimiter, async (req: Request, res: Response) => {
    try {
      await handleWorkflowMcpServerRequest(req, res, executeMcpBackedWorkflow);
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

  app.get('/api/mcp/server/:serverId/sse', mcpServerRateLimiter, async (req: Request, res: Response) => {
    try {
      await handleWorkflowMcpSseConnect(req, res, executeMcpBackedWorkflow);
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

  app.post('/api/mcp/server/:serverId/messages', mcpServerRateLimiter, async (req: Request, res: Response) => {
    try {
      await handleWorkflowMcpSseMessage(req, res);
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

  app.post('/api/mcp/server/:serverId/rotate-key', async (req: Request, res: Response) => {
    const { serverId } = req.params;
    const ownerId = resolveActorOwnerId(req);
    const existing = await store.getMcpEndpointByIdOrWorkflow(serverId);
    if (!existing) {
      res.status(404).json({ error: 'MCP Server endpoint not found.' });
      return;
    }
    if (ownerId && existing.ownerId !== ownerId) {
      res.status(403).json({
        error: 'Forbidden: MCP server belongs to another workspace.',
        code: 'FORBIDDEN_TENANT_ACCESS',
      });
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
    const ownerId = resolveActorOwnerId(req);
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param required.' });
      return;
    }
    const endpoints = await store.listMcpEndpointsByOwner(ownerId);
    res.json({ endpoints });
  });

  app.post('/api/mcp/client/discover', async (req: Request, res: Response) => {
    const parsed = McpDiscoverSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    try {
      const { serverUrl, transport, credentialId, ownerId, authHeaderName, bearerToken } = parsed.data;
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
    const parsed = McpCallSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    try {
      const { serverUrl, transport, toolName, args, bearerToken, authHeaderName } = parsed.data;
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
  // SaaS Workspace Plans, Execution Metering & Stripe / Razorpay Webhooks
  // ---------------------------------------------------------------------------
  app.get('/api/billing/usage', async (req: Request, res: Response) => {
    const ownerId = resolveActorOwnerId(req);
    if (!ownerId) {
      res.status(400).json({ error: 'ownerId query param is required.' });
      return;
    }
    const usage = await store.getWorkspaceUsage(ownerId);
    res.json({
      usage,
      plans: PLAN_CATALOG,
      webhooksConfigured: {
        stripe: isConfiguredEnv(process.env.STRIPE_WEBHOOK_SECRET),
        razorpay: isConfiguredEnv(process.env.RAZORPAY_WEBHOOK_SECRET),
      },
    });
  });

  app.post('/api/billing/plan', async (req: Request, res: Response) => {
    const parsed = BillingPlanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatZodError(parsed.error));
      return;
    }
    const usage = await store.setWorkspacePlan(parsed.data.ownerId.trim(), parsed.data.plan);
    res.json({ updated: true, usage });
  });

  app.post('/api/billing/webhook/stripe', async (req: Request, res: Response) => {
    try {
      const rawSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
      const sigHeader = String(req.headers['stripe-signature'] || '');
      const rawBody = (req as Request & { rawBody?: string }).rawBody || JSON.stringify(req.body || {});
      if (!isConfiguredEnv(rawSecret) || !rawSecret) {
        res.status(503).json({ error: 'STRIPE_WEBHOOK_SECRET is not configured on the server.' });
        return;
      }
      if (!verifyStripeWebhookSignature(rawBody, sigHeader, rawSecret)) {
        res.status(401).json({ error: 'Invalid Stripe webhook signature.' });
        return;
      }

      const event = req.body as {
        type?: string;
        data?: {
          object?: {
            customer?: string;
            metadata?: { ownerId?: string; plan?: string };
          };
        };
      };
      const obj = event.data?.object;
      const ownerId = obj?.metadata?.ownerId?.trim();
      const targetPlanRaw = obj?.metadata?.plan;

      if (ownerId) {
        let nextPlan: PlanTier | null = null;
        if (event.type === 'customer.subscription.deleted') {
          nextPlan = 'free';
        } else if (
          (event.type === 'checkout.session.completed' || event.type === 'customer.subscription.updated') &&
          isValidPlanTier(targetPlanRaw)
        ) {
          nextPlan = targetPlanRaw;
        }
        if (nextPlan) {
          await store.setWorkspacePlan(ownerId, nextPlan, {
            stripeCustomerId: typeof obj?.customer === 'string' ? obj.customer : undefined,
          });
        }
      }

      res.json({ received: true, type: event.type || 'unknown' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/billing/webhook/razorpay', async (req: Request, res: Response) => {
    try {
      const rawSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
      const sigHeader = String(req.headers['x-razorpay-signature'] || '');
      const rawBody = (req as Request & { rawBody?: string }).rawBody || JSON.stringify(req.body || {});
      if (!isConfiguredEnv(rawSecret) || !rawSecret) {
        res.status(503).json({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured on the server.' });
        return;
      }
      if (!sigHeader || !verifyHmacSha256(rawBody, sigHeader, rawSecret)) {
        res.status(401).json({ error: 'Invalid Razorpay webhook signature.' });
        return;
      }

      const event = req.body as {
        event?: string;
        payload?: {
          subscription?: {
            entity?: {
              id?: string;
              notes?: { ownerId?: string; plan?: string };
            };
          };
        };
      };
      const sub = event.payload?.subscription?.entity;
      const ownerId = sub?.notes?.ownerId?.trim();
      const targetPlanRaw = sub?.notes?.plan;

      if (ownerId) {
        let nextPlan: PlanTier | null = null;
        if (event.event === 'subscription.cancelled' || event.event === 'subscription.halted') {
          nextPlan = 'free';
        } else if (
          (event.event === 'subscription.activated' || event.event === 'subscription.charged') &&
          isValidPlanTier(targetPlanRaw)
        ) {
          nextPlan = targetPlanRaw;
        }
        if (nextPlan) {
          await store.setWorkspacePlan(ownerId, nextPlan, {
            razorpaySubscriptionId: sub?.id,
          });
        }
      }

      res.json({ received: true, event: event.event || 'unknown' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // Global Express Error Handler (Never exposes stack traces in production)
  // ---------------------------------------------------------------------------
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const isProd = process.env.NODE_ENV === 'production';
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (!isProd) {
      console.error('[Kshri Flow API Error]', err);
    } else {
      console.error('[Kshri Flow API Error]', message);
    }
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: isProd && status >= 500 ? 'Internal server error' : message,
      code: status === 403 ? 'FORBIDDEN' : status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
    });
  });

  return app;
}
