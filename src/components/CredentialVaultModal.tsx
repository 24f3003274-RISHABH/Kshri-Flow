import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { CredentialRecord, CredentialType } from '../shared/types';
import { signInWithGoogle } from '../lib/firebase';

interface CredentialVaultModalProps {
  open: boolean;
  onClose: () => void;
  credentials: CredentialRecord[];
  ownerId: string;
  user: User | null;
  hasWorkspaceToken: boolean;
  onCreateCredential: (cred: CredentialRecord) => Promise<void>;
  onDeleteCredential: (id: string) => Promise<void>;
  onGoogleAccountConnected: (user: User, hasWorkspaceToken: boolean, cred?: CredentialRecord) => void;
}

type ModalTab = 'google' | 'app_password' | 'generic';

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
    label: 'SMTP Server / Gmail App Password',
    fields: [
      { key: 'host', label: 'SMTP Host', placeholder: 'smtp.gmail.com' },
      { key: 'port', label: 'Port', placeholder: '465' },
      { key: 'username', label: 'Email / Username', placeholder: 'you@gmail.com' },
      { key: 'password', label: 'App Password / Secret', secret: true, placeholder: '16-char app password' },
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
    fields: [
      { key: 'email', label: 'Account Email', placeholder: 'you@gmail.com' },
      { key: 'access_token', label: 'Access Token', secret: true, placeholder: 'ya29...' },
      { key: 'refresh_token', label: 'Refresh Token (Optional)', secret: true, placeholder: '1//...' },
    ],
  },
};

