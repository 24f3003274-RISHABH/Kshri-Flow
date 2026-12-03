import { useEffect, useMemo, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  GripVertical,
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
  McpEndpointRecord,
  McpToolInfo,
  NodeExecutionLog,
  WorkflowGraph,
  WorkflowNode,
} from '../shared/types';
import { CATEGORY_META, getNodeCatalogEntry } from '../shared/nodeCatalog';
import { NodeIcon } from './NodeIcon';
import { EXPRESSION_DRAG_MIME, ExpressionField } from './ExpressionField';
import type { PreviewEvalContext } from '../lib/expressionPreview';
import { getWorkspaceAccessToken } from '../lib/firebase';
import { formatActionableNodeError } from '../lib/errorFormatter';

interface NodeInspectorDrawerProps {
  workflow: WorkflowGraph;
  node: WorkflowNode;
  credentials: CredentialRecord[];
  upstreamItems: ExecutionItem[];
  allNodeLogs: Record<string, NodeExecutionLog>;
  latestLog?: NodeExecutionLog;
  ownerId: string;
  hasWorkspaceToken: boolean;
  onUpdateNode: (updated: WorkflowNode) => void;
  onUpdateVariables?: (variables: Record<string, string>) => void;
  onTestStep: (node: WorkflowNode, inputItems: ExecutionItem[]) => Promise<void>;
  onInjectNodeLog?: (log: NodeExecutionLog) => void;
  isTestingStep: boolean;
  onClose: () => void;
  onOpenVault: () => void;
  onOpenAuth: () => void;
  onStartWebhookListen: (hookPath: string) => Promise<void>;
  isListeningWebhook: boolean;
  mcpEndpoints?: McpEndpointRecord[];
  generatedMcpKeys?: Record<string, string>;
  onRotateMcpKey?: (serverId: string) => Promise<string | null>;
  onOpenMcpHub?: () => void;
  onOpenBilling?: () => void;
}

