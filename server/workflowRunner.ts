import crypto from 'crypto';
import { EventEmitter } from 'events';
import type {
  ExecutionItem,
  LiveExecutionEvent,
  NodeExecutionLog,
  WorkflowExecution,
  WorkflowGraph,
  WorkflowNode,
} from '../src/shared/types';
import { executeWorkflowNode } from './executors';
import { store } from './storageAdapter';

/**
 * Global real-time execution event bus feeding both SSE streams and WebSocket clients.
 */
export const executionBus = new EventEmitter();
executionBus.setMaxListeners(200);

function emitLiveEvent(event: LiveExecutionEvent): void {
  executionBus.emit('telemetry', event);
  executionBus.emit(`execution:${event.executionId}`, event);
}

export class WorkflowRunner {
  /**
   * Executes a full DAG workflow starting from a trigger node (or all root nodes),
   * supporting linear chains, parallel fan-out, conditional branches (If/Switch/Loop),
   * Merge convergence, retry policies, and real-time SSE/WS telemetry.
   */
  async execute(params: {
    workflow: WorkflowGraph;
    ownerId: string;
    triggerNodeId?: string;
    triggerType?: string;
    triggerPayload?: Record<string, unknown>;
    workspaceAccessToken?: string;
    executionId?: string;
  }): Promise<WorkflowExecution> {
    const { workflow, ownerId } = params;
    const executionId = params.executionId || `exec_${crypto.randomBytes(6).toString('hex')}`;
    const startedAt = new Date().toISOString();
    const startMs = Date.now();

    const execution: WorkflowExecution = {
      id: executionId,
      ownerId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      status: 'running',
      triggerType: params.triggerType || 'manual',
      triggerPayload: params.triggerPayload || {},
      startedAt,
      durationMs: 0,
      nodeLogs: [],
    };

    await store.saveExecution(execution);

    emitLiveEvent({
      type: 'execution:start',
      executionId,
      workflowId: workflow.id,
      status: 'running',
      execution,
      timestamp: startedAt,
    });

    const nodeMap = new Map<string, WorkflowNode>();
    for (const n of workflow.nodes) {
      if (n.type !== 'sticky_note' && n.type !== 'mcp_client_tool') {
        nodeMap.set(n.id, n);
      }
    }

    // Identify start nodes
    let startNodes: WorkflowNode[] = [];
    if (params.triggerNodeId && nodeMap.has(params.triggerNodeId)) {
      startNodes = [nodeMap.get(params.triggerNodeId)!];
    } else {
      const triggers = Array.from(nodeMap.values()).filter((n) => n.category === 'trigger' || n.type === 'mcp_server_trigger');
      if (triggers.length > 0) {
        startNodes = [triggers[0]];
      } else {
        const targets = new Set(workflow.edges.map((e) => e.target));
        startNodes = Array.from(nodeMap.values()).filter((n) => !targets.has(n.id));
      }
    }

    if (startNodes.length === 0) {
      execution.status = 'error';
      execution.error = 'Workflow has no runnable trigger or root node.';
      execution.finishedAt = new Date().toISOString();
      execution.durationMs = Date.now() - startMs;
      await store.saveExecution(execution);
      emitLiveEvent({
        type: 'execution:error',
        executionId,
        workflowId: workflow.id,
        error: execution.error,
        execution,
        timestamp: execution.finishedAt,
      });
      return execution;
    }

    const nodeOutputsByLabel: Record<string, ExecutionItem[]> = {};
    const mergeBuffers = new Map<string, ExecutionItem[]>();
    const initialItems: ExecutionItem[] = [{ json: params.triggerPayload || {} }];

    // BFS/DAG queue supporting dynamic branching + fan-out
    interface QueueEntry {
      nodeId: string;
      items: ExecutionItem[];
    }
    const queue: QueueEntry[] = startNodes.map((n) => ({ nodeId: n.id, items: initialItems }));
    const visitedCount = new Map<string, number>();
    const MAX_NODE_VISITS = 25;

    try {
      while (queue.length > 0) {
        // Check workflow timeout
        const timeoutMs = workflow.settings?.executionTimeoutMs || 60000;
        if (Date.now() - startMs > timeoutMs) {
          throw new Error(`Workflow execution exceeded timeout of ${timeoutMs}ms.`);
        }

        const current = queue.shift()!;
        const node = nodeMap.get(current.nodeId);
        if (!node) continue;

        const visits = (visitedCount.get(node.id) || 0) + 1;
        if (visits > MAX_NODE_VISITS) {
          throw new Error(`Cycle guard triggered: node "${node.label}" exceeded max visit limit.`);
        }
        visitedCount.set(node.id, visits);

        // If Merge node has multiple incoming edges, accumulate inputs
        let effectiveInput = current.items;
        if (node.type === 'merge_data') {
          const prev = mergeBuffers.get(node.id) || [];
          effectiveInput = [...prev, ...current.items];
          mergeBuffers.set(node.id, effectiveInput);
        }

        const nodeStartIso = new Date().toISOString();
        const nodeStartMs = Date.now();

        emitLiveEvent({
          type: 'node:start',
          executionId,
          workflowId: workflow.id,
          nodeId: node.id,
          status: 'running',
          itemCount: effectiveInput.length,
          timestamp: nodeStartIso,
        });

        let log: NodeExecutionLog;
        try {
          const maxRetries = Math.max(0, Math.min(node.retryPolicy?.maxRetries || 0, 3));
          const backoffMs = Math.max(100, Math.min(node.retryPolicy?.backoffMs || 500, 5000));
          let outcome: Awaited<ReturnType<typeof executeWorkflowNode>> | undefined;
          let lastErr: unknown;

          for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
              outcome = await executeWorkflowNode(node, effectiveInput, {
                workflow,
                ownerId,
                nodeOutputs: nodeOutputsByLabel,
                workspaceAccessToken: params.workspaceAccessToken,
              });
              lastErr = undefined;
              break;
            } catch (err) {
              lastErr = err;
              if (attempt < maxRetries) {
                await new Promise((r) => setTimeout(r, backoffMs * Math.pow(2, attempt)));
              }
            }
          }

          if (lastErr || !outcome) {
            throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
          }

          nodeOutputsByLabel[node.label] = outcome.items;
          const nodeDuration = Date.now() - nodeStartMs;

          log = {
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: 'success',
            startedAt: nodeStartIso,
            finishedAt: new Date().toISOString(),
            durationMs: nodeDuration,
            inputItems: effectiveInput,
            outputItems: outcome.items,
            branchOutputs: outcome.branchOutputs,
            toolCalls: outcome.toolCalls,
          };

          execution.nodeLogs.push(log);

          emitLiveEvent({
            type: 'node:complete',
            executionId,
            workflowId: workflow.id,
            nodeId: node.id,
            status: 'success',
            itemCount: outcome.items.length,
            durationMs: nodeDuration,
            log,
            timestamp: log.finishedAt!,
          });

          // Enqueue downstream edges matching branch handle
          const outgoingEdges = workflow.edges.filter(
            (e) => e.source === node.id && e.sourceHandle !== 'tool' && e.targetHandle !== 'tool'
          );

          for (const edge of outgoingEdges) {
            let branchItems = outcome.items;
            if (outcome.branchOutputs) {
              const handleKey = edge.sourceHandle || 'main';
              branchItems = outcome.branchOutputs[handleKey] || [];
            }

            if (branchItems.length === 0) continue;

            emitLiveEvent({
              type: 'edge:active',
              executionId,
              workflowId: workflow.id,
              edgeId: edge.id,
              itemCount: branchItems.length,
              timestamp: new Date().toISOString(),
            });

            queue.push({ nodeId: edge.target, items: branchItems });
          }
        } catch (nodeErr) {
          const errMessage = nodeErr instanceof Error ? nodeErr.message : String(nodeErr);
          const nodeDuration = Date.now() - nodeStartMs;
          log = {
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: 'error',
            startedAt: nodeStartIso,
            finishedAt: new Date().toISOString(),
            durationMs: nodeDuration,
            inputItems: effectiveInput,
            outputItems: [],
            error: errMessage,
          };

          execution.nodeLogs.push(log);

          emitLiveEvent({
            type: 'node:error',
            executionId,
            workflowId: workflow.id,
            nodeId: node.id,
            status: 'error',
            durationMs: nodeDuration,
            error: errMessage,
            log,
            timestamp: log.finishedAt!,
          });

          if (node.continueOnFail) {
            const fallbackItems: ExecutionItem[] = [{ json: { error: errMessage, failedNode: node.label } }];
            nodeOutputsByLabel[node.label] = fallbackItems;
            const outgoing = workflow.edges.filter((e) => e.source === node.id);
            for (const edge of outgoing) {
              queue.push({ nodeId: edge.target, items: fallbackItems });
            }
          } else {
            throw nodeErr;
          }
        }
      }

