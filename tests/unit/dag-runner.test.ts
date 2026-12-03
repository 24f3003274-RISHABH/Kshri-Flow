import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '../../src/shared/types';
import { workflowRunner } from '../../server/workflowRunner';
import { store } from '../../server/storageAdapter';

function makeNode(
  partial: Omit<WorkflowNode, 'retryPolicy' | 'continueOnFail'> &
    Partial<Pick<WorkflowNode, 'retryPolicy' | 'continueOnFail'>>
): WorkflowNode {
  return {
    retryPolicy: { maxRetries: 0, backoffMs: 100 },
    continueOnFail: false,
    ...partial,
  };
}

function makeEdge(
  partial: Omit<WorkflowEdge, 'sourceHandle' | 'targetHandle'> &
    Partial<Pick<WorkflowEdge, 'sourceHandle' | 'targetHandle'>>
): WorkflowEdge {
  return {
    sourceHandle: 'main',
    targetHandle: 'main',
    ...partial,
  };
}

function buildBaseWorkflow(partial: Partial<WorkflowGraph>): WorkflowGraph {
  return {
    id: partial.id || 'wf_test_dag',
    ownerId: partial.ownerId || 'tenant_dag_tester',
    name: partial.name || 'DAG Test Workflow',
    description: '',
    active: true,
    version: 1,
    tags: [],
    nodes: partial.nodes || [],
    edges: partial.edges || [],
    settings: partial.settings || {
      timezone: 'UTC',
      executionTimeoutMs: 15000,
      saveExecutionData: true,
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('WorkflowRunner DAG Execution Engine', () => {
  beforeEach(() => {
    store.resetForTests();
  });

  it('executes a linear chain with Set -> Code (JS) and preserves pairedItem lineage', async () => {
    const wf = buildBaseWorkflow({
      nodes: [
        makeNode({
          id: 'n1',
          type: 'manual_trigger',
          category: 'trigger',
          label: 'Trigger',
          position: { x: 0, y: 0 },
          config: { payloadJson: '{"firstName":"Rishabh","tier":"pro"}' },
        }),
        makeNode({
          id: 'n2',
          type: 'set_fields',
          category: 'logic',
          label: 'Enrich Lead',
          position: { x: 240, y: 0 },
          config: {
            keepInput: true,
            fields: [{ key: 'greeting', value: 'Welcome {{ $json.firstName }}!' }],
          },
        }),
        makeNode({
          id: 'n3',
          type: 'code_js',
          category: 'logic',
          label: 'Transform',
          position: { x: 480, y: 0 },
          config: {
            code: `return items.map((it) => ({ json: { message: it.json.greeting.toUpperCase(), originTier: $("Trigger").item.json.tier } }));`,
          },
        }),
      ],
      edges: [
        makeEdge({ id: 'e1', source: 'n1', target: 'n2' }),
        makeEdge({ id: 'e2', source: 'n2', target: 'n3' }),
      ],
    });

    const exec = await workflowRunner.execute({ workflow: wf, ownerId: wf.ownerId });
    expect(exec.status).toBe('success');
    expect(exec.nodeLogs).toHaveLength(3);
    expect(exec.nodeLogs[2].outputItems[0].json).toEqual({
      message: 'WELCOME RISHABH!',
      originTier: 'pro',
    });
    expect(exec.nodeLogs[2].outputItems[0].pairedItem).toEqual({ item: 0, input: 0 });
  });

  it('routes items accurately across If conditional true/false branches and Merge convergence', async () => {
    const wf = buildBaseWorkflow({
      nodes: [
        makeNode({
          id: 't1',
          type: 'manual_trigger',
          category: 'trigger',
          label: 'Trigger',
          position: { x: 0, y: 0 },
          config: { payloadJson: '{}' },
        }),
        makeNode({
          id: 'seed',
          type: 'code_js',
          category: 'logic',
          label: 'Seed Items',
          position: { x: 200, y: 0 },
          config: {
            code: `return [{ json: { name: 'VIP', amount: 500 } }, { json: { name: 'Std', amount: 50 } }];`,
          },
        }),
        makeNode({
          id: 'if1',
          type: 'if_condition',
          category: 'logic',
          label: 'High Value?',
          position: { x: 400, y: 0 },
          config: {
            combinator: 'AND',
            conditions: [{ left: '{{ $json.amount }}', operator: 'greater_than', right: '100' }],
          },
        }),
        makeNode({
          id: 'high',
          type: 'set_fields',
          category: 'logic',
          label: 'Tag VIP',
          position: { x: 640, y: -80 },
          config: { keepInput: true, fields: [{ key: 'bucket', value: 'vip' }] },
        }),
        makeNode({
          id: 'low',
          type: 'set_fields',
          category: 'logic',
          label: 'Tag Standard',
          position: { x: 640, y: 80 },
          config: { keepInput: true, fields: [{ key: 'bucket', value: 'standard' }] },
        }),
        makeNode({
          id: 'merge',
          type: 'merge_data',
          category: 'logic',
          label: 'Merge All',
          position: { x: 880, y: 0 },
          config: { mode: 'append' },
        }),
      ],
      edges: [
        makeEdge({ id: 'e1', source: 't1', target: 'seed' }),
        makeEdge({ id: 'e2', source: 'seed', target: 'if1' }),
        makeEdge({ id: 'e3', source: 'if1', sourceHandle: 'true', target: 'high' }),
        makeEdge({ id: 'e4', source: 'if1', sourceHandle: 'false', target: 'low' }),
        makeEdge({ id: 'e5', source: 'high', target: 'merge' }),
        makeEdge({ id: 'e6', source: 'low', target: 'merge' }),
      ],
    });

    const exec = await workflowRunner.execute({ workflow: wf, ownerId: wf.ownerId });
    expect(exec.status).toBe('success');

    const highLog = exec.nodeLogs.find((l) => l.nodeId === 'high');
    const lowLog = exec.nodeLogs.find((l) => l.nodeId === 'low');
    const mergeLogs = exec.nodeLogs.filter((l) => l.nodeId === 'merge');
    const finalMerge = mergeLogs[mergeLogs.length - 1];

    expect(highLog?.outputItems).toHaveLength(1);
    expect(highLog?.outputItems[0].json.bucket).toBe('vip');
    expect(lowLog?.outputItems).toHaveLength(1);
    expect(lowLog?.outputItems[0].json.bucket).toBe('standard');
    expect(finalMerge?.outputItems).toHaveLength(2);
  });

  it('recovers gracefully when continueOnFail is enabled on a failing node', async () => {
    const wf = buildBaseWorkflow({
      nodes: [
        makeNode({
          id: 't1',
          type: 'manual_trigger',
          category: 'trigger',
          label: 'Trigger',
          position: { x: 0, y: 0 },
          config: { payloadJson: '{"x":1}' },
        }),
        makeNode({
          id: 'bad',
          type: 'code_js',
          category: 'logic',
          label: 'Boom Node',
          position: { x: 200, y: 0 },
          config: { code: 'throw new Error("Intentional failure");' },
          continueOnFail: true,
        }),
        makeNode({
          id: 'after',
          type: 'set_fields',
          category: 'logic',
          label: 'Fallback Handler',
          position: { x: 400, y: 0 },
          config: { keepInput: true, fields: [{ key: 'recovered', value: 'yes' }] },
        }),
      ],
      edges: [
        makeEdge({ id: 'e1', source: 't1', target: 'bad' }),
        makeEdge({ id: 'e2', source: 'bad', target: 'after' }),
      ],
    });

    const exec = await workflowRunner.execute({ workflow: wf, ownerId: wf.ownerId });
    expect(exec.status).toBe('success');
    const afterLog = exec.nodeLogs.find((l) => l.nodeId === 'after');
    expect(afterLog?.outputItems[0].json.recovered).toBe('yes');
    expect(String(afterLog?.outputItems[0].json.error)).toContain('Intentional failure');
  });

  it('stops runaway cycles with the built-in cycle guard', async () => {
    const wf = buildBaseWorkflow({
      nodes: [
        makeNode({
          id: 'a',
          type: 'set_fields',
          category: 'logic',
          label: 'Node A',
          position: { x: 0, y: 0 },
          config: { keepInput: true, fields: [{ key: 'step', value: 'a' }] },
        }),
        makeNode({
          id: 'b',
          type: 'set_fields',
          category: 'logic',
          label: 'Node B',
          position: { x: 200, y: 0 },
          config: { keepInput: true, fields: [{ key: 'step', value: 'b' }] },
        }),
      ],
      edges: [
        makeEdge({ id: 'e1', source: 'a', target: 'b' }),
        makeEdge({ id: 'e2', source: 'b', target: 'a' }),
      ],
    });

    const exec = await workflowRunner.execute({ workflow: wf, ownerId: wf.ownerId, triggerNodeId: 'a' });
    expect(exec.status).toBe('error');
    expect(exec.error).toMatch(/Cycle guard triggered/i);
  });
});
