import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopNavBar } from './components/TopNavBar';
import { LeftSidebar } from './components/LeftSidebar';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { NodeInspectorDrawer } from './components/NodeInspectorDrawer';
import { CredentialVaultModal } from './components/CredentialVaultModal';
import { ExecutionHistoryModal } from './components/ExecutionHistoryModal';
import { McpEndpointsModal } from './components/McpEndpointsModal';
import { AuthModal } from './components/AuthModal';
import { BillingModal } from './components/BillingModal';
import { WorkspaceConfirmModal, type WorkspaceMutationSummary } from './components/WorkspaceConfirmModal';
import { ChatTriggerDrawer } from './components/ChatTriggerDrawer';
import { getNodeCatalogEntry } from './shared/nodeCatalog';
import { WORKFLOW_TEMPLATES } from './shared/templates';
import type {
  CredentialRecord,
  ExecutionItem,
  LiveExecutionEvent,
  McpEndpointRecord,
  NodeExecutionLog,
  NodeRunStatus,
  PlanTier,
  WorkflowEdge,
  WorkflowExecution,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowTemplate,
  WorkspaceUsageRecord,
} from './shared/types';
import { computeAutoLayout } from './lib/autoLayout';
import { exportWorkflowToN8nJson, parseImportedWorkflowJson } from './lib/workflowSerializer';
import {
  deleteCredentialFromFirestore,
  deleteWorkflowFromFirestore,
  getWorkspaceAccessToken,
  saveCredentialToFirestore,
  saveExecutionToFirestore,
  saveMcpEndpointToFirestore,
  saveWorkflowToFirestore,
  signOutUser,
  subscribeAuth,
  subscribeCredentials,
  subscribeExecutions,
  subscribeWorkflows,
  updateUserBillingInFirestore,
} from './lib/firebase';

const LOCAL_OWNER_ID = 'local_studio_operator';

