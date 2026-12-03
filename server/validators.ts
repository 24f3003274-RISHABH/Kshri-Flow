import { z } from 'zod';
import type { ZodError } from 'zod';

export const WorkflowNodeSchema = z
  .object({
    id: z.string().min(1).max(128),
    type: z.string().min(1).max(64),
    category: z.enum(['trigger', 'logic', 'action', 'ai', 'mcp']),
    label: z.string().min(1).max(160),
    position: z.object({
      x: z.number().finite(),
      y: z.number().finite(),
    }),
    config: z.record(z.string(), z.unknown()).default({}),
    credentialId: z.string().max(128).optional(),
    retryPolicy: z
      .object({
        maxRetries: z.number().int().min(0).max(5),
        backoffMs: z.number().int().min(50).max(30000),
      })
      .optional(),
    continueOnFail: z.boolean().optional(),
    notes: z.string().max(2000).optional(),
  })
  .passthrough();

export const WorkflowEdgeSchema = z
  .object({
    id: z.string().min(1).max(160),
    source: z.string().min(1).max(128),
    sourceHandle: z.string().max(64).optional(),
    target: z.string().min(1).max(128),
    targetHandle: z.string().max(64).optional(),
    label: z.string().max(120).optional(),
  })
  .passthrough();

export const WorkflowSettingsSchema = z
  .object({
    timezone: z.string().min(1).max(80).default('UTC'),
    executionTimeoutMs: z.number().int().min(1000).max(300000).default(60000),
    saveExecutionData: z.boolean().default(true),
    variables: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export const WorkflowGraphSchema = z
  .object({
    id: z.string().min(1).max(128),
    ownerId: z.string().min(1).max(128),
    name: z.string().min(1).max(200),
    description: z.string().max(2000).default(''),
    active: z.boolean().default(false),
    version: z.number().int().min(1).default(1),
    tags: z.array(z.string().max(64)).max(32).default([]),
    nodes: z.array(WorkflowNodeSchema).max(250),
    edges: z.array(WorkflowEdgeSchema).max(500),
    settings: WorkflowSettingsSchema.default({
      timezone: 'UTC',
      executionTimeoutMs: 60000,
      saveExecutionData: true,
    }),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();

export const CreateWorkflowSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  ownerId: z.string().min(1).max(128),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional().default(''),
  active: z.boolean().optional().default(false),
  version: z.number().int().min(1).optional().default(1),
  tags: z.array(z.string().max(64)).max(32).optional().default([]),
  nodes: z.array(WorkflowNodeSchema).max(250).optional().default([]),
  edges: z.array(WorkflowEdgeSchema).max(500).optional().default([]),
  settings: WorkflowSettingsSchema.optional(),
});

export const UpdateWorkflowSchema = z.object({
  ownerId: z.string().min(1).max(128),
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  active: z.boolean().optional(),
  version: z.number().int().min(1).optional(),
  tags: z.array(z.string().max(64)).max(32).optional(),
  nodes: z.array(WorkflowNodeSchema).max(250).optional(),
  edges: z.array(WorkflowEdgeSchema).max(500).optional(),
  settings: WorkflowSettingsSchema.optional(),
});

export const WorkflowSyncSchema = z.object({
  workflow: WorkflowGraphSchema,
});

export const ExecutionItemSchema = z
  .object({
    json: z.record(z.string(), z.unknown()),
    binary: z
      .record(
        z.string(),
        z.object({
          mimeType: z.string(),
          data: z.string(),
          fileName: z.string().optional(),
        })
      )
      .optional(),
    pairedItem: z.unknown().optional(),
  })
  .passthrough();

export const WorkflowExecuteSchema = z.object({
  workflow: WorkflowGraphSchema,
  ownerId: z.string().min(1).max(128),
  triggerNodeId: z.string().max(128).optional(),
  triggerType: z.string().max(64).optional(),
  triggerPayload: z.record(z.string(), z.unknown()).optional(),
  credentials: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
  asyncMode: z.boolean().optional(),
  demoDryRun: z.boolean().optional(),
});

export const TestStepSchema = z.object({
  workflow: WorkflowGraphSchema,
  nodeId: z.string().min(1).max(128),
  ownerId: z.string().min(1).max(128),
  inputItems: z.array(ExecutionItemSchema).max(200).optional(),
  nodeOutputs: z.record(z.string(), z.array(ExecutionItemSchema)).optional(),
  lineageById: z.record(z.string(), z.unknown()).optional(),
  parentNodeId: z.string().max(128).optional(),
  credentials: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
});

export const EvaluateExpressionSchema = z.object({
  template: z.string().max(10000),
  inputItems: z.array(ExecutionItemSchema).max(200).optional(),
  itemIndex: z.number().int().min(0).optional(),
  nodeOutputs: z.record(z.string(), z.array(ExecutionItemSchema)).optional(),
  lineageById: z.record(z.string(), z.unknown()).optional(),
  parentNodeId: z.string().max(128).optional(),
  variables: z.record(z.string(), z.string()).optional(),
});

export const VaultEncryptSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  ownerId: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  type: z.enum(['api_key', 'bearer_token', 'basic_auth', 'webhook_secret', 'oauth2', 'smtp', 'custom_header']),
  secrets: z.record(z.string(), z.string()).refine((obj) => Object.keys(obj).length > 0, {
    message: 'secrets object must contain at least one key-value pair',
  }),
});

export const VaultSyncSchema = z.object({
  ownerId: z.string().min(1).max(128),
  credentials: z.array(z.record(z.string(), z.unknown())).max(200),
});

export const BillingPlanSchema = z.object({
  ownerId: z.string().min(1).max(128),
  plan: z.enum(['free', 'pro', 'enterprise']),
});

export const McpDiscoverSchema = z.object({
  serverUrl: z.string().min(1).max(2048),
  transport: z.enum(['streamable_http', 'sse']).optional(),
  credentialId: z.string().max(128).optional(),
  ownerId: z.string().max(128).optional(),
  authHeaderName: z.string().max(128).optional(),
  bearerToken: z.string().max(4096).optional(),
});

export const McpCallSchema = z.object({
  serverUrl: z.string().min(1).max(2048),
  transport: z.enum(['streamable_http', 'sse']).optional(),
  toolName: z.string().min(1).max(160),
  args: z.record(z.string(), z.unknown()).optional(),
  bearerToken: z.string().max(4096).optional(),
  authHeaderName: z.string().max(128).optional(),
});

export const WebhookListenTestSchema = z.object({
  workflowId: z.string().min(1).max(128),
  path: z.string().min(1).max(256),
});

export const PaginationQuerySchema = z.object({
  ownerId: z.string().min(1).max(128),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  workflowId: z.string().max(128).optional(),
  status: z.enum(['running', 'success', 'error']).optional(),
});

export function formatZodError(error: ZodError): {
  error: string;
  code: 'VALIDATION_ERROR';
  issues: Array<{ path: string; message: string }>;
} {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join('.') || 'body',
    message: issue.message,
  }));
  return {
    error: `Validation failed: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
    code: 'VALIDATION_ERROR',
    issues,
  };
}
