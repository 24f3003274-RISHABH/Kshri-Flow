import { useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { evaluateExpressionPreview, type PreviewEvalContext } from '../lib/expressionPreview';

export const EXPRESSION_DRAG_MIME = 'application/kshriflow-expr';

interface ExpressionFieldProps {
  value: string;
  onChange: (nextValue: string) => void;
  previewCtx: PreviewEvalContext;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  className?: string;
}

/**
 * n8n-style Expression-Aware Parameter Input / Textarea.
 * - Accepts dragged JSON key pills from the Input Data column (`application/kshriflow-expr`)
 *   and inserts `{{ $json.field }}` or `{{ $("Node").item.json.field }}` at the cursor position.
 * - Renders a live evaluated green preview directly beneath the input box whenever `{{ ... }}` is present.
 */
export function ExpressionField({
  value,
  onChange,
  previewCtx,
  placeholder,
  multiline = false,
  rows = 3,
  className = '',
}: ExpressionFieldProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const evalResult = useMemo(
    () => evaluateExpressionPreview(value, previewCtx),
    [value, previewCtx]
  );

  const handleDragOver = (e: React.DragEvent) => {
    if (
      e.dataTransfer.types.includes(EXPRESSION_DRAG_MIME) ||
      e.dataTransfer.types.includes('text/plain')
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOver) setIsDragOver(true);
    }
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const expr =
      e.dataTransfer.getData(EXPRESSION_DRAG_MIME) || e.dataTransfer.getData('text/plain');
    if (!expr) return;

    const token = expr.trim().startsWith('{{') ? expr.trim() : `{{ ${expr.trim()} }}`;
    const el = inputRef.current;

    if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = value.slice(0, start) + token + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.focus();
        const cursor = start + token.length;
        el.setSelectionRange(cursor, cursor);
      });
    } else {
      onChange(value ? `${value}${value.endsWith(' ') ? '' : ' '}${token}` : token);
    }
  };

  const hasExpr = evalResult.hasExpression;
  const baseClass = `w-full rounded-md bg-[#0B0F17] border text-xs font-mono transition-all focus:outline-none ${
    isDragOver
      ? 'border-[#00E5FF] ring-2 ring-[#00E5FF]/35 bg-[#0E1826]'
      : hasExpr
        ? 'border-[#00E5FF]/50 text-[#00E5FF] focus:border-[#00E5FF]'
        : 'border-[#232D42] text-[#E6EDF7] focus:border-[#00E5FF]'
  } ${className}`;

  return (
    <div className="space-y-1 w-full">
      {multiline ? (
        <textarea
          ref={(el) => {
            inputRef.current = el;
          }}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          placeholder={placeholder}
          className={`${baseClass} p-2.5 leading-relaxed`}
        />
      ) : (
        <input
          ref={(el) => {
            inputRef.current = el;
          }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          placeholder={placeholder}
          className={`${baseClass} h-9 px-2.5`}
        />
      )}

      {isDragOver && (
        <div className="text-[10px] font-mono text-[#00E5FF] px-1">
          Drop JSON key to insert expression
        </div>
      )}

      {evalResult.hasExpression && (
        <div
          className={`px-2 py-1 rounded border text-[11px] font-mono flex items-start gap-1.5 break-all leading-snug ${
            evalResult.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-300'
          }`}
        >
          {evalResult.ok ? (
            <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-3 h-3 text-red-400 shrink-0 mt-0.5" />
          )}
          <span className="min-w-0 flex-1">
            {evalResult.ok
              ? evalResult.preview || '(empty string)'
              : evalResult.error || 'Expression syntax error'}
          </span>
        </div>
      )}
    </div>
  );
}
