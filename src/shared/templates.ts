import type { WorkflowTemplate } from './types';

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'tpl_ai_lead_enrichment',
    name: 'AI Lead Enrichment & Triage',
    category: 'Revenue Operations',
    description:
      'Ingests inbound leads via Manual or Webhook trigger, normalizes fields, scores intent using Gemini Structured JSON Output, and routes high-priority accounts.',
    tags: ['ai-agent', 'lead-scoring', 'webhook'],
    nodes: [
      {
        id: 'node_trigger_1',
        type: 'manual_trigger',
        category: 'trigger',
        label: 'Inbound Lead Payload',
        position: { x: 60, y: 180 },
        config: {
          payloadJson: JSON.stringify(
            {
              email: 'maya.patel@orbital-systems.dev',
              company: 'Orbital Systems',
              seats: 120,
              planInterest: 'enterprise',
              message:
                'We need an automated MCP orchestration layer with SOC2-grade credential vaulting for 120 engineers.',
            },
            null,
            2
          ),
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'node_set_1',
        type: 'set_fields',
        category: 'logic',
        label: 'Normalize Lead Fields',
        position: { x: 340, y: 180 },
        config: {
          keepOnlySet: false,
          fields: [
            { key: 'domain', value: '{{ ($json.email || "").split("@")[1] || "unknown" }}' },
            { key: 'ingestedAt', value: '{{ $now }}' },
          ],
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'node_agent_1',
        type: 'ai_agent',
        category: 'ai',
        label: 'Gemini Lead Qualifier',
        position: { x: 640, y: 180 },
        config: {
          model: 'gemini-4-hydrogen',
          systemPrompt:
            'You are a B2B revenue operations analyst. Evaluate the inbound lead and return structured qualification JSON. Classify enterprise leads with >= 50 seats as priority "high".',
          userPrompt:
            'Lead from {{ $json.company }} ({{ $json.email }}, {{ $json.seats }} seats): {{ $json.message }}',
          enforceJsonSchema: true,
          responseSchemaJson: JSON.stringify(
            {
              type: 'OBJECT',
              properties: {
                priority: { type: 'STRING', description: 'high, medium, or low' },
                leadScore: { type: 'INTEGER', description: 'Score between 1 and 100' },
                summary: { type: 'STRING', description: 'One-sentence qualification summary' },
                recommendedAction: { type: 'STRING', description: 'Immediate next action for sales' },
              },
              required: ['priority', 'leadScore', 'summary', 'recommendedAction'],
            },
            null,
            2
          ),
          memorySessionId: 'lead-triage',
          memoryWindow: 6,
          maxToolIterations: 4,
        },
        retryPolicy: { maxRetries: 1, backoffMs: 1000 },
        continueOnFail: false,
      },
      {
        id: 'node_if_1',
        type: 'if_condition',
        category: 'logic',
        label: 'Is High Priority?',
        position: { x: 950, y: 180 },
        config: {
          combinator: 'AND',
          conditions: [
            {
              left: '{{ $json.priority }}',
              operator: 'equals',
              right: 'high',
            },
          ],
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'node_code_fasttrack',
        type: 'code_js',
        category: 'logic',
        label: 'Format Enterprise Alert',
        position: { x: 1260, y: 90 },
        config: {
          code: `return items.map((item) => ({\n  json: {\n    route: 'enterprise-fast-track',\n    slackHeadline: 'High-Priority Enterprise Lead Qualified',\n    leadScore: item.json.leadScore,\n    summary: item.json.summary,\n    action: item.json.recommendedAction,\n    routedAt: new Date().toISOString(),\n  },\n}));`,
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'node_code_nurture',
        type: 'code_js',
        category: 'logic',
        label: 'Queue Nurture Sequence',
        position: { x: 1260, y: 280 },
        config: {
          code: `return items.map((item) => ({\n  json: {\n    route: 'standard-nurture',\n    priority: item.json.priority || 'medium',\n    summary: item.json.summary,\n    queuedAt: new Date().toISOString(),\n  },\n}));`,
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
    ],
    edges: [
      { id: 'e_1', source: 'node_trigger_1', sourceHandle: 'main', target: 'node_set_1', targetHandle: 'main' },
      { id: 'e_2', source: 'node_set_1', sourceHandle: 'main', target: 'node_agent_1', targetHandle: 'main' },
      { id: 'e_3', source: 'node_agent_1', sourceHandle: 'main', target: 'node_if_1', targetHandle: 'main' },
      { id: 'e_4', source: 'node_if_1', sourceHandle: 'true', target: 'node_code_fasttrack', targetHandle: 'main' },
      { id: 'e_5', source: 'node_if_1', sourceHandle: 'false', target: 'node_code_nurture', targetHandle: 'main' },
    ],
  },
  {
    id: 'tpl_mcp_agent_reviewer',
    name: 'GitHub & MCP Autonomous Analyst',
    category: 'MCP Orchestration',
    description:
      'Demonstrates Cipher Flow as an MCP Client: attaches a live Streamable HTTP MCP Client Tool sub-node to a Gemini AI Agent for autonomous tool discovery and execution.',
    tags: ['mcp-client', 'ai-agent', 'developer'],
    nodes: [
      {
        id: 'mcp_trig_1',
        type: 'manual_trigger',
        category: 'trigger',
        label: 'Repo Audit Request',
        position: { x: 80, y: 160 },
        config: {
          payloadJson: JSON.stringify(
            {
              repository: 'modelcontextprotocol/typescript-sdk',
              request:
                'Fetch the repository metadata using your MCP tools, compute an operational score with calculate_metrics, and produce a concise engineering readiness summary.',
            },
            null,
            2
          ),
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'mcp_agent_1',
        type: 'ai_agent',
        category: 'ai',
        label: 'MCP-Powered AI Agent',
        position: { x: 440, y: 160 },
        config: {
          model: 'gemini-4-hydrogen',
          systemPrompt:
            'You are a Principal Engineering Reviewer. Always invoke the available MCP tools to gather live data and calculate metrics before delivering your final technical brief.',
          userPrompt: 'Repository: {{ $json.repository }}\nTask: {{ $json.request }}',
          enforceJsonSchema: false,
          responseSchemaJson: '{}',
          memorySessionId: 'mcp-reviewer',
          memoryWindow: 8,
          maxToolIterations: 5,
        },
        retryPolicy: { maxRetries: 1, backoffMs: 1000 },
        continueOnFail: false,
      },
      {
        id: 'mcp_client_1',
        type: 'mcp_client_tool',
        category: 'mcp',
        label: 'Cipher MCP Tools Server',
        position: { x: 440, y: 390 },
        config: {
          serverUrl: '/api/mcp/demo-tools',
          transport: 'streamable_http',
          authHeaderName: 'Authorization',
          selectedTools: [],
          discoveredTools: [],
        },
        retryPolicy: { maxRetries: 1, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'mcp_format_1',
        type: 'code_js',
        category: 'logic',
        label: 'Assemble Audit Artifact',
        position: { x: 820, y: 160 },
        config: {
          code: `return items.map((item) => ({\n  json: {\n    status: 'reviewed',\n    toolsInvoked: item.json.toolCalls?.length || 0,\n    report: item.json.output || item.json.text,\n    generatedAt: new Date().toISOString(),\n  },\n}));`,
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
    ],
    edges: [
      { id: 'me_1', source: 'mcp_trig_1', sourceHandle: 'main', target: 'mcp_agent_1', targetHandle: 'main' },
      { id: 'me_2', source: 'mcp_client_1', sourceHandle: 'tool', target: 'mcp_agent_1', targetHandle: 'tool' },
      { id: 'me_3', source: 'mcp_agent_1', sourceHandle: 'main', target: 'mcp_format_1', targetHandle: 'main' },
    ],
  },
  {
    id: 'tpl_webhook_sheets_sync',
    name: 'Webhook-to-Google-Sheets Sync',
    category: 'Google Workspace',
    description:
      'Captures incoming webhook payloads, validates required fields via Filter, normalizes columns, and appends rows to Google Sheets.',
    tags: ['webhook', 'google-sheets', 'etl'],
    nodes: [
      {
        id: 'ws_hook_1',
        type: 'webhook_trigger',
        category: 'trigger',
        label: 'Order Webhook',
        position: { x: 80, y: 180 },
        config: {
          path: 'orders-sync',
          httpMethod: 'POST',
          hmacHeader: 'x-cipher-signature',
          requireHmac: false,
          responseMode: 'immediate',
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'ws_filter_1',
        type: 'filter_items',
        category: 'logic',
        label: 'Require Valid Email',
        position: { x: 370, y: 180 },
        config: {
          field: '{{ $json.email || $json.body?.email || "" }}',
          operator: 'contains',
          value: '@',
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'ws_set_1',
        type: 'set_fields',
        category: 'logic',
        label: 'Shape Row Schema',
        position: { x: 660, y: 180 },
        config: {
          keepOnlySet: false,
          fields: [
            { key: 'email', value: '{{ $json.email || $json.body?.email || "customer@example.com" }}' },
            { key: 'company', value: '{{ $json.company || $json.body?.company || "Direct" }}' },
            { key: 'syncedAt', value: '{{ $now }}' },
          ],
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'ws_sheets_1',
        type: 'google_sheets_action',
        category: 'action',
        label: 'Append to Sheet',
        position: { x: 960, y: 180 },
        config: {
          operation: 'append',
          spreadsheetId: '',
          range: 'A1:D1',
          valuesJson: '[["{{ $json.email }}", "{{ $json.company }}", "Synced", "{{ $json.syncedAt }}"]]',
        },
        retryPolicy: { maxRetries: 1, backoffMs: 1000 },
        continueOnFail: false,
      },
    ],
    edges: [
      { id: 'we_1', source: 'ws_hook_1', sourceHandle: 'main', target: 'ws_filter_1', targetHandle: 'main' },
      { id: 'we_2', source: 'ws_filter_1', sourceHandle: 'main', target: 'ws_set_1', targetHandle: 'main' },
      { id: 'we_3', source: 'ws_set_1', sourceHandle: 'main', target: 'ws_sheets_1', targetHandle: 'main' },
    ],
  },
  {
    id: 'tpl_mcp_server_rag',
    name: 'Autonomous Support Agent + MCP Server',
    category: 'MCP Server + RAG',
    description:
      'Exposes a real callable MCP Server endpoint (/api/mcp/server/:serverId) backed by Vector Store RAG semantic retrieval and Gemini reasoning.',
    tags: ['mcp-server', 'rag', 'support-agent'],
    nodes: [
      {
        id: 'rag_mcp_trig',
        type: 'mcp_server_trigger',
        category: 'mcp',
        label: 'Support Knowledge MCP Server',
        position: { x: 80, y: 180 },
        config: {
          serverId: 'support-kb-mcp',
          serverName: 'Cipher Support Knowledge Server',
          toolName: 'ask_support_kb',
          toolDescription:
            'Searches the embedded Cipher Flow knowledge base via Vector RAG and answers enterprise support queries.',
          inputSchemaJson: JSON.stringify(
            {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Customer support question to answer' },
              },
              required: ['query'],
            },
            null,
            2
          ),
        },
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'rag_vec_1',
        type: 'vector_store_rag',
        category: 'ai',
        label: 'Semantic KB Retrieval',
        position: { x: 400, y: 180 },
        config: {
          operation: 'query',
          backend: 'in_memory',
          namespace: 'support-kb',
          textExpression: '{{ $json.query || $json.message || "What is Cipher Flow SLA and encryption?" }}',
          chunkSize: 400,
          topK: 3,
          seedDocument:
            'Cipher Flow Enterprise SLA guarantees 99.95% uptime across multi-region nodes. All credentials are encrypted server-side using AES-256-GCM authenticated encryption. External AI clients such as Claude Desktop, Cursor, and VS Code can connect to any active MCP Server Trigger via Streamable HTTP with Bearer authentication.',
        },
        retryPolicy: { maxRetries: 1, backoffMs: 500 },
        continueOnFail: false,
      },
      {
        id: 'rag_agent_1',
        type: 'ai_agent',
        category: 'ai',
        label: 'Support Answer Synthesizer',
        position: { x: 740, y: 180 },
        config: {
          model: 'gemini-4-hydrogen',
          systemPrompt:
            'You are a precision technical support engineer. Ground your answer strictly in the retrieved RAG context chunks.',
          userPrompt:
            'Question: {{ $json.query }}\n\nRetrieved Context:\n{{ ($json.matches || []).map(m => m.content).join("\\n---\\n") }}',
          enforceJsonSchema: false,
          responseSchemaJson: '{}',
          memorySessionId: 'support-agent',
          memoryWindow: 10,
          maxToolIterations: 3,
        },
        retryPolicy: { maxRetries: 1, backoffMs: 800 },
        continueOnFail: false,
      },
    ],
    edges: [
      { id: 're_1', source: 'rag_mcp_trig', sourceHandle: 'main', target: 'rag_vec_1', targetHandle: 'main' },
      { id: 're_2', source: 'rag_vec_1', sourceHandle: 'main', target: 'rag_agent_1', targetHandle: 'main' },
    ],
  },
];
