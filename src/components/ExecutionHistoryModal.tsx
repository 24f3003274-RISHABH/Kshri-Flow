import { useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, History, RotateCcw, X } from 'lucide-react';
import type { WorkflowExecution } from '../shared/types';

interface ExecutionHistoryModalProps {
  open: boolean;
  onClose: () => void;
  executions: WorkflowExecution[];
  onReplayExecution: (execution: WorkflowExecution) => void;
}

export function ExecutionHistoryModal({
  open,
  onClose,
  executions,
  onReplayExecution,
}: ExecutionHistoryModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!open) return null;

  const selected = executions.find((e) => e.id === selectedId) || executions[0] || null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[82vh] bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <History className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">Execution History & Step Inspector</h2>
              <p className="text-xs text-slate-400">
                Inspect exact input/output JSON payloads per node or replay any run with its original trigger payload.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-[290px_1fr]">
          {/* Run List */}
          <div className="border-r border-[#1E2738] overflow-y-auto divide-y divide-[#1E2738] bg-[#101521]">
            {executions.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No workflow executions recorded yet. Click Execute Workflow to run your DAG.
              </div>
            ) : (
              executions.map((ex) => {
                const isSelected = selected?.id === ex.id;
                return (
                  <button
                    key={ex.id}
                    onClick={() => setSelectedId(ex.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      isSelected ? 'bg-[#192338]' : 'hover:bg-[#151D2E]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#E6EDF7] truncate">{ex.workflowName}</span>
                      {ex.status === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                      <span>{ex.triggerType}</span>
                      <span>{ex.durationMs}ms</span>
                    </div>
                    <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                      {new Date(ex.startedAt).toLocaleString()}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Step-by-Step Detail */}
          <div className="overflow-y-auto p-5 bg-[#0B0F17] space-y-4">
            {!selected ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                Select an execution from the left list to inspect step payloads.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#1E2738]">
                  <div>
                    <div className="text-sm font-semibold text-[#E6EDF7]">{selected.workflowName}</div>
                    <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                      ID: {selected.id} · Trigger: {selected.triggerType} · Duration: {selected.durationMs}ms
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      onReplayExecution(selected);
                      onClose();
                    }}
                    className="h-8 px-3.5 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] text-[#0B0F17] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Replay with Same Payload</span>
                  </button>
                </div>

                {selected.error && (
                  <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs font-mono text-red-300">
                    {selected.error}
                  </div>
                )}

                <div className="space-y-3">
                  {selected.nodeLogs.map((log, idx) => (
                    <div
                      key={`${log.nodeId}_${idx}`}
                      className="rounded-lg bg-[#131926] border border-[#232D42] overflow-hidden"
                    >
                      <div className="px-4 py-2.5 border-b border-[#1E2738] flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-slate-500">{String(idx + 1).padStart(2, '0')}.</span>
                          <span className="font-semibold text-[#E6EDF7]">{log.nodeLabel}</span>
                          <span className="text-slate-400 font-mono text-[11px]">{log.nodeType}</span>
                        </div>
                        <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                          <span className={log.status === 'success' ? 'text-emerald-400' : 'text-red-400'}>
                            {log.status}
                          </span>
                          <span className="text-slate-400 inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {log.durationMs}ms
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#1E2738]">
                        <div className="p-3">
                          <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                            Input ({log.inputItems.length})
                          </div>
                          <pre className="text-[11px] font-mono text-slate-300 bg-[#0B0F17] p-2.5 rounded border border-[#1E2738] max-h-48 overflow-auto whitespace-pre-wrap">
                            {JSON.stringify(log.inputItems.map((i) => i.json), null, 2)}
                          </pre>
                        </div>
                        <div className="p-3">
                          <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                            Output ({log.outputItems.length})
                          </div>
                          <pre className="text-[11px] font-mono text-[#00E5FF]/90 bg-[#0B0F17] p-2.5 rounded border border-[#1E2738] max-h-48 overflow-auto whitespace-pre-wrap">
                            {log.error
                              ? `ERROR: ${log.error}`
                              : JSON.stringify(log.outputItems.map((i) => i.json), null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
