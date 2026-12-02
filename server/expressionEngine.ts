import vm from 'vm';
import type { ExecutionItem, PairedItemRef } from '../src/shared/types';

export interface NodeLineageRecord {
  nodeId: string;
  nodeLabel: string;
  parentNodeIds: string[];
  outputItems: ExecutionItem[];
}

export interface ExpressionContext {
  $json: Record<string, unknown>;
  $binary?: Record<string, { mimeType: string; data: string; fileName?: string }>;
  $items: ExecutionItem[];
  $itemIndex: number;
  currentNodeId?: string;
  parentNodeId?: string;
  lineageById?: Record<string, NodeLineageRecord>;
  nodeOutputs: Record<string, ExecutionItem[]>;
  $now: string;
  $today: string;
  $vars: Record<string, string>;
}

const VM_TIMEOUT_MS = 1000;

/**
 * Safe, strictly allowlisted non-secret environment variables exposed to `$env`.
 * Never exposes API keys, encryption keys, or database credentials.
 */
function getSafeEnv(): Record<string, string> {
  return {
    NODE_ENV: process.env.NODE_ENV || 'development',
    APP_URL: process.env.APP_URL || '',
    TZ: process.env.TZ || 'UTC',
    STORAGE_DRIVER: process.env.STORAGE_DRIVER || 'file',
    KSHRI_FLOW_VERSION: '1.0.0',
  };
}

function clonePlain<T>(val: T): T {
  if (val === undefined) return undefined as T;
  return JSON.parse(JSON.stringify(val)) as T;
}

function extractPrimaryPairedIndex(pairedItem: ExecutionItem['pairedItem'], fallbackIndex: number): number {
  if (!pairedItem) return fallbackIndex;
  if (Array.isArray(pairedItem)) {
    return typeof pairedItem[0]?.item === 'number' ? pairedItem[0].item : fallbackIndex;
  }
  return typeof pairedItem.item === 'number' ? pairedItem.item : fallbackIndex;
}

/**
 * Walks backwards through `pairedItem` references from the current node's item
 * to find the exact matching item in an earlier ancestor node (`$("Node Label").item`).
 */
export function resolvePairedAncestorItem(
  targetNodeLabel: string,
  ctx: ExpressionContext
): ExecutionItem | undefined {
  const targetItems = ctx.nodeOutputs[targetNodeLabel];
  if (!targetItems || targetItems.length === 0) return undefined;

  // Walk lineage graph backward from parentNodeId using pairedItem chain
  const lineageById = ctx.lineageById;
  if (lineageById && ctx.parentNodeId) {
    const currentItem = ctx.$items[ctx.$itemIndex];
    let cursorNodeId: string | undefined = ctx.parentNodeId;
    let cursorItemIdx = extractPrimaryPairedIndex(currentItem?.pairedItem, ctx.$itemIndex);
    const visited = new Set<string>();

    while (cursorNodeId && !visited.has(cursorNodeId)) {
      visited.add(cursorNodeId);
      const rec: NodeLineageRecord | undefined = lineageById[cursorNodeId];
      if (!rec) break;

      const matched = rec.outputItems[cursorItemIdx] || rec.outputItems[0];
      if (rec.nodeLabel === targetNodeLabel) {
        return matched;
      }

      const nextParent: string | undefined = rec.parentNodeIds[0];
      if (!nextParent || !matched) break;
      cursorItemIdx = extractPrimaryPairedIndex(matched.pairedItem, cursorItemIdx);
      cursorNodeId = nextParent;
    }
  }

  // Fallback: match same item index if available, else item 0
  return targetItems[ctx.$itemIndex] || targetItems[0];
}

function buildNodeSelectorHelpers(ctx: ExpressionContext) {
  const $node: Record<
    string,
    {
      json: Record<string, unknown>;
      binary?: Record<string, { mimeType: string; data: string; fileName?: string }>;
      pairedItem?: PairedItemRef | PairedItemRef[];
      item: ExecutionItem;
      items: ExecutionItem[];
    }
  > = {};

  for (const [label, list] of Object.entries(ctx.nodeOutputs || {})) {
    const safeList = clonePlain(list || []);
    const matched = clonePlain(resolvePairedAncestorItem(label, ctx) || safeList[0] || { json: {} });
    $node[label] = {
      json: matched.json || {},
      binary: matched.binary,
      pairedItem: matched.pairedItem,
      item: matched,
      items: safeList,
    };
  }

  const $selector = (nodeLabel: string) => {
    const entry = $node[nodeLabel];
    const items = entry?.items || [];
    const paired = entry?.item || items[0] || { json: {} };
    return {
      item: paired,
      first: () => items[0] || { json: {} },
      last: () => items[items.length - 1] || { json: {} },
      all: () => items,
      itemMatching: (idx: number) => items[idx] || { json: {} },
      isExecuted: Boolean(entry && items.length > 0),
    };
  };

  return { $node, $selector };
}

