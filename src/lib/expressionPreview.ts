import type { ExecutionItem, NodeExecutionLog, WorkflowGraph } from '../shared/types';

export interface PreviewEvalContext {
  upstreamItems: ExecutionItem[];
  allNodeLogs: Record<string, NodeExecutionLog>;
  workflow: WorkflowGraph;
  currentNodeId: string;
  itemIndex?: number;
}

export interface PreviewEvalResult {
  hasExpression: boolean;
  ok: boolean;
  preview: string;
  error?: string;
}

function extractPrimaryPairedIndex(
  pairedItem: ExecutionItem['pairedItem'],
  fallback: number
): number {
  if (!pairedItem) return fallback;
  if (Array.isArray(pairedItem)) {
    return typeof pairedItem[0]?.item === 'number' ? pairedItem[0].item : fallback;
  }
  return typeof pairedItem.item === 'number' ? pairedItem.item : fallback;
}

/**
 * Walks pairedItem lineage backwards across upstream executed logs in the browser
 * so `$("Earlier Node").item.json.*` matches the exact server-side pairedItem resolution.
 */
function resolvePairedAncestorClient(
  targetLabel: string,
  ctx: PreviewEvalContext,
  itemIndex: number
): ExecutionItem | undefined {
  const logsByLabel: Record<string, NodeExecutionLog> = {};
  for (const log of Object.values(ctx.allNodeLogs)) {
    logsByLabel[log.nodeLabel] = log;
  }
  const targetLog = logsByLabel[targetLabel];
  if (!targetLog || targetLog.outputItems.length === 0) return undefined;

  const incomingEdges = ctx.workflow.edges.filter(
    (e) => e.target === ctx.currentNodeId && e.targetHandle !== 'tool' && e.sourceHandle !== 'tool'
  );
  const startParent = incomingEdges[0]?.source;
  if (startParent) {
    const currentItem = ctx.upstreamItems[itemIndex];
    let cursorNodeId: string | undefined = startParent;
    let cursorIdx = extractPrimaryPairedIndex(currentItem?.pairedItem, itemIndex);
    const visited = new Set<string>();

    while (cursorNodeId && !visited.has(cursorNodeId)) {
      visited.add(cursorNodeId);
      const log = ctx.allNodeLogs[cursorNodeId];
      if (!log) break;
      const matched = log.outputItems[cursorIdx] || log.outputItems[0];
      if (log.nodeLabel === targetLabel) {
        return matched;
      }
      const parentEdge = ctx.workflow.edges.find(
        (e) => e.target === cursorNodeId && e.targetHandle !== 'tool' && e.sourceHandle !== 'tool'
      );
      if (!parentEdge || !matched) break;
      cursorIdx = extractPrimaryPairedIndex(matched.pairedItem, cursorIdx);
      cursorNodeId = parentEdge.source;
    }
  }

  return targetLog.outputItems[itemIndex] || targetLog.outputItems[0];
}

function evalSingleClientExpression(expr: string, ctx: PreviewEvalContext): unknown {
  const trimmed = expr.trim();
  if (!trimmed) return '';

  const items = ctx.upstreamItems.length > 0 ? ctx.upstreamItems : [{ json: {} }];
  const itemIdx = Math.max(0, Math.min(ctx.itemIndex ?? 0, items.length - 1));
  const currentItem = items[itemIdx] || { json: {} };

  const $node: Record<
    string,
    {
      json: Record<string, unknown>;
      binary?: ExecutionItem['binary'];
      pairedItem?: ExecutionItem['pairedItem'];
      item: ExecutionItem;
      items: ExecutionItem[];
    }
  > = {};

  for (const log of Object.values(ctx.allNodeLogs)) {
    const matched = resolvePairedAncestorClient(log.nodeLabel, ctx, itemIdx) || log.outputItems[0] || { json: {} };
    $node[log.nodeLabel] = {
      json: matched.json || {},
      binary: matched.binary,
      pairedItem: matched.pairedItem,
      item: matched,
      items: log.outputItems || [],
    };
  }

  const $selector = (label: string) => {
    const entry = $node[label];
    const list = entry?.items || [];
    const paired = entry?.item || list[0] || { json: {} };
    return {
      item: paired,
      first: () => list[0] || { json: {} },
      last: () => list[list.length - 1] || { json: {} },
      all: () => list,
      itemMatching: (idx: number) => list[idx] || { json: {} },
      isExecuted: Boolean(entry && list.length > 0),
    };
  };

  const nowIso = new Date().toISOString();
  const safeEnv: Record<string, string> = {
    NODE_ENV: 'production',
    APP_URL: typeof window !== 'undefined' ? window.location.origin : '',
    TZ: ctx.workflow.settings?.timezone || 'UTC',
    KSHRI_FLOW_VERSION: '1.0.0',
  };

  const $input = {
    all: () => items,
    first: () => items[0] || { json: {} },
    last: () => items[items.length - 1] || { json: {} },
    item: currentItem,
  };

  const fn = new Function(
    '$json',
    '$binary',
    '$itemIndex',
    '$items',
    '$input',
    '$node',
    '$',
    '$now',
    '$today',
    '$env',
    '$vars',
    `"use strict"; return (${trimmed});`
  );

  return fn(
    currentItem.json || {},
    currentItem.binary || {},
    itemIdx,
    items,
    $input,
    $node,
    $selector,
    nowIso,
    nowIso.slice(0, 10),
    safeEnv,
    ctx.workflow.settings?.variables || {}
  );
}

/**
 * Evaluates an n8n `{{ ... }}` expression template synchronously for live green preview
 * directly beneath Node Inspector parameter inputs.
 */
export function evaluateExpressionPreview(
  template: string,
  ctx: PreviewEvalContext
): PreviewEvalResult {
  if (typeof template !== 'string' || !template.includes('{{')) {
    return { hasExpression: false, ok: true, preview: template || '' };
  }

  try {
    const wholeMatch = template.match(/^\s*\{\{([\s\S]+?)\}\}\s*$/);
    if (wholeMatch) {
      const val = evalSingleClientExpression(wholeMatch[1], ctx);
      const formatted =
        val === undefined
          ? 'undefined'
          : val === null
            ? 'null'
            : typeof val === 'object'
              ? JSON.stringify(val)
              : String(val);
      return { hasExpression: true, ok: true, preview: formatted };
    }

    const rendered = template.replace(/\{\{([\s\S]+?)\}\}/g, (_match, expr: string) => {
      const val = evalSingleClientExpression(expr, ctx);
      if (val === undefined || val === null) return '';
      if (typeof val === 'object') return JSON.stringify(val);
      return String(val);
    });

    return { hasExpression: true, ok: true, preview: rendered };
  } catch (err) {
    return {
      hasExpression: true,
      ok: false,
      preview: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
