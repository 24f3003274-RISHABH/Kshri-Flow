import type { NodeCategory, WorkflowNodeType } from './types';

export interface NodeCatalogEntry {
  type: WorkflowNodeType;
  category: NodeCategory;
  label: string;
  shortDesc: string;
  accentColor: string;
  iconName: string;
  hasInput: boolean;
  outputs: Array<{ id: string; label: string }>;
  subInputs?: Array<{ id: string; label: string }>;
  isSubNode?: boolean;
  supportsCredentials?: boolean;
  defaultConfig: Record<string, unknown>;
}

export const CATEGORY_META: Record<
  NodeCategory,
  { label: string; color: string; borderClass: string; textClass: string }
> = {
  trigger: {
    label: 'Triggers',
    color: '#00E5FF',
    borderClass: 'border-[#00E5FF]/40',
    textClass: 'text-[#00E5FF]',
  },
  logic: {
    label: 'Logic & Code',
    color: '#F59E0B',
    borderClass: 'border-[#F59E0B]/40',
    textClass: 'text-[#F59E0B]',
  },
  action: {
    label: 'Actions & Workspace',
    color: '#3B82F6',
    borderClass: 'border-[#3B82F6]/40',
    textClass: 'text-[#3B82F6]',
  },
  ai: {
    label: 'AI & Agents',
    color: '#7C3AED',
    borderClass: 'border-[#7C3AED]/40',
    textClass: 'text-[#A78BFA]',
  },
  mcp: {
    label: 'MCP Protocol',
    color: '#10B981',
    borderClass: 'border-[#10B981]/40',
    textClass: 'text-[#10B981]',
  },
  annotation: {
    label: 'Canvas Notes',
    color: '#94A3B8',
    borderClass: 'border-slate-600/50',
    textClass: 'text-slate-400',
  },
};