function createWorkflowFromTemplate(template: WorkflowTemplate, ownerId: string): WorkflowGraph {
  return {
    id: `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    ownerId,
    name: template.name,
    description: template.description,
    active: false,
    version: 1,
    tags: [...template.tags],
    nodes: JSON.parse(JSON.stringify(template.nodes)),
    edges: JSON.parse(JSON.stringify(template.edges)),
    settings: {
      timezone: 'UTC',
      executionTimeoutMs: 60000,
      saveExecutionData: true,
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function detectMutatingWorkspaceActions(nodes: WorkflowNode[]): WorkspaceMutationSummary[] {
  const list: WorkspaceMutationSummary[] = [];
  for (const n of nodes) {
    if (
      n.type === 'gmail_action' &&
      (String(n.config.operation || 'send') === 'send' || String(n.config.operation || 'send') === 'reply')
    ) {
      const op = String(n.config.operation || 'send') === 'reply' ? 'Reply via Gmail' : 'Send an email via Gmail';
      list.push({
        nodeLabel: n.label,
        actionDescription: `${op} to "${String(n.config.to || 'recipient')}" with subject "${String(n.config.subject || '')}".`,
      });
    } else if (n.type === 'google_sheets_action' && String(n.config.operation || 'append') === 'append') {
      list.push({
        nodeLabel: n.label,
        actionDescription: `Append rows to Google Sheet "${String(n.config.spreadsheetId || 'configured sheet')}" (${String(n.config.range || 'A1')}).`,
      });
    } else if (n.type === 'google_drive_action' && String(n.config.operation || 'list') === 'create') {
      list.push({
        nodeLabel: n.label,
        actionDescription: `Create file "${String(n.config.fileName || 'new file')}" in your Google Drive.`,
      });
    } else if (n.type === 'google_calendar_action' && String(n.config.operation || 'list') === 'create') {
      list.push({
        nodeLabel: n.label,
        actionDescription: `Create Google Calendar event "${String(n.config.summary || 'New Event')}".`,
      });
    }
  }
  return list;
}

function StudioApp() {
  const [user, setUser] = useState<User | null>(null);
  const [hasWorkspaceToken, setHasWorkspaceToken] = useState(false);
  const ownerId = user?.uid || LOCAL_OWNER_ID;

  const [workflows, setWorkflows] = useState<WorkflowGraph[]>(() => [
    createWorkflowFromTemplate(WORKFLOW_TEMPLATES[0], LOCAL_OWNER_ID),
  ]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string>(() => workflows[0].id);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [credentials, setCredentials] = useState<CredentialRecord[]>([]);
  const [executions, setExecutions] = useState<WorkflowExecution[]>([]);
  const [mcpEndpoints, setMcpEndpoints] = useState<McpEndpointRecord[]>([]);
  const [generatedMcpKeys, setGeneratedMcpKeys] = useState<Record<string, string>>({});
  const [workspaceUsage, setWorkspaceUsage] = useState<WorkspaceUsageRecord | null>(null);

  // Live canvas execution telemetry
  const [isExecuting, setIsExecuting] = useState(false);
  const [isTestingStep, setIsTestingStep] = useState(false);
  const [nodeRunState, setNodeRunState] = useState<
    Record<string, { status: NodeRunStatus; itemCount?: number; durationMs?: number; errorText?: string }>
  >({});
  const [activeEdgeIds, setActiveEdgeIds] = useState<Set<string>>(new Set());
  const [edgeItemCounts, setEdgeItemCounts] = useState<Record<string, number>>({});
  const [latestLogs, setLatestLogs] = useState<Record<string, NodeExecutionLog>>({});
  const [isListeningWebhook, setIsListeningWebhook] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving'>('saved');

  // Undo / Redo snapshot stacks (scoped per active workflow)
  const [undoStack, setUndoStack] = useState<WorkflowGraph[]>([]);
  const [redoStack, setRedoStack] = useState<WorkflowGraph[]>([]);

  // Modals & Drawers
  const [vaultOpen, setVaultOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [pendingWorkspaceConfirm, setPendingWorkspaceConfirm] = useState<{
    mutations: WorkspaceMutationSummary[];
    onProceed: () => void;
  } | null>(null);

  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === activeWorkflowId) || workflows[0],
    [workflows, activeWorkflowId]
  );

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage((prev) => (prev === msg ? null : prev)), 3600);
  }, []);

  const refreshWorkspaceUsage = useCallback(async () => {
    try {
      const res = await fetch(`/api/billing/usage?ownerId=${encodeURIComponent(ownerId)}`);
      if (res.ok) {
        const data = (await res.json()) as { usage?: WorkspaceUsageRecord };
        if (data.usage) {
          setWorkspaceUsage(data.usage);
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [ownerId]);

  useEffect(() => {
    void refreshWorkspaceUsage();
  }, [refreshWorkspaceUsage]);

  // ---------------------------------------------------------------------------
  // Sync Workflow to Backend Runtime (Webhooks, node-cron, MCP Servers)
  // ---------------------------------------------------------------------------
  const syncWorkflowToServer = useCallback(
    async (wf: WorkflowGraph, persistFirestore = true): Promise<boolean> => {
      try {
        const res = await fetch('/api/workflows/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workflow: wf }),
        });
        if (res.status === 402) {
          const data = (await res.json()) as { error?: string; usage?: WorkspaceUsageRecord };
          if (data.usage) setWorkspaceUsage(data.usage);
          showToast(data.error || 'Active workflow limit reached. Upgrade your plan in Billing.');
          setBillingOpen(true);
          return false;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            mcpEndpoints?: Array<McpEndpointRecord & { generatedApiKey?: string }>;
            usage?: WorkspaceUsageRecord;
          };
          if (data.usage) {
            setWorkspaceUsage(data.usage);
          }
          if (data.mcpEndpoints && data.mcpEndpoints.length > 0) {
            setMcpEndpoints((prev) => {
              const map = new Map(prev.map((e) => [e.id, e]));
              for (const ep of data.mcpEndpoints!) {
                const { generatedApiKey, ...clean } = ep;
                map.set(clean.id, clean);
                if (generatedApiKey) {
                  setGeneratedMcpKeys((k) => ({ ...k, [clean.id]: generatedApiKey }));
                }
                if (user?.emailVerified) {
                  saveMcpEndpointToFirestore(clean).catch(() => {});
                }
              }
              return Array.from(map.values());
            });
          }
        }
      } catch (err) {
        console.error('[Kshri Flow] Sync error:', err);
      }

      if (persistFirestore && user?.emailVerified) {
        saveWorkflowToFirestore(wf).catch((err) => {
          console.error('[Firestore] Save workflow error:', err);
        });
      }
      setSaveStatus('saved');
      return true;
    },
    [showToast, user]
  );

  // ---------------------------------------------------------------------------
  // Firebase Auth & Multi-Tenant Firestore Subscriptions
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const unsub = subscribeAuth((u, hasWs) => {
      setUser(u);
      setHasWorkspaceToken(hasWs);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsubWf = subscribeWorkflows(user.uid, (remoteList) => {
      if (remoteList.length > 0) {
        setWorkflows(remoteList);
        setActiveWorkflowId((prevId) =>
          remoteList.some((w) => w.id === prevId) ? prevId : remoteList[0].id
        );
        for (const wf of remoteList) {
          syncWorkflowToServer(wf, false).catch(() => {});
        }
      } else if (user.emailVerified) {
        // Seed initial starter workflow into newly signed-in user's Firestore workspace
        const starter = createWorkflowFromTemplate(WORKFLOW_TEMPLATES[0], user.uid);
        setWorkflows([starter]);
        setActiveWorkflowId(starter.id);
        syncWorkflowToServer(starter, true).catch(() => {});
      }
    });

    const unsubCred = subscribeCredentials(user.uid, (remoteCreds) => {
      setCredentials(remoteCreds);
      fetch('/api/vault/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerId: user.uid, credentials: remoteCreds }),
      }).catch(() => {});
    });

    const unsubExec = subscribeExecutions(user.uid, (remoteExecs) => {
      setExecutions(remoteExecs);
    });

    return () => {
      unsubWf();
      unsubCred();
      unsubExec();
    };
  }, [user, syncWorkflowToServer]);

  // Initial sync for guest/local session
  useEffect(() => {
    if (activeWorkflow) {
      syncWorkflowToServer(activeWorkflow, false).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for Custom Google OAuth 2.0 Popup Callback messages
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const origin = event.origin || '';
      const isTrusted =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.startsWith('http://localhost') ||
        origin.startsWith('http://127.0.0.1');
      if (!isTrusted || !event.data || typeof event.data !== 'object') return;
      const msg = event.data as { type?: string; credential?: CredentialRecord; email?: string; error?: string };
      if (msg.type === 'KSHRI_GOOGLE_OAUTH_SUCCESS' && msg.credential) {
        const cred = msg.credential;
        setCredentials((prev) => [cred, ...prev.filter((c) => c.id !== cred.id)]);
        if (user?.emailVerified) {
          saveCredentialToFirestore(cred).catch(() => {});
        }
        showToast(`Google Account (${msg.email || 'OAuth 2.0'}) connected and encrypted in Vault.`);
      } else if (msg.type === 'KSHRI_GOOGLE_OAUTH_ERROR') {
        showToast(msg.error || 'Google OAuth authorization was cancelled.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [showToast, user]);

  // ---------------------------------------------------------------------------
  // Live WebSocket Telemetry Connection (/ws/telemetry)
  // ---------------------------------------------------------------------------
  const handleTelemetryEvent = useCallback(
    (ev: LiveExecutionEvent, forceWorkflowId?: string) => {
      if (ev.type === 'webhook:test_captured' && ev.nodeId && ev.payload) {
        setIsListeningWebhook(false);
        const capturedLog: NodeExecutionLog = {
          nodeId: ev.nodeId,
          nodeLabel: 'Webhook Trigger',
          nodeType: 'webhook_trigger',
          status: 'success',
          startedAt: ev.timestamp,
          finishedAt: ev.timestamp,
          durationMs: 1,
          inputItems: [{ json: ev.payload }],
          outputItems: [{ json: ev.payload }],
        };
        setLatestLogs((prev) => ({ ...prev, [ev.nodeId!]: capturedLog }));
        setNodeRunState((prev) => ({
          ...prev,
          [ev.nodeId!]: { status: 'success', itemCount: 1, durationMs: 1 },
        }));
        showToast('Webhook test event captured.');
        return;
      }

      if (ev.workflowId !== (forceWorkflowId || activeWorkflow?.id)) return;

      if (ev.type === 'execution:start') {
        setNodeRunState({});
        setActiveEdgeIds(new Set());
        setEdgeItemCounts({});
      } else if (ev.type === 'node:start' && ev.nodeId) {
        setNodeRunState((prev) => ({
          ...prev,
          [ev.nodeId!]: { status: 'running', itemCount: ev.itemCount },
        }));
      } else if (ev.type === 'node:complete' && ev.nodeId && ev.log) {
        setNodeRunState((prev) => ({
          ...prev,
          [ev.nodeId!]: {
            status: 'success',
            itemCount: ev.itemCount,
            durationMs: ev.durationMs,
          },
        }));
        setLatestLogs((prev) => ({ ...prev, [ev.nodeId!]: ev.log! }));
      } else if (ev.type === 'node:error' && ev.nodeId && ev.log) {
        setNodeRunState((prev) => ({
          ...prev,
          [ev.nodeId!]: {
            status: 'error',
            durationMs: ev.durationMs,
            errorText: ev.error,
          },
        }));
        setLatestLogs((prev) => ({ ...prev, [ev.nodeId!]: ev.log! }));
      } else if (ev.type === 'edge:active' && ev.edgeId) {
        setActiveEdgeIds((prev) => new Set(prev).add(ev.edgeId!));
        if (typeof ev.itemCount === 'number') {
          setEdgeItemCounts((prev) => ({ ...prev, [ev.edgeId!]: ev.itemCount! }));
        }
      } else if (ev.type === 'execution:complete' || ev.type === 'execution:error') {
        setIsExecuting(false);
        setTimeout(() => setActiveEdgeIds(new Set()), 1400);
        if (ev.execution) {
          setExecutions((prev) => [ev.execution!, ...prev.filter((e) => e.id !== ev.execution!.id)].slice(0, 50));
          if (user?.emailVerified) {
            saveExecutionToFirestore(ev.execution).catch(() => {});
          }
        }
      }
    },
    [activeWorkflow?.id, showToast, user]
  );

  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/telemetry`;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      try {
        ws = new WebSocket(wsUrl);
        ws.onmessage = (event) => {
          try {
            const parsed = JSON.parse(event.data as string) as LiveExecutionEvent;
            if (parsed.type) handleTelemetryEvent(parsed);
          } catch {
            // Ignore malformed message
          }
        };
        ws.onclose = () => {
          if (!disposed) {
            reconnectTimer = setTimeout(connect, 2500);
          }
        };
      } catch {
        // Fallback relies on SSE per execution
      }
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [handleTelemetryEvent]);

  // ---------------------------------------------------------------------------
  // Mutate Active Workflow Helper (with Undo/Redo history & debounced persistence)
  // ---------------------------------------------------------------------------
  const updateActiveWorkflow = useCallback(
    (updater: (prev: WorkflowGraph) => WorkflowGraph, immediateSync = false, recordHistory = true) => {
      setSaveStatus('saving');
      setWorkflows((prevList) =>
        prevList.map((w) => {
          if (w.id !== activeWorkflow.id) return w;
          const snapshotBefore = recordHistory ? (JSON.parse(JSON.stringify(w)) as WorkflowGraph) : null;
          const next = updater({
            ...w,
            version: w.version + 1,
            updatedAt: new Date().toISOString(),
          });
          if (snapshotBefore) {
            setUndoStack((prev) => [...prev.slice(-39), snapshotBefore]);
            setRedoStack([]);
          }
          if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
          if (immediateSync) {
            syncWorkflowToServer(next, true).catch(() => {});
          } else {
            saveDebounceRef.current = setTimeout(() => {
              syncWorkflowToServer(next, true).catch(() => {});
            }, 600);
          }
          return next;
        })
      );
    },
    [activeWorkflow.id, syncWorkflowToServer]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      const currentSnapshot = JSON.parse(JSON.stringify(activeWorkflow)) as WorkflowGraph;
      setRedoStack((r) => [...r.slice(-39), currentSnapshot]);
      setSaveStatus('saving');
      setWorkflows((list) => list.map((w) => (w.id === activeWorkflow.id ? previous : w)));
      syncWorkflowToServer(previous, true).catch(() => {});
      return prev.slice(0, -1);
    });
  }, [activeWorkflow, syncWorkflowToServer]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const nextState = prev[prev.length - 1];
      const currentSnapshot = JSON.parse(JSON.stringify(activeWorkflow)) as WorkflowGraph;
      setUndoStack((u) => [...u.slice(-39), currentSnapshot]);
      setSaveStatus('saving');
      setWorkflows((list) => list.map((w) => (w.id === activeWorkflow.id ? nextState : w)));
      syncWorkflowToServer(nextState, true).catch(() => {});
      return prev.slice(0, -1);
    });
  }, [activeWorkflow, syncWorkflowToServer]);

  // Global Studio Keyboard Shortcuts: Ctrl/Cmd+S (Save), Ctrl/Cmd+Z (Undo), Ctrl/Cmd+Shift+Z / Y (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.cm-editor')));

      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
        setSaveStatus('saving');
        void syncWorkflowToServer(activeWorkflow, true).then(() => {
          showToast('Workflow saved.');
        });
        return;
      }

      if (isEditingText) return;

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeWorkflow, handleRedo, handleUndo, showToast, syncWorkflowToServer]);

  // ---------------------------------------------------------------------------
  // Canvas Graph Actions
  // ---------------------------------------------------------------------------
  const addNodeToCanvas = useCallback(
    (type: WorkflowNodeType, position?: { x: number; y: number }) => {
      const entry = getNodeCatalogEntry(type);
      const count = activeWorkflow.nodes.length;
      const newNode: WorkflowNode = {
        id: `node_${type}_${Date.now().toString(36)}`,
        type,
        category: entry.category,
        label: entry.label,
        position: position || { x: 140 + (count % 5) * 260, y: 140 + Math.floor(count / 5) * 140 },
        config: JSON.parse(JSON.stringify(entry.defaultConfig)),
        retryPolicy: { maxRetries: 0, backoffMs: 500 },
        continueOnFail: false,
      };
      updateActiveWorkflow((wf) => ({ ...wf, nodes: [...wf.nodes, newNode] }), true);
      if (type !== 'sticky_note') {
        setSelectedNodeId(newNode.id);
      }
    },
    [activeWorkflow.nodes.length, updateActiveWorkflow]
  );

  const handleNodesPositionChange = useCallback(
    (updates: Array<{ id: string; position: { x: number; y: number } }>) => {
      const posMap = new Map(updates.map((u) => [u.id, u.position]));
      updateActiveWorkflow(
        (wf) => ({
          ...wf,
          nodes: wf.nodes.map((n) => (posMap.has(n.id) ? { ...n, position: posMap.get(n.id)! } : n)),
        }),
        false,
        false
      );
    },
    [updateActiveWorkflow]
  );

  const handleConnectEdge = useCallback(
    (edge: WorkflowEdge) => {
      updateActiveWorkflow((wf) => {
        const exists = wf.edges.some(
          (e) =>
            e.source === edge.source &&
            e.target === edge.target &&
            e.sourceHandle === edge.sourceHandle &&
            e.targetHandle === edge.targetHandle
        );
        if (exists) return wf;
        return { ...wf, edges: [...wf.edges, edge] };
      }, true);
    },
    [updateActiveWorkflow]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      updateActiveWorkflow((wf) => ({
        ...wf,
        edges: wf.edges.filter((e) => e.id !== edgeId),
      }));
    },
    [updateActiveWorkflow]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeId((prev) => (prev === nodeId ? null : prev));
      updateActiveWorkflow(
        (wf) => ({
          ...wf,
          nodes: wf.nodes.filter((n) => n.id !== nodeId),
          edges: wf.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
        }),
        true
      );
    },
    [updateActiveWorkflow]
  );

  const handleUpdateSticky = useCallback(
    (id: string, title: string, content: string) => {
      updateActiveWorkflow((wf) => ({
        ...wf,
        nodes: wf.nodes.map((n) =>
          n.id === id ? { ...n, config: { ...n.config, title, content } } : n
        ),
      }));
    },
    [updateActiveWorkflow]
  );

  // ---------------------------------------------------------------------------
  // Execution Runner (SSE Live Stream + Mandatory Google Workspace Confirmation)
  // ---------------------------------------------------------------------------
  const runWorkflowInternal = useCallback(
    async (
      triggerPayload?: Record<string, unknown>,
      triggerType = 'manual',
      options?: {
        workflowOverride?: WorkflowGraph;
        demoDryRun?: boolean;
        autoSelectNodeIdOnComplete?: string;
      }
    ) => {
      const targetWf = options?.workflowOverride || activeWorkflow;
      setIsExecuting(true);
      setNodeRunState({});
      setActiveEdgeIds(new Set());
      setEdgeItemCounts({});

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const wsToken = getWorkspaceAccessToken();
        if (wsToken) {
          headers['x-workspace-token'] = `Bearer ${wsToken}`;
        }

        const res = await fetch('/api/workflows/execute', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            workflow: targetWf,
            ownerId,
            triggerType,
            triggerPayload: triggerPayload || {},
            credentials,
            asyncMode: true,
            demoDryRun: Boolean(options?.demoDryRun),
          }),
        });

        const initData = (await res.json()) as {
          executionId?: string;
          error?: string;
          usage?: WorkspaceUsageRecord;
        };
        if (res.status === 402) {
          if (initData.usage) setWorkspaceUsage(initData.usage);
          setBillingOpen(true);
          throw new Error(initData.error || 'Monthly execution quota reached. Upgrade in Billing.');
        }
        if (!res.ok || !initData.executionId) {
          throw new Error(initData.error || 'Failed to launch execution');
        }

        // Open dedicated SSE stream for guaranteed event delivery
        const sse = new EventSource(`/api/executions/stream/${initData.executionId}`);
        sse.onmessage = (msg) => {
          try {
            const ev = JSON.parse(msg.data) as LiveExecutionEvent;
            handleTelemetryEvent(ev, targetWf.id);
            if (ev.type === 'execution:complete' || ev.type === 'execution:error') {
              sse.close();
              void refreshWorkspaceUsage();
              if (ev.type === 'execution:complete' && options?.autoSelectNodeIdOnComplete) {
                setSelectedNodeId(options.autoSelectNodeIdOnComplete);
              }
              showToast(
                ev.type === 'execution:complete'
                  ? options?.demoDryRun
                    ? `Demo pipeline completed in ${ev.durationMs ?? 0}ms — inspect the rendered Gmail confirmation output.`
                    : `Workflow completed in ${ev.durationMs ?? 0}ms.`
                  : `Execution failed: ${ev.error || 'See node inspector'}`
              );
            }
          } catch {
            // ignore
          }
        };
        sse.onerror = () => {
          sse.close();
          setIsExecuting(false);
        };
      } catch (err) {
        setIsExecuting(false);
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeWorkflow, credentials, handleTelemetryEvent, ownerId, refreshWorkspaceUsage, showToast]
  );

  const handleExecuteWorkflow = useCallback(
    (triggerPayload?: Record<string, unknown>, triggerType = 'manual') => {
      const mutations = detectMutatingWorkspaceActions(activeWorkflow.nodes);
      if (mutations.length > 0) {
        setPendingWorkspaceConfirm({
          mutations,
          onProceed: () => {
            setPendingWorkspaceConfirm(null);
            void runWorkflowInternal(triggerPayload, triggerType);
          },
        });
        return;
      }
      void runWorkflowInternal(triggerPayload, triggerType);
    },
    [activeWorkflow.nodes, runWorkflowInternal]
  );

  const handleRunDemoTest = useCallback(() => {
    let targetWf = activeWorkflow;
    const hasFormsDemo = targetWf.nodes.some((n) => n.type === 'google_forms_trigger');

    if (!hasFormsDemo) {
      const existingDemo = workflows.find((w) => w.nodes.some((n) => n.type === 'google_forms_trigger'));
      if (existingDemo) {
        targetWf = existingDemo;
        setActiveWorkflowId(existingDemo.id);
      } else {
        const freshDemo = createWorkflowFromTemplate(WORKFLOW_TEMPLATES[0], ownerId);
        targetWf = freshDemo;
        setWorkflows((prev) => [freshDemo, ...prev]);
        setActiveWorkflowId(freshDemo.id);
        syncWorkflowToServer(freshDemo, true).catch(() => {});
      }
    }

    const gmailNode = targetWf.nodes.find((n) => n.type === 'gmail_action');
    const hasGoogleAuth =
      hasWorkspaceToken || credentials.some((c) => c.type === 'oauth2' || c.type === 'smtp');
    const mutations = detectMutatingWorkspaceActions(targetWf.nodes);

    if (hasGoogleAuth && mutations.length > 0) {
      setPendingWorkspaceConfirm({
        mutations,
        onProceed: () => {
          setPendingWorkspaceConfirm(null);
          void runWorkflowInternal(undefined, 'demo_test', {
            workflowOverride: targetWf,
            demoDryRun: false,
            autoSelectNodeIdOnComplete: gmailNode?.id,
          });
        },
      });
      return;
    }

    void runWorkflowInternal(undefined, 'demo_test', {
      workflowOverride: targetWf,
      demoDryRun: !hasGoogleAuth,
      autoSelectNodeIdOnComplete: gmailNode?.id,
    });
  }, [
    activeWorkflow,
    credentials,
    hasWorkspaceToken,
    ownerId,
    runWorkflowInternal,
    syncWorkflowToServer,
    workflows,
  ]);

  const runTestStepInternal = useCallback(
    async (node: WorkflowNode, inputItems: ExecutionItem[]) => {
      setIsTestingStep(true);
      setNodeRunState((prev) => ({ ...prev, [node.id]: { status: 'running', itemCount: inputItems.length } }));
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const wsToken = getWorkspaceAccessToken();
        if (wsToken) {
          headers['x-workspace-token'] = `Bearer ${wsToken}`;
        }

        const nodeOutputs: Record<string, ExecutionItem[]> = {};
        const lineageById: Record<
          string,
          { nodeId: string; nodeLabel: string; parentNodeIds: string[]; outputItems: ExecutionItem[] }
        > = {};
        for (const l of Object.values(latestLogs)) {
          nodeOutputs[l.nodeLabel] = l.outputItems;
          const parentIds = activeWorkflow.edges
            .filter((e) => e.target === l.nodeId && e.targetHandle !== 'tool' && e.sourceHandle !== 'tool')
            .map((e) => e.source);
          lineageById[l.nodeId] = {
            nodeId: l.nodeId,
            nodeLabel: l.nodeLabel,
            parentNodeIds: parentIds,
            outputItems: l.outputItems,
          };
        }
        const incomingParent = activeWorkflow.edges.find(
          (e) => e.target === node.id && e.targetHandle !== 'tool' && e.sourceHandle !== 'tool'
        )?.source;

        const res = await fetch('/api/nodes/test-step', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            workflow: activeWorkflow,
            nodeId: node.id,
            ownerId,
            inputItems,
            nodeOutputs,
            lineageById,
            parentNodeId: incomingParent,
            credentials,
          }),
        });
        const log = (await res.json()) as NodeExecutionLog;
        setLatestLogs((prev) => ({ ...prev, [node.id]: log }));
        setNodeRunState((prev) => ({
          ...prev,
          [node.id]: {
            status: log.status,
            itemCount: log.outputItems.length,
            durationMs: log.durationMs,
            errorText: log.error,
          },
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setNodeRunState((prev) => ({ ...prev, [node.id]: { status: 'error', errorText: msg } }));
      } finally {
        setIsTestingStep(false);
      }
    },
    [activeWorkflow, credentials, latestLogs, ownerId]
  );

  const handleTestStep = useCallback(
    async (node: WorkflowNode, inputItems: ExecutionItem[]) => {
      const mutations = detectMutatingWorkspaceActions([node]);
      if (mutations.length > 0) {
        setPendingWorkspaceConfirm({
          mutations,
          onProceed: () => {
            setPendingWorkspaceConfirm(null);
            void runTestStepInternal(node, inputItems);
          },
        });
        return;
      }
      await runTestStepInternal(node, inputItems);
    },
    [runTestStepInternal]
  );

  // ---------------------------------------------------------------------------
  // Compute Upstream Input Items for Currently Inspected Node
  // ---------------------------------------------------------------------------
  const selectedNode = useMemo(
    () => activeWorkflow.nodes.find((n) => n.id === selectedNodeId) || null,
    [activeWorkflow.nodes, selectedNodeId]
  );

  const selectedUpstreamItems: ExecutionItem[] = useMemo(() => {
    if (!selectedNode) return [];
    const incomingEdges = activeWorkflow.edges.filter(
      (e) => e.target === selectedNode.id && e.targetHandle !== 'tool' && e.sourceHandle !== 'tool'
    );
    const items: ExecutionItem[] = [];
    for (const edge of incomingEdges) {
      const srcLog = latestLogs[edge.source];
      if (!srcLog) continue;
      if (srcLog.branchOutputs && edge.sourceHandle && srcLog.branchOutputs[edge.sourceHandle]) {
        items.push(...srcLog.branchOutputs[edge.sourceHandle]);
      } else {
        items.push(...srcLog.outputItems);
      }
    }
    return items;
  }, [activeWorkflow.edges, latestLogs, selectedNode]);

  // ---------------------------------------------------------------------------
  // Workflow CRUD, Templates, Import/Export, MCP Key Rotation
  // ---------------------------------------------------------------------------
  const handleCreateWorkflow = () => {
    const fresh: WorkflowGraph = {
      id: `wf_${Date.now().toString(36)}`,
      ownerId,
      name: `Untitled Workflow ${workflows.length + 1}`,
      description: 'New automation pipeline',
      active: false,
      version: 1,
      tags: ['custom'],
      nodes: [
        {
          id: `node_manual_${Date.now().toString(36)}`,
          type: 'manual_trigger',
          category: 'trigger',
          label: 'Manual Trigger',
          position: { x: 100, y: 180 },
          config: JSON.parse(JSON.stringify(getNodeCatalogEntry('manual_trigger').defaultConfig)),
          retryPolicy: { maxRetries: 0, backoffMs: 500 },
          continueOnFail: false,
        },
      ],
      edges: [],
      settings: { timezone: 'UTC', executionTimeoutMs: 60000, saveExecutionData: true },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setWorkflows((prev) => [fresh, ...prev]);
    setActiveWorkflowId(fresh.id);
    setSelectedNodeId(null);
    setNodeRunState({});
    setLatestLogs({});
    syncWorkflowToServer(fresh, true).catch(() => {});
  };

  const handleLoadTemplate = (tpl: WorkflowTemplate) => {
    const fresh = createWorkflowFromTemplate(tpl, ownerId);
    setWorkflows((prev) => [fresh, ...prev]);
    setActiveWorkflowId(fresh.id);
    setSelectedNodeId(null);
    setNodeRunState({});
    setLatestLogs({});
    syncWorkflowToServer(fresh, true).catch(() => {});
    showToast(`Loaded "${tpl.name}" blueprint.`);
  };

  const handleDeleteWorkflow = (id: string) => {
    if (workflows.length <= 1) return;
    const remaining = workflows.filter((w) => w.id !== id);
    setWorkflows(remaining);
    if (activeWorkflowId === id) {
      setActiveWorkflowId(remaining[0].id);
      setSelectedNodeId(null);
    }
    fetch(`/api/workflows/${encodeURIComponent(id)}?ownerId=${encodeURIComponent(ownerId)}`, {
      method: 'DELETE',
      headers: { 'x-owner-id': ownerId },
    }).catch(() => {});
    if (user?.emailVerified) {
      deleteWorkflowFromFirestore(id).catch(() => {});
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(activeWorkflow, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeWorkflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.kshriflow.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported Kshri Flow JSON.');
  };

  const handleExportN8nJson = () => {
    const n8nPayload = exportWorkflowToN8nJson(activeWorkflow);
    const blob = new Blob([JSON.stringify(n8nPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeWorkflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.n8n.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported n8n-compatible workflow JSON.');
  };

  const handleImportJson = (jsonText: string) => {
    try {
      const { workflow: imported, detectedFormat } = parseImportedWorkflowJson(jsonText, ownerId);
      setWorkflows((prev) => [imported, ...prev]);
      setActiveWorkflowId(imported.id);
      setSelectedNodeId(null);
      syncWorkflowToServer(imported, true).catch(() => {});
      showToast(
        detectedFormat === 'n8n'
          ? `Imported n8n workflow "${imported.name}" (${imported.nodes.length} nodes).`
          : `Imported "${imported.name}".`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to parse JSON.');
    }
  };

  const handleSelectPlan = async (plan: PlanTier) => {
    const res = await fetch('/api/billing/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerId, plan }),
    });
    const data = (await res.json()) as { usage?: WorkspaceUsageRecord; error?: string };
    if (!res.ok || !data.usage) {
      throw new Error(data.error || 'Failed to switch workspace plan.');
    }
    setWorkspaceUsage(data.usage);
    if (user?.emailVerified) {
      updateUserBillingInFirestore(
        data.usage.plan,
        data.usage.executionsThisMonth,
        data.usage.billingPeriod
      ).catch(() => {});
    }
    showToast(`Workspace upgraded to ${plan.toUpperCase()} plan.`);
  };

  const handleRotateMcpKey = async (serverId: string): Promise<string | null> => {
    try {
      const res = await fetch(`/api/mcp/server/${serverId}/rotate-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerId }),
      });
      const data = (await res.json()) as { endpoint?: McpEndpointRecord; plaintextApiKey?: string };
      if (!res.ok || !data.endpoint || !data.plaintextApiKey) return null;
      setMcpEndpoints((prev) => prev.map((e) => (e.id === serverId ? data.endpoint! : e)));
      setGeneratedMcpKeys((prev) => ({ ...prev, [serverId]: data.plaintextApiKey! }));
      if (user?.emailVerified) {
        saveMcpEndpointToFirestore(data.endpoint).catch(() => {});
      }
      return data.plaintextApiKey;
    } catch {
      return null;
    }
  };

  const handleStartWebhookListen = async (hookPath: string) => {
    await syncWorkflowToServer(activeWorkflow, false);
    const res = await fetch('/api/webhooks/listen-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflowId: activeWorkflow.id, path: hookPath }),
    });
    if (res.ok) {
      setIsListeningWebhook(true);
      showToast(`Listening on /api/webhooks/${activeWorkflow.id}/${hookPath} for 2 minutes.`);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0B0F17] text-[#E6EDF7] overflow-hidden">
      <TopNavBar
        workflows={workflows}
        activeWorkflow={activeWorkflow}
        onSelectWorkflow={(id) => {
          setActiveWorkflowId(id);
          setSelectedNodeId(null);
          setNodeRunState({});
          setLatestLogs({});
          setUndoStack([]);
          setRedoStack([]);
        }}
        onCreateWorkflow={handleCreateWorkflow}
        onDeleteWorkflow={handleDeleteWorkflow}
        onRenameWorkflow={(name) => updateActiveWorkflow((wf) => ({ ...wf, name }), true)}
        onToggleActive={async () => {
          const nextActive = !activeWorkflow.active;
          const candidate: WorkflowGraph = {
            ...activeWorkflow,
            active: nextActive,
            version: activeWorkflow.version + 1,
            updatedAt: new Date().toISOString(),
          };
          const ok = await syncWorkflowToServer(candidate, true);
          if (!ok) return;
          setWorkflows((prev) => prev.map((w) => (w.id === candidate.id ? candidate : w)));
          showToast(
            nextActive
              ? 'Workflow armed: Webhooks, Cron schedules, and MCP Server endpoints are live.'
              : 'Workflow disarmed.'
          );
        }}
        onExecuteWorkflow={() => handleExecuteWorkflow()}
        isExecuting={isExecuting}
        onOpenVault={() => setVaultOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenMcpHub={() => {
          syncWorkflowToServer(activeWorkflow, false).catch(() => {});
          setMcpOpen(true);
        }}
        onOpenBilling={() => {
          void refreshWorkspaceUsage();
          setBillingOpen(true);
        }}
        onExportJson={handleExportJson}
        onExportN8nJson={handleExportN8nJson}
        onImportJson={handleImportJson}
        user={user}
        hasWorkspaceToken={hasWorkspaceToken}
        onOpenAuth={() => setAuthOpen(true)}
        onSignOut={() => {
          signOutUser().catch(() => {});
          setHasWorkspaceToken(false);
          showToast('Signed out.');
        }}
        credentialCount={credentials.length}
        executionCount={executions.length}
        workspaceUsage={workspaceUsage}
        saveStatus={saveStatus}
      />

      {/* 3-Pane Studio Workspace */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        <LeftSidebar
          onAddNode={(type) => addNodeToCanvas(type)}
          onLoadTemplate={handleLoadTemplate}
        />

        <ErrorBoundary>
          <WorkflowCanvas
            workflow={activeWorkflow}
            selectedNodeId={selectedNodeId}
            nodeRunState={nodeRunState}
            activeEdgeIds={activeEdgeIds}
            edgeItemCounts={edgeItemCounts}
            latestLogs={latestLogs}
            onSelectNode={setSelectedNodeId}
            onNodesPositionChange={handleNodesPositionChange}
            onConnectEdge={handleConnectEdge}
            onDeleteEdge={handleDeleteEdge}
            onDeleteNode={handleDeleteNode}
            onDropNewNode={(type, pos) => addNodeToCanvas(type, pos)}
            onAutoLayout={() =>
              updateActiveWorkflow(
                (wf) => ({ ...wf, nodes: computeAutoLayout(wf.nodes, wf.edges) }),
                true
              )
            }
            onClearRunState={() => {
              setNodeRunState({});
              setActiveEdgeIds(new Set());
              setEdgeItemCounts({});
              setLatestLogs({});
            }}
            onUpdateSticky={handleUpdateSticky}
            onOpenChatPreview={() => setChatOpen(true)}
            onRunDemoTest={handleRunDemoTest}
            isExecuting={isExecuting}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
        </ErrorBoundary>

        {selectedNode && selectedNode.type !== 'sticky_note' && (
          <NodeInspectorDrawer
            workflow={activeWorkflow}
            node={selectedNode}
            credentials={credentials}
            upstreamItems={selectedUpstreamItems}
            allNodeLogs={latestLogs}
            latestLog={latestLogs[selectedNode.id]}
            ownerId={ownerId}
            hasWorkspaceToken={hasWorkspaceToken}
            onUpdateNode={(updated) =>
              updateActiveWorkflow((wf) => ({
                ...wf,
                nodes: wf.nodes.map((n) => (n.id === updated.id ? updated : n)),
              }))
            }
            onUpdateVariables={(variables) =>
              updateActiveWorkflow((wf) => ({
                ...wf,
                settings: { ...wf.settings, variables },
              }))
            }
            onTestStep={handleTestStep}
            onInjectNodeLog={(log) => {
              setLatestLogs((prev) => ({ ...prev, [log.nodeId]: log }));
              setNodeRunState((prev) => ({
                ...prev,
                [log.nodeId]: {
                  status: log.status,
                  itemCount: log.outputItems.length,
                  durationMs: log.durationMs,
                },
              }));
            }}
            isTestingStep={isTestingStep}
            onClose={() => setSelectedNodeId(null)}
            onOpenVault={() => setVaultOpen(true)}
            onOpenAuth={() => setAuthOpen(true)}
            onStartWebhookListen={handleStartWebhookListen}
            isListeningWebhook={isListeningWebhook}
            mcpEndpoints={mcpEndpoints}
            generatedMcpKeys={generatedMcpKeys}
            onRotateMcpKey={handleRotateMcpKey}
            onOpenMcpHub={() => {
              syncWorkflowToServer(activeWorkflow, false).catch(() => {});
              setMcpOpen(true);
            }}
            onOpenBilling={() => {
              void refreshWorkspaceUsage();
              setBillingOpen(true);
            }}
          />
        )}

        <ChatTriggerDrawer
          open={chatOpen}
          onClose={() => setChatOpen(false)}
          workflow={activeWorkflow}
          ownerId={ownerId}
        />
      </div>

      {/* Transient Notification Toast */}
      {toastMessage && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[#131926] border border-[#00E5FF]/50 shadow-xl text-xs font-medium text-[#E6EDF7]">
          {toastMessage}
        </div>
      )}

      {/* Modals */}
      <CredentialVaultModal
        open={vaultOpen}
        onClose={() => setVaultOpen(false)}
        credentials={credentials}
        ownerId={ownerId}
        user={user}
        hasWorkspaceToken={hasWorkspaceToken}
        onCreateCredential={async (cred) => {
          setCredentials((prev) => [cred, ...prev.filter((c) => c.id !== cred.id)]);
          if (user?.emailVerified) {
            await saveCredentialToFirestore(cred);
          }
          showToast(`Encrypted credential "${cred.name}" stored in Vault.`);
        }}
        onDeleteCredential={async (id) => {
          setCredentials((prev) => prev.filter((c) => c.id !== id));
          if (user?.emailVerified) {
            await deleteCredentialFromFirestore(id);
          }
          showToast('Credential deleted from Vault.');
        }}
        onGoogleAccountConnected={(u, hasWs) => {
          setUser(u);
          setHasWorkspaceToken(hasWs);
          showToast(`Google Account (${u.email || 'Workspace'}) connected for Forms, Gmail & Sheets.`);
        }}
      />

      <ExecutionHistoryModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        executions={executions}
        onReplayExecution={(exec) => {
          const targetWf = workflows.find((w) => w.id === exec.workflowId);
          if (targetWf && targetWf.id !== activeWorkflow.id) {
            setActiveWorkflowId(targetWf.id);
          }
          handleExecuteWorkflow(exec.triggerPayload, `replay:${exec.triggerType}`);
        }}
      />

      <McpEndpointsModal
        open={mcpOpen}
        onClose={() => setMcpOpen(false)}
        endpoints={mcpEndpoints}
        generatedKeys={generatedMcpKeys}
        ownerId={ownerId}
        onRotateKey={handleRotateMcpKey}
      />

      <BillingModal
        open={billingOpen}
        onClose={() => setBillingOpen(false)}
        usage={workspaceUsage}
        onSelectPlan={handleSelectPlan}
      />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        user={user}
        hasWorkspaceToken={hasWorkspaceToken}
        onAuthUpdated={(u, hasWs) => {
          setUser(u);
          setHasWorkspaceToken(hasWs);
          const wsToken = getWorkspaceAccessToken();
          if (hasWs && wsToken) {
            fetch('/api/oauth/google/session', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-workspace-token': `Bearer ${wsToken}`,
              },
              body: JSON.stringify({
                ownerId: u.uid,
                email: u.email || 'Google Workspace',
              }),
            })
              .then((r) => r.json())
              .then((d: { credential?: CredentialRecord }) => {
                if (d.credential) {
                  setCredentials((prev) => [d.credential!, ...prev.filter((c) => c.id !== d.credential!.id)]);
                  if (u.emailVerified) {
                    saveCredentialToFirestore(d.credential).catch(() => {});
                  }
                }
              })
              .catch(() => {});
          }
          showToast(hasWs ? 'Signed in & Google Workspace connected.' : 'Signed in to Kshri Flow.');
        }}
      />

      <WorkspaceConfirmModal
        open={Boolean(pendingWorkspaceConfirm)}
        mutations={pendingWorkspaceConfirm?.mutations || []}
        onConfirm={() => pendingWorkspaceConfirm?.onProceed()}
        onCancel={() => setPendingWorkspaceConfirm(null)}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudioApp />
    </ErrorBoundary>
  );
}
