import { useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  CreditCard,
  Download,
  History,
  KeyRound,
  Loader2,
  LogOut,
  Play,
  Plus,
  Server,
  Trash2,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { WorkflowGraph, WorkspaceUsageRecord } from '../shared/types';

interface TopNavBarProps {
  workflows: WorkflowGraph[];
  activeWorkflow: WorkflowGraph;
  onSelectWorkflow: (id: string) => void;
  onCreateWorkflow: () => void;
  onDeleteWorkflow: (id: string) => void;
  onRenameWorkflow: (name: string) => void;
  onToggleActive: () => void;
  onExecuteWorkflow: () => void;
  isExecuting: boolean;
  onOpenVault: () => void;
  onOpenHistory: () => void;
  onOpenMcpHub: () => void;
  onOpenBilling: () => void;
  onExportJson: () => void;
  onExportN8nJson: () => void;
  onImportJson: (jsonText: string) => void;
  user: User | null;
  hasWorkspaceToken: boolean;
  onOpenAuth: () => void;
  onSignOut: () => void;
  credentialCount: number;
  executionCount: number;
  workspaceUsage: WorkspaceUsageRecord | null;
  saveStatus?: 'saved' | 'saving';
}

export function TopNavBar({
  workflows,
  activeWorkflow,
  onSelectWorkflow,
  onCreateWorkflow,
  onDeleteWorkflow,
  onRenameWorkflow,
  onToggleActive,
  onExecuteWorkflow,
  isExecuting,
  onOpenVault,
  onOpenHistory,
  onOpenMcpHub,
  onOpenBilling,
  onExportJson,
  onExportN8nJson,
  onImportJson,
  user,
  hasWorkspaceToken,
  onOpenAuth,
  onSignOut,
  credentialCount,
  executionCount,
  workspaceUsage,
  saveStatus = 'saved',
}: TopNavBarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(activeWorkflow.name);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const commitName = () => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== activeWorkflow.name) {
      onRenameWorkflow(trimmed);
    }
  };

  return (
    <header className="h-14 w-full bg-[#101521] border-b border-[#1E2738] px-4 flex items-center justify-between gap-4 shrink-0 z-30">
      {/* Left Zone: Brand + Workflow Switcher + Active Arm Toggle */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0 pr-3 border-r border-[#1E2738]">
          <div className="w-7 h-7 rounded-md bg-[#0B0F17] border border-[#00E5FF]/55 flex items-center justify-center">
            <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#00E5FF]" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 5v14M6 12l8-7M10 10.5L18 19" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="14.5" cy="5" r="1.8" fill="currentColor" stroke="none" />
              <circle cx="18" cy="19" r="1.8" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <span className="text-[15px] font-bold tracking-tight text-[#E6EDF7] whitespace-nowrap shrink-0">
            Kshri Flow
          </span>
        </div>

        {/* Workflow Switcher */}
        <div className="relative">
          {editingName ? (
            <input
              autoFocus
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') setEditingName(false);
              }}
              className="h-8 px-2.5 rounded-md bg-[#0B0F17] border border-[#00E5FF] text-sm font-medium text-[#E6EDF7] focus:outline-none w-56"
            />
          ) : (
            <div className="flex items-center gap-1">
              <button
                onClick={() => setSwitcherOpen((o) => !o)}
                className="h-8 px-2.5 rounded-md bg-[#131926] border border-[#232D42] hover:border-[#344466] text-sm font-medium text-[#E6EDF7] flex items-center gap-2 max-w-[240px] transition-colors"
              >
                <span className="truncate">{activeWorkflow.name}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
              <button
                onClick={() => {
                  setDraftName(activeWorkflow.name);
                  setEditingName(true);
                }}
                className="h-8 px-2 text-xs text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
                title="Rename workflow"
              >
                Rename
              </button>
            </div>
          )}

          {switcherOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setSwitcherOpen(false)} />
              <div className="absolute left-0 top-10 w-72 bg-[#131926] border border-[#232D42] rounded-lg shadow-2xl z-50 overflow-hidden">
                <div className="px-3 py-2 border-b border-[#1E2738] flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-400">Workflows ({workflows.length})</span>
                  <button
                    onClick={() => {
                      setSwitcherOpen(false);
                      onCreateWorkflow();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#00E5FF] hover:text-[#5CEFFF]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New
                  </button>
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-[#1E2738]/60">
                  {workflows.map((wf) => (
                    <div
                      key={wf.id}
                      onClick={() => {
                        onSelectWorkflow(wf.id);
                        setSwitcherOpen(false);
                      }}
                      className={`px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        wf.id === activeWorkflow.id ? 'bg-[#1A2336]' : 'hover:bg-[#171F30]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#E6EDF7] truncate">{wf.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                          {wf.nodes.length} nodes · {wf.active ? 'Armed' : 'Draft'}
                        </div>
                      </div>
                      {workflows.length > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteWorkflow(wf.id);
                          }}
                          className="p-1 text-slate-500 hover:text-red-400 transition-colors"
                          title="Delete workflow"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Active / Inactive Arming Switch (Arms Webhooks, Cron, MCP Server) */}
        <button
          onClick={onToggleActive}
          className={`h-8 px-3 rounded-md border text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
            activeWorkflow.active
              ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
              : 'bg-[#131926] border-[#232D42] text-slate-400 hover:text-slate-200'
          }`}
          title="Arm live Webhook, Cron schedule, and MCP Server triggers"
        >
          <span
            className={`w-6 h-3.5 rounded-full relative transition-colors ${
              activeWorkflow.active ? 'bg-emerald-500' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition-transform ${
                activeWorkflow.active ? 'left-3' : 'left-0.5'
              }`}
            />
          </span>
          <span>{activeWorkflow.active ? 'Active' : 'Inactive'}</span>
        </button>

        {/* Subtle Auto-Save Status Indicator */}
        <span
          className="hidden xl:inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 whitespace-nowrap shrink-0"
          title="Auto-saved to workspace (Ctrl/Cmd + S to save immediately)"
        >
          {saveStatus === 'saving' ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-[#00E5FF]" />
              <span>Saving...</span>
            </>
          ) : (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span>Saved</span>
            </>
          )}
        </span>
      </div>

      {/* Center Navigation Links: Studio Utilities */}
      <nav className="hidden lg:flex items-center gap-5 text-xs font-medium text-slate-300">
        <button
          onClick={onOpenVault}
          className="inline-flex items-center gap-1.5 hover:text-[#00E5FF] transition-colors whitespace-nowrap shrink-0"
        >
          <KeyRound className="w-3.5 h-3.5 text-slate-400" />
          <span>Vault</span>
          <span className="font-mono tabular-nums text-slate-500">({credentialCount})</span>
        </button>

        <button
          onClick={onOpenHistory}
          className="inline-flex items-center gap-1.5 hover:text-[#00E5FF] transition-colors whitespace-nowrap shrink-0"
        >
          <History className="w-3.5 h-3.5 text-slate-400" />
          <span>Executions</span>
          <span className="font-mono tabular-nums text-slate-500">({executionCount})</span>
        </button>

        <button
          onClick={onOpenMcpHub}
          className="inline-flex items-center gap-1.5 hover:text-[#10B981] transition-colors whitespace-nowrap shrink-0"
        >
          <Server className="w-3.5 h-3.5 text-[#10B981]" />
          <span>MCP Hub</span>
        </button>

        <div className="relative">
          <button
            onClick={() => setExportOpen((o) => !o)}
            className="inline-flex items-center gap-1 hover:text-[#00E5FF] transition-colors whitespace-nowrap shrink-0"
            title="Export workflow JSON (Kshri Flow or n8n compatible)"
          >
            <Download className="w-3.5 h-3.5 text-slate-400" />
            <span>Export</span>
            <ChevronDown className="w-3 h-3 text-slate-500" />
          </button>
          {exportOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setExportOpen(false)} />
              <div className="absolute right-0 top-7 w-48 bg-[#131926] border border-[#232D42] rounded-lg shadow-2xl z-50 overflow-hidden py-1">
                <button
                  onClick={() => {
                    setExportOpen(false);
                    onExportJson();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-[#1A2438] hover:text-[#00E5FF] transition-colors"
                >
                  Kshri Flow JSON (.json)
                </button>
                <button
                  onClick={() => {
                    setExportOpen(false);
                    onExportN8nJson();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-[#1A2438] hover:text-[#00E5FF] transition-colors"
                >
                  n8n-Compatible JSON
                </button>
              </div>
            </>
          )}
        </div>

        <button
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 hover:text-[#00E5FF] transition-colors whitespace-nowrap shrink-0"
          title="Import Kshri Flow or n8n workflow JSON"
        >
          <Upload className="w-3.5 h-3.5 text-slate-400" />
          <span>Import</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            file.text().then(onImportJson);
            e.target.value = '';
          }}
        />

        <button
          onClick={onOpenBilling}
          className="inline-flex items-center gap-1.5 hover:text-[#00E5FF] transition-colors whitespace-nowrap shrink-0"
          title="Workspace plan & monthly execution quotas"
        >
          <CreditCard className="w-3.5 h-3.5 text-slate-400" />
          <span className="uppercase text-[11px] font-mono text-[#00E5FF]">
            {workspaceUsage?.plan || 'free'}
          </span>
          {workspaceUsage && (
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              {workspaceUsage.executionsThisMonth}/{workspaceUsage.limits.maxExecutionsPerMonth}
            </span>
          )}
        </button>
      </nav>

      {/* Right Zone: Execute Primary CTA + Account / Google Workspace */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          onClick={onExecuteWorkflow}
          disabled={isExecuting}
          className="h-9 px-4 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#0B0F17] text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isExecuting ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Running</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Execute Workflow</span>
            </>
          )}
        </button>

        {user ? (
          <div className="flex items-center gap-2 pl-2.5 border-l border-[#1E2738]">
            <button
              onClick={onOpenAuth}
              className="text-right hidden sm:block hover:opacity-85 transition-opacity"
              title={hasWorkspaceToken ? 'Google Workspace connected' : 'Click to connect Google Workspace'}
            >
              <div className="text-xs font-medium text-[#E6EDF7] max-w-[130px] truncate">
                {user.displayName || user.email}
              </div>
              <div className="text-[10px] text-slate-400">
                {hasWorkspaceToken ? 'Workspace Linked' : 'Cloud Synced'}
              </div>
            </button>
            <button
              onClick={onSignOut}
              className="h-8 w-8 rounded-md bg-[#131926] border border-[#232D42] hover:border-red-500/50 text-slate-400 hover:text-red-300 flex items-center justify-center transition-colors"
              title="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            onClick={onOpenAuth}
            className="h-9 px-3 rounded-md bg-[#131926] border border-[#232D42] hover:border-[#00E5FF]/60 text-xs font-medium text-[#E6EDF7] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <UserIcon className="w-3.5 h-3.5 text-[#00E5FF]" />
            <span>Sign In</span>
          </button>
        )}
      </div>
    </header>
  );
}