export const NODE_CATALOG: NodeCatalogEntry[] = [
  // TRIGGERS
  {
    type: 'manual_trigger',
    category: 'trigger',
    label: 'Manual Trigger',
    shortDesc: 'One-click execution with custom JSON payload injection',
    accentColor: '#00E5FF',
    iconName: 'Play',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      payloadJson: JSON.stringify(
        {
          event: 'lead.created',
          email: 'alex.chen@acme-robotics.io',
          company: 'Acme Robotics',
          planInterest: 'enterprise',
          seats: 45,
          message: 'Looking to automate CI triage and CRM enrichment using MCP tools.',
        },
        null,
        2
      ),
    },
  },
  {
    type: 'webhook_trigger',
    category: 'trigger',
    label: 'Webhook Trigger',
    shortDesc: 'Live HTTP endpoint with HMAC verification & test capture',
    accentColor: '#00E5FF',
    iconName: 'Webhook',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      path: 'incoming-hook',
      httpMethod: 'POST',
      hmacHeader: 'x-kshri-signature',
      requireHmac: false,
      responseMode: 'immediate',
    },
  },
  {
    type: 'schedule_trigger',
    category: 'trigger',
    label: 'Schedule (Cron)',
    shortDesc: 'Real server-side node-cron scheduler with interval builder',
    accentColor: '#00E5FF',
    iconName: 'Clock',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      mode: 'interval',
      intervalValue: 15,
      intervalUnit: 'minutes',
      cronExpression: '*/15 * * * *',
      timezone: 'UTC',
    },
  },
  {
    type: 'google_forms_trigger',
    category: 'trigger',
    label: 'Google Forms Trigger',
    shortDesc: 'Polls Google Forms responses with automatic question-name mapping',
    accentColor: '#7C3AED',
    iconName: 'ClipboardList',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      formId: '',
      formTitle: 'Product Launch Early Access Registration',
      pollIntervalSeconds: 60,
      questionMap: {
        q_full_name: 'Full Name',
        q_email: 'Email Address',
        q_company: 'Company',
        q_use_case: 'Primary Use Case',
      },
      sampleSubmission: {
        'Response ID': 'ACYDBNh8k2_demo_resp_001',
        'Submitted At': new Date().toISOString(),
        'Form Title': 'Product Launch Early Access Registration',
        'Full Name': 'Aarav Sharma',
        'Email Address': 'aarav.sharma@vertexcloud.io',
        Company: 'Vertex Cloud Labs',
        'Primary Use Case': 'Automate onboarding emails and CRM lead logging',
      },
    },
  },
  {
    type: 'chat_trigger',
    category: 'trigger',
    label: 'Chat Trigger',
    shortDesc: 'Interactive conversational entry point for AI agents',
    accentColor: '#00E5FF',
    iconName: 'MessageSquare',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      welcomeMessage: 'Kshri Flow Agent ready. Ask a question or trigger a tool.',
      visibility: 'private',
      sessionWindow: 10,
    },
  },
  {
    type: 'mcp_server_trigger',
    category: 'mcp',
    label: 'MCP Server Trigger',
    shortDesc: 'Exposes downstream nodes as callable MCP tools via HTTP/SSE',
    accentColor: '#10B981',
    iconName: 'Server',
    hasInput: false,
    outputs: [{ id: 'main', label: 'Tool' }],
    defaultConfig: {
      serverId: 'kf-mcp-default',
      serverName: 'Kshri Flow Automation Server',
      toolName: 'run_kshri_workflow',
      toolDescription: 'Executes the connected Kshri Flow automation pipeline with structured parameters.',
      inputSchemaJson: JSON.stringify(
        {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Primary input query or payload text' },
            priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Task priority' },
          },
          required: ['query'],
        },
        null,
        2
      ),
    },
  },

  // CORE LOGIC & CODE
  {
    type: 'if_condition',
    category: 'logic',
    label: 'If Condition',
    shortDesc: 'Multi-condition AND/OR comparator splitting True/False branches',
    accentColor: '#F59E0B',
    iconName: 'GitBranch',
    hasInput: true,
    outputs: [
      { id: 'true', label: 'True' },
      { id: 'false', label: 'False' },
    ],
    defaultConfig: {
      combinator: 'AND',
      conditions: [
        {
          left: '{{ $json.priority }}',
          operator: 'equals',
          right: 'high',
        },
      ],
    },
  },
  {
    type: 'switch_router',
    category: 'logic',
    label: 'Switch Router',
    shortDesc: 'Routes items across multiple branches based on expression match',
    accentColor: '#F59E0B',
    iconName: 'Split',
    hasInput: true,
    outputs: [
      { id: 'case_0', label: 'Case 0' },
      { id: 'case_1', label: 'Case 1' },
      { id: 'default', label: 'Default' },
    ],
    defaultConfig: {
      valueExpression: '{{ $json.planInterest }}',
      cases: [
        { handle: 'case_0', match: 'enterprise', label: 'Enterprise' },
        { handle: 'case_1', match: 'pro', label: 'Pro' },
      ],
    },
  },
  {
    type: 'filter_items',
    category: 'logic',
    label: 'Filter',
    shortDesc: 'Retains only items matching the filter predicate',
    accentColor: '#F59E0B',
    iconName: 'Filter',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      field: '{{ $json.email }}',
      operator: 'contains',
      value: '@',
    },
  },
  {
    type: 'set_fields',
    category: 'logic',
    label: 'Set / Edit Fields',
    shortDesc: 'Create, overwrite, or map fields using dynamic expressions',
    accentColor: '#F59E0B',
    iconName: 'SlidersHorizontal',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      keepOnlySet: false,
      fields: [
        { key: 'normalizedEmail', value: '{{ ($json.email || "").toLowerCase() }}' },
        { key: 'processedAt', value: '{{ $now }}' },
      ],
    },
  },
  {
    type: 'merge_data',
    category: 'logic',
    label: 'Merge',
    shortDesc: 'Append streams or combine items by a shared join key',
    accentColor: '#F59E0B',
    iconName: 'GitMerge',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      mode: 'append',
      joinKey: 'id',
    },
  },
  {
    type: 'split_out',
    category: 'logic',
    label: 'Split Out',
    shortDesc: 'Expands an array field into individual execution items',
    accentColor: '#F59E0B',
    iconName: 'ListTree',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      fieldToSplit: 'items',
    },
  },
  {
    type: 'aggregate_items',
    category: 'logic',
    label: 'Aggregate',
    shortDesc: 'Collapses multiple items into a single grouped JSON array',
    accentColor: '#F59E0B',
    iconName: 'Layers',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      destinationField: 'aggregated',
    },
  },
  {
    type: 'loop_over_items',
    category: 'logic',
    label: 'Loop Over Items',
    shortDesc: 'Batch iterator processing items in deterministic chunks',
    accentColor: '#F59E0B',
    iconName: 'Repeat',
    hasInput: true,
    outputs: [
      { id: 'loop', label: 'Batch' },
      { id: 'done', label: 'Done' },
    ],
    defaultConfig: {
      batchSize: 5,
    },
  },
  {
    type: 'wait_delay',
    category: 'logic',
    label: 'Wait / Delay',
    shortDesc: 'Pauses pipeline execution for a configured duration',
    accentColor: '#F59E0B',
    iconName: 'Timer',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      delayMs: 500,
    },
  },
  {
    type: 'code_js',
    category: 'logic',
    label: 'Code (JavaScript)',
    shortDesc: 'Sandboxed JS transform over items[] with full JSON output',
    accentColor: '#F59E0B',
    iconName: 'Code2',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      code: `// Transform incoming items inside a sandboxed VM\nreturn items.map((item, idx) => ({\n  json: {\n    ...item.json,\n    index: idx,\n    enrichedBy: 'kshri-flow-js',\n    timestamp: new Date().toISOString(),\n  },\n  pairedItem: { item: idx, input: 0 },\n}));`,
    },
  },

  // ACTIONS & INTEGRATIONS
  {
    type: 'http_request',
    category: 'action',
    label: 'HTTP Request',
    shortDesc: 'REST/GraphQL client with Vault auth, pagination & 429/5xx retry',
    accentColor: '#3B82F6',
    iconName: 'Globe',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      method: 'GET',
      url: 'https://api.github.com/repos/modelcontextprotocol/specification',
      headersJson: '{\n  "Accept": "application/json"\n}',
      queryParamsJson: '{}',
      bodyType: 'json',
      bodyJson: '{}',
      timeoutMs: 15000,
    },
  },
  {
    type: 'gmail_action',
    category: 'action',
    label: 'Gmail',
    shortDesc: 'Send HTML/Text emails, reply to threads, or fetch messages via OAuth2 or App Password',
    accentColor: '#3B82F6',
    iconName: 'Mail',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      operation: 'send',
      query: 'is:unread',
      maxResults: 5,
      to: '{{ $json["Email Address"] || $json.email }}',
      cc: '',
      bcc: '',
      subject: 'Confirmation from Kshri Flow',
      bodyType: 'html',
      body: '<p>Hi {{ $json["Full Name"] || "there" }},</p><p>Thanks for submitting the form! We have received your details and logged your registration.</p><p>Best,<br/>Kshri Flow Team</p>',
      threadId: '',
      inReplyTo: '',
    },
  },
  {
    type: 'google_sheets_action',
    category: 'action',
    label: 'Google Sheets',
    shortDesc: 'Append rows or read ranges using official Google Sheets v4 API',
    accentColor: '#3B82F6',
    iconName: 'Table2',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      operation: 'append',
      spreadsheetId: '',
      range: 'A1',
      valuesJson: '[["{{ $json[\"Full Name\"] || $json.name }}", "{{ $json[\"Email Address\"] || $json.email }}", "{{ $json.Company || $json.company }}", "{{ $now }}"]]',
    },
  },
  {
    type: 'google_drive_action',
    category: 'action',
    label: 'Google Drive',
    shortDesc: 'List, search, or create files in Google Drive',
    accentColor: '#3B82F6',
    iconName: 'HardDrive',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      operation: 'list',
      query: 'trashed = false',
      pageSize: 10,
      fileName: 'kshri-flow-report.txt',
      fileContent: '{{ JSON.stringify($json, null, 2) }}',
    },
  },
  {
    type: 'google_calendar_action',
    category: 'action',
    label: 'Google Calendar',
    shortDesc: 'List upcoming events or create calendar meetings',
    accentColor: '#3B82F6',
    iconName: 'Calendar',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      operation: 'list',
      calendarId: 'primary',
      maxResults: 10,
      summary: 'Follow-up: {{ $json.company || $json.Company }}',
      description: 'Scheduled via Kshri Flow workflow.',
      startIso: '{{ $now }}',
      durationMinutes: 30,
    },
  },
  {
    type: 'slack_discord_telegram',
    category: 'action',
    label: 'Slack / Discord / Telegram',
    shortDesc: 'Dispatch rich webhook alerts to Slack, Discord, or Telegram',
    accentColor: '#3B82F6',
    iconName: 'Send',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      provider: 'slack',
      webhookUrl: '',
      telegramChatId: '',
      message: 'Kshri Flow Alert: {{ $json.summary || $json.company || "Workflow completed" }}',
    },
  },
  {
    type: 'smtp_email',
    category: 'action',
    label: 'SMTP Email',
    shortDesc: 'Send transactional email via encrypted SMTP Vault credentials',
    accentColor: '#3B82F6',
    iconName: 'MailCheck',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      from: 'automations@kshriflow.dev',
      to: '{{ $json.email }}',
      subject: 'Workflow Notification',
      text: '{{ $json.message || "Automated message from Kshri Flow" }}',
    },
  },
  {
    type: 'database_query',
    category: 'action',
    label: 'Database Query',
    shortDesc: 'Execute REST/Supabase or pluggable SQL/NoSQL queries',
    accentColor: '#3B82F6',
    iconName: 'Database',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    supportsCredentials: true,
    defaultConfig: {
      driver: 'supabase_rest',
      endpointUrl: '',
      table: 'leads',
      operation: 'select',
      filterQuery: 'select=*&limit=10',
      payloadJson: '{}',
    },
  },

  // AI & AGENTIC NODES
  {
    type: 'ai_agent',
    category: 'ai',
    label: 'AI Agent',
    shortDesc: 'Gemini agent with Memory, JSON Schema & MCP Tool-Calling loop',
    accentColor: '#7C3AED',
    iconName: 'Bot',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    subInputs: [
      { id: 'tool', label: 'MCP Tool' },
      { id: 'memory', label: 'Memory' },
    ],
    defaultConfig: {
      model: 'gemini-4-hydrogen',
      systemPrompt:
        'You are an autonomous enterprise automation agent inside Kshri Flow. Use attached MCP tools whenever factual or external data is needed, then produce a crisp, structured result.',
      userPrompt: '{{ $json.message || $json.query || JSON.stringify($json) }}',
      enforceJsonSchema: false,
      responseSchemaJson: JSON.stringify(
        {
          type: 'OBJECT',
          properties: {
            priority: { type: 'STRING', description: 'low, medium, or high' },
            summary: { type: 'STRING', description: 'Concise action summary' },
            recommendedAction: { type: 'STRING', description: 'Next workflow action' },
            confidence: { type: 'NUMBER', description: 'Score from 0 to 1' },
          },
          required: ['priority', 'summary', 'recommendedAction'],
        },
        null,
        2
      ),
      memorySessionId: 'default-session',
      memoryWindow: 8,
      maxToolIterations: 5,
    },
  },
  {
    type: 'llm_chain',
    category: 'ai',
    label: 'LLM Chain / Classifier',
    shortDesc: 'Gemini text generation, classification, or structured summarization',
    accentColor: '#7C3AED',
    iconName: 'Sparkles',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      model: 'gemini-4-hydrogen',
      taskMode: 'classify',
      categories: 'sales, support, billing, technical, urgent',
      prompt: 'Analyze the following payload and produce a concise assessment:\n{{ JSON.stringify($json) }}',
    },
  },
  {
    type: 'vector_store_rag',
    category: 'ai',
    label: 'Vector Store RAG',
    shortDesc: 'Chunk, embed (gemini-embedding-2), and semantically query docs',
    accentColor: '#7C3AED',
    iconName: 'Boxes',
    hasInput: true,
    outputs: [{ id: 'main', label: 'Out' }],
    defaultConfig: {
      operation: 'query',
      backend: 'in_memory',
      namespace: 'knowledge-base',
      textExpression: '{{ $json.message || $json.query || $json.content || "" }}',
      chunkSize: 500,
      topK: 3,
      seedDocument:
        'Kshri Flow Enterprise SLA guarantees 99.95% uptime, AES-256-GCM encrypted credentials, and native Streamable HTTP MCP orchestration.',
    },
  },

  // MCP CLIENT SUB-NODE
  {
    type: 'mcp_client_tool',
    category: 'mcp',
    label: 'MCP Client Tool',
    shortDesc: 'Connects to external MCP servers & exposes tools to AI Agent',
    accentColor: '#10B981',
    iconName: 'Plug',
    hasInput: false,
    outputs: [{ id: 'tool', label: 'To Agent' }],
    isSubNode: true,
    supportsCredentials: true,
    defaultConfig: {
      serverUrl: '/api/mcp/demo-tools',
      transport: 'streamable_http',
      authHeaderName: 'Authorization',
      selectedTools: [],
      discoveredTools: [],
    },
  },

  // ANNOTATION
  {
    type: 'sticky_note',
    category: 'annotation',
    label: 'Sticky Note',
    shortDesc: 'Canvas architectural annotation note',
    accentColor: '#94A3B8',
    iconName: 'StickyNote',
    hasInput: false,
    outputs: [],
    defaultConfig: {
      title: 'Pipeline Architecture Note',
      content: 'Document trigger contracts, MCP tool bindings, or retry policies directly on the canvas.',
      width: 260,
      height: 120,
    },
  },
];

export function getNodeCatalogEntry(type: WorkflowNodeType): NodeCatalogEntry {
  return NODE_CATALOG.find((n) => n.type === type) || NODE_CATALOG[0];
}
