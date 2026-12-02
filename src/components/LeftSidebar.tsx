import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Layers, Plus, Search, Sparkles } from 'lucide-react';
import { CATEGORY_META, NODE_CATALOG } from '../shared/nodeCatalog';
import { WORKFLOW_TEMPLATES } from '../shared/templates';
import type { NodeCategory, WorkflowNodeType, WorkflowTemplate } from '../shared/types';
import { NodeIcon } from './NodeIcon';

interface LeftSidebarProps {
  onAddNode: (type: WorkflowNodeType) => void;
  onLoadTemplate: (template: WorkflowTemplate) => void;
}

const ORDERED_CATEGORIES: NodeCategory[] = ['trigger', 'ai', 'mcp', 'logic', 'action', 'annotation'];

export function LeftSidebar({ onAddNode, onLoadTemplate }: LeftSidebarProps) {
  const [activeTab, setActiveTab] = useState<'nodes' | 'templates'>('nodes');
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const filteredByCategory = useMemo(() => {
    const q = search.trim().toLowerCase();
    const grouped = new Map<NodeCategory, typeof NODE_CATALOG>();
    for (const cat of ORDERED_CATEGORIES) {
      const items = NODE_CATALOG.filter((item) => {
        if (item.category !== cat) return false;
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          item.shortDesc.toLowerCase().includes(q) ||
          item.type.toLowerCase().includes(q)
        );
      });
      if (items.length > 0) {
        grouped.set(cat, items);
      }
    }
    return grouped;
  }, [search]);

  return (
    <aside className="w-[272px] shrink-0 h-full bg-[#101521] border-r border-[#1E2738] flex flex-col select-none">
      {/* Segmented Sidebar Mode Switch */}
      <div className="p-3 border-b border-[#1E2738]">
        <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0F17] rounded-lg border border-[#1E2738]">
          <button
            onClick={() => setActiveTab('nodes')}
            className={`py-1.5 text-xs font-medium rounded-md inline-flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'nodes'
                ? 'bg-[#172033] text-[#E6EDF7]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Node Palette</span>
          </button>
          <button
            onClick={() => setActiveTab('templates')}
            className={`py-1.5 text-xs font-medium rounded-md inline-flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'templates'
                ? 'bg-[#172033] text-[#E6EDF7]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Templates</span>
          </button>
        </div>

        {activeTab === 'nodes' && (
          <div className="relative mt-2.5">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search 28 nodes..."
              className="w-full h-8 pl-8 pr-2.5 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]/60"
            />
          </div>
        )}
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-3">
        {activeTab === 'nodes' ? (
          <>
            {Array.from(filteredByCategory.entries()).map(([cat, entries]) => {
              const meta = CATEGORY_META[cat];
              const isCollapsed = Boolean(collapsed[cat]) && !search.trim();
              return (
                <div key={cat}>
                  <button
                    onClick={() => setCollapsed((prev) => ({ ...prev, [cat]: !prev[cat] }))}
                    className="w-full px-1.5 py-1 flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>{meta.label}</span>
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500">
                      {entries.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="mt-1 space-y-1">
                      {entries.map((entry) => (
                        <div
                          key={entry.type}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('application/cipherflow-node', entry.type);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onClick={() => onAddNode(entry.type)}
                          className="group px-2.5 py-2 rounded-md bg-[#131926] border border-[#1E2738] hover:border-[#344466] hover:bg-[#171F30] cursor-grab active:cursor-grabbing transition-colors flex items-start gap-2.5"
                        >
                          <div
                            className="w-7 h-7 rounded bg-[#0B0F17] border border-[#232D42] flex items-center justify-center shrink-0 mt-0.5"
                            style={{ color: entry.accentColor }}
                          >
                            <NodeIcon name={entry.iconName} className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs font-medium text-[#E6EDF7] truncate">
                                {entry.label}
                              </span>
                              <Plus className="w-3 h-3 text-slate-500 opacity-0 group-hover:opacity-100 group-hover:text-[#00E5FF] transition-opacity shrink-0" />
                            </div>
                            <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                              {entry.shortDesc}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {filteredByCategory.size === 0 && (
              <div className="text-center py-8 px-3">
                <p className="text-xs text-slate-400">No nodes match "{search}".</p>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-2.5">
            {WORKFLOW_TEMPLATES.map((tpl) => (
              <div
                key={tpl.id}
                className="p-3 rounded-lg bg-[#131926] border border-[#232D42] hover:border-[#3A4D73] transition-colors space-y-2"
              >
                <div>
                  <div className="text-xs font-semibold text-[#E6EDF7]">{tpl.name}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {tpl.category} · {tpl.nodes.length} nodes
                  </div>
                </div>
                <p className="text-[11.5px] text-slate-300 leading-relaxed">{tpl.description}</p>
                <div className="pt-1 flex items-center justify-between">
                  <span className="text-[11px] font-mono text-slate-500">
                    {tpl.tags.join(' / ')}
                  </span>
                  <button
                    onClick={() => onLoadTemplate(tpl)}
                    className="px-2.5 py-1 rounded bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 border border-[#00E5FF]/40 text-[#00E5FF] text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    Load Blueprint
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
