import { useState } from 'react';
import { KeyRound, Loader2, Lock, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import type { CredentialRecord, CredentialType } from '../shared/types';

interface CredentialVaultModalProps {
  open: boolean;
  onClose: () => void;
  credentials: CredentialRecord[];
  ownerId: string;
  onCreateCredential: (cred: CredentialRecord) => Promise<void>;
  onDeleteCredential: (id: string) => Promise<void>;
}

const CREDENTIAL_TYPE_FIELDS: Record<
  CredentialType,
  { label: string; fields: Array<{ key: string; label: string; secret?: boolean; placeholder: string }> }
> = {
  bearer_token: {
    label: 'Bearer Token',
    fields: [{ key: 'token', label: 'Bearer Token', secret: true, placeholder: 'Paste secret token...' }],
  },
  api_key: {
    label: 'API Key Header',
    fields: [
      { key: 'headerName', label: 'Header Name', placeholder: 'x-api-key' },
      { key: 'apiKey', label: 'API Key Value', secret: true, placeholder: 'Paste secret key...' },
    ],
  },
  webhook_secret: {
    label: 'Webhook HMAC Secret',
    fields: [{ key: 'secret', label: 'Signing Secret', secret: true, placeholder: 'whsec_...' }],
  },
  basic_auth: {
    label: 'Basic Auth',
    fields: [
      { key: 'username', label: 'Username', placeholder: 'service_user' },
      { key: 'password', label: 'Password', secret: true, placeholder: '••••••••' },
    ],
  },
  custom_header: {
    label: 'Custom Header',
    fields: [
      { key: 'headerName', label: 'Header Name', placeholder: 'X-Custom-Auth' },
      { key: 'headerValue', label: 'Header Value', secret: true, placeholder: 'Secret value' },
    ],
  },
  smtp: {
    label: 'SMTP Server',
    fields: [
      { key: 'host', label: 'SMTP Host', placeholder: 'smtp.postmarkapp.com' },
      { key: 'port', label: 'Port', placeholder: '587' },
      { key: 'username', label: 'Username', placeholder: 'smtp_user' },
      { key: 'password', label: 'Password', secret: true, placeholder: '••••••••' },
    ],
  },
  database: {
    label: 'Database / Supabase REST',
    fields: [
      { key: 'endpointUrl', label: 'Endpoint URL', placeholder: 'https://project.supabase.co' },
      { key: 'apiKey', label: 'Service / Anon Key', secret: true, placeholder: 'Paste database key...' },
    ],
  },
  oauth2: {
    label: 'OAuth2 Access Token',
    fields: [{ key: 'token', label: 'Access Token', secret: true, placeholder: 'ya29...' }],
  },
};

export function CredentialVaultModal({
  open,
  onClose,
  credentials,
  ownerId,
  onCreateCredential,
  onDeleteCredential,
}: CredentialVaultModalProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState<CredentialType>('bearer_token');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const schema = CREDENTIAL_TYPE_FIELDS[type];

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Credential name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/vault/encrypt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerId,
          name: name.trim(),
          type,
          secrets: fieldValues,
        }),
      });
      const data = (await res.json()) as { credential?: CredentialRecord; error?: string };
      if (!res.ok || !data.credential) {
        throw new Error(data.error || 'Failed to encrypt credential');
      }
      await onCreateCredential(data.credential);
      setName('');
      setFieldValues({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">AES-256-GCM Credential Vault</h2>
              <p className="text-xs text-slate-400">
                Secrets are encrypted server-side before persistence and never decrypted in the browser.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#1E2738]">
          {/* Create Form */}
          <form onSubmit={handleSave} className="p-5 space-y-3.5">
            <h3 className="text-xs font-semibold text-slate-300">Store New Encrypted Secret</h3>

            <div className="space-y-1">
              <label className="text-xs text-slate-400">Display Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. GitHub PAT or Slack Alerts"
                className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-slate-400">Credential Type</label>
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as CredentialType);
                  setFieldValues({});
                }}
                className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
              >
                {Object.entries(CREDENTIAL_TYPE_FIELDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            {schema.fields.map((f) => (
              <div key={f.key} className="space-y-1">
                <label className="text-xs text-slate-400">{f.label}</label>
                <input
                  type={f.secret ? 'password' : 'text'}
                  value={fieldValues[f.key] || ''}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  placeholder={f.placeholder}
                  className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
                />
              </div>
            ))}

            {error && (
              <div className="p-2.5 rounded bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={saving}
              className="w-full h-9 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#0B0F17] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>Encrypt & Save to Vault</span>
            </button>
          </form>

          {/* Stored Credentials List */}
          <div className="p-5 space-y-3 bg-[#101521]">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-300">Saved Vault Entries ({credentials.length})</h3>
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                AES-256-GCM
              </span>
            </div>

            {credentials.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No encrypted credentials stored yet. Add API keys, Bearer tokens, or HMAC secrets on the left.
              </div>
            ) : (
              <div className="space-y-2">
                {credentials.map((cred) => (
                  <div
                    key={cred.id}
                    className="p-3 rounded-lg bg-[#131926] border border-[#232D42] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Lock className="w-3 h-3 text-[#00E5FF] shrink-0" />
                        <span className="text-xs font-semibold text-[#E6EDF7] truncate">{cred.name}</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 mt-1">
                        {cred.type} · {cred.keyHint}
                      </div>
                    </div>
                    <button
                      onClick={() => onDeleteCredential(cred.id)}
                      className="p-1.5 text-slate-500 hover:text-red-400 transition-colors"
                      title="Delete credential"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
