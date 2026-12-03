import { getNodeCatalogEntry } from '../shared/nodeCatalog';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeType } from '../shared/types';

const KSHRI_TO_N8N_TYPE: Record<WorkflowNodeType, string> = {
  manual_trigger: 'n8n-nodes-base.manualTrigger',
  webhook_trigger: 'n8n-nodes-base.webhook',
  schedule_trigger: 'n8n-nodes-base.scheduleTrigger',
  google_forms_trigger: 'n8n-nodes-base.googleFormsTrigger',
  chat_trigger: '@n8n/n8n-nodes-langchain.chatTrigger',
  mcp_server_trigger: '@n8n/n8n-nodes-langchain.mcpTrigger',
  if_condition: 'n8n-nodes-base.if',
  switch_router: 'n8n-nodes-base.switch',
  filter_items: 'n8n-nodes-base.filter',
  set_fields: 'n8n-nodes-base.set',
  merge_data: 'n8n-nodes-base.merge',
  split_out: 'n8n-nodes-base.splitOut',
  aggregate_items: 'n8n-nodes-base.aggregate',
  loop_over_items: 'n8n-nodes-base.splitInBatches',
  wait_delay: 'n8n-nodes-base.wait',
  code_js: 'n8n-nodes-base.code',
  http_request: 'n8n-nodes-base.httpRequest',
  gmail_action: 'n8n-nodes-base.gmail',
  google_sheets_action: 'n8n-nodes-base.googleSheets',
  google_drive_action: 'n8n-nodes-base.googleDrive',
  google_calendar_action: 'n8n-nodes-base.googleCalendar',
  slack_discord_telegram: 'n8n-nodes-base.slack',
  smtp_email: 'n8n-nodes-base.emailSend',
  database_query: 'n8n-nodes-base.postgres',
  ai_agent: '@n8n/n8n-nodes-langchain.agent',
  llm_chain: '@n8n/n8n-nodes-langchain.chainLlm',
  vector_store_rag: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
  mcp_client_tool: '@n8n/n8n-nodes-langchain.mcpClientTool',
  sticky_note: 'n8n-nodes-base.stickyNote',
};

function mapN8nTypeToKshri(n8nType: string): WorkflowNodeType {
  const lower = String(n8nType || '').toLowerCase();
  for (const [kshriType, mapped] of Object.entries(KSHRI_TO_N8N_TYPE)) {
    if (mapped.toLowerCase() === lower) {
      return kshriType as WorkflowNodeType;
    }
  }
  if (lower.includes('manualtrigger')) return 'manual_trigger';
  if (lower.includes('webhook')) return 'webhook_trigger';
  if (lower.includes('schedule') || lower.includes('cron')) return 'schedule_trigger';
  if (lower.includes('googleform')) return 'google_forms_trigger';
  if (lower.includes('chattrigger')) return 'chat_trigger';
  if (lower.includes('mcptrigger') || lower.includes('mcpserver')) return 'mcp_server_trigger';
  if (lower.includes('mcpclient') || lower.includes('mcptool')) return 'mcp_client_tool';
  if (lower.endsWith('.if')) return 'if_condition';
  if (lower.includes('switch')) return 'switch_router';
  if (lower.includes('filter')) return 'filter_items';
  if (lower.endsWith('.set') || lower.includes('editfields')) return 'set_fields';
  if (lower.includes('merge')) return 'merge_data';
  if (lower.includes('splitout') || lower.includes('itemlists')) return 'split_out';
  if (lower.includes('aggregate')) return 'aggregate_items';
  if (lower.includes('splitinbatches') || lower.includes('loop')) return 'loop_over_items';
  if (lower.includes('wait')) return 'wait_delay';
  if (lower.includes('code') || lower.includes('function')) return 'code_js';
  if (lower.includes('httprequest')) return 'http_request';
  if (lower.includes('gmail')) return 'gmail_action';
  if (lower.includes('googlesheets')) return 'google_sheets_action';
  if (lower.includes('googledrive')) return 'google_drive_action';
  if (lower.includes('googlecalendar')) return 'google_calendar_action';
  if (lower.includes('slack') || lower.includes('discord') || lower.includes('telegram')) {
    return 'slack_discord_telegram';
  }
  if (lower.includes('emailsend') || lower.includes('smtp')) return 'smtp_email';
  if (lower.includes('postgres') || lower.includes('supabase') || lower.includes('mysql')) {
    return 'database_query';
  }
  if (lower.includes('agent')) return 'ai_agent';
  if (lower.includes('chainllm') || lower.includes('openai') || lower.includes('gemini')) return 'llm_chain';
  if (lower.includes('vectorstore')) return 'vector_store_rag';
  if (lower.includes('stickynote')) return 'sticky_note';
  return 'http_request';
}

