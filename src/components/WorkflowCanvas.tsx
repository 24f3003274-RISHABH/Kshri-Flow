import { useCallback, useMemo, useRef } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import {
  Eraser,
  LayoutGrid,
  Loader2,
  Maximize2,
  MessageSquare,
  Play,
  Redo2,
  StickyNote,
  Undo2,
} from 'lucide-react';
import type {
  NodeExecutionLog,
  NodeRunStatus,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeType,
} from '../shared/types';
import { KshriFlowNode, ExecutionEdge, type CanvasNodeData } from './CanvasNode';

interface WorkflowCanvasProps {
  workflow: WorkflowGraph;
  selectedNodeId: string | null;
  nodeRunState: Record<string, { status: NodeRunStatus; itemCount?: number; durationMs?: number; errorText?: string }>;
  activeEdgeIds: Set<string>;
  edgeItemCounts: Record<string, number>;
  latestLogs: Record<string, NodeExecutionLog>;
  onSelectNode: (id: string | null) => void;
  onNodesPositionChange: (updates: Array<{ id: string; position: { x: number; y: number } }>) => void;
  onConnectEdge: (edge: WorkflowEdge) => void;
  onDeleteEdge: (edgeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDropNewNode: (type: WorkflowNodeType, position: { x: number; y: number }) => void;
  onAutoLayout: () => void;
  onClearRunState: () => void;
  onUpdateSticky: (id: string, title: string, content: string) => void;
  onOpenChatPreview: () => void;
  onRunDemoTest: () => void;
  isExecuting: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

const NODE_TYPES = {
  kshriNode: KshriFlowNode,
};

const EDGE_TYPES = {
  executionEdge: ExecutionEdge,
};

function InnerCanvas({
  workflow,
  selectedNodeId,
  nodeRunState,
  activeEdgeIds,
  edgeItemCounts,
  onSelectNode,
  onNodesPositionChange,
  onConnectEdge,
  onDeleteEdge,
  onDeleteNode,
  onDropNewNode,
  onAutoLayout,
  onClearRunState,
  onUpdateSticky,
  onOpenChatPreview,
  onRunDemoTest,
  isExecuting,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}: WorkflowCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, fitView } = useReactFlow();

  const rfNodes: Node<CanvasNodeData>[] = useMemo(() => {
    return workflow.nodes.map((wfNode: WorkflowNode) => {
      const state = nodeRunState[wfNode.id];
      return {
        id: wfNode.id,
        type: 'kshriNode',
        position: wfNode.position,
        selected: wfNode.id === selectedNodeId,
        data: {
          workflowNode: wfNode,
          runStatus: state?.status || 'idle',
          itemCount: state?.itemCount,
          durationMs: state?.durationMs,
          errorText: state?.errorText,
          onDeleteNode,
          onInspectNode: (id: string) => onSelectNode(id),
          onUpdateSticky,
        },
      };
    });
  }, [workflow.nodes, nodeRunState, selectedNodeId, onDeleteNode, onSelectNode, onUpdateSticky]);

  const rfEdges: Edge[] = useMemo(() => {
    return workflow.edges.map((e: WorkflowEdge) => {
      const isToolEdge = e.sourceHandle === 'tool' || e.targetHandle === 'tool';
      const branchLabel =
        e.sourceHandle && e.sourceHandle !== 'main' && e.sourceHandle !== 'tool'
          ? e.sourceHandle
          : undefined;
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle || 'main',
        targetHandle: e.targetHandle || 'main',
        type: 'executionEdge',
        data: {
          isActive: activeEdgeIds.has(e.id),
          isToolEdge,
          itemCount: edgeItemCounts[e.id],
          branchLabel,
        },
      };
    });
  }, [workflow.edges, activeEdgeIds, edgeItemCounts]);

  const handleNodesChange: OnNodesChange<Node<CanvasNodeData>> = useCallback(
    (changes) => {
      const posUpdates: Array<{ id: string; position: { x: number; y: number } }> = [];
      for (const ch of changes.toArray()) {
        if (ch.type === 'position' && ch.position) {
          posUpdates.push({ id: ch.id, position: ch.position });
        } else if (ch.type === 'remove') {
          onDeleteNode(ch.id);
        }
      }
      if (posUpdates.length > 0) {
        onNodesPositionChange(posUpdates);
      }
    },
    [onNodesPositionChange, onDeleteNode]
  );

