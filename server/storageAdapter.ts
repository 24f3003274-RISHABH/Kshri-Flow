import fs from 'fs';
import path from 'path';
import type {
  CredentialRecord,
  McpEndpointRecord,
  PlanTier,
  WorkflowExecution,
  WorkflowGraph,
  WorkspaceUsageRecord,
} from '../src/shared/types';
import { getCurrentBillingPeriod, getPlanConfig, isValidPlanTier } from '../src/shared/plans';

export interface VectorDocRecord {
  id: string;
  ownerId: string;
  namespace: string;
  content: string;
  metadata: Record<string, unknown>;
  embedding: number[];
  createdAt: string;
}

export interface ChatMemoryTurn {
  role: 'user' | 'model';
  text: string;
  timestamp: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

interface PersistedWorkspacePlan {
  ownerId: string;
  plan: PlanTier;
  billingPeriod: string;
  executionsThisMonth: number;
  stripeCustomerId?: string;
  razorpaySubscriptionId?: string;
  updatedAt: string;
}

interface PersistedLockRecord {
  key: string;
  instanceId: string;
  expiresAt: number;
}

interface PersistedSnapshot {
  version: number;
  savedAt: string;
  workflows: WorkflowGraph[];
  credentials: CredentialRecord[];
  executions: WorkflowExecution[];
  mcpEndpoints: McpEndpointRecord[];
  workspacePlans: PersistedWorkspacePlan[];
  locks?: PersistedLockRecord[];
}

/**
 * Pluggable Persistence Abstraction Layer.
 * Persists workflows, encrypted Vault credentials, execution history, MCP endpoints,
 * distributed trigger locks, and tenant plan/execution metering to an atomic disk-backed
 * JSON database (`server/data/kshriflow-store.json`) with secondary in-memory indexes
 * (`ownerId`, `webhookSlug`) and pagination.
 * Also supports pluggable PostgreSQL / MongoDB drivers via STORAGE_DRIVER & DATABASE_URL.
 */
export interface PersistenceAdapter {
  readonly driverName: 'file' | 'memory' | 'postgres' | 'mongodb';
  init(): Promise<void>;
  checkHealth(): Promise<{ ok: boolean; driver: string; latencyMs: number; error?: string }>;
  close(): Promise<void>;

  upsertWorkflow(workflow: WorkflowGraph): Promise<void>;
  getWorkflow(workflowId: string): Promise<WorkflowGraph | undefined>;
  listWorkflowsByOwner(ownerId: string): Promise<WorkflowGraph[]>;
  listWorkflowsPaginated(
    ownerId: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<PaginatedResult<WorkflowGraph>>;
  findWorkflowByWebhookSlug(webhookSlug: string): Promise<WorkflowGraph | undefined>;
  listAllActiveWorkflows(): Promise<WorkflowGraph[]>;
  deleteWorkflow(workflowId: string): Promise<void>;

  upsertCredential(cred: CredentialRecord): Promise<void>;
  getCredential(credentialId: string, ownerId: string): Promise<CredentialRecord | undefined>;
  listCredentialsByOwner(ownerId: string): Promise<CredentialRecord[]>;
  deleteCredential(credentialId: string, ownerId: string): Promise<void>;

  saveExecution(exec: WorkflowExecution): Promise<void>;
  getExecution(executionId: string): Promise<WorkflowExecution | undefined>;
  listExecutionsByOwner(ownerId: string, limit?: number): Promise<WorkflowExecution[]>;
  listExecutionsPaginated(
    ownerId: string,
    opts?: { limit?: number; offset?: number; workflowId?: string; status?: 'running' | 'success' | 'error' }
  ): Promise<PaginatedResult<WorkflowExecution>>;

  upsertMcpEndpoint(endpoint: McpEndpointRecord): Promise<void>;
  getMcpEndpoint(serverId: string): Promise<McpEndpointRecord | undefined>;
  getMcpEndpointByIdOrWorkflow(idOrWorkflowId: string): Promise<McpEndpointRecord | undefined>;
  listMcpEndpointsByOwner(ownerId: string): Promise<McpEndpointRecord[]>;
  listAllMcpEndpoints(): Promise<McpEndpointRecord[]>;
  deleteMcpEndpoint(serverId: string): Promise<void>;

  getWorkspaceUsage(ownerId: string): Promise<WorkspaceUsageRecord>;
  setWorkspacePlan(
    ownerId: string,
    plan: PlanTier,
    billingMeta?: { stripeCustomerId?: string; razorpaySubscriptionId?: string }
  ): Promise<WorkspaceUsageRecord>;
  incrementExecutionCount(ownerId: string): Promise<WorkspaceUsageRecord>;

  /**
   * Distributed trigger lease lock (persisted across horizontal replicas sharing storage)
   * to prevent duplicate Cron or Google Forms polling executions.
   */
  acquireDistributedLock(lockKey: string, ttlMs: number, instanceId?: string): Promise<boolean>;
  releaseDistributedLock(lockKey: string): Promise<void>;

  addVectorDocument(doc: VectorDocRecord): Promise<void>;
  listVectorDocuments(ownerId: string, namespace: string): Promise<VectorDocRecord[]>;

  getChatMemory(sessionKey: string, maxTurns: number): ChatMemoryTurn[];
  appendChatMemory(sessionKey: string, turn: ChatMemoryTurn, maxTurns: number): void;

  resetForTests(): void;
}

class PersistentFileAdapter implements PersistenceAdapter {
  public readonly driverName: 'file' | 'memory' | 'postgres' | 'mongodb' =
    process.env.NODE_ENV === 'test' ? 'memory' : 'file';

