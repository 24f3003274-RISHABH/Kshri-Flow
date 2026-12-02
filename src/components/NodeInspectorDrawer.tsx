import { useEffect, useMemo, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CredentialRecord,
  ExecutionItem,
  McpToolInfo,
  NodeExecutionLog,
  WorkflowGraph,
  WorkflowNode,
} from '../shared/types';
import { CATEGORY_META, getNodeCatalogEntry } from '../shared/nodeCatalog';
import { NodeIcon } from './NodeIcon';

interface NodeInspectorDrawerProps {
  workflow: WorkflowGraph;
  node: WorkflowNode;
  credentials: CredentialRecord[];
  upstreamItems: ExecutionItem[];
  latestLog?: NodeExecutionLog;
  ownerId: string;
  hasWorkspaceToken: boolean;
  onUpdateNode: (updated: WorkflowNode) => void;
  onTestStep: (node: WorkflowNode, inputItems: ExecutionItem[]) => Promise<void>;
  isTestingStep: boolean;
  onClose: () => void;
  onOpenVault: () => void;
  onOpenAuth: () => void;
  onStartWebhookListen: (hookPath: string) => Promise<void>;
  isListeningWebhook: boolean;
}

function extractFlatPaths(obj: Record<string, unknown>, prefix = '$json'): Array<{ path: string; preview: string }> {
  const results: Array<{ path: string; preview: string }> = [];
  const walk = (curr: unknown, path: string, depth: number) => {
    if (depth > 3 || results.length >= 24) return;
    if (curr && typeof curr === 'object' && !Array.isArray(curr)) {
      for (const [k, v] of Object.entries(curr as Record<string, unknown>)) {
        const nextPath = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? `${path}.${k}` : `${path}["${k}"]`;
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
          walk(v, nextPath, depth + 1);
        } else {
          const str = typeof v === 'string' ? v : JSON.stringify(v);
          results.push({ path: nextPath, preview: (str || '').slice(0, 36) });
        }
      }
    }
  };
  walk(obj, prefix, 0);
  return results;
}

