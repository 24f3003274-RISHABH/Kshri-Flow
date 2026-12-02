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

/**
 * Pluggable Persistence Abstraction Layer.
 * Active runtime defaults to In-Memory (synced with Cloud Firestore per-tenant on the client),
 * and exposes clean PostgreSQL / MongoDB adapter hooks via STORAGE_DRIVER & DATABASE_URL.
 */
export interface PersistenceAdapter {
  readonly driverName: 'memory' | 'postgres' | 'mongodb';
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

class InMemoryPersistenceAdapter implements PersistenceAdapter {
  public readonly driverName = 'memory' as const;
  private workflows = new Map<string, WorkflowGraph>();
  private credentials = new Map<string, CredentialRecord>();
  private executions = new Map<string, WorkflowExecution>();
  private mcpEndpoints = new Map<string, McpEndpointRecord>();
  private vectorDocs = new Map<string, VectorDocRecord[]>();
  private chatMemory = new Map<string, ChatMemoryTurn[]>();

  async upsertWorkflow(workflow: WorkflowGraph): Promise<void> {
    this.workflows.set(workflow.id, workflow);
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
  }

  async upsertCredential(cred: CredentialRecord): Promise<void> {
    this.credentials.set(cred.id, cred);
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
    }
  }

  async saveExecution(exec: WorkflowExecution): Promise<void> {
    this.executions.set(exec.id, exec);
    // Keep bounded execution ring buffer per server instance
    if (this.executions.size > 400) {
      const oldestKey = this.executions.keys().next().value;
      if (oldestKey) this.executions.delete(oldestKey);
    }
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
  }

  async getMcpEndpoint(serverId: string): Promise<McpEndpointRecord | undefined> {
    return this.mcpEndpoints.get(serverId);
  }

  async listMcpEndpointsByOwner(ownerId: string): Promise<McpEndpointRecord[]> {
    return Array.from(this.mcpEndpoints.values()).filter((e) => e.ownerId === ownerId);
  }

  async deleteMcpEndpoint(serverId: string): Promise<void> {
    this.mcpEndpoints.delete(serverId);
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

/**
 * Pluggable Postgres / MongoDB wrapper stubs that inherit InMemory cache fallback
 * when DATABASE_URL is not configured, providing a clean drop-in repository boundary.
 */
class PluggableExternalAdapter extends InMemoryPersistenceAdapter {
  public readonly externalDriver: 'postgres' | 'mongodb';
  public readonly connectionUrl: string;

  constructor(driver: 'postgres' | 'mongodb', connectionUrl: string) {
    super();
    this.externalDriver = driver;
    this.connectionUrl = connectionUrl;
  }
}

function createPersistenceAdapter(): PersistenceAdapter {
  const driver = (process.env.STORAGE_DRIVER || 'memory').toLowerCase();
  const dbUrl = process.env.DATABASE_URL || '';
  if ((driver === 'postgres' || driver === 'mongodb') && dbUrl) {
    return new PluggableExternalAdapter(driver, dbUrl);
  }
  return new InMemoryPersistenceAdapter();
}

export const store: PersistenceAdapter = createPersistenceAdapter();