function extractFlatPaths(obj: Record<string, unknown>, prefix = '$json', maxCount = 24): Array<{ path: string; preview: string }> {
  const results: Array<{ path: string; preview: string }> = [];
  const walk = (curr: unknown, path: string, depth: number) => {
    if (depth > 3 || results.length >= maxCount) return;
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

function formatPairedItemLabel(paired: ExecutionItem['pairedItem']): string | null {
  if (!paired) return null;
  if (Array.isArray(paired)) {
    return paired.map((p) => `#${p.item}`).join(', ');
  }
  return `#${paired.item}`;
}

export function NodeInspectorDrawer({
  workflow,
  node,
  credentials,
  upstreamItems,
  allNodeLogs,
  latestLog,
  ownerId,
  hasWorkspaceToken,
  onUpdateNode,
  onUpdateVariables,
  onTestStep,
  onInjectNodeLog,
  isTestingStep,
  onClose,
  onOpenVault,
  onOpenAuth,
  onStartWebhookListen,
  isListeningWebhook,
  mcpEndpoints = [],
  generatedMcpKeys = {},
  onRotateMcpKey,
  onOpenMcpHub,
  onOpenBilling,
}: NodeInspectorDrawerProps) {
  const [expanded, setExpanded] = useState(true);
  const [copiedExpr, setCopiedExpr] = useState<string | null>(null);
  const [discoveringMcp, setDiscoveringMcp] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedMcpConfig, setCopiedMcpConfig] = useState(false);
  const [rotatingMcpKey, setRotatingMcpKey] = useState(false);
  const [testingMcpTool, setTestingMcpTool] = useState<string | null>(null);
  const [mcpTestResult, setMcpTestResult] = useState<string | null>(null);
  const [sendingTestHook, setSendingTestHook] = useState(false);
  const [previewItemIdx, setPreviewItemIdx] = useState(0);
  const [ancestorsOpen, setAncestorsOpen] = useState(false);
  const [varsOpen, setVarsOpen] = useState(false);
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');

  // Google Forms Trigger state
  const [googleFormsList, setGoogleFormsList] = useState<Array<{ id: string; name: string; modifiedTime?: string }>>([]);
  const [loadingForms, setLoadingForms] = useState(false);
  const [fetchingFormTest, setFetchingFormTest] = useState(false);
  const [formsStatusMsg, setFormsStatusMsg] = useState<string | null>(null);
  const [formsError, setFormsError] = useState<string | null>(null);

  const catalog = getNodeCatalogEntry(node.type);
  const catMeta = CATEGORY_META[node.category];
  const cfg = node.config || {};

  useEffect(() => {
    setMcpError(null);
    setFormsError(null);
    setFormsStatusMsg(null);
    setPreviewItemIdx(0);
  }, [node.id]);

  const safeItemIdx = Math.max(0, Math.min(previewItemIdx, Math.max(0, upstreamItems.length - 1)));

  const previewCtx: PreviewEvalContext = useMemo(
    () => ({
      upstreamItems,
      allNodeLogs,
      workflow,
      currentNodeId: node.id,
      itemIndex: safeItemIdx,
    }),
    [upstreamItems, allNodeLogs, workflow, node.id, safeItemIdx]
  );

  const setConfigField = (key: string, value: unknown) => {
    onUpdateNode({
      ...node,
      config: { ...cfg, [key]: value },
    });
  };

  const flatPaths = useMemo(() => {
    const activeJson = upstreamItems[safeItemIdx]?.json;
    if (!activeJson || Object.keys(activeJson).length === 0) return [];
    return extractFlatPaths(activeJson, '$json', 24);
  }, [upstreamItems, safeItemIdx]);

  const ancestorNodePaths = useMemo(() => {
    const groups: Array<{ nodeLabel: string; paths: Array<{ path: string; preview: string }> }> = [];
    for (const log of Object.values(allNodeLogs)) {
      if (log.nodeId === node.id || log.outputItems.length === 0) continue;
      const sampleJson = log.outputItems[0]?.json;
      if (!sampleJson || Object.keys(sampleJson).length === 0) continue;
      const escaped = log.nodeLabel.replace(/"/g, '\\"');
      const paths = extractFlatPaths(sampleJson, `$("${escaped}").item.json`, 10);
      if (paths.length > 0) {
        groups.push({ nodeLabel: log.nodeLabel, paths });
      }
    }
    return groups;
  }, [allNodeLogs, node.id]);

  const workflowVars = workflow.settings?.variables || {};

  const copyExpression = (expr: string) => {
    const wrapped = `{{ ${expr} }}`;
    navigator.clipboard?.writeText(wrapped).catch(() => {});
    setCopiedExpr(expr);
    setTimeout(() => setCopiedExpr(null), 1400);
  };

  const handleExprDragStart = (e: React.DragEvent, expr: string) => {
    const token = `{{ ${expr} }}`;
    e.dataTransfer.setData(EXPRESSION_DRAG_MIME, token);
    e.dataTransfer.setData('text/plain', token);
    e.dataTransfer.effectAllowed = 'copy';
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
  const mcpServerWorkflowUrl = `${window.location.origin}/api/mcp/server/${workflow.id}`;
  const mcpServerSseUrl = `${window.location.origin}/api/mcp/server/${workflow.id}/sse`;
  const matchedMcpEndpoint = mcpEndpoints.find(
    (e) => e.workflowId === workflow.id || e.id === String(cfg.serverId || '')
  );
  const activeMcpBearerKey =
    (matchedMcpEndpoint ? generatedMcpKeys[matchedMcpEndpoint.id] : undefined) ||
    generatedMcpKeys[String(cfg.serverId || `mcp_${workflow.id}`)];

  const handleCopyClaudeCursorConfig = () => {
    const serverKey = String(cfg.serverId || workflow.id)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
    const configSnippet = JSON.stringify(
      {
        mcpServers: {
          [serverKey]: {
            url: mcpServerWorkflowUrl,
            transport: 'streamable-http',
            headers: {
              Authorization: `Bearer ${activeMcpBearerKey || '<CLICK_ROTATE_KEY_TO_REVEAL>'}`,
            },
          },
        },
      },
      null,
      2
    );
    navigator.clipboard?.writeText(configSnippet).catch(() => {});
    setCopiedMcpConfig(true);
    setTimeout(() => setCopiedMcpConfig(false), 1800);
  };

  const handleTestMcpToolCall = async (toolName: string) => {
    const serverUrl = String(cfg.serverUrl || '').trim();
    if (!serverUrl) return;
    setTestingMcpTool(toolName);
    setMcpTestResult(null);
    setMcpError(null);
    try {
      const sampleArgs =
        toolName === 'calculate_metrics'
          ? { values: [12, 24, 36, 48], label: 'test_series' }
          : toolName === 'fetch_github_repo_info'
            ? { repo: 'modelcontextprotocol/typescript-sdk' }
            : toolName === 'get_system_time'
              ? { timezone: 'UTC' }
              : {};
      const res = await fetch('/api/mcp/client/call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverUrl,
          transport: cfg.transport || 'streamable_http',
          toolName,
          args: sampleArgs,
          authHeaderName: cfg.authHeaderName || 'Authorization',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tool call failed');
      setMcpTestResult(JSON.stringify(data.result, null, 2));
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingMcpTool(null);
    }
  };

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
                source: 'kshri-flow-webhook-test',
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
    node.type === 'google_forms_trigger' ||
    node.type === 'gmail_action' ||
    node.type === 'google_sheets_action' ||
    node.type === 'google_drive_action' ||
    node.type === 'google_calendar_action';

  const hasSavedGoogleCred = credentials.some((c) => c.type === 'oauth2' || (node.type === 'gmail_action' && c.type === 'smtp'));
  const googleConnected = hasWorkspaceToken || hasSavedGoogleCred;

  const buildGoogleHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const wsToken = getWorkspaceAccessToken();
    if (wsToken) headers['x-workspace-token'] = `Bearer ${wsToken}`;
    return headers;
  };

  const handleLoadGoogleForms = async () => {
    setLoadingForms(true);
    setFormsError(null);
    setFormsStatusMsg(null);
    try {
      const qs = new URLSearchParams({ ownerId });
      if (node.credentialId) qs.set('credentialId', node.credentialId);
      const res = await fetch(`/api/google/forms?${qs.toString()}`, {
        headers: buildGoogleHeaders(),
      });
      const data = (await res.json()) as {
        forms?: Array<{ id: string; name: string; modifiedTime?: string }>;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to load Google Forms.');
      setGoogleFormsList(data.forms || []);
      setFormsStatusMsg(
        data.forms && data.forms.length > 0
          ? `Loaded ${data.forms.length} Google Form(s) from your Drive.`
          : 'No Google Forms found in this Google Account yet.'
      );
    } catch (err) {
      setFormsError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingForms(false);
    }
  };

  const handleLoadFormSchema = async (targetFormId: string, selectedTitle?: string) => {
    const cleanId = targetFormId.trim();
    if (!cleanId) return;
    setFormsError(null);
    try {
      const qs = new URLSearchParams({ ownerId });
      if (node.credentialId) qs.set('credentialId', node.credentialId);
      const res = await fetch(`/api/google/forms/${encodeURIComponent(cleanId)}/schema?${qs.toString()}`, {
        headers: buildGoogleHeaders(),
      });
      const data = (await res.json()) as {
        schema?: { title: string; questionMap: Record<string, string>; questions: Array<{ questionId: string; title: string }> };
        error?: string;
      };
      if (!res.ok || !data.schema) throw new Error(data.error || 'Failed to inspect form questions.');
      onUpdateNode({
        ...node,
        config: {
          ...cfg,
          formId: cleanId,
          formTitle: data.schema.title || selectedTitle || String(cfg.formTitle || ''),
          questionMap: data.schema.questionMap,
        },
      });
      setFormsStatusMsg(`Mapped ${data.schema.questions.length} question field(s) from "${data.schema.title}".`);
    } catch (err) {
      setFormsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFetchTestSubmission = async () => {
    setFetchingFormTest(true);
    setFormsError(null);
    setFormsStatusMsg(null);
    try {
      const targetId = String(cfg.formId || '').trim() || 'demo';
      const res = await fetch(`/api/google/forms/${encodeURIComponent(targetId)}/fetch-test`, {
        method: 'POST',
        headers: buildGoogleHeaders(),
        body: JSON.stringify({ ownerId, credentialId: node.credentialId }),
      });
      const data = (await res.json()) as {
        source?: string;
        totalResponses?: number;
        schema?: { title: string; questionMap: Record<string, string> };
        submission?: Record<string, unknown>;
        error?: string;
      };
      if (!res.ok || !data.submission) throw new Error(data.error || 'Failed to fetch test submission.');

      onUpdateNode({
        ...node,
        config: {
          ...cfg,
          ...(data.schema?.title ? { formTitle: data.schema.title } : {}),
          ...(data.schema?.questionMap ? { questionMap: data.schema.questionMap } : {}),
          sampleSubmission: data.submission,
        },
      });

      const nowIso = new Date().toISOString();
      onInjectNodeLog?.({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'success',
        startedAt: nowIso,
        finishedAt: nowIso,
        durationMs: 12,
        inputItems: [{ json: {} }],
        outputItems: [{ json: data.submission, pairedItem: { item: 0, input: 0 } }],
      });

      setFormsStatusMsg(
        data.source === 'live_google_form'
          ? `Pulled latest real submission (${data.totalResponses} total responses). Downstream fields are ready to drag.`
          : data.source === 'sample_from_live_schema'
            ? 'Form connected (0 live responses yet) — generated test submission from your real form questions.'
            : 'Loaded sample form submission for instant pipeline testing. Connect Google to pull live responses.'
      );
    } catch (err) {
      setFormsError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingFormTest(false);
    }
  };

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
            <div className="px-3.5 py-2.5 border-b border-[#1E2738] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">Input Data</span>
              <div className="flex items-center gap-1.5">
                {upstreamItems.length > 1 && (
                  <div className="flex items-center gap-0.5 text-[11px] font-mono text-slate-300">
                    <button
                      onClick={() => setPreviewItemIdx((i) => Math.max(0, i - 1))}
                      disabled={safeItemIdx === 0}
                      className="p-0.5 hover:text-[#00E5FF] disabled:opacity-30"
                      title="Previous item"
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                    <span>
                      {safeItemIdx + 1}/{upstreamItems.length}
                    </span>
                    <button
                      onClick={() => setPreviewItemIdx((i) => Math.min(upstreamItems.length - 1, i + 1))}
                      disabled={safeItemIdx >= upstreamItems.length - 1}
                      className="p-0.5 hover:text-[#00E5FF] disabled:opacity-30"
                      title="Next item"
                    >
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                )}
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {upstreamItems.length} {upstreamItems.length === 1 ? 'item' : 'items'}
                </span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {upstreamItems[safeItemIdx]?.pairedItem && (
                <div className="px-2 py-1 rounded bg-[#131926] border border-[#1E2738] text-[10px] font-mono text-slate-400 flex items-center justify-between">
                  <span>pairedItem lineage</span>
                  <span className="text-emerald-400">
                    {formatPairedItemLabel(upstreamItems[safeItemIdx]?.pairedItem)}
                  </span>
                </div>
              )}

              {flatPaths.length > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                    Drag key into any field (or click to copy)
                  </div>
                  <div className="space-y-1">
                    {flatPaths.map((fp) => (
                      <div
                        key={fp.path}
                        draggable
                        onDragStart={(e) => handleExprDragStart(e, fp.path)}
                        onClick={() => copyExpression(fp.path)}
                        title="Drag into any parameter input or click to copy"
                        className="w-full text-left px-2 py-1.5 rounded bg-[#131926] hover:bg-[#1A2336] border border-[#1E2738] hover:border-[#00E5FF]/50 flex items-center justify-between gap-1.5 transition-colors cursor-grab active:cursor-grabbing select-none"
                      >
                        <GripVertical className="w-3 h-3 text-slate-500 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-mono text-[#00E5FF] truncate">{fp.path}</div>
                          <div className="text-[10px] font-mono text-slate-500 truncate">{fp.preview}</div>
                        </div>
                        {copiedExpr === fp.path ? (
                          <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-500 shrink-0" />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Ancestor Nodes (pairedItem lineage resolution) */}
              {ancestorNodePaths.length > 0 && (
                <div className="border-t border-[#1E2738] pt-2.5">
                  <button
                    onClick={() => setAncestorsOpen((o) => !o)}
                    className="w-full flex items-center justify-between text-[11px] font-medium text-slate-300 hover:text-white mb-1.5"
                  >
                    <span>Ancestor Nodes ($('Node').item)</span>
                    {ancestorsOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </button>
                  {ancestorsOpen && (
                    <div className="space-y-2.5">
                      {ancestorNodePaths.map((group) => (
                        <div key={group.nodeLabel} className="space-y-1">
                          <div className="text-[10px] font-semibold text-slate-400 truncate">
                            {group.nodeLabel}
                          </div>
                          {group.paths.map((fp) => (
                            <div
                              key={fp.path}
                              draggable
                              onDragStart={(e) => handleExprDragStart(e, fp.path)}
                              onClick={() => copyExpression(fp.path)}
                              className="w-full text-left px-2 py-1 rounded bg-[#131926] hover:bg-[#1A2336] border border-[#1E2738] hover:border-emerald-400/50 flex items-center gap-1.5 cursor-grab active:cursor-grabbing select-none"
                            >
                              <GripVertical className="w-3 h-3 text-slate-500 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <div className="text-[10.5px] font-mono text-emerald-300 truncate">{fp.path}</div>
                                <div className="text-[10px] font-mono text-slate-500 truncate">{fp.preview}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Built-in n8n Helpers & $vars */}
              <div className="border-t border-[#1E2738] pt-2.5">
                <div className="text-[11px] font-medium text-slate-400 mb-1.5">Built-in Expressions</div>
                <div className="flex flex-wrap gap-1">
                  {['$now', '$today', '$itemIndex', '$input.all().length', ...Object.keys(workflowVars).map((k) => `$vars.${k}`)].map(
                    (helper) => (
                      <div
                        key={helper}
                        draggable
                        onDragStart={(e) => handleExprDragStart(e, helper)}
                        onClick={() => copyExpression(helper)}
                        className="px-2 py-0.5 rounded bg-[#131926] border border-[#232D42] hover:border-[#00E5FF]/60 text-[10.5px] font-mono text-slate-300 hover:text-[#00E5FF] cursor-grab active:cursor-grabbing select-none"
                        title="Drag into any field or click to copy"
                      >
                        {helper}
                      </div>
                    )
                  )}
                </div>
              </div>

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
          {/* Actionable Error Recovery Banner */}
          {latestLog?.status === 'error' && latestLog.error && (() => {
            const info = formatActionableNodeError(latestLog.error);
            return (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/35 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-red-200">{info.title}</div>
                    <p className="text-[11px] text-red-200/80 mt-0.5 leading-relaxed">{info.guidance}</p>
                    {info.rawError !== info.guidance && (
                      <div className="text-[10.5px] font-mono text-red-300/75 mt-1 break-words">
                        {info.rawError}
                      </div>
                    )}
                  </div>
                </div>
                {info.actionKind && info.actionLabel && (
                  <button
                    type="button"
                    onClick={() => {
                      if (info.actionKind === 'reconnect_google' || info.actionKind === 'open_vault') {
                        onOpenVault();
                      } else if (info.actionKind === 'open_billing') {
                        onOpenBilling?.();
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-md bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-[11px] font-semibold text-red-100 whitespace-nowrap shrink-0 transition-colors"
                  >
                    {info.actionLabel}
                  </button>
                )}
              </div>
            );
          })()}

          {/* Google Workspace OAuth Notice */}
          {isWorkspaceNode && (
            <div className="p-3 rounded-lg bg-[#131926] border border-[#232D42] flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-[#E6EDF7]">
                  {googleConnected ? 'Google Credentials Ready' : 'Connect Google Account'}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {googleConnected
                    ? 'Ready for live Google Forms, Gmail, Sheets, Drive, and Calendar execution.'
                    : node.type === 'gmail_action'
                      ? 'Sign in with Google OAuth 2.0 or save a Gmail App Password in Credentials Manager.'
                      : 'Sign in with Google in Credentials Manager to authorize live Workspace actions.'}
                </div>
              </div>
              <button
                onClick={onOpenVault}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 ${
                  googleConnected
                    ? 'bg-[#172033] border border-[#2B3B5A] text-emerald-300 hover:border-[#00E5FF]'
                    : 'bg-[#00E5FF] text-[#0B0F17] hover:bg-[#33ECFF]'
                }`}
              >
                {googleConnected ? 'Credentials' : 'Connect Google'}
              </button>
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
                    value={String(cfg.hmacHeader || 'x-kshri-signature')}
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

          {node.type === 'google_forms_trigger' && (
            <div className="space-y-3.5">
              <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#7C3AED]/35 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#E6EDF7]">Google Form Selection</span>
                  <button
                    type="button"
                    onClick={handleLoadGoogleForms}
                    disabled={loadingForms}
                    className="h-7 px-2.5 rounded bg-[#172033] border border-[#2B3B5A] hover:border-[#00E5FF] text-[11px] font-medium text-[#00E5FF] inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingForms ? 'animate-spin' : ''}`} />
                    <span>{loadingForms ? 'Loading...' : 'Load My Forms'}</span>
                  </button>
                </div>

                {googleFormsList.length > 0 && (
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Pick from your Google Drive Forms</label>
                    <select
                      value={String(cfg.formId || '')}
                      onChange={(e) => {
                        const chosen = googleFormsList.find((f) => f.id === e.target.value);
                        setConfigField('formId', e.target.value);
                        if (chosen) {
                          void handleLoadFormSchema(chosen.id, chosen.name);
                        }
                      }}
                      className="w-full h-9 px-2.5 rounded-md bg-[#131926] border border-[#232D42] text-xs text-[#E6EDF7]"
                    >
                      <option value="">-- Select a Google Form --</option>
                      {googleFormsList.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2 space-y-1">
                    <label className="text-[11px] text-slate-400">Google Form ID</label>
                    <input
                      value={String(cfg.formId || '')}
                      onChange={(e) => setConfigField('formId', e.target.value)}
                      placeholder="1FAIpQLSc... (or leave blank for Demo sample)"
                      className="w-full h-9 px-2.5 rounded-md bg-[#131926] border border-[#232D42] text-xs font-mono text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Poll Interval</label>
                    <select
                      value={Number(cfg.pollIntervalSeconds || 60)}
                      onChange={(e) => setConfigField('pollIntervalSeconds', Number(e.target.value))}
                      className="w-full h-9 px-2 rounded-md bg-[#131926] border border-[#232D42] text-xs text-[#E6EDF7]"
                    >
                      <option value={15}>Every 15s</option>
                      <option value={30}>Every 30s</option>
                      <option value={60}>Every 1 min</option>
                      <option value={300}>Every 5 min</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleFetchTestSubmission}
                    disabled={fetchingFormTest}
                    className="h-8 px-3 rounded-md bg-[#7C3AED] hover:bg-[#8B5CF6] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    {fetchingFormTest ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    <span>{fetchingFormTest ? 'Fetching...' : 'Fetch Test Submission'}</span>
                  </button>
                  {Boolean(cfg.formId) && (
                    <button
                      type="button"
                      onClick={() => void handleLoadFormSchema(String(cfg.formId || ''))}
                      className="h-8 px-2.5 rounded-md bg-[#131926] border border-[#232D42] hover:border-[#00E5FF] text-xs text-slate-200"
                    >
                      Sync Question Map
                    </button>
                  )}
                </div>

                {formsError && (
                  <div className="p-2 rounded bg-red-500/10 border border-red-500/30 text-[11px] text-red-300">
                    {formsError}
                  </div>
                )}
                {formsStatusMsg && (
                  <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300">
                    {formsStatusMsg}
                  </div>
                )}
              </div>

              {/* Mapped Form Questions */}
              {Boolean(
                cfg.questionMap &&
                  typeof cfg.questionMap === 'object' &&
                  Object.keys(cfg.questionMap as Record<string, string>).length > 0
              ) && (
                <div className="p-3 rounded-lg bg-[#131926] border border-[#1E2738] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-300">
                      Mapped Question Fields ({Object.keys(cfg.questionMap as Record<string, string>).length})
                    </span>
                    <span className="text-[10.5px] font-mono text-slate-500">
                      {String(cfg.formTitle || 'Google Form')}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(cfg.questionMap as Record<string, string>).map(([qId, label]) => (
                      <span
                        key={qId}
                        className="px-2 py-0.5 rounded bg-[#0B0F17] border border-[#232D42] text-[11px] font-mono text-[#00E5FF]"
                        title={`Google Form Question ID: ${qId}`}
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Toggle the workflow <span className="text-emerald-400 font-medium">Active</span> in the top bar to continuously poll new responses with deduplication cursor tracking.
                  </p>
                </div>
              )}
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
              <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#10B981]/35 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-emerald-400">
                    Streamable HTTP &amp; SSE MCP Endpoint
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {workflow.active ? 'Armed (Live)' : 'Inactive — toggle Active'}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-200 break-all">{mcpServerWorkflowUrl}</div>
                <div className="text-[10px] font-mono text-slate-500 break-all">
                  SSE fallback: {mcpServerSseUrl}
                </div>

                {activeMcpBearerKey ? (
                  <div className="px-2 py-1.5 rounded bg-[#131926] border border-amber-500/30 text-[10.5px] font-mono text-amber-200 truncate">
                    Bearer {activeMcpBearerKey}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-400">
                    Bearer Key: <span className="font-mono text-slate-300">{matchedMcpEndpoint?.keyPrefix || 'Not rotated yet'}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleCopyClaudeCursorConfig}
                    className="h-8 px-3 rounded-md bg-[#10B981] hover:bg-[#34D399] text-[#0B0F17] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    {copiedMcpConfig ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>
                      {copiedMcpConfig ? 'Copied Config JSON!' : 'Copy Claude Desktop / Cursor MCP Config'}
                    </span>
                  </button>

                  {onRotateMcpKey && (
                    <button
                      type="button"
                      disabled={rotatingMcpKey}
                      onClick={async () => {
                        setRotatingMcpKey(true);
                        await onRotateMcpKey(matchedMcpEndpoint?.id || workflow.id);
                        setRotatingMcpKey(false);
                      }}
                      className="h-8 px-2.5 rounded-md bg-[#131926] border border-[#232D42] hover:border-[#00E5FF] text-xs text-slate-200 inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3 h-3 ${rotatingMcpKey ? 'animate-spin' : ''}`} />
                      <span>Rotate Key</span>
                    </button>
                  )}

                  {onOpenMcpHub && (
                    <button
                      type="button"
                      onClick={onOpenMcpHub}
                      className="h-8 px-2.5 rounded-md bg-[#131926] border border-[#232D42] hover:border-emerald-400 text-xs text-emerald-300"
                    >
                      Open MCP Hub
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Server Alias ID</label>
                  <input
                    value={String(cfg.serverId || '')}
                    onChange={(e) => setConfigField('serverId', e.target.value)}
                    placeholder={`mcp_${workflow.id}`}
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
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-start">
                    <ExpressionField
                      value={cond.left}
                      onChange={(val) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, left: val };
                        setConfigField('conditions', next);
                      }}
                      previewCtx={previewCtx}
                      placeholder="{{ $json.field }}"
                    />
                    <select
                      value={cond.operator}
                      onChange={(e) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, operator: e.target.value };
                        setConfigField('conditions', next);
                      }}
                      className="h-9 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                    >
                      <option value="equals">Equals</option>
                      <option value="not_equals">Not Equals</option>
                      <option value="contains">Contains</option>
                      <option value="greater_than">Greater Than</option>
                      <option value="less_than">Less Than</option>
                      <option value="is_not_empty">Is Not Empty</option>
                      <option value="is_empty">Is Empty</option>
                    </select>
                    <ExpressionField
                      value={cond.right}
                      onChange={(val) => {
                        const next = [...((cfg.conditions as Array<{ left: string; operator: string; right: string }>) || [])];
                        next[idx] = { ...cond, right: val };
                        setConfigField('conditions', next);
                      }}
                      previewCtx={previewCtx}
                      placeholder="Expected value"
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
                <ExpressionField
                  value={String(cfg.valueExpression || '')}
                  onChange={(val) => setConfigField('valueExpression', val)}
                  previewCtx={previewCtx}
                  placeholder="{{ $json.category }}"
                />
              </div>
              {((cfg.cases as Array<{ handle: string; match: string; label: string }>) || []).map((c, idx) => (
                <div key={c.handle} className="grid grid-cols-2 gap-2 items-start">
                  <input
                    value={c.handle}
                    readOnly
                    className="h-9 px-2 rounded bg-[#0E131E] border border-[#1E2738] text-xs font-mono text-slate-400"
                  />
                  <ExpressionField
                    value={c.match}
                    onChange={(val) => {
                      const next = [...((cfg.cases as Array<{ handle: string; match: string; label: string }>) || [])];
                      next[idx] = { ...c, match: val };
                      setConfigField('cases', next);
                    }}
                    previewCtx={previewCtx}
                    placeholder="Match string"
                  />
                </div>
              ))}
            </div>
          )}

          {node.type === 'filter_items' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-start">
              <ExpressionField
                value={String(cfg.field || '')}
                onChange={(val) => setConfigField('field', val)}
                previewCtx={previewCtx}
                placeholder="{{ $json.email }}"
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
              <ExpressionField
                value={String(cfg.value || '')}
                onChange={(val) => setConfigField('value', val)}
                previewCtx={previewCtx}
                placeholder="Match value"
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
                <div key={idx} className="flex items-start gap-2">
                  <input
                    value={f.key}
                    onChange={(e) => {
                      const next = [...((cfg.fields as Array<{ key: string; value: string }>) || [])];
                      next[idx] = { ...f, key: e.target.value };
                      setConfigField('fields', next);
                    }}
                    placeholder="fieldName"
                    className="w-1/3 h-9 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                  <div className="flex-1 min-w-0">
                    <ExpressionField
                      value={f.value}
                      onChange={(val) => {
                        const next = [...((cfg.fields as Array<{ key: string; value: string }>) || [])];
                        next[idx] = { ...f, value: val };
                        setConfigField('fields', next);
                      }}
                      previewCtx={previewCtx}
                      placeholder="{{ $json.value }}"
                    />
                  </div>
                  <button
                    onClick={() => {
                      const next = ((cfg.fields as Array<{ key: string; value: string }>) || []).filter((_, i) => i !== idx);
                      setConfigField('fields', next);
                    }}
                    className="p-2 text-slate-500 hover:text-red-400"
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
                <label className="text-xs font-medium text-slate-300">Sandboxed JavaScript Transform (1000ms VM)</label>
                <span className="text-[11px] font-mono text-slate-500">items, $input, $node, $(), $now, $today, $env, $vars</span>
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
              <div className="flex items-start gap-2">
                <select
                  value={String(cfg.method || 'GET')}
                  onChange={(e) => setConfigField('method', e.target.value)}
                  className="w-28 h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#00E5FF] shrink-0"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
                <div className="flex-1 min-w-0">
                  <ExpressionField
                    value={String(cfg.url || '')}
                    onChange={(val) => setConfigField('url', val)}
                    previewCtx={previewCtx}
                    placeholder="https://api.example.com/v1/resource/{{ $json.id }}"
                  />
                </div>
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
                  value={String(cfg.operation || 'send')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="send">Send Email (OAuth2 or Gmail App Password)</option>
                  <option value="search">Get Many Messages (Gmail Search)</option>
                  <option value="reply">Reply to Thread</option>
                </select>
              </div>
              {String(cfg.operation || 'send') === 'search' ? (
                <div className="grid grid-cols-3 gap-2 items-start">
                  <div className="col-span-2">
                    <ExpressionField
                      value={String(cfg.query || 'is:unread')}
                      onChange={(val) => setConfigField('query', val)}
                      previewCtx={previewCtx}
                      placeholder="Gmail query (e.g. is:unread from:alerts)"
                    />
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={Number(cfg.maxResults || 5)}
                    onChange={(e) => setConfigField('maxResults', Number(e.target.value))}
                    className="h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                  />
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">To</label>
                    <ExpressionField
                      value={String(cfg.to || '')}
                      onChange={(val) => setConfigField('to', val)}
                      previewCtx={previewCtx}
                      placeholder='{{ $json["Email Address"] }}'
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">CC (Optional)</label>
                      <ExpressionField
                        value={String(cfg.cc || '')}
                        onChange={(val) => setConfigField('cc', val)}
                        previewCtx={previewCtx}
                        placeholder="team@company.com"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">BCC (Optional)</label>
                      <ExpressionField
                        value={String(cfg.bcc || '')}
                        onChange={(val) => setConfigField('bcc', val)}
                        previewCtx={previewCtx}
                        placeholder="archive@company.com"
                      />
                    </div>
                  </div>
                  {String(cfg.operation) === 'reply' && (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">Gmail Thread ID</label>
                        <ExpressionField
                          value={String(cfg.threadId || '')}
                          onChange={(val) => setConfigField('threadId', val)}
                          previewCtx={previewCtx}
                          placeholder="{{ $json.threadId }}"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">In-Reply-To Message-ID</label>
                        <ExpressionField
                          value={String(cfg.inReplyTo || '')}
                          onChange={(val) => setConfigField('inReplyTo', val)}
                          previewCtx={previewCtx}
                          placeholder="{{ $json.messageIdHeader }}"
                        />
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2 items-start">
                    <div className="col-span-2 space-y-1">
                      <label className="text-[11px] text-slate-400">Subject</label>
                      <ExpressionField
                        value={String(cfg.subject || '')}
                        onChange={(val) => setConfigField('subject', val)}
                        previewCtx={previewCtx}
                        placeholder='Welcome, {{ $json["Full Name"] }}!'
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">Body Format</label>
                      <select
                        value={String(cfg.bodyType || 'html')}
                        onChange={(e) => setConfigField('bodyType', e.target.value)}
                        className="w-full h-9 px-2 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                      >
                        <option value="html">HTML</option>
                        <option value="text">Plain Text</option>
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Email Body (Supports Expressions)</label>
                    <ExpressionField
                      multiline
                      rows={5}
                      value={String(cfg.body || '')}
                      onChange={(val) => setConfigField('body', val)}
                      previewCtx={previewCtx}
                      placeholder="Email HTML or plain text body..."
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {node.type === 'google_sheets_action' && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Operation</label>
                <select
                  value={String(cfg.operation || 'append')}
                  onChange={(e) => setConfigField('operation', e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                >
                  <option value="append">Append Row (sheets.spreadsheets.values.append)</option>
                  <option value="read">Get Rows (sheets.spreadsheets.values.get)</option>
                </select>
              </div>
              <ExpressionField
                value={String(cfg.spreadsheetId || '')}
                onChange={(val) => setConfigField('spreadsheetId', val)}
                previewCtx={previewCtx}
                placeholder="Spreadsheet ID (from docs.google.com/spreadsheets/d/<ID>)"
              />
              <ExpressionField
                value={String(cfg.range || 'A1')}
                onChange={(val) => setConfigField('range', val)}
                previewCtx={previewCtx}
                placeholder="Cell range (e.g. A1 or Sheet1!A1:E50)"
              />
              {String(cfg.operation || 'append') === 'append' && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Row Values (2D JSON Array with Expressions)</label>
                  <div className="border border-[#232D42] rounded-md overflow-hidden">
                    <CodeMirror
                      value={String(cfg.valuesJson || '[[]]')}
                      height="95px"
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
                <ExpressionField
                  value={String(cfg.query || 'trashed = false')}
                  onChange={(val) => setConfigField('query', val)}
                  previewCtx={previewCtx}
                />
              ) : (
                <div className="space-y-2">
                  <ExpressionField
                    value={String(cfg.fileName || '')}
                    onChange={(val) => setConfigField('fileName', val)}
                    previewCtx={previewCtx}
                    placeholder="File name"
                  />
                  <ExpressionField
                    multiline
                    rows={4}
                    value={String(cfg.fileContent || '')}
                    onChange={(val) => setConfigField('fileContent', val)}
                    previewCtx={previewCtx}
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
                  <ExpressionField
                    value={String(cfg.summary || '')}
                    onChange={(val) => setConfigField('summary', val)}
                    previewCtx={previewCtx}
                    placeholder="Event title"
                  />
                  <ExpressionField
                    value={String(cfg.startIso || '{{ $now }}')}
                    onChange={(val) => setConfigField('startIso', val)}
                    previewCtx={previewCtx}
                    placeholder="Start ISO timestamp"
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
                <ExpressionField
                  value={String(cfg.telegramChatId || '')}
                  onChange={(val) => setConfigField('telegramChatId', val)}
                  previewCtx={previewCtx}
                  placeholder="Telegram Chat ID"
                />
              ) : (
                <ExpressionField
                  value={String(cfg.webhookUrl || '')}
                  onChange={(val) => setConfigField('webhookUrl', val)}
                  previewCtx={previewCtx}
                  placeholder="Webhook URL (or select Credential Vault secret above)"
                />
              )}
              <ExpressionField
                multiline
                rows={3}
                value={String(cfg.message || '')}
                onChange={(val) => setConfigField('message', val)}
                previewCtx={previewCtx}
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
              <ExpressionField
                value={String(cfg.to || '')}
                onChange={(val) => setConfigField('to', val)}
                previewCtx={previewCtx}
                placeholder="To email"
              />
              <ExpressionField
                value={String(cfg.subject || '')}
                onChange={(val) => setConfigField('subject', val)}
                previewCtx={previewCtx}
                placeholder="Subject"
              />
              <ExpressionField
                multiline
                rows={3}
                value={String(cfg.text || '')}
                onChange={(val) => setConfigField('text', val)}
                previewCtx={previewCtx}
              />
            </div>
          )}

          {node.type === 'database_query' && (
            <div className="space-y-2.5">
              <ExpressionField
                value={String(cfg.endpointUrl || '')}
                onChange={(val) => setConfigField('endpointUrl', val)}
                previewCtx={previewCtx}
                placeholder="https://your-project.supabase.co"
              />
              <div className="grid grid-cols-2 gap-2 items-start">
                <ExpressionField
                  value={String(cfg.table || '')}
                  onChange={(val) => setConfigField('table', val)}
                  previewCtx={previewCtx}
                  placeholder="Table name"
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
              <ExpressionField
                value={String(cfg.filterQuery || '')}
                onChange={(val) => setConfigField('filterQuery', val)}
                previewCtx={previewCtx}
                placeholder="PostgREST filter query (e.g. select=*&limit=10)"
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
                <ExpressionField
                  multiline
                  rows={3}
                  value={String(cfg.systemPrompt || '')}
                  onChange={(val) => setConfigField('systemPrompt', val)}
                  previewCtx={previewCtx}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">User Prompt Expression</label>
                <ExpressionField
                  multiline
                  rows={3}
                  value={String(cfg.userPrompt || '')}
                  onChange={(val) => setConfigField('userPrompt', val)}
                  previewCtx={previewCtx}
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
              <ExpressionField
                multiline
                rows={4}
                value={String(cfg.prompt || '')}
                onChange={(val) => setConfigField('prompt', val)}
                previewCtx={previewCtx}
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
                <ExpressionField
                  value={String(cfg.textExpression || '')}
                  onChange={(val) => setConfigField('textExpression', val)}
                  previewCtx={previewCtx}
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
                {(() => {
                  const discovered = (cfg.discoveredTools as McpToolInfo[]) || [];
                  const selectedArr = Array.isArray(cfg.selectedTools) ? (cfg.selectedTools as string[]) : [];
                  const toggleTool = (toolName: string) => {
                    const allNames = discovered.map((d) => d.name);
                    const activeSet = new Set(selectedArr.length > 0 ? selectedArr : allNames);
                    if (activeSet.has(toolName)) {
                      activeSet.delete(toolName);
                    } else {
                      activeSet.add(toolName);
                    }
                    const nextArr = Array.from(activeSet);
                    setConfigField('selectedTools', nextArr.length === allNames.length ? [] : nextArr);
                  };

                  return discovered.map((t) => {
                    const isChecked = selectedArr.length === 0 || selectedArr.includes(t.name);
                    return (
                      <div key={t.name} className="p-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleTool(t.name)}
                              className="accent-[#10B981] w-3.5 h-3.5 shrink-0"
                            />
                            <span className="text-xs font-mono font-semibold text-emerald-300 truncate">{t.name}</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => handleTestMcpToolCall(t.name)}
                            disabled={testingMcpTool === t.name}
                            className="h-6 px-2 rounded bg-[#131926] border border-[#232D42] hover:border-emerald-400 text-[10.5px] text-slate-200 inline-flex items-center gap-1 shrink-0"
                          >
                            {testingMcpTool === t.name ? (
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            ) : (
                              <Play className="w-2.5 h-2.5 fill-current" />
                            )}
                            <span>Test Call</span>
                          </button>
                        </div>
                        <div className="text-[11px] text-slate-400">{t.description}</div>
                        <pre className="text-[10px] font-mono text-slate-500 overflow-x-auto">
                          {JSON.stringify(t.inputSchema, null, 2)}
                        </pre>
                      </div>
                    );
                  });
                })()}

                {mcpTestResult && (
                  <div className="p-2.5 rounded-md bg-[#131926] border border-emerald-500/40 space-y-1">
                    <div className="text-[11px] font-semibold text-emerald-300">Live MCP Tool Call Output</div>
                    <pre className="text-[10.5px] font-mono text-slate-200 overflow-x-auto max-h-40">
                      {mcpTestResult}
                    </pre>
                  </div>
                )}

                {((cfg.discoveredTools as McpToolInfo[]) || []).length === 0 && (
                  <p className="text-xs text-slate-500">
                    Click &quot;Discover Tools&quot; to query the live MCP endpoint (`tools/list`). Use `/api/mcp/demo-tools` to test Kshri Flow&apos;s built-in MCP tool server immediately.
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

          {/* Workflow Variables ($vars) */}
          {onUpdateVariables && (
            <div className="pt-3 border-t border-[#1E2738] space-y-2">
              <button
                onClick={() => setVarsOpen((o) => !o)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white"
              >
                <span>Workflow Variables ($vars · {Object.keys(workflowVars).length})</span>
                {varsOpen ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
              </button>
              {varsOpen && (
                <div className="space-y-2">
                  {Object.entries(workflowVars).map(([k, v]) => (
                    <div key={k} className="flex items-center gap-2">
                      <span className="w-1/3 px-2 py-1 rounded bg-[#0E131E] border border-[#1E2738] text-[11px] font-mono text-[#00E5FF] truncate">
                        $vars.{k}
                      </span>
                      <input
                        value={v}
                        onChange={(e) => onUpdateVariables({ ...workflowVars, [k]: e.target.value })}
                        className="flex-1 h-7 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                      />
                      <button
                        onClick={() => {
                          const next = { ...workflowVars };
                          delete next[k];
                          onUpdateVariables(next);
                        }}
                        className="p-1 text-slate-500 hover:text-red-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  <div className="flex items-center gap-2">
                    <input
                      value={newVarKey}
                      onChange={(e) => setNewVarKey(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
                      placeholder="varName"
                      className="w-1/3 h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                    />
                    <input
                      value={newVarVal}
                      onChange={(e) => setNewVarVal(e.target.value)}
                      placeholder="value"
                      className="flex-1 h-8 px-2 rounded bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7]"
                    />
                    <button
                      onClick={() => {
                        if (!newVarKey.trim()) return;
                        onUpdateVariables({ ...workflowVars, [newVarKey.trim()]: newVarVal });
                        setNewVarKey('');
                        setNewVarVal('');
                      }}
                      className="h-8 px-2.5 rounded bg-[#172033] border border-[#232D42] hover:border-[#00E5FF] text-xs text-[#00E5FF]"
                    >
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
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

                  {latestLog.outputItems.some((it) => Boolean(it.pairedItem)) && (
                    <div className="px-2 py-1 rounded bg-[#131926] border border-[#1E2738] text-[10px] font-mono text-slate-400 flex items-center justify-between">
                      <span>pairedItem lineage</span>
                      <span className="text-emerald-400 truncate ml-2">
                        {latestLog.outputItems
                          .slice(0, 6)
                          .map((it, idx) => `${idx}→${formatPairedItemLabel(it.pairedItem) || '#0'}`)
                          .join(' · ')}
                      </span>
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
