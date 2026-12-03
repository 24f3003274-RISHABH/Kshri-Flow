import type { Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { McpEndpointRecord, McpToolInfo, WorkflowGraph, WorkflowNode } from '../src/shared/types';
import { store } from './storageAdapter';
import { hashApiKey, timingSafeEqualHex } from './cryptoVault';
import { validateOutboundUrlWithDns } from './ssrfGuard';

export type McpWorkflowExecuteFn = (
  workflow: WorkflowGraph,
  triggerNodeId: string,
  payload: Record<string, unknown>,
  triggerType: string
) => Promise<{ status: string; output: unknown; executionId: string; error?: string }>;

// Active SSE MCP server sessions (for legacy SSE clients alongside Streamable HTTP)
const activeSseSessions = new Map<
  string,
  { transport: SSEServerTransport; server: Server; endpointId: string; ownerId: string }
>();

/**
 * Extracts callable MCP Tool definitions from any workflow containing an `mcp_server_trigger`.
 * Registers the primary pipeline tool AND auto-generates schemas for downstream action/AI nodes.
 */
export function extractMcpToolsFromWorkflow(workflow: WorkflowGraph): McpToolInfo[] {
  const triggerNodes = workflow.nodes.filter((n) => n.type === 'mcp_server_trigger');
  if (triggerNodes.length === 0) return [];

  const tools: McpToolInfo[] = [];

  for (const trig of triggerNodes) {
    const rawName = String(trig.config.toolName || `run_${workflow.id}`)
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 60);
    const description = String(
      trig.config.toolDescription || workflow.description || `Execute Kshri Flow workflow "${workflow.name}"`
    );

    let inputSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Input text or query payload' },
      },
      required: ['query'],
    };

    if (typeof trig.config.inputSchemaJson === 'string' && trig.config.inputSchemaJson.trim()) {
      try {
        const parsed = JSON.parse(trig.config.inputSchemaJson) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          inputSchema = parsed;
        }
      } catch {
        // Keep default schema if user JSON is malformed
      }
    }

    tools.push({
      name: rawName || 'run_workflow',
      description,
      inputSchema,
      targetNodeId: trig.id,
    });

    // Also expose directly connected downstream nodes as individually inspectable sub-tools when multiple branches exist
    const directEdges = workflow.edges.filter((e) => e.source === trig.id);
    if (directEdges.length > 1) {
      for (const edge of directEdges) {
        const targetNode: WorkflowNode | undefined = workflow.nodes.find((n) => n.id === edge.target);
        if (!targetNode) continue;
        const subName = `${rawName}_${targetNode.label}`
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '_')
          .slice(0, 60);
        tools.push({
          name: subName,
          description: `Invoke branch "${targetNode.label}" (${targetNode.type}) inside ${workflow.name}`,
          inputSchema,
          targetNodeId: targetNode.id,
        });
      }
    }
  }

  return tools;
}

/**
 * Authenticates an incoming MCP Server request by looking up either `:workflowId` or `:serverId`,
 * enforcing active workflow status, and validating the Bearer API key in constant time.
 */
async function authorizeWorkflowMcpEndpoint(
  req: Request,
  res: Response
): Promise<{ endpoint: McpEndpointRecord; workflow: WorkflowGraph } | null> {
  const targetId = String(req.params.serverId || req.params.workflowId || '').trim();
  const endpoint = await store.getMcpEndpointByIdOrWorkflow(targetId);
  if (!endpoint) {
    res.status(404).json({
      jsonrpc: '2.0',
      error: { code: -32004, message: `MCP Server "${targetId}" not found or not synced.` },
      id: null,
    });
    return null;
  }

  if (!endpoint.active) {
    res.status(403).json({
      jsonrpc: '2.0',
      error: {
        code: -32003,
        message: `MCP Server "${targetId}" is currently inactive. Toggle workflow Active to arm.`,
      },
      id: null,
    });
    return null;
  }

  // Verify Bearer API Key using timing-safe SHA-256 hash comparison
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearerToken || !timingSafeEqualHex(hashApiKey(bearerToken), endpoint.apiKeyHash)) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: valid Bearer API key required.' },
      id: null,
    });
    return null;
  }

  const workflow = await store.getWorkflow(endpoint.workflowId);
  if (!workflow) {
    res.status(404).json({
      jsonrpc: '2.0',
      error: { code: -32004, message: 'Backing workflow no longer exists.' },
      id: null,
    });
    return null;
  }

  return { endpoint, workflow };
}