      execution.status = 'success';
      execution.finishedAt = new Date().toISOString();
      execution.durationMs = Date.now() - startMs;
      await store.saveExecution(execution);

      emitLiveEvent({
        type: 'execution:complete',
        executionId,
        workflowId: workflow.id,
        status: 'success',
        durationMs: execution.durationMs,
        execution,
        timestamp: execution.finishedAt,
      });

      return execution;
    } catch (err) {
      execution.status = 'error';
      execution.error = err instanceof Error ? err.message : String(err);
      execution.finishedAt = new Date().toISOString();
      execution.durationMs = Date.now() - startMs;
      await store.saveExecution(execution);

      emitLiveEvent({
        type: 'execution:error',
        executionId,
        workflowId: workflow.id,
        status: 'error',
        durationMs: execution.durationMs,
        error: execution.error,
        execution,
        timestamp: execution.finishedAt,
      });

      return execution;
    }
  }

  /**
   * Executes a single node in isolation ("Test Step" inside the 3-column Node Inspector).
   */
  async testSingleNode(params: {
    workflow: WorkflowGraph;
    nodeId: string;
    ownerId: string;
    inputItems: ExecutionItem[];
    nodeOutputs?: Record<string, ExecutionItem[]>;
    workspaceAccessToken?: string;
  }): Promise<NodeExecutionLog> {
    const node = params.workflow.nodes.find((n) => n.id === params.nodeId);
    if (!node) {
      throw new Error(`Node "${params.nodeId}" not found in workflow.`);
    }

    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    try {
      const outcome = await executeWorkflowNode(node, params.inputItems, {
        workflow: params.workflow,
        ownerId: params.ownerId,
        nodeOutputs: params.nodeOutputs || {},
        workspaceAccessToken: params.workspaceAccessToken,
      });
      return {
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'success',
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        inputItems: params.inputItems,
        outputItems: outcome.items,
        branchOutputs: outcome.branchOutputs,
        toolCalls: outcome.toolCalls,
      };
    } catch (err) {
      return {
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'error',
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        inputItems: params.inputItems,
        outputItems: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export const workflowRunner = new WorkflowRunner();