function createSafeContext(ctx: ExpressionContext): vm.Context {
  const safeItems = clonePlain(ctx.$items ?? []);
  const currentItem = safeItems[ctx.$itemIndex] || { json: clonePlain(ctx.$json ?? {}) };
  const { $node, $selector } = buildNodeSelectorHelpers(ctx);

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.$json = clonePlain(ctx.$json ?? currentItem.json ?? {});
  sandbox.$binary = clonePlain(ctx.$binary ?? currentItem.binary ?? {});
  sandbox.$itemIndex = ctx.$itemIndex ?? 0;
  sandbox.$items = safeItems;
  sandbox.$input = {
    all: () => safeItems,
    first: () => safeItems[0] || { json: {} },
    last: () => safeItems[safeItems.length - 1] || { json: {} },
    item: currentItem,
  };
  sandbox.$node = $node;
  sandbox.$ = $selector;
  sandbox.$now = ctx.$now;
  sandbox.$today = ctx.$today;
  sandbox.$env = getSafeEnv();
  sandbox.$vars = clonePlain(ctx.$vars || {});

  // Safe standard built-ins
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Date = Date;
  sandbox.Number = Number;
  sandbox.String = String;
  sandbox.Boolean = Boolean;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.RegExp = RegExp;
  sandbox.encodeURIComponent = encodeURIComponent;
  sandbox.decodeURIComponent = decodeURIComponent;

  return vm.createContext(sandbox);
}

/**
 * Evaluates a single JS expression inside an isolated Node.js `vm` context (strict 1000ms timeout).
 */
export function evaluateSingleExpression(expr: string, ctx: ExpressionContext): unknown {
  const trimmed = expr.trim();
  if (!trimmed) return '';
  try {
    const vmContext = createSafeContext(ctx);
    const script = new vm.Script(`(${trimmed})`);
    return script.runInContext(vmContext, { timeout: VM_TIMEOUT_MS });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Expression error in "{{ ${trimmed} }}": ${msg}`);
  }
}

/**
 * Resolves n8n-style `{{ ... }}` expressions inside strings.
 * Single-expression strings preserve native JS return types (object/array/number/boolean).
 */
export function evaluateExpressionString(template: string, ctx: ExpressionContext): unknown {
  if (typeof template !== 'string' || !template.includes('{{')) {
    return template;
  }

  const wholeMatch = template.match(/^\s*\{\{([\s\S]+?)\}\}\s*$/);
  if (wholeMatch) {
    return evaluateSingleExpression(wholeMatch[1], ctx);
  }

  return template.replace(/\{\{([\s\S]+?)\}\}/g, (_match, expr: string) => {
    const val = evaluateSingleExpression(expr, ctx);
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

/**
 * Recursively resolves `{{ ... }}` expressions across nested objects and arrays.
 */
export function resolveExpressionsDeep<T>(value: T, ctx: ExpressionContext): T {
  if (typeof value === 'string') {
    return evaluateExpressionString(value, ctx) as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => resolveExpressionsDeep(v, ctx)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveExpressionsDeep(v, ctx);
    }
    return out as T;
  }
  return value;
}

/**
 * Executes user-authored JavaScript inside a sandboxed VM for the `Code (JavaScript)` node
 * with strict 1000ms timeout, full n8n helper bindings (`items`, `$input`, `$node`, `$()`, `$now`, `$today`, `$env`, `$vars`),
 * and automatic `pairedItem` lineage preservation.
 */
export function runSandboxedCodeNode(
  code: string,
  items: ExecutionItem[],
  ctxBase: Omit<ExpressionContext, '$json' | '$binary' | '$itemIndex'>
): ExecutionItem[] {
  const safeItems: ExecutionItem[] = clonePlain(items);
  const fullCtx: ExpressionContext = {
    ...ctxBase,
    $json: safeItems[0]?.json || {},
    $binary: safeItems[0]?.binary,
    $items: safeItems,
    $itemIndex: 0,
  };
  const { $node, $selector } = buildNodeSelectorHelpers(fullCtx);

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.items = safeItems;
  sandbox.$input = {
    all: () => safeItems,
    first: () => safeItems[0] || { json: {} },
    last: () => safeItems[safeItems.length - 1] || { json: {} },
    item: safeItems[0] || { json: {} },
  };
  sandbox.$node = $node;
  sandbox.$ = $selector;
  sandbox.$now = ctxBase.$now;
  sandbox.$today = ctxBase.$today;
  sandbox.$env = getSafeEnv();
  sandbox.$vars = clonePlain(ctxBase.$vars || {});
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Date = Date;
  sandbox.Number = Number;
  sandbox.String = String;
  sandbox.Boolean = Boolean;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.RegExp = RegExp;
  sandbox.Map = Map;
  sandbox.Set = Set;

  const vmContext = vm.createContext(sandbox);
  const wrapped = `(function() {\n${code}\n})()`;
  const script = new vm.Script(wrapped);
  const result = script.runInContext(vmContext, { timeout: VM_TIMEOUT_MS });

  const normalizeEntry = (entry: unknown, idx: number, totalOut: number): ExecutionItem => {
    const defaultPaired: PairedItemRef | PairedItemRef[] =
      totalOut === safeItems.length
        ? { item: idx, input: 0 }
        : safeItems.length > 0
          ? safeItems.map((_, i) => ({ item: i, input: 0 }))
          : { item: 0, input: 0 };

    if (entry && typeof entry === 'object' && 'json' in entry && typeof (entry as { json: unknown }).json === 'object') {
      const typed = entry as ExecutionItem;
      return {
        json: (typed.json || {}) as Record<string, unknown>,
        ...(typed.binary ? { binary: typed.binary } : {}),
        pairedItem: typed.pairedItem ?? defaultPaired,
      };
    }
    if (entry && typeof entry === 'object') {
      return {
        json: entry as Record<string, unknown>,
        pairedItem: defaultPaired,
      };
    }
    return {
      json: { value: entry ?? null },
      pairedItem: defaultPaired,
    };
  };

  if (Array.isArray(result)) {
    return result.map((entry, idx) => normalizeEntry(entry, idx, result.length));
  }
  return [normalizeEntry(result, 0, 1)];
}