function buildWorkflowMcpServerInstance(
  endpoint: McpEndpointRecord,
  workflow: WorkflowGraph,
  executeWorkflowFn: McpWorkflowExecuteFn
): Server {
  const tools = extractMcpToolsFromWorkflow(workflow);
  const mcpServer = new Server(
    { name: endpoint.name || 'kshri-flow-mcp-server', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  });

  mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = (request.params.arguments || {}) as Record<string, unknown>;
    const matched = tools.find((t) => t.name === toolName);
    if (!matched) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown MCP tool "${toolName}" on server "${endpoint.id}".` }],
      };
    }

    const runResult = await executeWorkflowFn(
      workflow,
      matched.targetNodeId || workflow.nodes.find((n) => n.type === 'mcp_server_trigger')?.id || '',
      args,
      `mcp:${endpoint.workflowId}/${toolName}`
    );

    if (runResult.status === 'error') {
      return {
        isError: true,
        content: [{ type: 'text', text: `Workflow execution error: ${runResult.error || 'Unknown error'}` }],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              executionId: runResult.executionId,
              workflowId: workflow.id,
              tool: toolName,
              result: runResult.output,
            },
            null,
            2
          ),
        },
      ],
    };
  });

  return mcpServer;
}

/**
 * Handles incoming Streamable HTTP MCP requests for any user-exposed Kshri Flow MCP Server
 * at `/api/mcp/server/:workflowId` (or custom `:serverId`), authenticated via Bearer API key.
 * Responds to `initialize`, `tools/list`, and `tools/call` via `@modelcontextprotocol/sdk`.
 */
export async function handleWorkflowMcpServerRequest(
  req: Request,
  res: Response,
  executeWorkflowFn: McpWorkflowExecuteFn
): Promise<void> {
  const authorized = await authorizeWorkflowMcpEndpoint(req, res);
  if (!authorized) return;

  const { endpoint, workflow } = authorized;
  const mcpServer = buildWorkflowMcpServerInstance(endpoint, workflow, executeWorkflowFn);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    mcpServer.close().catch(() => {});
  });

  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

/**
 * Handles legacy SSE MCP connection handshake at `GET /api/mcp/server/:serverId/sse`
 * for MCP clients that connect via Server-Sent Events transport.
 */
export async function handleWorkflowMcpSseConnect(
  req: Request,
  res: Response,
  executeWorkflowFn: McpWorkflowExecuteFn
): Promise<void> {
  const authorized = await authorizeWorkflowMcpEndpoint(req, res);
  if (!authorized) return;

  const { endpoint, workflow } = authorized;
  const targetId = String(req.params.serverId || workflow.id);
  const mcpServer = buildWorkflowMcpServerInstance(endpoint, workflow, executeWorkflowFn);
  const messageEndpoint = `/api/mcp/server/${encodeURIComponent(targetId)}/messages`;
  const transport = new SSEServerTransport(messageEndpoint, res);

  activeSseSessions.set(transport.sessionId, {
    transport,
    server: mcpServer,
    endpointId: endpoint.id,
    ownerId: endpoint.ownerId,
  });

  res.on('close', () => {
    activeSseSessions.delete(transport.sessionId);
    mcpServer.close().catch(() => {});
  });

  await mcpServer.connect(transport);
}

/**
 * Handles incoming JSON-RPC POST messages for an active SSE MCP session
 * at `POST /api/mcp/server/:serverId/messages?sessionId=...`.
 */
export async function handleWorkflowMcpSseMessage(req: Request, res: Response): Promise<void> {
  const authorized = await authorizeWorkflowMcpEndpoint(req, res);
  if (!authorized) return;

  const sessionId = String(req.query.sessionId || '').trim();
  const session = activeSseSessions.get(sessionId);
  if (!session || session.endpointId !== authorized.endpoint.id) {
    res.status(404).json({
      jsonrpc: '2.0',
      error: { code: -32004, message: 'Active MCP SSE session not found or expired.' },
      id: null,
    });
    return;
  }

  await session.transport.handlePostMessage(req, res, req.body);
}

/**
 * Built-in real spec-compliant MCP Server (`/api/mcp/demo-tools`) powered by `@modelcontextprotocol/sdk`.
 * Lets users immediately attach an `MCP Client Tool` sub-node to an `AI Agent` and watch live MCP discovery & calls!
 */
export async function handleBuiltInDemoMcpServer(req: Request, res: Response): Promise<void> {
  const mcpServer = new Server(
    { name: 'kshri-flow-reference-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  const demoTools = [
    {
      name: 'get_system_time',
      description: 'Returns the current authoritative UTC ISO timestamp and Unix epoch from the MCP server.',
      inputSchema: {
        type: 'object',
        properties: {
          timezone: { type: 'string', description: 'Optional IANA timezone label, e.g. UTC or America/Los_Angeles' },
        },
      },
    },
    {
      name: 'calculate_metrics',
      description: 'Computes statistical metrics (sum, mean, min, max, score) for a numeric array.',
      inputSchema: {
        type: 'object',
        properties: {
          values: {
            type: 'array',
            items: { type: 'number' },
            description: 'Array of numeric observations to evaluate',
          },
          label: { type: 'string', description: 'Metric label' },
        },
        required: ['values'],
      },
    },
    {
      name: 'fetch_github_repo_info',
      description: 'Fetches live public repository metadata (stars, forks, language, open issues) from the GitHub REST API.',
      inputSchema: {
        type: 'object',
        properties: {
          repo: {
            type: 'string',
            description: 'Repository slug in owner/name format (e.g. modelcontextprotocol/typescript-sdk)',
          },
        },
        required: ['repo'],
      },
    },
  ];

  mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: demoTools }));

  mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args = (rawArgs || {}) as Record<string, unknown>;

    if (name === 'get_system_time') {
      const tz = typeof args.timezone === 'string' && args.timezone.trim() ? args.timezone.trim() : 'UTC';
      const now = new Date();
      let formatted = now.toISOString();
      try {
        formatted = new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          dateStyle: 'full',
          timeStyle: 'long',
        }).format(now);
      } catch {
        // Fallback to UTC ISO
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ iso: now.toISOString(), unixMs: now.getTime(), timezone: tz, formatted }),
          },
        ],
      };
    }

    if (name === 'calculate_metrics') {
      const vals = Array.isArray(args.values) ? args.values.map(Number).filter((n) => !Number.isNaN(n)) : [];
      if (vals.length === 0) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: 'No numeric values provided' }) }],
          isError: true,
        };
      }
      const sum = vals.reduce((a, b) => a + b, 0);
      const mean = Number((sum / vals.length).toFixed(4));
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              label: args.label || 'metrics',
              count: vals.length,
              sum,
              mean,
              min,
              max,
            }),
          },
        ],
      };
    }

    if (name === 'fetch_github_repo_info') {
      const repoSlug = String(args.repo || '').trim();
      if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repoSlug)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Invalid repository format. Expected owner/repo.' }],
        };
      }
      try {
        const ghRes = await fetch(`https://api.github.com/repos/${repoSlug}`, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'kshri-flow-mcp-tool',
          },
        });
        if (!ghRes.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: `GitHub API returned status ${ghRes.status}` }],
          };
        }
        const data = (await ghRes.json()) as Record<string, unknown>;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                fullName: data.full_name,
                description: data.description,
                stars: data.stargazers_count,
                forks: data.forks_count,
                openIssues: data.open_issues_count,
                language: data.language,
                defaultBranch: data.default_branch,
                pushedAt: data.pushed_at,
                htmlUrl: data.html_url,
              }),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool "${name}"` }],
    };
  });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    mcpServer.close().catch(() => {});
  });

  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

/**
 * Connects as a real MCP Client to an external Streamable HTTP or SSE MCP Server,
 * discovers its tool definitions, or invokes a named tool with arguments.
 */
async function withMcpClient<T>(
  rawServerUrl: string,
  transportMode: 'streamable_http' | 'sse',
  headers: Record<string, string>,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  const safeUrl = await validateOutboundUrlWithDns(rawServerUrl, { allowLocalMcpPath: true });
  const targetUrl = new URL(safeUrl);

  const client = new Client(
    { name: 'kshri-flow-mcp-client', version: '1.0.0' },
    { capabilities: {} }
  );

  const requestInit: RequestInit = { headers };
  const transport =
    transportMode === 'sse'
      ? new SSEClientTransport(targetUrl, { requestInit })
      : new StreamableHTTPClientTransport(targetUrl, { requestInit });

  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function discoverExternalMcpTools(params: {
  serverUrl: string;
  transport?: 'streamable_http' | 'sse';
  headers?: Record<string, string>;
}): Promise<McpToolInfo[]> {
  return withMcpClient(
    params.serverUrl,
    params.transport || 'streamable_http',
    params.headers || {},
    async (client) => {
      const response = await client.listTools();
      return (response.tools || []).map((t) => ({
        name: t.name,
        description: t.description || '',
        inputSchema: (t.inputSchema || { type: 'object', properties: {} }) as Record<string, unknown>,
      }));
    }
  );
}

export async function invokeExternalMcpTool(params: {
  serverUrl: string;
  transport?: 'streamable_http' | 'sse';
  headers?: Record<string, string>;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<unknown> {
  return withMcpClient(
    params.serverUrl,
    params.transport || 'streamable_http',
    params.headers || {},
    async (client) => {
      const result = await client.callTool({
        name: params.toolName,
        arguments: params.args,
      });
      const content = Array.isArray(result.content) ? result.content : [];
      const textParts = content
        .filter((c: { type?: string; text?: string }) => c.type === 'text' && typeof c.text === 'string')
        .map((c: { text?: string }) => c.text || '');

      if (textParts.length === 1) {
        try {
          return JSON.parse(textParts[0]);
        } catch {
          return textParts[0];
        }
      }
      return textParts.length > 0 ? textParts.join('\n') : result;
    }
  );
}