export function CredentialVaultModal({
  open,
  onClose,
  credentials,
  ownerId,
  user,
  hasWorkspaceToken,
  onCreateCredential,
  onDeleteCredential,
  onGoogleAccountConnected,
}: CredentialVaultModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('google');
  const [name, setName] = useState('');
  const [type, setType] = useState<CredentialType>('bearer_token');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  // Google App Password quick form
  const [gmailAddress, setGmailAddress] = useState('');
  const [gmailAppPassword, setGmailAppPassword] = useState('');
  const [gmailLabel, setGmailLabel] = useState('Gmail App Password (SMTP)');

  // Google OAuth state
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [customOAuthInfo, setCustomOAuthInfo] = useState<{
    configured: boolean;
    url: string | null;
    callbackUrl: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuccessMsg(null);
    fetch(`/api/oauth/google?ownerId=${encodeURIComponent(ownerId)}`)
      .then((r) => r.json())
      .then((d: { configured?: boolean; url?: string | null; callbackUrl?: string }) => {
        setCustomOAuthInfo({
          configured: Boolean(d.configured),
          url: d.url || null,
          callbackUrl: d.callbackUrl || `${window.location.origin}/api/oauth/google/callback`,
        });
      })
      .catch(() => {});
  }, [open, ownerId]);

  if (!open) return null;

  const schema = CREDENTIAL_TYPE_FIELDS[type];

  const handleOneClickGoogleSignIn = async () => {
    setConnectingGoogle(true);
    setError(null);
    setSuccessMsg(null);
    try {
      // 1. If custom Google Cloud OAuth 2.0 client credentials are configured on the server,
      // open the offline /api/oauth/google consent flow so refresh_token auto-rotation is stored.
      if (customOAuthInfo?.configured && customOAuthInfo.url) {
        const popup = window.open(
          customOAuthInfo.url,
          'kshri_google_oauth',
          'width=540,height=680,menubar=no,toolbar=no'
        );
        if (!popup) {
          throw new Error('Popup was blocked by your browser. Please allow popups for Kshri Flow.');
        }
        setSuccessMsg('Complete Google sign-in in the popup window. Encrypted tokens will appear here automatically.');
        setConnectingGoogle(false);
        return;
      }

      // 2. Otherwise use provisioned 1P Google Workspace Sign-In (works immediately with zero setup!)
      const { user: signedInUser, workspaceToken } = await signInWithGoogle(true);
      let savedCred: CredentialRecord | undefined;

      if (workspaceToken) {
        const res = await fetch('/api/oauth/google/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-workspace-token': `Bearer ${workspaceToken}`,
          },
          body: JSON.stringify({
            ownerId: signedInUser.uid || ownerId,
            email: signedInUser.email || 'Google Workspace',
          }),
        });
        const data = (await res.json()) as { credential?: CredentialRecord };
        if (res.ok && data.credential) {
          savedCred = data.credential;
          await onCreateCredential(data.credential);
        }
      }

      onGoogleAccountConnected(signedInUser, Boolean(workspaceToken), savedCred);
      setSuccessMsg(
        `Connected ${signedInUser.email || 'Google Account'} with Gmail, Google Forms, and Google Sheets access.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleSaveAppPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = gmailAddress.trim();
    const cleanPass = gmailAppPassword.replace(/\s+/g, '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Enter a valid Gmail or Google Workspace email address.');
      return;
    }
    if (cleanPass.length < 8) {
      setError('Enter your 16-character Google App Password.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/vault/encrypt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerId,
          name: gmailLabel.trim() || `Gmail SMTP (${cleanEmail})`,
          type: 'smtp',
          secrets: {
            provider: 'google_app_password',
            host: 'smtp.gmail.com',
            port: '465',
            username: cleanEmail,
            password: cleanPass,
          },
        }),
      });
      const data = (await res.json()) as { credential?: CredentialRecord; error?: string };
      if (!res.ok || !data.credential) {
        throw new Error(data.error || 'Failed to encrypt Gmail App Password.');
      }
      await onCreateCredential(data.credential);
      setGmailAppPassword('');
      setSuccessMsg(`Encrypted Gmail App Password saved for ${cleanEmail}. Select it inside any Gmail node.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGeneric = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Credential name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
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
      setSuccessMsg(`Encrypted "${data.credential.name}" stored in Vault.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">Credentials Manager & AES-256-GCM Vault</h2>
              <p className="text-xs text-slate-400">
                Connect Google Accounts (OAuth 2.0), Gmail App Passwords, or API keys. Secrets are encrypted server-side and never decrypted in the browser.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-[1.15fr_0.85fr] divide-y md:divide-y-0 md:divide-x divide-[#1E2738]">
          {/* Left Panel: Tabs + Forms */}
          <div className="p-5 space-y-4">
            {/* Mode Switcher */}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0B0F17] border border-[#1E2738]">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('google');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors ${
                  activeTab === 'google'
                    ? 'bg-[#172033] text-[#00E5FF] border border-[#2B3B5A]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Google OAuth 2.0
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('app_password');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors ${
                  activeTab === 'app_password'
                    ? 'bg-[#172033] text-[#00E5FF] border border-[#2B3B5A]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Gmail App Password
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('generic');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`py-1.5 px-2 rounded-md text-xs font-medium transition-colors ${
                  activeTab === 'generic'
                    ? 'bg-[#172033] text-[#00E5FF] border border-[#2B3B5A]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                API Keys & Vault
              </button>
            </div>

            {error && (
              <div className="p-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                {error}
              </div>
            )}
            {successMsg && (
              <div className="p-2.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}

            {/* TAB 1: ONE-CLICK CONNECT GOOGLE ACCOUNT */}
            {activeTab === 'google' && (
              <div className="space-y-4">
                <div className="p-4 rounded-lg bg-[#0D1320] border border-[#232D42] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#E6EDF7]">Connect Google Account</h3>
                    {hasWorkspaceToken && (
                      <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Connected{user?.email ? ` (${user.email})` : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Authorize Kshri Flow to read your Google Forms responses, send &amp; reply to emails in Gmail, and append rows to Google Sheets.
                  </p>

                  <div className="space-y-1 text-[11px] font-mono text-slate-400 bg-[#0B0F17] p-2.5 rounded border border-[#1E2738]">
                    <div className="text-slate-300 font-sans font-medium mb-1">Authorized OAuth Scopes:</div>
                    <div>• gmail.send &amp; gmail.readonly</div>
                    <div>• forms.responses.readonly &amp; forms.body.readonly</div>
                    <div>• spreadsheets, drive.readonly &amp; calendar.events</div>
                  </div>

                  {/* Official Google Sign-In Styled Button */}
                  <button
                    type="button"
                    onClick={handleOneClickGoogleSignIn}
                    disabled={connectingGoogle}
                    className="w-full h-10 px-4 rounded-md bg-white hover:bg-slate-100 disabled:opacity-60 text-[#1F1F1F] text-xs font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm transition-colors"
                  >
                    {connectingGoogle ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                    ) : (
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                        />
                      </svg>
                    )}
                    <span>
                      {connectingGoogle
                        ? 'Connecting Google Account...'
                        : customOAuthInfo?.configured
                          ? 'Sign in with Google (Offline Refresh Token)'
                          : 'Sign in with Google'}
                    </span>
                  </button>
                </div>

                {customOAuthInfo && (
                  <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#1E2738] text-[11px] text-slate-400 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-slate-300 font-medium">
                      <span>Active OAuth 2.0 Redirect URI</span>
                      <span
                        className={customOAuthInfo.configured ? 'text-emerald-400' : 'text-cyan-400'}
                        title={
                          customOAuthInfo.configured
                            ? 'Custom GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET detected on server'
                            : 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET optional — using built-in 1P Google Workspace OAuth right now. Paste this Redirect URI into Google Cloud Console when deploying to a custom domain.'
                        }
                      >
                        {customOAuthInfo.configured ? 'Custom Offline Client Active' : 'Built-in Workspace OAuth Active'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded bg-[#131926] border border-[#232D42]">
                      <code className="font-mono text-[10.5px] text-slate-200 break-all select-all">
                        {customOAuthInfo.callbackUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(customOAuthInfo.callbackUrl).catch(() => {});
                          setCopiedCallback(true);
                          setTimeout(() => setCopiedCallback(false), 1600);
                        }}
                        className="px-2 py-1 rounded bg-[#1A2438] hover:bg-[#24324D] border border-[#2E3F60] text-[11px] text-[#00E5FF] inline-flex items-center gap-1 shrink-0 transition-colors"
                        title="Copy active OAuth Redirect URI for Google Cloud Console"
                      >
                        {copiedCallback ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCallback ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    {!customOAuthInfo.configured && (
                      <p className="text-[10.5px] text-slate-500 leading-relaxed">
                        Auto-detected from this deployment’s live URL. Custom <code className="text-slate-300">GOOGLE_CLIENT_ID</code> /{' '}
                        <code className="text-slate-300">GOOGLE_CLIENT_SECRET</code> are optional — you can sign in with Google right now or use the{' '}
                        <button
                          type="button"
                          onClick={() => setActiveTab('app_password')}
                          className="text-[#00E5FF] hover:underline"
                        >
                          Gmail App Password
                        </button>{' '}
                        tab to send real emails in 30 seconds.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: GOOGLE APP PASSWORD (GMAIL SMTP FALLBACK) */}
            {activeTab === 'app_password' && (
              <form onSubmit={handleSaveAppPassword} className="space-y-3.5">
                <div className="p-3 rounded-lg bg-[#0D1320] border border-[#232D42] text-xs text-slate-300 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-[#E6EDF7]">
                    <Mail className="w-3.5 h-3.5 text-[#00E5FF]" />
                    <span>Instant Gmail Delivery via App Password (Nodemailer SMTP)</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Test real Gmail sending immediately without configuring Google Cloud OAuth consent screens. Connects securely over <span className="font-mono text-slate-300">smtp.gmail.com:465 (TLS)</span>.
                  </p>
                  <a
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-[#00E5FF] hover:underline"
                  >
                    <span>Generate a 16-character Google App Password</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="space-y-1">
                  <label className="text-xs text-slate-400">Credential Label</label>
                  <input
                    value={gmailLabel}
                    onChange={(e) => setGmailLabel(e.target.value)}
                    placeholder="Gmail App Password (SMTP)"
                    className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs text-slate-400">Gmail / Workspace Email Address</label>
                  <input
                    type="email"
                    value={gmailAddress}
                    onChange={(e) => setGmailAddress(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs text-slate-400">16-Character Google App Password</label>
                  <input
                    type="password"
                    value={gmailAppPassword}
                    onChange={(e) => setGmailAppPassword(e.target.value)}
                    placeholder="xxxx xxxx xxxx xxxx"
                    className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs font-mono text-[#E6EDF7] focus:outline-none focus:border-[#00E5FF]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full h-9 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#0B0F17] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Encrypt &amp; Save Gmail App Password</span>
                </button>
              </form>
            )}

            {/* TAB 3: GENERIC API KEYS & SECRETS */}
            {activeTab === 'generic' && (
              <form onSubmit={handleSaveGeneric} className="space-y-3.5">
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

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full h-9 rounded-md bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#0B0F17] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Encrypt &amp; Save to Vault</span>
                </button>
              </form>
            )}
          </div>

          {/* Right Panel: Stored Credentials List */}
          <div className="p-5 space-y-3 bg-[#101521]">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-300">Saved Vault Entries ({credentials.length})</h3>
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                AES-256-GCM
              </span>
            </div>

            {credentials.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 leading-relaxed">
                No encrypted credentials stored yet. Connect your Google Account, add a Gmail App Password, or store API keys on the left.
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
                      <div className="text-[11px] font-mono text-slate-400 mt-1 truncate">
                        {cred.type} · {cred.keyHint}
                      </div>
                    </div>
                    <button
                      onClick={() => onDeleteCredential(cred.id)}
                      className="p-1.5 text-slate-500 hover:text-red-400 transition-colors shrink-0"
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