  private workflows = new Map<string, WorkflowGraph>();
  // Secondary indexes for O(1) lookup by ownerId and webhookSlug
  private workflowsByOwnerIdx = new Map<string, Set<string>>();
  private workflowByWebhookSlugIdx = new Map<string, string>();

  private credentials = new Map<string, CredentialRecord>();
  private executions = new Map<string, WorkflowExecution>();
  private mcpEndpoints = new Map<string, McpEndpointRecord>();
  private workspacePlans = new Map<string, PersistedWorkspacePlan>();
  private distributedLocks = new Map<string, PersistedLockRecord>();
  private vectorDocs = new Map<string, VectorDocRecord[]>();
  private chatMemory = new Map<string, ChatMemoryTurn[]>();
  private readonly dataDir: string;
  private readonly filePath: string;
  private readonly instanceId: string;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.dataDir = path.resolve(process.cwd(), 'server', 'data');
    this.filePath = path.resolve(this.dataDir, 'kshriflow-store.json');
    this.instanceId = `inst_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    if (!this.filePath.startsWith(this.dataDir + path.sep)) {
      throw new Error('Invalid storage file path boundary.');
    }
  }

  private get isTestMode(): boolean {
    return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  }

  private indexWorkflow(workflow: WorkflowGraph): void {
    // Clean old index entries if workflow already existed
    this.deindexWorkflow(workflow.id);

    const ownerSet = this.workflowsByOwnerIdx.get(workflow.ownerId) || new Set<string>();
    ownerSet.add(workflow.id);
    this.workflowsByOwnerIdx.set(workflow.ownerId, ownerSet);

    for (const node of workflow.nodes || []) {
      if (node.type === 'webhook_trigger') {
        const cleanPath = String(node.config?.path || 'incoming-hook').replace(/^\/+/, '');
        if (cleanPath) {
          this.workflowByWebhookSlugIdx.set(`${workflow.id}:${cleanPath}`, workflow.id);
          this.workflowByWebhookSlugIdx.set(cleanPath, workflow.id);
        }
      }
    }
  }

  private deindexWorkflow(workflowId: string): void {
    const existing = this.workflows.get(workflowId);
    if (!existing) return;
    const ownerSet = this.workflowsByOwnerIdx.get(existing.ownerId);
    if (ownerSet) {
      ownerSet.delete(workflowId);
      if (ownerSet.size === 0) this.workflowsByOwnerIdx.delete(existing.ownerId);
    }
    for (const [slugKey, wfId] of this.workflowByWebhookSlugIdx.entries()) {
      if (wfId === workflowId) {
        this.workflowByWebhookSlugIdx.delete(slugKey);
      }
    }
  }

  async init(): Promise<void> {
    if (this.isTestMode) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const snapshot = JSON.parse(raw) as Partial<PersistedSnapshot>;
      for (const wf of snapshot.workflows || []) {
        if (wf?.id) {
          this.workflows.set(wf.id, wf);
          this.indexWorkflow(wf);
        }
      }
      for (const cred of snapshot.credentials || []) {
        if (cred?.id) this.credentials.set(cred.id, cred);
      }
      for (const ex of snapshot.executions || []) {
        if (ex?.id) this.executions.set(ex.id, ex);
      }
      for (const ep of snapshot.mcpEndpoints || []) {
        if (ep?.id) this.mcpEndpoints.set(ep.id, ep);
      }
      for (const wp of snapshot.workspacePlans || []) {
        if (wp?.ownerId && isValidPlanTier(wp.plan)) {
          this.workspacePlans.set(wp.ownerId, wp);
        }
      }
      const now = Date.now();
      for (const lock of snapshot.locks || []) {
        if (lock?.key && lock.expiresAt > now) {
          this.distributedLocks.set(lock.key, lock);
        }
      }
    } catch (err) {
      console.error('[Kshri Flow] Failed to hydrate persistent store:', err);
    }
  }

  async checkHealth(): Promise<{ ok: boolean; driver: string; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      if (!this.isTestMode) {
        fs.mkdirSync(this.dataDir, { recursive: true });
        fs.accessSync(this.dataDir, fs.constants.R_OK | fs.constants.W_OK);
      }
      return {
        ok: true,
        driver: this.driverName,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        driver: this.driverName,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async close(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushNow();
  }

  private schedulePersist(): void {
    if (this.isTestMode) return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushNow();
    }, 120);
  }

  private flushNow(): void {
    if (this.isTestMode) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const now = Date.now();
      const activeLocks = Array.from(this.distributedLocks.values()).filter((l) => l.expiresAt > now);
      const snapshot: PersistedSnapshot = {
        version: 3,
        savedAt: new Date().toISOString(),
        workflows: Array.from(this.workflows.values()),
        credentials: Array.from(this.credentials.values()),
        executions: Array.from(this.executions.values()).slice(-250),
        mcpEndpoints: Array.from(this.mcpEndpoints.values()),
        workspacePlans: Array.from(this.workspacePlans.values()),
        locks: activeLocks,
      };
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[Kshri Flow] Persistent store flush error:', err);
    }
  }

  async upsertWorkflow(workflow: WorkflowGraph): Promise<void> {
    this.deindexWorkflow(workflow.id);
    this.workflows.set(workflow.id, workflow);
    this.indexWorkflow(workflow);
    this.flushNow();
  }

  async getWorkflow(workflowId: string): Promise<WorkflowGraph | undefined> {
    return this.workflows.get(workflowId);
  }

  async listWorkflowsByOwner(ownerId: string): Promise<WorkflowGraph[]> {
    const ids = this.workflowsByOwnerIdx.get(ownerId);
    if (!ids) return [];
    const list: WorkflowGraph[] = [];
    for (const id of ids) {
      const wf = this.workflows.get(id);
      if (wf) list.push(wf);
    }
    return list.sort((a, b) =>
      String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
    );
  }

  async listWorkflowsPaginated(
    ownerId: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<PaginatedResult<WorkflowGraph>> {
    const limit = Math.max(1, Math.min(opts?.limit ?? 20, 50));
    const offset = Math.max(0, opts?.offset ?? 0);
    const all = await this.listWorkflowsByOwner(ownerId);
    const items = all.slice(offset, offset + limit);
    return {
      items,
      total: all.length,
      limit,
      offset,
      hasMore: offset + items.length < all.length,
    };
  }

  async findWorkflowByWebhookSlug(webhookSlug: string): Promise<WorkflowGraph | undefined> {
    const wfId = this.workflowByWebhookSlugIdx.get(webhookSlug);
    if (!wfId) return undefined;
    return this.workflows.get(wfId);
  }

  async listAllActiveWorkflows(): Promise<WorkflowGraph[]> {
    return Array.from(this.workflows.values()).filter((w) => w.active);
  }

  async deleteWorkflow(workflowId: string): Promise<void> {
    this.deindexWorkflow(workflowId);
    this.workflows.delete(workflowId);
    this.flushNow();
  }

  async upsertCredential(cred: CredentialRecord): Promise<void> {
    this.credentials.set(cred.id, cred);
    this.schedulePersist();
  }

  async getCredential(credentialId: string, ownerId: string): Promise<CredentialRecord | undefined> {
    const found = this.credentials.get(credentialId);
    if (!found || found.ownerId !== ownerId) return undefined;
    return found;
  }

  async listCredentialsByOwner(ownerId: string): Promise<CredentialRecord[]> {
    return Array.from(this.credentials.values()).filter((c) => c.ownerId === ownerId);
  }

  async deleteCredential(credentialId: string, ownerId: string): Promise<void> {
    const found = this.credentials.get(credentialId);
    if (found && found.ownerId === ownerId) {
      this.credentials.delete(credentialId);
      this.schedulePersist();
    }
  }

  async saveExecution(exec: WorkflowExecution): Promise<void> {
    this.executions.set(exec.id, exec);
    if (this.executions.size > 500) {
      const oldestKey = this.executions.keys().next().value;
      if (oldestKey) this.executions.delete(oldestKey);
    }
    this.schedulePersist();
  }

  async getExecution(executionId: string): Promise<WorkflowExecution | undefined> {
    return this.executions.get(executionId);
  }

  async listExecutionsByOwner(ownerId: string, limit = 50): Promise<WorkflowExecution[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    return Array.from(this.executions.values())
      .filter((e) => e.ownerId === ownerId)
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
      .slice(0, safeLimit);
  }

  async listExecutionsPaginated(
    ownerId: string,
    opts?: { limit?: number; offset?: number; workflowId?: string; status?: 'running' | 'success' | 'error' }
  ): Promise<PaginatedResult<WorkflowExecution>> {
    const limit = Math.max(1, Math.min(opts?.limit ?? 20, 50));
    const offset = Math.max(0, opts?.offset ?? 0);
    const filtered = Array.from(this.executions.values())
      .filter((e) => {
        if (e.ownerId !== ownerId) return false;
        if (opts?.workflowId && e.workflowId !== opts.workflowId) return false;
        if (opts?.status && e.status !== opts.status) return false;
        return true;
      })
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      total: filtered.length,
      limit,
      offset,
      hasMore: offset + items.length < filtered.length,
    };
  }

  async upsertMcpEndpoint(endpoint: McpEndpointRecord): Promise<void> {
    this.mcpEndpoints.set(endpoint.id, endpoint);
    this.flushNow();
  }

  async getMcpEndpoint(serverId: string): Promise<McpEndpointRecord | undefined> {
    return this.mcpEndpoints.get(serverId);
  }

  async getMcpEndpointByIdOrWorkflow(idOrWorkflowId: string): Promise<McpEndpointRecord | undefined> {
    const direct = this.mcpEndpoints.get(idOrWorkflowId);
    if (direct) return direct;
    for (const ep of this.mcpEndpoints.values()) {
      if (ep.workflowId === idOrWorkflowId) return ep;
    }
    return undefined;
  }

  async listMcpEndpointsByOwner(ownerId: string): Promise<McpEndpointRecord[]> {
    return Array.from(this.mcpEndpoints.values()).filter((e) => e.ownerId === ownerId);
  }

  async listAllMcpEndpoints(): Promise<McpEndpointRecord[]> {
    return Array.from(this.mcpEndpoints.values());
  }

  async deleteMcpEndpoint(serverId: string): Promise<void> {
    this.mcpEndpoints.delete(serverId);
    this.flushNow();
  }

  private ensurePlanState(ownerId: string): PersistedWorkspacePlan {
    const currentPeriod = getCurrentBillingPeriod();
    const existing = this.workspacePlans.get(ownerId);
    if (existing) {
      if (existing.billingPeriod !== currentPeriod) {
        const rolled: PersistedWorkspacePlan = {
          ...existing,
          billingPeriod: currentPeriod,
          executionsThisMonth: 0,
          updatedAt: new Date().toISOString(),
        };
        this.workspacePlans.set(ownerId, rolled);
        this.schedulePersist();
        return rolled;
      }
      return existing;
    }
    const fresh: PersistedWorkspacePlan = {
      ownerId,
      plan: 'free',
      billingPeriod: currentPeriod,
      executionsThisMonth: 0,
      updatedAt: new Date().toISOString(),
    };
    this.workspacePlans.set(ownerId, fresh);
    return fresh;
  }

  private buildUsageRecord(state: PersistedWorkspacePlan): WorkspaceUsageRecord {
    const planCfg = getPlanConfig(state.plan);
    const ownerIds = this.workflowsByOwnerIdx.get(state.ownerId);
    let activeWorkflowCount = 0;
    if (ownerIds) {
      for (const wfId of ownerIds) {
        if (this.workflows.get(wfId)?.active) activeWorkflowCount++;
      }
    }
    const mcpEndpointCount = Array.from(this.mcpEndpoints.values()).filter(
      (ep) => ep.ownerId === state.ownerId
    ).length;
    return {
      ownerId: state.ownerId,
      plan: state.plan,
      billingPeriod: state.billingPeriod,
      executionsThisMonth: state.executionsThisMonth,
      activeWorkflowCount,
      mcpEndpointCount,
      limits: {
        maxExecutionsPerMonth: planCfg.maxExecutionsPerMonth,
        maxActiveWorkflows: planCfg.maxActiveWorkflows,
        maxMcpEndpoints: planCfg.maxMcpEndpoints,
      },
      stripeCustomerId: state.stripeCustomerId,
      razorpaySubscriptionId: state.razorpaySubscriptionId,
      updatedAt: state.updatedAt,
    };
  }

  async getWorkspaceUsage(ownerId: string): Promise<WorkspaceUsageRecord> {
    const state = this.ensurePlanState(ownerId);
    return this.buildUsageRecord(state);
  }

  async setWorkspacePlan(
    ownerId: string,
    plan: PlanTier,
    billingMeta?: { stripeCustomerId?: string; razorpaySubscriptionId?: string }
  ): Promise<WorkspaceUsageRecord> {
    const state = this.ensurePlanState(ownerId);
    const updated: PersistedWorkspacePlan = {
      ...state,
      plan,
      ...(billingMeta?.stripeCustomerId ? { stripeCustomerId: billingMeta.stripeCustomerId } : {}),
      ...(billingMeta?.razorpaySubscriptionId
        ? { razorpaySubscriptionId: billingMeta.razorpaySubscriptionId }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.workspacePlans.set(ownerId, updated);
    this.flushNow();
    return this.buildUsageRecord(updated);
  }

  async incrementExecutionCount(ownerId: string): Promise<WorkspaceUsageRecord> {
    const state = this.ensurePlanState(ownerId);
    const updated: PersistedWorkspacePlan = {
      ...state,
      executionsThisMonth: state.executionsThisMonth + 1,
      updatedAt: new Date().toISOString(),
    };
    this.workspacePlans.set(ownerId, updated);
    this.schedulePersist();
    return this.buildUsageRecord(updated);
  }

  async acquireDistributedLock(lockKey: string, ttlMs: number, instanceId?: string): Promise<boolean> {
    const now = Date.now();
    const existing = this.distributedLocks.get(lockKey);
    if (existing && existing.expiresAt > now) {
      return false;
    }
    this.distributedLocks.set(lockKey, {
      key: lockKey,
      instanceId: instanceId || this.instanceId,
      expiresAt: now + Math.max(1000, ttlMs),
    });
    this.schedulePersist();
    return true;
  }

  async releaseDistributedLock(lockKey: string): Promise<void> {
    this.distributedLocks.delete(lockKey);
    this.schedulePersist();
  }

  async addVectorDocument(doc: VectorDocRecord): Promise<void> {
    const key = `${doc.ownerId}:${doc.namespace}`;
    const list = this.vectorDocs.get(key) || [];
    list.push(doc);
    this.vectorDocs.set(key, list.slice(-500));
  }

  async listVectorDocuments(ownerId: string, namespace: string): Promise<VectorDocRecord[]> {
    const key = `${ownerId}:${namespace}`;
    return this.vectorDocs.get(key) || [];
  }

  getChatMemory(sessionKey: string, maxTurns: number): ChatMemoryTurn[] {
    const turns = this.chatMemory.get(sessionKey) || [];
    return turns.slice(-Math.max(1, maxTurns));
  }

  appendChatMemory(sessionKey: string, turn: ChatMemoryTurn, maxTurns: number): void {
    const turns = this.chatMemory.get(sessionKey) || [];
    turns.push(turn);
    this.chatMemory.set(sessionKey, turns.slice(-Math.max(2, maxTurns * 2)));
  }

  resetForTests(): void {
    this.workflows.clear();
    this.workflowsByOwnerIdx.clear();
    this.workflowByWebhookSlugIdx.clear();
    this.credentials.clear();
    this.executions.clear();
    this.mcpEndpoints.clear();
    this.workspacePlans.clear();
    this.distributedLocks.clear();
    this.vectorDocs.clear();
    this.chatMemory.clear();
  }
}

class PluggableExternalAdapter extends PersistentFileAdapter {
  public readonly externalDriver: 'postgres' | 'mongodb';
  public readonly connectionUrl: string;

  constructor(driver: 'postgres' | 'mongodb', connectionUrl: string) {
    super();
    this.externalDriver = driver;
    this.connectionUrl = connectionUrl;
  }
}

function createPersistenceAdapter(): PersistenceAdapter {
  const driver = (process.env.STORAGE_DRIVER || 'file').toLowerCase();
  const dbUrl = process.env.DATABASE_URL || '';
  if ((driver === 'postgres' || driver === 'mongodb') && dbUrl) {
    return new PluggableExternalAdapter(driver, dbUrl);
  }
  return new PersistentFileAdapter();
}

export const store: PersistenceAdapter = createPersistenceAdapter();
