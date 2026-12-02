import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
  type EdgeProps,
  type NodeProps,
} from '@xyflow/react';
import { AlertCircle, CheckCircle2, Loader2, Lock, Trash2 } from 'lucide-react';
import type { NodeRunStatus, WorkflowNode } from '../shared/types';
import { CATEGORY_META, getNodeCatalogEntry } from '../shared/nodeCatalog';
import { NodeIcon } from './NodeIcon';

export interface CanvasNodeData extends Record<string, unknown> {
  workflowNode: WorkflowNode;
  runStatus: NodeRunStatus;
  itemCount?: number;
  durationMs?: number;
  errorText?: string;
  onDeleteNode: (id: string) => void;
  onInspectNode: (id: string) => void;
  onUpdateSticky?: (id: string, title: string, content: string) => void;
}

export const CipherFlowNode = memo(({ data, selected }: NodeProps) => {
  const nodeData = data as unknown as CanvasNodeData;
  const wfNode = nodeData.workflowNode;
  const catalog = getNodeCatalogEntry(wfNode.type);
  const catMeta = CATEGORY_META[wfNode.category];
  const status = nodeData.runStatus || 'idle';

  const isSubNode = Boolean(catalog.isSubNode);

  // Sticky Note special render
  if (wfNode.type === 'sticky_note') {
    const title = String(wfNode.config.title || 'Architecture Note');
    const content = String(wfNode.config.content || '');
    return (
      <div
        className={`w-[260px] rounded-lg bg-[#161D2E]/95 border transition-colors p-3.5 ${
          selected ? 'border-[#00E5FF]' : 'border-[#2A354D]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <input
            value={title}
            onChange={(e) => nodeData.onUpdateSticky?.(wfNode.id, e.target.value, content)}
            className="bg-transparent text-xs font-semibold text-slate-200 focus:outline-none w-full truncate"
            placeholder="Note title"
          />
          <button
            onClick={(e) => {
              e.stopPropagation();
              nodeData.onDeleteNode(wfNode.id);
            }}
            className="text-slate-500 hover:text-red-400 transition-colors p-0.5"
            title="Delete note"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
        <textarea
          value={content}
          onChange={(e) => nodeData.onUpdateSticky?.(wfNode.id, title, e.target.value)}
          rows={3}
          className="w-full bg-[#0B0F17]/60 border border-[#232D42] rounded p-2 text-xs text-slate-300 leading-relaxed focus:outline-none focus:border-[#00E5FF]/50 resize-none"
          placeholder="Add documentation note..."
        />
      </div>
    );
  }

  const borderStyle =
    status === 'running'
      ? 'border-[#00E5FF] cipher-node-running'
      : status === 'error'
        ? 'border-red-500/80'
        : status === 'success'
          ? 'border-emerald-500/70'
          : selected
            ? 'border-[#00E5FF]/90 shadow-[0_0_0_1px_rgba(0,229,255,0.4)]'
            : 'border-[#232D42] hover:border-[#344466]';

  const outputHandles = catalog.outputs || [];
  const subInputs = catalog.subInputs || [];

  return (
    <div
      onDoubleClick={() => nodeData.onInspectNode(wfNode.id)}
      className={`group relative rounded-lg bg-[#131926] border transition-all duration-150 ${
        isSubNode ? 'w-[228px]' : 'w-[244px]'
      } ${borderStyle}`}
    >
      {/* Left Main Input Handle */}
      {catalog.hasInput && (
        <Handle
          type="target"
          position={Position.Left}
          id="main"
          className="!w-3 !h-3 !bg-[#0B0F17] !border-2 !border-[#4B5E82] hover:!border-[#00E5FF] !-left-[7px] transition-colors"
        />
      )}

      {/* Top Tool Output Handle for MCP Client Sub-Node */}
      {isSubNode && (
        <Handle
          type="source"
          position={Position.Top}
          id="tool"
          className="!w-3 !h-3 !bg-[#10B981] !border-2 !border-[#0B0F17] !-top-[7px]"
        />
      )}

      {/* Node Header */}
      <div className="px-3.5 py-3 flex items-start gap-3">
        <div
          className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 bg-[#0B0F17] border border-[#232D42]"
          style={{ color: catalog.accentColor }}
        >
          <NodeIcon name={catalog.iconName} className="w-4 h-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[13px] font-semibold text-[#E6EDF7] truncate leading-tight">
              {wfNode.label}
            </span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                nodeData.onDeleteNode(wfNode.id);
              }}
              className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 transition-opacity p-0.5 shrink-0"
              title="Remove node"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400 truncate">
            <span>{catMeta.label}</span>
            {wfNode.credentialId && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-0.5 text-slate-300">
                  <Lock className="w-2.5 h-2.5 text-[#00E5FF]" />
                  Vault
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Live Execution Telemetry Row (only shown during/after real execution) */}
      {status !== 'idle' && (
        <div className="px-3.5 py-1.5 border-t border-[#1E2738] bg-[#0E131F]/80 rounded-b-lg flex items-center justify-between text-[11px] font-mono tabular-nums">
          <div className="flex items-center gap-1.5 min-w-0">
            {status === 'running' && (
              <>
                <Loader2 className="w-3 h-3 text-[#00E5FF] animate-spin shrink-0" />
                <span className="text-[#00E5FF]">Running</span>
              </>
            )}
            {status === 'success' && (
              <>
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                <span className="text-emerald-300">
                  {nodeData.itemCount ?? 0} {(nodeData.itemCount ?? 0) === 1 ? 'item' : 'items'}
                </span>
              </>
            )}
            {status === 'error' && (
              <>
                <AlertCircle className="w-3 h-3 text-red-400 shrink-0" />
                <span className="text-red-300 truncate">{nodeData.errorText || 'Failed'}</span>
              </>
            )}
          </div>
          {typeof nodeData.durationMs === 'number' && status !== 'running' && (
            <span className="text-slate-400 shrink-0 ml-2">{nodeData.durationMs}ms</span>
          )}
        </div>
      )}

      {/* Right Output Handles (Main or Multi-Branch True/False/Switch) */}
      {!isSubNode &&
        outputHandles.map((h, idx) => {
          const total = outputHandles.length;
          const topPercent = total === 1 ? 50 : Math.round(((idx + 1) / (total + 1)) * 100);
          const handleColor =
            h.id === 'true'
              ? '!border-emerald-400'
              : h.id === 'false'
                ? '!border-amber-400'
                : '!border-[#00E5FF]';

          return (
            <div key={h.id}>
              <Handle
                type="source"
                position={Position.Right}
                id={h.id}
                style={{ top: `${topPercent}%` }}
                className={`!w-3 !h-3 !bg-[#0B0F17] !border-2 ${handleColor} !-right-[7px]`}
              />
              {total > 1 && (
                <span
                  style={{ top: `${topPercent}%` }}
                  className="pointer-events-none absolute right-2.5 -translate-y-1/2 text-[10px] font-mono text-slate-400"
                >
                  {h.label}
                </span>
              )}
            </div>
          );
        })}

      {/* Bottom Sub-Node Ports (AI Agent Tool / Memory ports) */}
      {subInputs.length > 0 && (
        <div className="border-t border-[#1E2738] px-3.5 py-1.5 flex items-center justify-around text-[10px] font-mono text-slate-400">
          {subInputs.map((sub, idx) => {
            const leftPercent = Math.round(((idx + 1) / (subInputs.length + 1)) * 100);
            return (
              <div key={sub.id} className="relative flex flex-col items-center">
                <span className={sub.id === 'tool' ? 'text-emerald-400' : 'text-violet-400'}>{sub.label}</span>
                <Handle
                  type="target"
                  position={Position.Bottom}
                  id={sub.id}
                  style={{ left: `${leftPercent}%`, bottom: -12 }}
                  className={`!w-3 !h-3 !bg-[#0B0F17] !border-2 ${
                    sub.id === 'tool' ? '!border-emerald-400' : '!border-violet-400'
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

CipherFlowNode.displayName = 'CipherFlowNode';

/**
 * Custom Execution Flow Edge with cyan/violet strokes and live animated data packets.
 */
export function ExecutionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps) {
  const edgeData = (data || {}) as {
    isActive?: boolean;
    isToolEdge?: boolean;
    itemCount?: number;
    branchLabel?: string;
  };

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const isTool = Boolean(edgeData.isToolEdge);
  const isActive = Boolean(edgeData.isActive);
  const strokeColor = isActive
    ? '#00E5FF'
    : isTool
      ? '#7C3AED'
      : selected
        ? '#00E5FF'
        : '#33425F';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={isActive ? 'cipher-edge-flowing' : ''}
        style={{
          stroke: strokeColor,
          strokeWidth: isActive ? 2.5 : isTool ? 2 : 1.75,
          strokeDasharray: isTool && !isActive ? '5 4' : undefined,
        }}
      />

      {/* Animated Glowing Data Packet during active execution */}
      {isActive && (
        <circle r="4" fill="#00E5FF">
          <animateMotion dur="0.8s" repeatCount="indefinite" path={edgePath} />
        </circle>
      )}

      {(edgeData.itemCount !== undefined || edgeData.branchLabel) && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'none',
            }}
            className="px-1.5 py-0.5 rounded bg-[#0B0F17]/95 border border-[#232D42] text-[10px] font-mono tabular-nums text-slate-300"
          >
            {edgeData.itemCount !== undefined
              ? `${edgeData.itemCount} ${edgeData.itemCount === 1 ? 'item' : 'items'}`
              : edgeData.branchLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
