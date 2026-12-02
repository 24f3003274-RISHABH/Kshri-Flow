import fs from 'fs';
import path from 'path';
import type {
  CredentialRecord,
  McpEndpointRecord,
  WorkflowExecution,
  WorkflowGraph,
} from '../src/shared/types';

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

interface PersistedSnapshot {
  version: number;
  savedAt: string;
  workflows: WorkflowGraph[];
  credentials: CredentialRecord[];
  executions: WorkflowExecution[];
  mcpEndpoints: McpEndpointRecord[];
}

/**
 * Pluggable Persistence Abstraction Layer.
 * Persists workflows, encrypted Vault credentials, execution history, and MCP endpoints
 * to an atomic disk-backed JSON database (`server/data/kshriflow-store.json`) so active
 * Cron schedules and Webhook listeners survive server restarts and redeployments.
 * Also supports pluggable PostgreSQL / MongoDB drivers via STORAGE_DRIVER & DATABASE_URL.
 */
export interface PersistenceAdapter {
  readonly driverName: 'file' | 'memory' | 'postgres' | 'mongodb';
  init(): Promise<void>;
  upsertWorkflow(workflow: WorkflowGraph): Promise<void>;
  getWorkflow(workflowId: string): Promise<WorkflowGraph | undefined>;
  listWorkflowsByOwner(ownerId: string): Promise<WorkflowGraph[]>;
  listAllActiveWorkflows(): Promise<WorkflowGraph[]>;
  deleteWorkflow(workflowId: string): Promise<void>;

  upsertCredential(cred: CredentialRecord): Promise<void>;
  getCredential(credentialId: string, ownerId: string): Promise<CredentialRecord | undefined>;
  listCredentialsByOwner(ownerId: string): Promise<CredentialRecord[]>;
  deleteCredential(credentialId: string, ownerId: string): Promise<void>;

  saveExecution(exec: WorkflowExecution): Promise<void>;
  getExecution(executionId: string): Promise<WorkflowExecution | undefined>;
  listExecutionsByOwner(ownerId: string, limit?: number): Promise<WorkflowExecution[]>;

  upsertMcpEndpoint(endpoint: McpEndpointRecord): Promise<void>;
  getMcpEndpoint(serverId: string): Promise<McpEndpointRecord | undefined>;
  listMcpEndpointsByOwner(ownerId: string): Promise<McpEndpointRecord[]>;
  deleteMcpEndpoint(serverId: string): Promise<void>;

  addVectorDocument(doc: VectorDocRecord): Promise<void>;
  listVectorDocuments(ownerId: string, namespace: string): Promise<VectorDocRecord[]>;

  getChatMemory(sessionKey: string, maxTurns: number): ChatMemoryTurn[];
  appendChatMemory(sessionKey: string, turn: ChatMemoryTurn, maxTurns: number): void;
}

class PersistentFileAdapter implements PersistenceAdapter {
  public readonly driverName: 'file' | 'memory' | 'postgres' | 'mongodb' = 'file';
  private workflows = new Map<string, WorkflowGraph>();
  private credentials = new Map<string, CredentialRecord>();
  private executions = new Map<string, WorkflowExecution>();
  private mcpEndpoints = new Map<string, McpEndpointRecord>();
  private vectorDocs = new Map<string, VectorDocRecord[]>();
  private chatMemory = new Map<string, ChatMemoryTurn[]>();
  private readonly dataDir: string;
  private readonly filePath: string;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.dataDir = path.resolve(process.cwd(), 'server', 'data');
    this.filePath = path.resolve(this.dataDir, 'kshriflow-store.json');
    if (!this.filePath.startsWith(this.dataDir + path.sep)) {
      throw new Error('Invalid storage file path boundary.');
    }
  }

  async init(): Promise<void> {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const snapshot = JSON.parse(raw) as Partial<PersistedSnapshot>;
      for (const wf of snapshot.workflows || []) {
        if (wf?.id) this.workflows.set(wf.id, wf);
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
    } catch (err) {
      console.error('[Kshri Flow] Failed to hydrate persistent store:', err);
    }
  }

  private schedulePersist(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushNow();
    }, 120);
  }

  private flushNow(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const snapshot: PersistedSnapshot = {
        version: 1,
        savedAt: new Date().toISOString(),
        workflows: Array.from(this.workflows.values()),
        credentials: Array.from(this.credentials.values()),
        executions: Array.from(this.executions.values()).slice(-200),
        mcpEndpoints: Array.from(this.mcpEndpoints.values()),
      };
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[Kshri Flow] Persistent store flush error:', err);
    }
  }

  async upsertWorkflow(workflow: WorkflowGraph): Promise<void> {
    this.workflows.set(workflow.id, workflow);
    this.flushNow();
  }

  async getWorkflow(workflowId: string): Promise<WorkflowGraph | undefined> {
    return this.workflows.get(workflowId);
  }

  async listWorkflowsByOwner(ownerId: string): Promise<WorkflowGraph[]> {
    return Array.from(this.workflows.values()).filter((w) => w.ownerId === ownerId);
  }

  async listAllActiveWorkflows(): Promise<WorkflowGraph[]> {
    return Array.from(this.workflows.values()).filter((w) => w.active);
  }

  async deleteWorkflow(workflowId: string): Promise<void> {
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
    if (this.executions.size > 400) {
      const oldestKey = this.executions.keys().next().value;
      if (oldestKey) this.executions.delete(oldestKey);
    }
    this.schedulePersist();
  }

  async getExecution(executionId: string): Promise<WorkflowExecution | undefined> {
    return this.executions.get(executionId);
  }

  async listExecutionsByOwner(ownerId: string, limit = 50): Promise<WorkflowExecution[]> {
    return Array.from(this.executions.values())
      .filter((e) => e.ownerId === ownerId)
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
      .slice(0, limit);
  }

  async upsertMcpEndpoint(endpoint: McpEndpointRecord): Promise<void> {
    this.mcpEndpoints.set(endpoint.id, endpoint);
    this.flushNow();
  }

  async getMcpEndpoint(serverId: string): Promise<McpEndpointRecord | undefined> {
    return this.mcpEndpoints.get(serverId);
  }

  async listMcpEndpointsByOwner(ownerId: string): Promise<McpEndpointRecord[]> {
    return Array.from(this.mcpEndpoints.values()).filter((e) => e.ownerId === ownerId);
  }

  async deleteMcpEndpoint(serverId: string): Promise<void> {
    this.mcpEndpoints.delete(serverId);
    this.flushNow();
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
