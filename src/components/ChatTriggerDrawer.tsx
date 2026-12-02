import { useState } from 'react';
import { Bot, Loader2, MessageSquare, Send, User as UserIcon, X } from 'lucide-react';
import type { WorkflowGraph } from '../shared/types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  durationMs?: number;
}

interface ChatTriggerDrawerProps {
  open: boolean;
  onClose: () => void;
  workflow: WorkflowGraph;
  ownerId: string;
}

export function ChatTriggerDrawer({
  open,
  onClose,
  workflow,
  ownerId,
}: ChatTriggerDrawerProps) {
  const chatTriggerNode = workflow.nodes.find((n) => n.type === 'chat_trigger');
  const welcome = String(
    chatTriggerNode?.config?.welcomeMessage ||
      `Connected to "${workflow.name}". Send a message to run the workflow graph.`
  );

  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: 'welcome', role: 'assistant', text: welcome },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  if (!open) return null;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) return;

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', text: trimmed };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const res = await fetch(`/api/chat/${workflow.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          sessionId: `chat_${workflow.id}`,
          workflow,
          ownerId,
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string; durationMs?: number };
      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: data.error ? `Error: ${data.error}` : data.reply || '(Empty response)',
          durationMs: data.durationMs,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : String(err),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-y-14 right-0 z-40 w-[400px] max-w-[92vw] bg-[#101521] border-l border-[#232D42] shadow-2xl flex flex-col">
      <div className="h-12 px-4 border-b border-[#1E2738] bg-[#131926] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-[#00E5FF]" />
          <span className="text-xs font-semibold text-[#E6EDF7]">Chat Trigger Console</span>
        </div>
        <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#0B0F17]">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex gap-2.5 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            {m.role === 'assistant' && (
              <div className="w-6 h-6 rounded bg-[#131926] border border-[#232D42] flex items-center justify-center shrink-0 mt-0.5 text-[#7C3AED]">
                <Bot className="w-3.5 h-3.5" />
              </div>
            )}
            <div
              className={`max-w-[82%] rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap ${
                m.role === 'user'
                  ? 'bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#E6EDF7]'
                  : 'bg-[#131926] border border-[#232D42] text-slate-200'
              }`}
            >
              <div>{m.text}</div>
              {typeof m.durationMs === 'number' && (
                <div className="mt-1 text-[10px] font-mono tabular-nums text-slate-500">
                  Completed in {m.durationMs}ms
                </div>
              )}
            </div>
            {m.role === 'user' && (
              <div className="w-6 h-6 rounded bg-[#131926] border border-[#232D42] flex items-center justify-center shrink-0 mt-0.5 text-[#00E5FF]">
                <UserIcon className="w-3.5 h-3.5" />
              </div>
            )}
          </div>
        ))}
        {sending && (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00E5FF]" />
            <span>Executing agent pipeline...</span>
          </div>
        )}
      </div>

      <form onSubmit={handleSend} className="p-3 border-t border-[#1E2738] bg-[#131926] flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message your workflow agent..."
          className="flex-1 h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="h-9 px-3.5 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-50 text-[#0B0F17] flex items-center justify-center"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
}