export interface N8nWorkflowExport {
  name: string;
  active: boolean;
  nodes: Array<{
    id: string;
    name: string;
    type: string;
    typeVersion: number;
    position: [number, number];
    parameters: Record<string, unknown>;
    continueOnFail?: boolean;
    retryOnFail?: boolean;
    maxTries?: number;
    waitBetweenTries?: number;
  }>;
  connections: Record<
    string,
    Record<string, Array<Array<{ node: string; type: string; index: number }>>>
  >;
  settings: {
    executionOrder: 'v1';
    timezone: string;
    executionTimeout: number;
    saveDataSuccessExecution: 'all' | 'none';
  };
  tags: Array<{ name: string }>;
  meta: {
    exportedFrom: 'Kshri Flow';
    kshriFlowVersion: '1.0.0';
    originalWorkflowId: string;
  };
}

/**
 * Exports a Kshri Flow workflow in standard n8n-compatible JSON structure
 * (with `nodes[]` using `[x, y]` positions and `connections{}` adjacency map).
 */
export function exportWorkflowToN8nJson(workflow: WorkflowGraph): N8nWorkflowExport {
  const idToUniqueName = new Map<string, string>();
  const usedNames = new Set<string>();

  for (const node of workflow.nodes) {
    let candidate = (node.label || node.id).trim();
    let suffix = 2;
    while (usedNames.has(candidate)) {
      candidate = `${node.label} ${suffix++}`;
    }
    usedNames.add(candidate);
    idToUniqueName.set(node.id, candidate);
  }

  const n8nNodes = workflow.nodes.map((n) => ({
    id: n.id,
    name: idToUniqueName.get(n.id) || n.label,
    type: KSHRI_TO_N8N_TYPE[n.type] || 'n8n-nodes-base.noOp',
    typeVersion: 1,
    position: [Math.round(n.position.x), Math.round(n.position.y)] as [number, number],
    parameters: { ...(n.config || {}) },
    ...(n.continueOnFail ? { continueOnFail: true } : {}),
    ...(n.retryPolicy?.maxRetries > 0
      ? {
          retryOnFail: true,
          maxTries: n.retryPolicy.maxRetries + 1,
          waitBetweenTries: n.retryPolicy.backoffMs || 500,
        }
      : {}),
  }));

  const connections: N8nWorkflowExport['connections'] = {};
  for (const edge of workflow.edges) {
    const sourceName = idToUniqueName.get(edge.source);
    const targetName = idToUniqueName.get(edge.target);
    if (!sourceName || !targetName) continue;

    const isTool = edge.sourceHandle === 'tool' || edge.targetHandle === 'tool';
    const connType = isTool ? 'ai_tool' : 'main';
    let branchIdx = 0;
    if (edge.sourceHandle === 'false' || edge.sourceHandle === 'done' || edge.sourceHandle === 'case_1') {
      branchIdx = 1;
    } else if (edge.sourceHandle === 'case_2') {
      branchIdx = 2;
    } else if (edge.sourceHandle === 'default') {
      branchIdx = 3;
    }

    if (!connections[sourceName]) connections[sourceName] = {};
    if (!connections[sourceName][connType]) connections[sourceName][connType] = [];
    while (connections[sourceName][connType].length <= branchIdx) {
      connections[sourceName][connType].push([]);
    }
    connections[sourceName][connType][branchIdx].push({
      node: targetName,
      type: connType,
      index: 0,
    });
  }

  return {
    name: workflow.name,
    active: workflow.active,
    nodes: n8nNodes,
    connections,
    settings: {
      executionOrder: 'v1',
      timezone: workflow.settings?.timezone || 'UTC',
      executionTimeout: Math.round((workflow.settings?.executionTimeoutMs || 60000) / 1000),
      saveDataSuccessExecution: workflow.settings?.saveExecutionData ? 'all' : 'none',
    },
    tags: (workflow.tags || []).map((name) => ({ name })),
    meta: {
      exportedFrom: 'Kshri Flow',
      kshriFlowVersion: '1.0.0',
      originalWorkflowId: workflow.id,
    },
  };
}

/**
 * Parses EITHER a native Kshri Flow JSON (`nodes[]` + `edges[]`)
 * OR a standard n8n workflow JSON (`nodes[]` + `connections{}` object)
 * into a deterministic Kshri Flow DAG workflow.
 */