export function NodeInspectorDrawer({
  workflow,
  node,
  credentials,
  upstreamItems,
  latestLog,
  ownerId,
  hasWorkspaceToken,
  onUpdateNode,
  onTestStep,
  isTestingStep,
  onClose,
  onOpenVault,
  onOpenAuth,
  onStartWebhookListen,
  isListeningWebhook,
}: NodeInspectorDrawerProps) {
  const [expanded, setExpanded] = useState(true);
  const [copiedExpr, setCopiedExpr] = useState<string | null>(null);
  const [discoveringMcp, setDiscoveringMcp] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [sendingTestHook, setSendingTestHook] = useState(false);

  const catalog = getNodeCatalogEntry(node.type);
  const catMeta = CATEGORY_META[node.category];
  const cfg = node.config || {};

  useEffect(() => {
    setMcpError(null);
  }, [node.id]);

  const setConfigField = (key: string, value: unknown) => {
    onUpdateNode({
      ...node,
      config: { ...cfg, [key]: value },
    });
  };

  const flatPaths = useMemo(() => {
    const first = upstreamItems[0]?.json;
    if (!first || Object.keys(first).length === 0) return [];
    return extractFlatPaths(first);
  }, [upstreamItems]);

  const copyExpression = (expr: string) => {
    const wrapped = `{{ ${expr} }}`;
    navigator.clipboard?.writeText(wrapped).catch(() => {});
    setCopiedExpr(expr);
    setTimeout(() => setCopiedExpr(null), 1400);
  };

  const handleDiscoverMcpTools = async () => {
    const serverUrl = String(cfg.serverUrl || '').trim();
    if (!serverUrl) {
      setMcpError('Enter an MCP Server URL first.');
      return;
    }
    setDiscoveringMcp(true);
    setMcpError(null);
    try {
      const res = await fetch('/api/mcp/client/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverUrl,
          transport: cfg.transport || 'streamable_http',
          credentialId: node.credentialId,
          ownerId,
          authHeaderName: cfg.authHeaderName || 'Authorization',
        }),
      });
      const data = (await res.json()) as { tools?: McpToolInfo[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Discovery failed');
      setConfigField('discoveredTools', data.tools || []);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscoveringMcp(false);
    }
  };

  const webhookFullUrl = `${window.location.origin}/api/webhooks/${workflow.id}/${String(cfg.path || 'incoming-hook').replace(/^\/+/, '')}`;
  const mcpServerFullUrl = `${window.location.origin}/api/mcp/server/${String(cfg.serverId || `mcp_${workflow.id}`)}`;

  const handleFireTestWebhook = async () => {
    setSendingTestHook(true);
    try {
      await fetch(webhookFullUrl, {
        method: String(cfg.httpMethod || 'POST') === 'GET' ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body:
          String(cfg.httpMethod || 'POST') === 'GET'
            ? undefined
            : JSON.stringify({
                email: 'ops@hyperion-labs.io',
                company: 'Hyperion Labs',
                priority: 'high',
                source: 'cipher-flow-webhook-test',
              }),
      });
    } finally {
      setSendingTestHook(false);
    }
  };

  const attachedMcpTools = useMemo(() => {
    if (node.type !== 'ai_agent') return [];
    const edges = workflow.edges.filter((e) => e.target === node.id && (e.targetHandle === 'tool' || e.sourceHandle === 'tool'));
    return edges
      .map((e) => workflow.nodes.find((n) => n.id === e.source && n.type === 'mcp_client_tool'))
      .filter((n): n is WorkflowNode => Boolean(n));
  }, [workflow.edges, workflow.nodes, node.id, node.type]);

  const isWorkspaceNode =
    node.type === 'gmail_action' ||
    node.type === 'google_sheets_action' ||
    node.type === 'google_drive_action' ||
    node.type === 'google_calendar_action';

  return (
    <div
      className={`fixed inset-y-14 right-0 z-30 bg-[#101521] border-l border-[#232D42] shadow-2xl flex flex-col transition-all duration-150 ${
        expanded ? 'w-[min(92vw,1160px)]' : 'w-[500px]'
      }`}
    >
      {/* Inspector Top Header */}
      <div className="h-12 px-4 border-b border-[#1E2738] flex items-center justify-between gap-3 shrink-0 bg-[#131926]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-7 h-7 rounded bg-[#0B0F17] border border-[#232D42] flex items-center justify-center shrink-0"
            style={{ color: catalog.accentColor }}
          >
            <NodeIcon name={catalog.iconName} className="w-3.5 h-3.5" />
          </div>
          <input
            value={node.label}
            onChange={(e) => onUpdateNode({ ...node, label: e.target.value })}
            className="bg-transparent text-sm font-semibold text-[#E6EDF7] focus:outline-none focus:border-b focus:border-[#00E5FF] min-w-0 w-56 truncate"
          />
          <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">
            {catMeta.label} · {node.type}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => onTestStep(node, upstreamItems.length > 0 ? upstreamItems : [{ json: {} }])}
            disabled={isTestingStep}
            className="h-8 px-3.5 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#0B0F17] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            {isTestingStep ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>Test Step</span>
          </button>

          <button
            onClick={() => setExpanded((e) => !e)}
            className="h-8 w-8 rounded-md bg-[#0B0F17] border border-[#232D42] hover:border-[#3A4D73] text-slate-400 hover:text-white flex items-center justify-center transition-colors"
            title={expanded ? 'Compact inspector' : 'Expand 3-column n8n view'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            onClick={onClose}
            className="h-8 w-8 rounded-md bg-[#0B0F17] border border-[#232D42] hover:border-red-500/50 text-slate-400 hover:text-red-300 flex items-center justify-center transition-colors"
            title="Close inspector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 3-Column n8n-Style Body */}
      <div className={`flex-1 min-h-0 grid ${expanded ? 'grid-cols-[280px_1fr_320px]' : 'grid-cols-1'}`}>
        {/* COLUMN 1: INPUT JSON & EXPRESSION MAPPER */}
        {expanded && (
          <div className="border-r border-[#1E2738] flex flex-col min-h-0 bg-[#0D121D]">
            <div className="px-3.5 py-2.5 border-b border-[#1E2738] flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">Input Data</span>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {upstreamItems.length} {upstreamItems.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {flatPaths.length > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                    Click to copy expression
                  </div>
                  <div className="space-y-1">
                    {flatPaths.map((fp) => (
                      <button
                        key={fp.path}
                        onClick={() => copyExpression(fp.path)}
                        className="w-full text-left px-2 py-1.5 rounded bg-[#131926] hover:bg-[#1A2336] border border-[#1E2738] flex items-center justify-between gap-2 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono text-[#00E5FF] truncate">{fp.path}</div>
                          <div className="text-[10px] font-mono text-slate-500 truncate">{fp.preview}</div>
                        </div>
                        {copiedExpr === fp.path ? (
                          <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-500 shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="text-[11px] font-medium text-slate-400 mb-1.5">Raw Input JSON</div>
                <pre className="text-[11px] font-mono bg-[#0B0F17] border border-[#1E2738] rounded-md p-2.5 text-slate-300 overflow-x-auto whitespace-pre-wrap break-words leading-relaxed">
                  {upstreamItems.length > 0
                    ? JSON.stringify(upstreamItems.map((i) => i.json), null, 2)
                    : 'No upstream items yet.\nRun the workflow or trigger node to inspect live payloads.'}
                </pre>
              </div>
            </div>
          </div>
        )}

        {/* COLUMN 2: NODE CONFIGURATION & EXPRESSION EDITOR */}
        <div className="flex flex-col min-h-0 overflow-y-auto p-4 space-y-4 bg-[#101521]">
          {/* Google Workspace OAuth Notice */}
          {isWorkspaceNode && (
            <div className="p-3 rounded-lg bg-[#131926] border border-[#232D42] flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-[#E6EDF7]">
                  {hasWorkspaceToken ? 'Google Workspace Connected' : 'Google Workspace Sign-In Required'}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {hasWorkspaceToken
                    ? 'Active OAuth session ready for Gmail, Sheets, Drive, and Calendar.'
                    : 'Sign in with Google to authorize live Workspace actions.'}
                </div>
              </div>
              {!hasWorkspaceToken && (
                <button
                  onClick={onOpenAuth}
                  className="px-3 py-1.5 rounded-md bg-[#00E5FF] text-[#0B0F17] text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Connect Google
                </button>
              )}
            </div>
          )}

          {/* Credential Vault Selector (for supported nodes) */}
          {catalog.supportsCredentials && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">Credential Vault Secret</label>
                <button
                  onClick={onOpenVault}
                  className="text-[11px] text-[#00E5FF] hover:underline"
                >
                  Manage Vault
                </button>
              </div>
              <select
                value={node.credentialId || ''}
                onChange={(e) => onUpdateNode({ ...node, credentialId: e.target.value || undefined })}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
              >
                <option value="">None (No authentication)</option>
                {credentials.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.type} · {c.keyHint})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* NODE-SPECIFIC CONFIGURATION FORMS */}
          {node.type === 'manual_trigger' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">Test Injection Payload (JSON)</label>
              <div className="border border-[#232D42] rounded-md overflow-hidden">
                <CodeMirror
                  value={String(cfg.payloadJson || '{}')}
                  height="220px"
                  theme={oneDark}
                  extensions={[json()]}
                  onChange={(val) => setConfigField('payloadJson', val)}
                />
              </div>
            </div>
          )}

          {node.type === 'webhook_trigger' && (
            <div className="space-y-3.5">
              <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#232D42] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Live Webhook Endpoint</span>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(webhookFullUrl).catch(() => {});
                      setCopiedWebhook(true);
                      setTimeout(() => setCopiedWebhook(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-[#00E5FF] hover:underline"
                  >
                    {copiedWebhook ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedWebhook ? 'Copied' : 'Copy URL'}</span>
                  </button>
                </div>
                <div className="text-[11px] font-mono text-slate-200 break-all">{webhookFullUrl}</div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={() => onStartWebhookListen(String(cfg.path || 'incoming-hook'))}
                    className={`px-3 py-1.5 rounded text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
                      isListeningWebhook
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-[#131926] border-[#232D42] text-slate-200 hover:border-[#00E5FF]'
                    }`}
                  >
                    <Radio className={`w-3.5 h-3.5 ${isListeningWebhook ? 'animate-pulse' : ''}`} />
                    <span>{isListeningWebhook ? 'Listening for Event...' : 'Listen for Test Event'}</span>
                  </button>
                  <button
                    onClick={handleFireTestWebhook}
                    disabled={sendingTestHook}
                    className="px-3 py-1.5 rounded bg-[#131926] border border-[#232D42] hover:border-[#00E5FF] text-xs font-medium text-slate-200"
                  >
                    {sendingTestHook ? 'Sending...' : 'Send Sample POST'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">HTTP Method</label>
                  <select
                    value={String(cfg.httpMethod || 'POST')}
                    onChange={(e) => setConfigField('httpMethod', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                    <option value="PUT">PUT</option>
                    <option value="ALL">ALL</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Path Slug</label>
                  <input
                    value={String(cfg.path || 'incoming-hook')}
                    onChange={(e) => setConfigField('path', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-md bg-[#131926] border border-[#1E2738]">
                <div>
                  <div className="text-xs font-medium text-slate-200">HMAC SHA-256 Verification</div>
                  <div className="text-[11px] text-slate-400">Verify request signature using attached Vault secret</div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(cfg.requireHmac)}
                  onChange={(e) => setConfigField('requireHmac', e.target.checked)}
                  className="accent-[#00E5FF] w-4 h-4"
                />
              </div>

              {Boolean(cfg.requireHmac) && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Signature Header Name</label>
                  <input
                    value={String(cfg.hmacHeader || 'x-cipher-signature')}
                    onChange={(e) => setConfigField('hmacHeader', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              )}
            </div>
          )}

          {node.type === 'schedule_trigger' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Quick Interval</label>
                  <select
                    value={String(cfg.cronExpression || '*/15 * * * *')}
                    onChange={(e) => setConfigField('cronExpression', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  >
                    <option value="* * * * *">Every 1 minute (* * * * *)</option>
                    <option value="*/5 * * * *">Every 5 minutes (*/5 * * * *)</option>
                    <option value="*/15 * * * *">Every 15 minutes (*/15 * * * *)</option>
                    <option value="0 * * * *">Every hour (0 * * * *)</option>
                    <option value="0 9 * * *">Daily at 09:00 (0 9 * * *)</option>
                    <option value="0 9 * * 1-5">Weekdays at 09:00 (0 9 * * 1-5)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Timezone</label>
                  <input
                    value={String(cfg.timezone || 'UTC')}
                    onChange={(e) => setConfigField('timezone', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Cron Expression (5-field node-cron)</label>
                <input
                  value={String(cfg.cronExpression || '*/15 * * * *')}
                  onChange={(e) => setConfigField('cronExpression', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                />
                <p className="text-[11px] text-slate-400">
                  Toggle the workflow Active in the top bar to arm this server-side cron job.
                </p>
              </div>
            </div>
          )}

          {node.type === 'chat_trigger' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Welcome Prompt</label>
                <input
                  value={String(cfg.welcomeMessage || '')}
                  onChange={(e) => setConfigField('welcomeMessage', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Session Memory Window</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={Number(cfg.sessionWindow || 10)}
                  onChange={(e) => setConfigField('sessionWindow', Number(e.target.value))}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
            </div>
          )}

          {node.type === 'mcp_server_trigger' && (
            <div className="space-y-3">
              <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#10B981]/30 space-y-1.5">
                <div className="text-[11px] font-medium text-emerald-400">Streamable HTTP MCP Endpoint</div>
                <div className="text-[11px] font-mono text-slate-200 break-all">{mcpServerFullUrl}</div>
                <div className="text-[11px] text-slate-400">
                  Open MCP Hub in the top bar to view Bearer API Key and Claude Desktop / Cursor config.
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Server ID</label>
                  <input
                    value={String(cfg.serverId || '')}
                    onChange={(e) => setConfigField('serverId', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Exposed MCP Tool Name</label>
                  <input
                    value={String(cfg.toolName || '')}
                    onChange={(e) => setConfigField('toolName', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#10B981]"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Tool Description (read by external LLMs)</label>
                <textarea
                  rows={2}
                  value={String(cfg.toolDescription || '')}
                  onChange={(e) => setConfigField('toolDescription', e.target.value)}
                  className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">MCP Tool Input JSON Schema</label>
                <div className="border border-[#232D42] rounded-md overflow-hidden">
                  <CodeMirror
                    value={String(cfg.inputSchemaJson || '{}')}
                    height="170px"
                    theme={oneDark}
                    extensions={[json()]}
                    onChange={(val) => setConfigField('inputSchemaJson', val)}
                  />
                </div>
              </div>
            </div>
          )}

          {node.type === 'if_condition' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">Combinator</label>
                <select
                  value={String(cfg.combinator || 'AND')}
                  onChange={(e) => setConfigField('combinator', e.target.value)}
                  className="h-8 px-2.5 rounded bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="AND">Match ALL (AND)</option>
                  <option value="OR">Match ANY (OR)</option>
                </select>
              </div>
              {((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || []).map((cond, idx) => (
                <div key={idx} className="p-2.5 rounded-md bg-[#131926] border border-[#232D42] space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      value={cond.left}
                      onChange={(e) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, left: e.target.value };
                        setConfigField('conditions', next);
                      }}
                      placeholder="{{ $json.field }}"
                      className="h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                    />
                    <select
                      value={cond.operator}
                      onChange={(e) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, operator: e.target.value };
                        setConfigField('conditions', next);
                      }}
                      className="h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                    >
                      <option value="equals">Equals</option>
                      <option value="not_equals">Not Equals</option>
                      <option value="contains">Contains</option>
                      <option value="greater_than">Greater Than</option>
                      <option value="less_than">Less Than</option>
                      <option value="is_not_empty">Is Not Empty</option>
                      <option value="is_empty">Is Empty</option>
                    </select>
                    <input
                      value={cond.right}
                      onChange={(e) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, right: e.target.value };
                        setConfigField('conditions', next);
                      }}
                      placeholder="Expected value"
                      className="h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                    />
                  </div>
                </div>
              ))}
              <button
                onClick={() => {
                  const prev = (cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [];
                  setConfigField('conditions', [...prev, { left: '{{ $json.status }}', operator: 'equals', right: 'ok' }]);
                }}
                className="inline-flex items-center gap-1 text-xs text-[#00E5FF] hover:underline"
              >
                <Plus className="w-3.5 h-3.5" /> Add Condition
              </button>
            </div>
          )}

          {node.type === 'switch_router' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Value Expression</label>
                <input
                  value={String(cfg.valueExpression || '')}
                  onChange={(e) => setConfigField('valueExpression', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                />
              </div>
              {((cfg.cases as Array<{ handle: string; match: string; label: string }>) || []).map((c, idx) => (
                <div key={c.handle} className="grid grid-cols-2 gap-2">
                  <input
                    value={c.handle}
                    readOnly
                    className="h-8 px-2 rounded bg-[#0E131E] border border-[#1E2738] text-xs font-mono text-slate-400"
                  />
                  <input
                    value={c.match}
                    onChange={(e) => {
                      const next = [...((cfg.cases as Array<{ handle: string; match: string; label: string }>) || [])];
                      next[idx] = { ...c, match: e.target.value };
                      setConfigField('cases', next);
                    }}
                    placeholder="Match string"
                    className="h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              ))}
            </div>
          )}

          {node.type === 'filter_items' && (
            <div className="grid grid-cols-3 gap-2">
              <input
                value={String(cfg.field || '')}
                onChange={(e) => setConfigField('field', e.target.value)}
                placeholder="{{ $json.email }}"
                className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
              />
              <select
                value={String(cfg.operator || 'contains')}
                onChange={(e) => setConfigField('operator', e.target.value)}
                className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              >
                <option value="contains">Contains</option>
                <option value="equals">Equals</option>
                <option value="not_equals">Not Equals</option>
                <option value="greater_than">Greater Than</option>
                <option value="is_not_empty">Is Not Empty</option>
              </select>
              <input
                value={String(cfg.value || '')}
                onChange={(e) => setConfigField('value', e.target.value)}
                placeholder="Match value"
                className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'set_fields' && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.keepOnlySet)}
                  onChange={(e) => setConfigField('keepOnlySet', e.target.checked)}
                  className="accent-[#00E5FF]"
                />
                <span>Keep only explicitly set fields</span>
              </label>
              {((cfg.fields as Array<{ key: string; value: string }>) || []).map((f, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    value={f.key}
                    onChange={(e) => {
                      const next = [...((cfg.fields as Array<{ key: string; value: string }>) || [])];
                      next[idx] = { ...f, key: e.target.value };
                      setConfigField('fields', next);
                    }}
                    placeholder="fieldName"
                    className="w-1/3 h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                  <input
                    value={f.value}
                    onChange={(e) => {
                      const next = [...((cfg.fields as Array<{ key: string; value: string }>) || [])];
                      next[idx] = { ...f, value: e.target.value };
                      setConfigField('fields', next);
                    }}
                    placeholder="{{ $json.value }}"
                    className="flex-1 h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                  />
                  <button
                    onClick={() => {
                      const next = ((cfg.fields as Array<{ key: string; value: string }>) || []).filter((_, i) => i !== idx);
                      setConfigField('fields', next);
                    }}
                    className="p-1 text-slate-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <button
                onClick={() => {
                  const prev = (cfg.fields as Array<{ key: string; value: string }>) || [];
                  setConfigField('fields', [...prev, { key: 'newField', value: '{{ $now }}' }]);
                }}
                className="inline-flex items-center gap-1 text-xs text-[#00E5FF] hover:underline"
              >
                <Plus className="w-3.5 h-3.5" /> Add Field Mapping
              </button>
            </div>
          )}

          {node.type === 'merge_data' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Merge Mode</label>
                <select
                  value={String(cfg.mode || 'append')}
                  onChange={(e) => setConfigField('mode', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="append">Append Streams</option>
                  <option value="combine_by_key">Combine by Key</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Join Key</label>
                <input
                  value={String(cfg.joinKey || 'id')}
                  onChange={(e) => setConfigField('joinKey', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
            </div>
          )}

          {node.type === 'split_out' && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-300">Array Field to Split Out</label>
              <input
                value={String(cfg.fieldToSplit || 'items')}
                onChange={(e) => setConfigField('fieldToSplit', e.target.value)}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'aggregate_items' && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-300">Destination Array Field</label>
              <input
                value={String(cfg.destinationField || 'aggregated')}
                onChange={(e) => setConfigField('destinationField', e.target.value)}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'loop_over_items' && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-300">Batch Size</label>
              <input
                type="number"
                min={1}
                max={100}
                value={Number(cfg.batchSize || 5)}
                onChange={(e) => setConfigField('batchSize', Number(e.target.value))}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'wait_delay' && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-300">Delay Duration (ms, max 15000)</label>
              <input
                type="number"
                min={0}
                max={15000}
                value={Number(cfg.delayMs || 500)}
                onChange={(e) => setConfigField('delayMs', Number(e.target.value))}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'code_js' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">Sandboxed JavaScript Transform</label>
                <span className="text-[11px] font-mono text-slate-500">items, $input, $node, $now</span>
              </div>
              <div className="border border-[#232D42] rounded-md overflow-hidden">
                <CodeMirror
                  value={String(cfg.code || 'return items;')}
                  height="240px"
                  theme={oneDark}
                  extensions={[javascript()]}
                  onChange={(val) => setConfigField('code', val)}
                />
              </div>
            </div>
          )}

          {node.type === 'http_request' && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <select
                  value={String(cfg.method || 'GET')}
                  onChange={(e) => setConfigField('method', e.target.value)}
                  className="w-28 h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
                <input
                  value={String(cfg.url || '')}
                  onChange={(e) => setConfigField('url', e.target.value)}
                  placeholder="https://api.example.com/v1/resource"
                  className="flex-1 h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Headers (JSON)</label>
                <div className="border border-[#232D42] rounded-md overflow-hidden">
                  <CodeMirror
                    value={String(cfg.headersJson || '{}')}
                    height="90px"
                    theme={oneDark}
                    extensions={[json()]}
                    onChange={(val) => setConfigField('headersJson', val)}
                  />
                </div>
              </div>
              {String(cfg.method || 'GET') !== 'GET' && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Request Body (JSON / Expressions)</label>
                  <div className="border border-[#232D42] rounded-md overflow-hidden">
                    <CodeMirror
                      value={String(cfg.bodyJson || '{}')}
                      height="120px"
                      theme={oneDark}
                      extensions={[json()]}
                      onChange={(val) => setConfigField('bodyJson', val)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {node.type === 'gmail_action' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Operation</label>
                <select
                  value={String(cfg.operation || 'search')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="search">Search Inbox Messages</option>
                  <option value="send">Send Email (Requires Confirmation)</option>
                </select>
              </div>
              {String(cfg.operation || 'search') === 'search' ? (
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={String(cfg.query || 'is:unread')}
                    onChange={(e) => setConfigField('query', e.target.value)}
                    placeholder="Gmail query (e.g. is:unread)"
                    className="col-span-2 h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                  <input
                    type="number"
                    value={Number(cfg.maxResults || 5)}
                    onChange={(e) => setConfigField('maxResults', Number(e.target.value))}
                    className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              ) : (
                <div className="space-y-2.5">
                  <input
                    value={String(cfg.to || '')}
                    onChange={(e) => setConfigField('to', e.target.value)}
                    placeholder="Recipient ({{ $json.email }})"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                  />
                  <input
                    value={String(cfg.subject || '')}
                    onChange={(e) => setConfigField('subject', e.target.value)}
                    placeholder="Subject"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  />
                  <textarea
                    rows={4}
                    value={String(cfg.body || '')}
                    onChange={(e) => setConfigField('body', e.target.value)}
                    placeholder="Email body text..."
                    className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  />
                </div>
              )}
            </div>
          )}

          {node.type === 'google_sheets_action' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Operation</label>
                <select
                  value={String(cfg.operation || 'read')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="read">Read Range</option>
                  <option value="append">Append Rows (Requires Confirmation)</option>
                </select>
              </div>
              <input
                value={String(cfg.spreadsheetId || '')}
                onChange={(e) => setConfigField('spreadsheetId', e.target.value)}
                placeholder="Spreadsheet ID (from docs.google.com/spreadsheets/d/<ID>)"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
              <input
                value={String(cfg.range || 'A1:F20')}
                onChange={(e) => setConfigField('range', e.target.value)}
                placeholder="Cell range (e.g. A1:F20)"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
              {String(cfg.operation) === 'append' && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Row Values 2D JSON Array</label>
                  <div className="border border-[#232D42] rounded-md overflow-hidden">
                    <CodeMirror
                      value={String(cfg.valuesJson || '[[]]')}
                      height="90px"
                      theme={oneDark}
                      extensions={[json()]}
                      onChange={(val) => setConfigField('valuesJson', val)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {node.type === 'google_drive_action' && (
            <div className="space-y-3">
              <select
                value={String(cfg.operation || 'list')}
                onChange={(e) => setConfigField('operation', e.target.value)}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              >
                <option value="list">List / Search Files</option>
                <option value="create">Create Text File (Requires Confirmation)</option>
              </select>
              {String(cfg.operation || 'list') === 'list' ? (
                <input
                  value={String(cfg.query || 'trashed = false')}
                  onChange={(e) => setConfigField('query', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              ) : (
                <div className="space-y-2">
                  <input
                    value={String(cfg.fileName || '')}
                    onChange={(e) => setConfigField('fileName', e.target.value)}
                    placeholder="File name"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                  <textarea
                    rows={4}
                    value={String(cfg.fileContent || '')}
                    onChange={(e) => setConfigField('fileContent', e.target.value)}
                    className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              )}
            </div>
          )}

          {node.type === 'google_calendar_action' && (
            <div className="space-y-3">
              <select
                value={String(cfg.operation || 'list')}
                onChange={(e) => setConfigField('operation', e.target.value)}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              >
                <option value="list">List Upcoming Events</option>
                <option value="create">Create Event (Requires Confirmation)</option>
              </select>
              {String(cfg.operation) === 'create' && (
                <div className="space-y-2">
                  <input
                    value={String(cfg.summary || '')}
                    onChange={(e) => setConfigField('summary', e.target.value)}
                    placeholder="Event title"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  />
                  <input
                    value={String(cfg.startIso || '{{ $now }}')}
                    onChange={(e) => setConfigField('startIso', e.target.value)}
                    placeholder="Start ISO timestamp"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                  />
                  <input
                    type="number"
                    value={Number(cfg.durationMinutes || 30)}
                    onChange={(e) => setConfigField('durationMinutes', Number(e.target.value))}
                    placeholder="Duration minutes"
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              )}
            </div>
          )}

          {node.type === 'slack_discord_telegram' && (
            <div className="space-y-3">
              <select
                value={String(cfg.provider || 'slack')}
                onChange={(e) => setConfigField('provider', e.target.value)}
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              >
                <option value="slack">Slack Incoming Webhook</option>
                <option value="discord">Discord Webhook</option>
                <option value="telegram">Telegram Bot API</option>
              </select>
              {String(cfg.provider) === 'telegram' ? (
                <input
                  value={String(cfg.telegramChatId || '')}
                  onChange={(e) => setConfigField('telegramChatId', e.target.value)}
                  placeholder="Telegram Chat ID"
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              ) : (
                <input
                  value={String(cfg.webhookUrl || '')}
                  onChange={(e) => setConfigField('webhookUrl', e.target.value)}
                  placeholder="Webhook URL (or select Credential Vault secret above)"
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              )}
              <textarea
                rows={3}
                value={String(cfg.message || '')}
                onChange={(e) => setConfigField('message', e.target.value)}
                className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
              />
            </div>
          )}

          {node.type === 'smtp_email' && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={String(cfg.host || '')}
                  onChange={(e) => setConfigField('host', e.target.value)}
                  placeholder="SMTP host"
                  className="col-span-2 h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
                <input
                  type="number"
                  value={Number(cfg.port || 587)}
                  onChange={(e) => setConfigField('port', Number(e.target.value))}
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
              <input
                value={String(cfg.to || '')}
                onChange={(e) => setConfigField('to', e.target.value)}
                placeholder="To email"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
              />
              <input
                value={String(cfg.subject || '')}
                onChange={(e) => setConfigField('subject', e.target.value)}
                placeholder="Subject"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              />
              <textarea
                rows={3}
                value={String(cfg.text || '')}
                onChange={(e) => setConfigField('text', e.target.value)}
                className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              />
            </div>
          )}

          {node.type === 'database_query' && (
            <div className="space-y-2.5">
              <input
                value={String(cfg.endpointUrl || '')}
                onChange={(e) => setConfigField('endpointUrl', e.target.value)}
                placeholder="https://your-project.supabase.co"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={String(cfg.table || '')}
                  onChange={(e) => setConfigField('table', e.target.value)}
                  placeholder="Table name"
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
                <select
                  value={String(cfg.operation || 'select')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="select">SELECT</option>
                  <option value="insert">INSERT</option>
                  <option value="update">UPDATE</option>
                  <option value="delete">DELETE</option>
                </select>
              </div>
              <input
                value={String(cfg.filterQuery || '')}
                onChange={(e) => setConfigField('filterQuery', e.target.value)}
                placeholder="PostgREST filter query (e.g. select=*&limit=10)"
                className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
              />
            </div>
          )}

          {node.type === 'ai_agent' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Gemini Model</label>
                  <select
                    value={String(cfg.model || 'gemini-4-hydrogen')}
                    onChange={(e) => setConfigField('model', e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  >
                    <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                    <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Memory Session ID / Window</label>
                  <div className="flex gap-1.5">
                    <input
                      value={String(cfg.memorySessionId || 'default-session')}
                      onChange={(e) => setConfigField('memorySessionId', e.target.value)}
                      className="flex-1 h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                    />
                    <input
                      type="number"
                      min={0}
                      max={30}
                      value={Number(cfg.memoryWindow ?? 8)}
                      onChange={(e) => setConfigField('memoryWindow', Number(e.target.value))}
                      className="w-16 h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                    />
                  </div>
                </div>
              </div>

              {/* Connected MCP Client Tool Sub-Nodes Summary */}
              <div className="p-2.5 rounded-md bg-[#131926] border border-[#1E2738]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300 inline-flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-emerald-400" />
                    Attached MCP Client Tools
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">{attachedMcpTools.length} linked</span>
                </div>
                {attachedMcpTools.length > 0 ? (
                  <div className="mt-1.5 space-y-1">
                    {attachedMcpTools.map((t) => (
                      <div key={t.id} className="text-[11px] font-mono text-emerald-300">
                        {t.label} · {String(t.config.serverUrl || '')}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Drag an MCP Client Tool node below this agent and connect its top port to this agent&apos;s bottom MCP Tool port.
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">System Prompt</label>
                <textarea
                  rows={3}
                  value={String(cfg.systemPrompt || '')}
                  onChange={(e) => setConfigField('systemPrompt', e.target.value)}
                  className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] leading-relaxed"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">User Prompt Expression</label>
                <textarea
                  rows={3}
                  value={String(cfg.userPrompt || '')}
                  onChange={(e) => setConfigField('userPrompt', e.target.value)}
                  className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF] leading-relaxed"
                />
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-md bg-[#131926] border border-[#1E2738]">
                <div>
                  <div className="text-xs font-medium text-slate-200">Enforce Structured JSON Schema</div>
                  <div className="text-[11px] text-slate-400">Guarantees deterministic JSON output via Gemini responseSchema</div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(cfg.enforceJsonSchema)}
                  onChange={(e) => setConfigField('enforceJsonSchema', e.target.checked)}
                  className="accent-[#7C3AED] w-4 h-4"
                />
              </div>

              {Boolean(cfg.enforceJsonSchema) && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Output JSON Schema</label>
                  <div className="border border-[#232D42] rounded-md overflow-hidden">
                    <CodeMirror
                      value={String(cfg.responseSchemaJson || '{}')}
                      height="150px"
                      theme={oneDark}
                      extensions={[json()]}
                      onChange={(val) => setConfigField('responseSchemaJson', val)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {node.type === 'llm_chain' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={String(cfg.taskMode || 'classify')}
                  onChange={(e) => setConfigField('taskMode', e.target.value)}
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="classify">Classifier (Structured JSON)</option>
                  <option value="summarize">Summarizer (Key Points)</option>
                  <option value="generate">Text Generation</option>
                </select>
                <select
                  value={String(cfg.model || 'gemini-4-hydrogen')}
                  onChange={(e) => setConfigField('model', e.target.value)}
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                >
                  <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                  <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
                </select>
              </div>
              {String(cfg.taskMode || 'classify') === 'classify' && (
                <input
                  value={String(cfg.categories || '')}
                  onChange={(e) => setConfigField('categories', e.target.value)}
                  placeholder="Comma-separated categories"
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
              )}
              <textarea
                rows={4}
                value={String(cfg.prompt || '')}
                onChange={(e) => setConfigField('prompt', e.target.value)}
                className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
              />
            </div>
          )}

          {node.type === 'vector_store_rag' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={String(cfg.operation || 'query')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="query">Semantic Query</option>
                  <option value="upsert">Chunk & Index</option>
                </select>
                <input
                  value={String(cfg.namespace || 'knowledge-base')}
                  onChange={(e) => setConfigField('namespace', e.target.value)}
                  placeholder="Namespace"
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={Number(cfg.topK || 3)}
                  onChange={(e) => setConfigField('topK', Number(e.target.value))}
                  placeholder="Top K"
                  className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Query / Document Expression</label>
                <input
                  value={String(cfg.textExpression || '')}
                  onChange={(e) => setConfigField('textExpression', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Seed Knowledge Document (auto-embedded with gemini-embedding-2)</label>
                <textarea
                  rows={4}
                  value={String(cfg.seedDocument || '')}
                  onChange={(e) => setConfigField('seedDocument', e.target.value)}
                  className="w-full p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
              </div>
            </div>
          )}

          {node.type === 'mcp_client_tool' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={String(cfg.serverUrl || '/api/mcp/demo-tools')}
                  onChange={(e) => setConfigField('serverUrl', e.target.value)}
                  placeholder="/api/mcp/demo-tools or https://..."
                  className="col-span-2 h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#10B981]"
                />
                <select
                  value={String(cfg.transport || 'streamable_http')}
                  onChange={(e) => setConfigField('transport', e.target.value)}
                  className="h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="streamable_http">Streamable HTTP</option>
                  <option value="sse">SSE Transport</option>
                </select>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">Discovered MCP Tools</span>
                <button
                  onClick={handleDiscoverMcpTools}
                  disabled={discoveringMcp}
                  className="h-8 px-3 rounded-md bg-[#10B981]/15 hover:bg-[#10B981]/25 border border-[#10B981]/40 text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${discoveringMcp ? 'animate-spin' : ''}`} />
                  <span>{discoveringMcp ? 'Discovering...' : 'Discover Tools'}</span>
                </button>
              </div>

              {mcpError && (
                <div className="p-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {mcpError}
                </div>
              )}

              <div className="space-y-2">
                {((cfg.discoveredTools as McpToolInfo[]) || []).map((t) => (
                  <div key={t.name} className="p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] space-y-1">
                    <div className="text-xs font-mono font-semibold text-emerald-300">{t.name}</div>
                    <div className="text-[11px] text-slate-400">{t.description}</div>
                    <pre className="text-[10px] font-mono text-slate-500 overflow-x-auto">
                      {JSON.stringify(t.inputSchema, null, 2)}
                    </pre>
                  </div>
                ))}
                {((cfg.discoveredTools as McpToolInfo[]) || []).length === 0 && (
                  <p className="text-xs text-slate-500">
                    Click &quot;Discover Tools&quot; to query the live MCP endpoint (`tools/list`). Use `/api/mcp/demo-tools` to test Cipher Flow&apos;s built-in MCP tool server immediately.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Reliability & Retry Policy Footer */}
          <div className="pt-3 border-t border-[#1E2738] space-y-2.5">
            <div className="text-xs font-semibold text-slate-300">Reliability & Retry Policy</div>
            <div className="grid grid-cols-3 gap-2.5 items-center">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Max Retries</label>
                <input
                  type="number"
                  min={0}
                  max={3}
                  value={node.retryPolicy?.maxRetries ?? 0}
                  onChange={(e) =>
                    onUpdateNode({
                      ...node,
                      retryPolicy: { ...node.retryPolicy, maxRetries: Number(e.target.value) },
                    })
                  }
                  className="w-full h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Backoff (ms)</label>
                <input
                  type="number"
                  min={100}
                  max={5000}
                  step={100}
                  value={node.retryPolicy?.backoffMs ?? 500}
                  onChange={(e) =>
                    onUpdateNode({
                      ...node,
                      retryPolicy: { ...node.retryPolicy, backoffMs: Number(e.target.value) },
                    })
                  }
                  className="w-full h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 pt-4">
                <input
                  type="checkbox"
                  checked={Boolean(node.continueOnFail)}
                  onChange={(e) => onUpdateNode({ ...node, continueOnFail: e.target.checked })}
                  className="accent-[#00E5FF]"
                />
                <span>Continue on Fail</span>
              </label>
            </div>
          </div>
        </div>

        {/* COLUMN 3: OUTPUT JSON & TOOL CALL TRACE */}
        {expanded && (
          <div className="border-l border-[#1E2738] flex flex-col min-h-0 bg-[#0D121D]">
            <div className="px-3.5 py-2.5 border-b border-[#1E2738] flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">Output Data</span>
              {latestLog && (
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  {latestLog.outputItems.length} {latestLog.outputItems.length === 1 ? 'item' : 'items'} · {latestLog.durationMs}ms
                </span>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {!latestLog ? (
                <div className="text-xs text-slate-500 leading-relaxed py-6 text-center">
                  Click <span className="text-slate-300 font-medium">Test Step</span> or execute the workflow to inspect output payloads.
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-xs">
                    {latestLog.status === 'success' ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-emerald-300 font-medium">Completed successfully</span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                        <span className="text-red-300 font-medium">Execution error</span>
                      </>
                    )}
                  </div>

                  {latestLog.error && (
                    <div className="p-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-xs font-mono text-red-300 whitespace-pre-wrap">
                      {latestLog.error}
                    </div>
                  )}

                  {latestLog.toolCalls && latestLog.toolCalls.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-emerald-400">
                        MCP Tool Invocations ({latestLog.toolCalls.length})
                      </div>
                      {latestLog.toolCalls.map((tc, i) => (
                        <div key={i} className="p-2 rounded bg-[#131926] border border-[#1E2738] text-[11px] font-mono space-y-1">
                          <div className="flex items-center justify-between text-emerald-300">
                            <span>{tc.toolName}</span>
                            <span className="text-slate-500">{tc.durationMs}ms</span>
                          </div>
                          <div className="text-slate-400 truncate">args: {JSON.stringify(tc.args)}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <pre className="text-[11px] font-mono bg-[#0B0F17] border border-[#1E2738] rounded-md p-2.5 text-slate-200 overflow-x-auto whitespace-pre-wrap break-words leading-relaxed">
                    {JSON.stringify(
                      latestLog.outputItems.map((i) => i.json),
                      null,
                      2
                    )}
                  </pre>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
