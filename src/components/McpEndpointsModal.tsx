import { useState } from 'react';
import { Check, Copy, KeyRound, Play, RefreshCw, Server, Terminal, X } from 'lucide-react';
import type { McpEndpointRecord } from '../shared/types';

interface McpEndpointsModalProps {
  open: boolean;
  onClose: () => void;
  endpoints: McpEndpointRecord[];
  generatedKeys: Record<string, string>;
  ownerId: string;
  onRotateKey: (serverId: string) => Promise<string | null>;
}

export function McpEndpointsModal({
  open,
  onClose,
  endpoints,
  generatedKeys,
  onRotateKey,
}: McpEndpointsModalProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  if (!open) return null;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(key);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleTestMcpList = async (serverId: string) => {
    const apiKey = generatedKeys[serverId];
    setTestingId(serverId);
    setTestOutput(null);
    try {
      const res = await fetch('/api/mcp/client/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverUrl: `/api/mcp/server/${serverId}`,
          transport: 'streamable_http',
          bearerToken: apiKey || '',
        }),
      });
      const data = await res.json();
      setTestOutput(JSON.stringify(data, null, 2));
    } catch (err) {
      setTestOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[85vh] bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-[#10B981]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">Bidirectional MCP Endpoints Hub</h2>
              <p className="text-xs text-slate-400">
                Expose any workflow with an MCP Server Trigger to Claude Desktop, Cursor, or VS Code over Streamable HTTP.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-[#0B0F17]">
          {/* Built-in Reference MCP Server */}
          <div className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold text-[#E6EDF7]">Built-in Reference MCP Tool Server</div>
                <div className="text-[11px] font-mono text-emerald-400 mt-0.5">
                  {window.location.origin}/api/mcp/demo-tools
                </div>
              </div>
              <span className="text-[11px] font-mono text-slate-400">Streamable HTTP · 3 Live Tools</span>
            </div>
            <p className="text-xs text-slate-400">
              Attach an MCP Client Tool sub-node pointed at <code className="text-emerald-300">/api/mcp/demo-tools</code> to any AI Agent node to invoke live GitHub repository lookups, metric calculations, and UTC clock queries via `@modelcontextprotocol/sdk`.
            </p>
          </div>

          {/* User Workflow MCP Servers */}
          <div className="space-y-3">
            <div className="text-xs font-semibold text-slate-300">
              Your Workflow MCP Server Endpoints ({endpoints.length})
            </div>

            {endpoints.length === 0 ? (
              <div className="p-6 rounded-lg bg-[#131926] border border-[#232D42] text-center text-xs text-slate-400">
                Drop an <span className="text-emerald-400 font-medium">MCP Server Trigger</span> node onto any workflow (or load the &quot;Autonomous Support Agent + MCP Server&quot; template) to expose live callable MCP tools.
              </div>
            ) : (
              endpoints.map((ep) => {
                const endpointUrl = `${window.location.origin}/api/mcp/server/${ep.workflowId}`;
                const sseEndpointUrl = `${window.location.origin}/api/mcp/server/${ep.workflowId}/sse`;
                const apiKey = generatedKeys[ep.id];
                const clientSnippet = JSON.stringify(
                  {
                    mcpServers: {
                      [ep.id]: {
                        url: endpointUrl,
                        transport: 'streamable-http',
                        headers: {
                          Authorization: `Bearer ${apiKey || '<ROTATE_KEY_TO_REVEAL>'}`,
                        },
                      },
                    },
                  },
                  null,
                  2
                );

                return (
                  <div
                    key={ep.id}
                    className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-sm font-semibold text-[#E6EDF7]">{ep.name}</div>
                        <div className="text-[11px] font-mono text-emerald-400 mt-0.5">{endpointUrl}</div>
                        <div className="text-[10.5px] font-mono text-slate-500 mt-0.5">
                          SSE: {sseEndpointUrl} · Alias: /api/mcp/server/{ep.id}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Status: {ep.active ? 'Armed (Active)' : 'Inactive — toggle workflow Active to accept calls'} · Key: {ep.keyPrefix}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={async () => {
                            setRotatingId(ep.id);
                            await onRotateKey(ep.id);
                            setRotatingId(null);
                          }}
                          className="h-8 px-2.5 rounded bg-[#0B0F17] border border-[#232D42] hover:border-[#00E5FF] text-xs text-slate-200 inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${rotatingId === ep.id ? 'animate-spin' : ''}`} />
                          <span>Rotate Key</span>
                        </button>
                        <button
                          onClick={() => handleTestMcpList(ep.id)}
                          disabled={testingId === ep.id}
                          className="h-8 px-2.5 rounded bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-xs font-medium text-emerald-300 inline-flex items-center gap-1.5"
                        >
                          <Play className="w-3 h-3" />
                          <span>Test tools/list</span>
                        </button>
                      </div>
                    </div>

                    {apiKey && (
                      <div className="p-2.5 rounded bg-[#0B0F17] border border-amber-500/30 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <KeyRound className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="text-[11px] font-mono text-amber-200 truncate">{apiKey}</span>
                        </div>
                        <button
                          onClick={() => copyText(`key_${ep.id}`, apiKey)}
                          className="text-[11px] text-[#00E5FF] inline-flex items-center gap-1 shrink-0"
                        >
                          {copiedId === `key_${ep.id}` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>Copy Key</span>
                        </button>
                      </div>
                    )}

                    {/* Registered Tools */}
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-400">
                        Exposed MCP Tools ({ep.tools.length})
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {ep.tools.map((t) => (
                          <div key={t.name} className="p-2.5 rounded bg-[#0B0F17] border border-[#1E2738]">
                            <div className="text-xs font-mono text-[#00E5FF]">{t.name}</div>
                            <div className="text-[11px] text-slate-400 mt-0.5">{t.description}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Claude Desktop / Cursor JSON Config */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <Terminal className="w-3 h-3" />
                          Claude Desktop / Cursor / VS Code Config
                        </span>
                        <button
                          onClick={() => copyText(`cfg_${ep.id}`, clientSnippet)}
                          className="text-[#00E5FF] inline-flex items-center gap-1"
                        >
                          {copiedId === `cfg_${ep.id}` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>Copy JSON</span>
                        </button>
                      </div>
                      <pre className="text-[11px] font-mono bg-[#0B0F17] border border-[#1E2738] rounded p-2.5 text-slate-300 overflow-x-auto">
                        {clientSnippet}
                      </pre>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {testOutput && (
            <div className="p-3.5 rounded-lg bg-[#131926] border border-[#00E5FF]/40 space-y-1.5">
              <div className="text-xs font-semibold text-[#00E5FF]">Live MCP Handshake & tools/list Response</div>
              <pre className="text-[11px] font-mono text-slate-200 bg-[#0B0F17] p-2.5 rounded border border-[#1E2738] overflow-x-auto max-h-52">
                {testOutput}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