  const handleEdgesChange: OnEdgesChange<Edge> = useCallback(
    (changes) => {
      for (const ch of changes.toArray()) {
        if (ch.type === 'remove') {
          onDeleteEdge(ch.id);
        }
      }
    },
    [onDeleteEdge]
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      onConnectEdge({
        id: `e_${connection.source}_${connection.sourceHandle || 'main'}_${connection.target}_${Date.now()}`,
        source: connection.source,
        sourceHandle: connection.sourceHandle || 'main',
        target: connection.target,
        targetHandle: connection.targetHandle || 'main',
      });
    },
    [onConnectEdge]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const nodeType = e.dataTransfer.getData('application/kshriflow-node') as WorkflowNodeType;
      if (!nodeType) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      onDropNewNode(nodeType, { x: Math.round(pos.x - 110), y: Math.round(pos.y - 36) });
    },
    [screenToFlowPosition, onDropNewNode]
  );

  const hasChatTrigger = workflow.nodes.some((n) => n.type === 'chat_trigger' || n.type === 'ai_agent');

  return (
    <div ref={wrapperRef} className="relative flex-1 h-full bg-[#0B0F17]">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onNodeClick={(_e, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        snapToGrid
        snapGrid={[20, 20]}
        fitView
        fitViewOptions={{ padding: 0.25 }}
        deleteKeyCode={['Backspace', 'Delete']}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1.25}
          color="#232D42"
        />
        <Controls position="bottom-left" showInteractive={false} />
        <MiniMap
          position="bottom-right"
          nodeStrokeColor="#232D42"
          nodeColor={(node) => {
            const d = node.data as unknown as CanvasNodeData | undefined;
            if (d?.runStatus === 'running') return '#00E5FF';
            if (d?.runStatus === 'success') return '#10B981';
            if (d?.runStatus === 'error') return '#EF4444';
            return '#1F2940';
          }}
          maskColor="rgba(11, 15, 23, 0.72)"
        />
      </ReactFlow>

      {/* Floating Precision Studio Toolbar */}
      <div className="absolute top-3 left-3 z-20 flex items-center gap-1.5 p-1 rounded-lg bg-[#131926]/95 border border-[#232D42]">
        <button
          onClick={onRunDemoTest}
          disabled={isExecuting}
          className="px-2.5 py-1.5 rounded-md text-xs font-semibold text-[#0B0F17] bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          title="Execute Google Form Auto-Confirmation & Lead Logger demo and inspect Gmail output"
        >
          {isExecuting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          <span>Run Demo Test</span>
        </button>

        <div className="w-px h-4 bg-[#232D42] mx-0.5" />

        {onUndo && onRedo && (
          <>
            <button
              onClick={onUndo}
              disabled={!canUndo}
              className="p-1.5 rounded-md text-slate-300 hover:text-[#00E5FF] hover:bg-[#1A2336] disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-300 transition-colors"
              title="Undo (Ctrl/Cmd + Z)"
              aria-label="Undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={onRedo}
              disabled={!canRedo}
              className="p-1.5 rounded-md text-slate-300 hover:text-[#00E5FF] hover:bg-[#1A2336] disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-300 transition-colors"
              title="Redo (Ctrl/Cmd + Shift + Z)"
              aria-label="Redo"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-4 bg-[#232D42] mx-0.5" />
          </>
        )}

        <button
          onClick={() => {
            onAutoLayout();
            setTimeout(() => fitView({ padding: 0.25, duration: 250 }), 40);
          }}
          className="px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-[#00E5FF] hover:bg-[#1A2336] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          title="Auto-layout DAG"
        >
          <LayoutGrid className="w-3.5 h-3.5" />
          <span>Auto-Layout</span>
        </button>

        <button
          onClick={() => onDropNewNode('sticky_note', { x: 180, y: 60 })}
          className="px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-[#00E5FF] hover:bg-[#1A2336] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          title="Add architectural sticky note"
        >
          <StickyNote className="w-3.5 h-3.5" />
          <span>Note</span>
        </button>

        <button
          onClick={() => fitView({ padding: 0.25, duration: 250 })}
          className="px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-[#00E5FF] hover:bg-[#1A2336] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          title="Fit graph to screen"
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span>Fit</span>
        </button>

        <button
          onClick={onClearRunState}
          className="px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-amber-300 hover:bg-[#1A2336] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          title="Reset canvas execution highlights"
        >
          <Eraser className="w-3.5 h-3.5" />
          <span>Clear Run</span>
        </button>

        {hasChatTrigger && (
          <button
            onClick={onOpenChatPreview}
            className="px-2.5 py-1.5 rounded-md text-xs font-medium text-[#00E5FF] bg-[#00E5FF]/10 hover:bg-[#00E5FF]/20 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Chat Agent</span>
          </button>
        )}
      </div>

      {/* Empty Canvas Prompt */}
      {workflow.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="text-center max-w-sm p-6 rounded-xl bg-[#131926]/90 border border-[#232D42]">
            <h3 className="text-sm font-semibold text-[#E6EDF7]">Empty Automation Canvas</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Drag any Trigger or AI Agent from the left Node Palette onto the grid, or load an industry template to begin.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <InnerCanvas {...props} />
    </ReactFlowProvider>
  );
}
