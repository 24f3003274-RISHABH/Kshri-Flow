import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

export interface WorkspaceMutationSummary {
  nodeLabel: string;
  actionDescription: string;
}

interface WorkspaceConfirmModalProps {
  open: boolean;
  mutations: WorkspaceMutationSummary[];
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Mandatory User Confirmation Dialog before executing any mutating Google Workspace API action
 * (sending Gmail, appending Google Sheets rows, creating Drive files, or creating Calendar events).
 */
export function WorkspaceConfirmModal({
  open,
  mutations,
  onConfirm,
  onCancel,
}: WorkspaceConfirmModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#131926] border border-amber-500/40 rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-amber-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <h2 className="text-sm font-semibold">Confirm Google Workspace Changes</h2>
          </div>
          <button onClick={onCancel} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-300 leading-relaxed">
            This execution includes <strong className="text-white">{mutations.length}</strong> Google Workspace{' '}
            {mutations.length === 1 ? 'action that modifies' : 'actions that modify'} your account data. Review and confirm before proceeding:
          </p>

          <div className="space-y-2">
            {mutations.map((m, idx) => (
              <div
                key={idx}
                className="p-3 rounded-lg bg-[#0B0F17] border border-[#232D42] flex items-start gap-2.5"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-[#E6EDF7]">{m.nodeLabel}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{m.actionDescription}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              onClick={onCancel}
              className="h-9 px-4 rounded-md bg-[#0B0F17] border border-[#232D42] hover:border-slate-500 text-xs font-medium text-slate-300"
            >
              Cancel
            </button>
            <button
              onClick={onConfirm}
              className="h-9 px-4 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0B0F17] text-xs font-semibold"
            >
              Confirm & Execute
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
