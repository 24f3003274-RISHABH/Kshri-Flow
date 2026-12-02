import dagre from 'dagre';
import type { WorkflowEdge, WorkflowNode } from '../shared/types';

/**
 * Computes a clean left-to-right hierarchical DAG layout using Dagre,
 * positioning MCP Client Tool sub-nodes cleanly underneath their parent AI Agent.
 */
export function computeAutoLayout(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', ranksep: 100, nodesep: 75, marginx: 60, marginy: 60 });

  const mainNodes = nodes.filter((n) => n.type !== 'sticky_note' && n.type !== 'mcp_client_tool');
  const subNodes = nodes.filter((n) => n.type === 'mcp_client_tool');
  const notes = nodes.filter((n) => n.type === 'sticky_note');

  for (const n of mainNodes) {
    g.setNode(n.id, { width: 240, height: 96 });
  }

  for (const e of edges) {
    if (g.hasNode(e.source) && g.hasNode(e.target)) {
      g.setEdge(e.source, e.target);
    }
  }

  dagre.layout(g);

  const positionedMain = new Map<string, { x: number; y: number }>();
  for (const n of mainNodes) {
    const pos = g.node(n.id);
    if (pos) {
      positionedMain.set(n.id, {
        x: Math.round(pos.x - 120),
        y: Math.round(pos.y - 48),
      });
    }
  }

  const subPositions = new Map<string, { x: number; y: number }>();
  subNodes.forEach((sub, idx) => {
    const parentEdge = edges.find((e) => e.source === sub.id);
    const parentPos = parentEdge ? positionedMain.get(parentEdge.target) : undefined;
    if (parentPos) {
      subPositions.set(sub.id, {
        x: parentPos.x + idx * 40,
        y: parentPos.y + 190,
      });
    } else {
      subPositions.set(sub.id, { x: 100 + idx * 260, y: 420 });
    }
  });

  return nodes.map((n) => {
    if (positionedMain.has(n.id)) {
      return { ...n, position: positionedMain.get(n.id)! };
    }
    if (subPositions.has(n.id)) {
      return { ...n, position: subPositions.get(n.id)! };
    }
    if (notes.some((note) => note.id === n.id)) {
      return n;
    }
    return n;
  });
}
