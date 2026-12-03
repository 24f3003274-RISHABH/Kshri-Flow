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
 * Blocks common Node.js VM escape patterns before code ever enters the VM context.
 * Combined with `codeGeneration: { strings: false, wasm: false }` and in-realm JSON hydration,
 * prevents `process`, `require`, `child_process`, `fs`, and `constructor.constructor` escapes.
 */
const FORBIDDEN_SANDBOX_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\bprocess\b/, reason: 'Access to "process" is blocked inside the sandbox.' },
  { regex: /\brequire\s*\(/, reason: 'Calling "require()" is blocked inside the sandbox.' },
  { regex: /\bchild_process\b/, reason: 'Access to "child_process" is blocked inside the sandbox.' },
  { regex: /\bimport\s*\(/, reason: 'Dynamic "import()" is blocked inside the sandbox.' },
  { regex: /\b__proto__\b/, reason: 'Prototype mutation via "__proto__" is blocked inside the sandbox.' },
  { regex: /\bconstructor\s*\.\s*constructor\b/, reason: 'Constructor escape attempts are blocked inside the sandbox.' },
  { regex: /\bconstructor\s*\[\s*['"`]constructor['"`]\s*\]/, reason: 'Constructor escape attempts are blocked inside the sandbox.' },
  { regex: /\bglobalThis\s*\.\s*process\b/, reason: 'Access to "globalThis.process" is blocked inside the sandbox.' },
];

function assertSandboxSafeCode(source: string): void {
  for (const rule of FORBIDDEN_SANDBOX_PATTERNS) {
    if (rule.regex.test(source)) {
      throw new Error(`Sandbox security violation: ${rule.reason}`);
    }
  }
}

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

  return targetItems[ctx.$itemIndex] || targetItems[0];
}

function buildSerializedNodeMap(ctx: ExpressionContext): Record<
  string,
  {
    json: Record<string, unknown>;
    binary?: Record<string, { mimeType: string; data: string; fileName?: string }>;
    pairedItem?: PairedItemRef | PairedItemRef[];
    item: ExecutionItem;
    items: ExecutionItem[];
  }
> {
  const map: Record<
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
    map[label] = {
      json: matched.json || {},
      binary: matched.binary,
      pairedItem: matched.pairedItem,
      item: matched,
      items: safeList,
    };
  }
  return map;
}

/**
 * Hydrates all context variables strictly inside the isolated VM realm via JSON.parse
 * so NO host-realm Object/Function prototypes are ever reachable from user expressions or Code nodes.
 * `codeGeneration: { strings: false, wasm: false }` prevents `eval` and `new Function` inside the realm.
 */
function createIsolatedVmContext(payload: {
  $json: Record<string, unknown>;
  $binary: Record<string, unknown>;
  $items: ExecutionItem[];
  $itemIndex: number;
  $nodeMap: Record<string, unknown>;
  $now: string;
  $today: string;
  $env: Record<string, string>;
  $vars: Record<string, string>;
  exposeItemsAlias?: boolean;
}): vm.Context {
  const vmContext = vm.createContext(Object.create(null), {
    name: 'kshri-flow-sandbox',
    codeGeneration: { strings: false, wasm: false },
  });

  const serialized = JSON.stringify(payload);
  vmContext.__KSHRI_BOOTSTRAP_JSON__ = serialized;

  const bootstrapScript = new vm.Script(`
    (function() {
      const data = JSON.parse(__KSHRI_BOOTSTRAP_JSON__);
      delete globalThis.__KSHRI_BOOTSTRAP_JSON__;

      const items = Array.isArray(data.$items) ? data.$items : [];
      const currentItem = items[data.$itemIndex] || { json: data.$json || {} };
      const rawNodeMap = data.$nodeMap || {};

      globalThis.$json = data.$json || currentItem.json || {};
      globalThis.$binary = data.$binary || currentItem.binary || {};
      globalThis.$itemIndex = data.$itemIndex || 0;
      globalThis.$items = items;
      if (data.exposeItemsAlias) {
        globalThis.items = items;
      }

      globalThis.$input = {
        all: function() { return items; },
        first: function() { return items[0] || { json: {} }; },
        last: function() { return items[items.length - 1] || { json: {} }; },
        item: currentItem,
      };

      globalThis.$node = new Proxy(rawNodeMap, {
        get: function(target, prop) {
          if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(target, prop)) {
            return target[prop];
          }
          if (typeof prop === 'string') {
            return { json: {}, item: { json: {} }, items: [] };
          }
          return undefined;
        }
      });

      globalThis.$ = function(nodeLabel) {
        const entry = Object.prototype.hasOwnProperty.call(rawNodeMap, nodeLabel) ? rawNodeMap[nodeLabel] : null;
        const list = entry && Array.isArray(entry.items) ? entry.items : [];
        const paired = (entry && entry.item) || list[0] || { json: {} };
        return {
          item: paired,
          first: function() { return list[0] || { json: {} }; },
          last: function() { return list[list.length - 1] || { json: {} }; },
          all: function() { return list; },
          itemMatching: function(idx) { return list[idx] || { json: {} }; },
          isExecuted: Boolean(entry && list.length > 0),
        };
      };

      globalThis.$now = data.$now;
      globalThis.$today = data.$today;
      globalThis.$env = Object.freeze(data.$env || {});
      globalThis.$vars = data.$vars || {};
      globalThis.process = undefined;
      globalThis.require = undefined;
      globalThis.module = undefined;
      globalThis.exports = undefined;
    })();
  `);

  bootstrapScript.runInContext(vmContext, { timeout: VM_TIMEOUT_MS });
  return vmContext;
}

/**
 * Evaluates a single JS expression inside an isolated Node.js `vm` context (strict 1000ms timeout).
 */
export function evaluateSingleExpression(expr: string, ctx: ExpressionContext): unknown {
  const trimmed = expr.trim();
  if (!trimmed) return '';
  assertSandboxSafeCode(trimmed);

  try {
    const safeItems = clonePlain(ctx.$items ?? []);
    const currentItem = safeItems[ctx.$itemIndex] || { json: clonePlain(ctx.$json ?? {}) };
    const vmContext = createIsolatedVmContext({
      $json: clonePlain(ctx.$json ?? currentItem.json ?? {}),
      $binary: clonePlain(ctx.$binary ?? currentItem.binary ?? {}),
      $items: safeItems,
      $itemIndex: ctx.$itemIndex ?? 0,
      $nodeMap: buildSerializedNodeMap(ctx),
      $now: ctx.$now,
      $today: ctx.$today,
      $env: getSafeEnv(),
      $vars: clonePlain(ctx.$vars || {}),
    });

    const script = new vm.Script(`(${trimmed})`);
    const rawResult = script.runInContext(vmContext, { timeout: VM_TIMEOUT_MS });
    // Deep-clone objects back into host realm cleanly so no VM proxy references leak
    if (rawResult !== null && typeof rawResult === 'object') {
      return JSON.parse(JSON.stringify(rawResult));
    }
    return rawResult;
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
 * Executes user-authored JavaScript inside a hardened sandboxed VM for the `Code (JavaScript)` node
 * with strict 1000ms timeout, full n8n helper bindings (`items`, `$input`, `$node`, `$()`, `$now`, `$today`, `$env`, `$vars`),
 * and automatic `pairedItem` lineage preservation.
 */
export function runSandboxedCodeNode(
  code: string,
  items: ExecutionItem[],
  ctxBase: Omit<ExpressionContext, '$json' | '$binary' | '$itemIndex'>
): ExecutionItem[] {
  assertSandboxSafeCode(code);

  const safeItems: ExecutionItem[] = clonePlain(items);
  const fullCtx: ExpressionContext = {
    ...ctxBase,
    $json: safeItems[0]?.json || {},
    $binary: safeItems[0]?.binary,
    $items: safeItems,
    $itemIndex: 0,
  };

  const vmContext = createIsolatedVmContext({
    $json: safeItems[0]?.json || {},
    $binary: safeItems[0]?.binary || {},
    $items: safeItems,
    $itemIndex: 0,
    $nodeMap: buildSerializedNodeMap(fullCtx),
    $now: ctxBase.$now,
    $today: ctxBase.$today,
    $env: getSafeEnv(),
    $vars: clonePlain(ctxBase.$vars || {}),
    exposeItemsAlias: true,
  });

  const wrapped = `(function() {\n${code}\n})()`;
  const script = new vm.Script(wrapped);
  const rawResult = script.runInContext(vmContext, { timeout: VM_TIMEOUT_MS });
  const result = rawResult !== undefined ? JSON.parse(JSON.stringify(rawResult)) : undefined;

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
