import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error.message || 'Unexpected runtime error' };
  }

  componentDidCatch(error: Error): void {
    console.error('[Cipher Flow ErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      let friendlyDetail = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage) as { error?: string; operationType?: string; path?: string };
        if (parsed.error) {
          friendlyDetail = `${parsed.operationType?.toUpperCase() || 'DATA'} on ${parsed.path || 'database'}: ${parsed.error}`;
        }
      } catch {
        // Keep plain string
      }

      return (
        <div className="h-screen w-screen bg-[#0B0F17] text-[#E6EDF7] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#131926] border border-red-500/30 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-base font-semibold">Studio Runtime Interruption</h2>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              Cipher Flow encountered an error while syncing workspace state. Your workflow graph remains intact.
            </p>
            <pre className="text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg p-3 text-red-300 overflow-x-auto whitespace-pre-wrap">
              {friendlyDetail}
            </pre>
            <button
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-[#00E5FF] text-[#0B0F17] hover:bg-[#33ECFF] transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Recover Studio
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