export function parseImportedWorkflowJson(
  jsonText: string,
  ownerId: string
): { workflow: WorkflowGraph; detectedFormat: 'kshriflow' | 'n8n' } {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid JSON: expected a workflow object.');
  }

  // 1. Native Kshri Flow JSON format
  if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
    const rawSettings = (parsed.settings || {}) as Record<string, unknown>;
    const workflow: WorkflowGraph = {
      id: `wf_imp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      ownerId,
      name: String(parsed.name || 'Imported Workflow').slice(0, 160),
      description: String(parsed.description || '').slice(0, 1000),
      active: false,
      version: 1,
      tags: Array.isArray(parsed.tags)
        ? parsed.tags
            .map((t) => (typeof t === 'object' && t && 'name' in t ? String((t as { name: unknown }).name) : String(t)))
            .slice(0, 10)
        : ['imported'],
      nodes: parsed.nodes as WorkflowNode[],
      edges: parsed.edges as WorkflowEdge[],
      settings: {
        timezone: String(rawSettings.timezone || 'UTC'),
        executionTimeoutMs: Number(rawSettings.executionTimeoutMs || 60000),
        saveExecutionData: Boolean(rawSettings.saveExecutionData ?? true),
        ...(rawSettings.variables && typeof rawSettings.variables === 'object'
          ? { variables: rawSettings.variables as Record<string, string> }
          : {}),
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return { workflow, detectedFormat: 'kshriflow' };
  }

  // 2. Standard n8n JSON format (`nodes[]` + `connections{}`)
  if (Array.isArray(parsed.nodes) && parsed.connections && typeof parsed.connections === 'object') {
    const rawNodes = parsed.nodes as Array<Record<string, unknown>>;
    const nameToNode = new Map<string, WorkflowNode>();
    const convertedNodes: WorkflowNode[] = [];

    rawNodes.forEach((rn, idx) => {
      const kshriType = mapN8nTypeToKshri(String(rn.type || ''));
      const catalog = getNodeCatalogEntry(kshriType);
      const posArr = Array.isArray(rn.position) ? rn.position : [140 + idx * 260, 180];
      const nodeName = String(rn.name || catalog.label).slice(0, 120);
      const nodeId =
        typeof rn.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(rn.id)
          ? rn.id
          : `node_${kshriType}_${idx}_${Date.now().toString(36)}`;

      const rawParams =
        rn.parameters && typeof rn.parameters === 'object'
          ? (rn.parameters as Record<string, unknown>)
          : {};

      const mergedConfig: Record<string, unknown> = {
        ...JSON.parse(JSON.stringify(catalog.defaultConfig)),
        ...rawParams,
      };

      const wfNode: WorkflowNode = {
        id: nodeId,
        type: kshriType,
        category: catalog.category,
        label: nodeName,
        position: {
          x: Number(posArr[0] ?? 140 + idx * 260),
          y: Number(posArr[1] ?? 180),
        },
        config: mergedConfig,
        retryPolicy: {
          maxRetries: rn.retryOnFail ? Math.max(0, Math.min(Number(rn.maxTries || 2) - 1, 3)) : 0,
          backoffMs: Number(rn.waitBetweenTries || 500),
        },
        continueOnFail: Boolean(rn.continueOnFail),
      };

      convertedNodes.push(wfNode);
      nameToNode.set(nodeName, wfNode);
    });

    const convertedEdges: WorkflowEdge[] = [];
    const rawConns = parsed.connections as Record<
      string,
      Record<string, Array<Array<{ node?: string; type?: string; index?: number }>>>
    >;

    let edgeCounter = 0;
    for (const [sourceName, portMap] of Object.entries(rawConns)) {
      const sourceNode = nameToNode.get(sourceName);
      if (!sourceNode || !portMap || typeof portMap !== 'object') continue;

      for (const [portType, outputs] of Object.entries(portMap)) {
        if (!Array.isArray(outputs)) continue;
        outputs.forEach((targets, outputIdx) => {
          if (!Array.isArray(targets)) return;
          for (const targetEntry of targets) {
            const targetNode = targetEntry?.node ? nameToNode.get(targetEntry.node) : undefined;
            if (!targetNode) continue;

            let sourceHandle = 'main';
            let targetHandle = 'main';
            if (portType === 'ai_tool' || sourceNode.type === 'mcp_client_tool') {
              sourceHandle = 'tool';
              targetHandle = 'tool';
            } else if (sourceNode.type === 'if_condition') {
              sourceHandle = outputIdx === 1 ? 'false' : 'true';
            } else if (sourceNode.type === 'loop_over_items') {
              sourceHandle = outputIdx === 1 ? 'done' : 'loop';
            } else if (sourceNode.type === 'switch_router') {
              sourceHandle = outputIdx === 0 ? 'case_0' : outputIdx === 1 ? 'case_1' : outputIdx === 2 ? 'case_2' : 'default';
            }

            convertedEdges.push({
              id: `edge_n8n_${++edgeCounter}_${sourceNode.id}_${targetNode.id}`,
              source: sourceNode.id,
              sourceHandle,
              target: targetNode.id,
              targetHandle,
            });
          }
        });
      }
    }

    const rawSettings = (parsed.settings || {}) as Record<string, unknown>;
    const rawTags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((t) => (typeof t === 'object' && t && 'name' in t ? String((t as { name: unknown }).name) : String(t)))
          .slice(0, 10)
      : ['n8n-import'];

    const workflow: WorkflowGraph = {
      id: `wf_n8n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      ownerId,
      name: String(parsed.name || 'Imported n8n Workflow').slice(0, 160),
      description: 'Imported from n8n workflow JSON into Kshri Flow.',
      active: false,
      version: 1,
      tags: rawTags.length > 0 ? rawTags : ['n8n-import'],
      nodes: convertedNodes,
      edges: convertedEdges,
      settings: {
        timezone: String(rawSettings.timezone || 'UTC'),
        executionTimeoutMs: Number(rawSettings.executionTimeout || 60) * 1000,
        saveExecutionData: rawSettings.saveDataSuccessExecution !== 'none',
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    return { workflow, detectedFormat: 'n8n' };
  }

  throw new Error('Unrecognized JSON format. Expected Kshri Flow (nodes[] + edges[]) or n8n (nodes[] + connections{}).');
}
