export type NodeCategory = 'trigger' | 'logic' | 'action' | 'ai' | 'mcp' | 'annotation';

export type WorkflowNodeType =
  | 'manual_trigger'
  | 'webhook_trigger'
  | 'schedule_trigger'
  | 'google_forms_trigger'
  | 'chat_trigger'
  | 'mcp_server_trigger'
  | 'if_condition'
  | 'switch_router'
  | 'filter_items'
  | 'set_fields'
  | 'merge_data'
  | 'split_out'
  | 'aggregate_items'
  | 'loop_over_items'
  | 'wait_delay'
  | 'code_js'
  | 'http_request'
  | 'gmail_action'
  | 'google_sheets_action'
  | 'google_drive_action'
  | 'google_calendar_action'
  | 'slack_discord_telegram'
  | 'smtp_email'
  | 'database_query'
  | 'ai_agent'
  | 'llm_chain'
  | 'vector_store_rag'
  | 'mcp_client_tool'
  | 'sticky_note';

export type EdgeHandleType =
  | 'main'
  | 'true'
  | 'false'
  | 'case_0'
  | 'case_1'
  | 'case_2'
  | 'default'
  | 'tool'
  | 'memory'
  | 'loop'
  | 'done';

export interface RetryPolicy {
  maxRetries: number;
  backoffMs: number;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  category: NodeCategory;
  label: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
  credentialId?: string;
  retryPolicy: RetryPolicy;
  continueOnFail: boolean;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  sourceHandle: EdgeHandleType | string;
  target: string;
  targetHandle: EdgeHandleType | string;
}

export interface WorkflowSettings {
  timezone: string;
  executionTimeoutMs: number;
  saveExecutionData: boolean;
  variables?: Record<string, string>;
}

export interface WorkflowGraph {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  active: boolean;
  version: number;
  tags: string[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings: WorkflowSettings;
  createdAt?: string | number;
  updatedAt?: string | number;
}

export interface PairedItemRef {
  item: number;
  input?: number;
}

export interface ExecutionItem {
  json: Record<string, unknown>;
  binary?: Record<string, { mimeType: string; data: string; fileName?: string }>;
  pairedItem?: PairedItemRef | PairedItemRef[];
}

export type NodeRunStatus = 'idle' | 'running' | 'success' | 'error' | 'waiting_approval' | 'skipped';

export interface NodeExecutionLog {
  nodeId: string;
  nodeLabel: string;
  nodeType: WorkflowNodeType;
  status: NodeRunStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  inputItems: ExecutionItem[];
  outputItems: ExecutionItem[];
  branchOutputs?: Record<string, ExecutionItem[]>;
  error?: string;
  toolCalls?: Array<{
    toolName: string;
    serverUrl?: string;
    args: Record<string, unknown>;
    result: unknown;
    durationMs: number;
  }>;
}

export interface WorkflowExecution {
  id: string;
  ownerId: string;
  workflowId: string;
  workflowName: string;
  status: 'running' | 'success' | 'error' | 'waiting_approval';
  triggerType: string;
  triggerPayload: Record<string, unknown>;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  nodeLogs: NodeExecutionLog[];
  error?: string;
}

export type CredentialType =
  | 'api_key'
  | 'bearer_token'
  | 'webhook_secret'
  | 'basic_auth'
  | 'smtp'
  | 'database'
  | 'oauth2'
  | 'custom_header';

export interface CredentialRecord {
  id: string;
  ownerId: string;
  name: string;
  type: CredentialType;
  encryptedPayload: string;
  keyHint: string;
  createdAt?: string | number;
  updatedAt?: string | number;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  targetNodeId?: string;
}

export interface McpEndpointRecord {
  id: string;
  ownerId: string;
  workflowId: string;
  name: string;
  description: string;
  active: boolean;
  apiKeyHash: string;
  keyPrefix: string;
  tools: McpToolInfo[];
  createdAt?: string | number;
  updatedAt?: string | number;
}

export interface LiveExecutionEvent {
  type:
    | 'execution:start'
    | 'node:start'
    | 'node:complete'
    | 'node:error'
    | 'edge:active'
    | 'execution:complete'
    | 'execution:error'
    | 'webhook:test_captured';
  executionId: string;
  workflowId: string;
  nodeId?: string;
  edgeId?: string;
  status?: NodeRunStatus;
  itemCount?: number;
  durationMs?: number;
  log?: NodeExecutionLog;
  execution?: WorkflowExecution;
  error?: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  tags: string[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type PlanTier = 'free' | 'pro' | 'enterprise';

export interface PlanQuotaConfig {
  id: PlanTier;
  name: string;
  tagline: string;
  priceMonthlyUsd: number;
  priceMonthlyInr: number;
  maxExecutionsPerMonth: number;
  maxActiveWorkflows: number;
  maxMcpEndpoints: number;
  webhookRateLimitPerMin: number;
  highlights: string[];
}

export interface WorkspaceUsageRecord {
  ownerId: string;
  plan: PlanTier;
  billingPeriod: string; // YYYY-MM
  executionsThisMonth: number;
  activeWorkflowCount: number;
  mcpEndpointCount: number;
  limits: {
    maxExecutionsPerMonth: number;
    maxActiveWorkflows: number;
    maxMcpEndpoints: number;
  };
  stripeCustomerId?: string;
  razorpaySubscriptionId?: string;
  updatedAt: string;
}

