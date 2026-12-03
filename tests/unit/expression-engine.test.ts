import { describe, expect, it } from 'vitest';
import {
  evaluateExpressionString,
  evaluateSingleExpression,
  resolveExpressionsDeep,
  runSandboxedCodeNode,
  type ExpressionContext,
} from '../../server/expressionEngine';

function makeCtx(overrides?: Partial<ExpressionContext>): ExpressionContext {
  const now = '2026-05-01T10:00:00.000Z';
  const items = overrides?.$items || [
    { json: { user: { name: 'Aarav', email: 'aarav@vertex.io' }, score: 92 }, pairedItem: { item: 0, input: 0 } },
    { json: { user: { name: 'Maya', email: 'maya@vertex.io' }, score: 45 }, pairedItem: { item: 1, input: 0 } },
  ];
  const idx = overrides?.$itemIndex ?? 0;
  return {
    $json: overrides?.$json ?? items[idx]?.json ?? {},
    $items: items,
    $itemIndex: idx,
    nodeOutputs: overrides?.nodeOutputs ?? {
      Trigger: items,
    },
    lineageById: overrides?.lineageById,
    parentNodeId: overrides?.parentNodeId,
    $now: now,
    $today: '2026-05-01',
    $vars: overrides?.$vars ?? { company: 'Kshri Flow' },
  };
}

describe('Sandboxed Expression Engine', () => {
  it('evaluates $json, $input, $node, $(), $now, $today, and $vars expressions', () => {
    const ctx = makeCtx();
    expect(evaluateExpressionString('{{ $json.user.name }}', ctx)).toBe('Aarav');
    expect(evaluateExpressionString('Hello {{ $json.user.name }} from {{ $vars.company }}!', ctx)).toBe(
      'Hello Aarav from Kshri Flow!'
    );
    expect(evaluateExpressionString('{{ $input.all().length }}', ctx)).toBe(2);
    expect(evaluateExpressionString('{{ $input.first().json.score }}', ctx)).toBe(92);
    expect(evaluateExpressionString('{{ $node["Trigger"].json.user.email }}', ctx)).toBe('aarav@vertex.io');
    expect(evaluateExpressionString('{{ $("Trigger").item.json.score }}', ctx)).toBe(92);
    expect(evaluateExpressionString('{{ $today }}', ctx)).toBe('2026-05-01');
  });

  it('tracks pairedItem lineage across filtered downstream items', () => {
    const triggerItems = [
      { json: { id: 'lead_0', name: 'Aarav' }, pairedItem: { item: 0, input: 0 } },
      { json: { id: 'lead_1', name: 'Maya' }, pairedItem: { item: 1, input: 0 } },
    ];
    // Downstream node filtered to only item #1 (Maya) while preserving pairedItem: { item: 1 }
    const filteredItems = [{ json: { normalized: 'MAYA' }, pairedItem: { item: 1, input: 0 } }];
    const ctx = makeCtx({
      $items: filteredItems,
      $itemIndex: 0,
      $json: filteredItems[0].json,
      parentNodeId: 'node_trigger',
      nodeOutputs: {
        Trigger: triggerItems,
      },
      lineageById: {
        node_trigger: {
          nodeId: 'node_trigger',
          nodeLabel: 'Trigger',
          parentNodeIds: [],
          outputItems: triggerItems,
        },
      },
    });

    expect(evaluateExpressionString('{{ $("Trigger").item.json.name }}', ctx)).toBe('Maya');
    expect(evaluateExpressionString('{{ $node["Trigger"].json.id }}', ctx)).toBe('lead_1');
  });

  it('handles missing keys and missing ancestor nodes safely without crashing', () => {
    const ctx = makeCtx();
    expect(evaluateExpressionString('{{ $json.nonExistentKey }}', ctx)).toBeUndefined();
    expect(evaluateExpressionString('Name: {{ $json.nonExistentKey }}', ctx)).toBe('Name: ');
    expect(evaluateExpressionString('{{ $node["NonExistentNode"].json.field }}', ctx)).toBeUndefined();
    expect(evaluateExpressionString('{{ $("NonExistentNode").isExecuted }}', ctx)).toBe(false);
  });

  it('resolves nested objects and arrays recursively', () => {
    const ctx = makeCtx();
    const resolved = resolveExpressionsDeep(
      {
        recipient: '{{ $json.user.email }}',
        tags: ['{{ $vars.company }}', '{{ $json.score }}'],
      },
      ctx
    );
    expect(resolved).toEqual({
      recipient: 'aarav@vertex.io',
      tags: ['Kshri Flow', 92],
    });
  });

  it('blocks sandbox escapes (process, require, child_process, constructor.constructor, eval)', () => {
    const ctx = makeCtx();
    expect(() => evaluateSingleExpression('process.exit(1)', ctx)).toThrow(/Sandbox security violation/i);
    expect(() => evaluateSingleExpression("require('fs')", ctx)).toThrow(/Sandbox security violation/i);
    expect(() =>
      evaluateSingleExpression("({}).constructor.constructor('return process')()", ctx)
    ).toThrow(/Sandbox security violation|Code generation/i);
    expect(() =>
      evaluateSingleExpression("this.constructor.constructor('return globalThis')()", ctx)
    ).toThrow(/Sandbox security violation|Code generation/i);
    expect(() => evaluateSingleExpression("eval('1 + 1')", ctx)).toThrow(/Code generation/i);
  });

  it('enforces strict 1000ms VM timeout on infinite loops in expressions and Code nodes', () => {
    const ctx = makeCtx();
    expect(() => evaluateSingleExpression('(() => { while (true) {} })()', ctx)).toThrow(
      /timed out/i
    );
    expect(() =>
      runSandboxedCodeNode('while (true) {}', ctx.$items, {
        $items: ctx.$items,
        nodeOutputs: ctx.nodeOutputs,
        $now: ctx.$now,
        $today: ctx.$today,
        $vars: ctx.$vars,
      })
    ).toThrow(/timed out/i);
  });

  it('executes safe Code (JS) transformations and preserves pairedItem lineage', () => {
    const ctx = makeCtx();
    const output = runSandboxedCodeNode(
      `return items.map((item, i) => ({ json: { upper: item.json.user.name.toUpperCase(), rank: i + 1 } }));`,
      ctx.$items,
      {
        $items: ctx.$items,
        nodeOutputs: ctx.nodeOutputs,
        $now: ctx.$now,
        $today: ctx.$today,
        $vars: ctx.$vars,
      }
    );
    expect(output).toHaveLength(2);
    expect(output[0].json).toEqual({ upper: 'AARAV', rank: 1 });
    expect(output[0].pairedItem).toEqual({ item: 0, input: 0 });
    expect(output[1].json).toEqual({ upper: 'MAYA', rank: 2 });
    expect(output[1].pairedItem).toEqual({ item: 1, input: 0 });
  });
});
