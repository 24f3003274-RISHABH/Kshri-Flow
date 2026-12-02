import vm from 'vm';
import type { ExecutionItem } from '../src/shared/types';

export interface ExpressionContext {
  $json: Record<string, unknown>;
  $items: ExecutionItem[];
  $node: Record<string, { json: Record<string, unknown>; items: ExecutionItem[] }>;
  $now: string;
  $env: Record<string, string>;
}

const VM_TIMEOUT_MS = 1500;

function createSafeContext(ctx: ExpressionContext): vm.Context {
  // Deep-clone plain data to prevent prototype pollution or host object mutation
  const safeJson = JSON.parse(JSON.stringify(ctx.$json ?? {}));
  const safeItems = JSON.parse(JSON.stringify(ctx.$items ?? []));
  const safeNode = JSON.parse(JSON.stringify(ctx.$node ?? {}));
  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.$json = safeJson;
  sandbox.$items = safeItems;
  sandbox.$node = safeNode;
  sandbox.$now = ctx.$now;
  sandbox.$env = { NODE_ENV: process.env.NODE_ENV || 'development', APP_URL: process.env.APP_URL || '' };
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Date = Date;
  sandbox.Number = Number;
  sandbox.String = String;
  sandbox.Boolean = Boolean;
  sandbox.Array = Array;
  sandbox.Object = Object;
  return vm.createContext(sandbox);
}

/**
 * Evaluates a single JS expression inside a sandboxed Node VM context.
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
 * If the entire string is a single `{{ expr }}`, preserves the native evaluated JS type (object/number/boolean/array).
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
 * Recursively resolves `{{ ... }}` expressions across objects and arrays.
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
 * Executes user-authored JavaScript inside a sandboxed VM for the `Code (JavaScript)` node.
 * Exposes `items`, `$input`, `$node`, `$now`, and returns normalized `ExecutionItem[]`.
 */
export function runSandboxedCodeNode(
  code: string,
  items: ExecutionItem[],
  nodeOutputs: Record<string, ExecutionItem[]>
): ExecutionItem[] {
  const safeItems: ExecutionItem[] = JSON.parse(JSON.stringify(items));
  const safeNodeMap: Record<string, { json: Record<string, unknown>; items: ExecutionItem[] }> = {};
  for (const [label, list] of Object.entries(nodeOutputs)) {
    safeNodeMap[label] = {
      json: list[0]?.json ? JSON.parse(JSON.stringify(list[0].json)) : {},
      items: JSON.parse(JSON.stringify(list)),
    };
  }

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.items = safeItems;
  sandbox.$input = {
    all: () => safeItems,
    first: () => safeItems[0] || { json: {} },
  };
  sandbox.$node = safeNodeMap;
  sandbox.$now = new Date().toISOString();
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
  const result = script.runInContext(vmContext, { timeout: 2500 });

  if (Array.isArray(result)) {
    return result.map((entry) => {
      if (entry && typeof entry === 'object' && 'json' in entry && typeof (entry as { json: unknown }).json === 'object') {
        return entry as ExecutionItem;
      }
      if (entry && typeof entry === 'object') {
        return { json: entry as Record<string, unknown> };
      }
      return { json: { value: entry } };
    });
  }

  if (result && typeof result === 'object') {
    if ('json' in result && typeof (result as { json: unknown }).json === 'object') {
      return [result as ExecutionItem];
    }
    return [{ json: result as Record<string, unknown> }];
  }

  return [{ json: { value: result ?? null } }];
}
