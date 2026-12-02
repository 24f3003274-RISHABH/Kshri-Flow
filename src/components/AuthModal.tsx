import { useState } from 'react';
import { CheckCircle2, Loader2, Mail, ShieldCheck, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  registerEmailPassword,
  signInEmailPassword,
  signInWithGoogle,
} from '../lib/firebase';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  user: User | null;
  hasWorkspaceToken: boolean;
  onAuthUpdated: (user: User, hasWorkspace: boolean) => void;
}

export function AuthModal({
  open,
  onClose,
  user,
  hasWorkspaceToken,
  onAuthUpdated,
}: AuthModalProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [includeWorkspace, setIncludeWorkspace] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!open) return null;

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await signInWithGoogle(includeWorkspace);
      onAuthUpdated(res.user, Boolean(res.workspaceToken));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Email and password are required.');
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === 'signup') {
        const created = await registerEmailPassword(email, password, displayName);
        onAuthUpdated(created, false);
        setNotice(
          'Account created. Check your inbox to verify your email address before syncing private workflows to Cloud Firestore.'
        );
      } else {
        const signed = await signInEmailPassword(email, password);
        onAuthUpdated(signed, false);
        onClose();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('operation-not-allowed')) {
        setError(
          'Email/Password sign-in is not yet enabled in your Firebase Console (Authentication -> Sign-in method -> Email/Password). Use Google Sign-In below or enable it in Firebase Console.'
        );
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E2738] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#E6EDF7]">
              {user ? 'Account & Google Workspace' : 'Sign In to Cipher Flow'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Multi-tenant Cloud Firestore sync & Google Workspace Actions
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {user && (
            <div className="p-3 rounded-lg bg-[#0B0F17] border border-[#232D42] space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#E6EDF7]">{user.displayName || user.email}</span>
                <span className="text-emerald-400 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Signed In
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-400">{user.email}</div>
              <div className="text-[11px] text-slate-400">
                Google Workspace Token: {hasWorkspaceToken ? 'Active in session memory' : 'Not linked yet'}
              </div>
            </div>
          )}

          {/* Official Google Sign-In Material Button */}
          <div className="space-y-2.5">
            <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeWorkspace}
                onChange={(e) => setIncludeWorkspace(e.target.checked)}
                className="accent-[#00E5FF] mt-0.5"
              />
              <span>
                Authorize Gmail, Google Sheets, Google Drive, and Google Calendar workflow actions (kept in session memory only)
              </span>
            </label>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="gsi-material-button w-full"
            >
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {user ? 'Reconnect Google Workspace' : 'Sign in with Google'}
                </span>
              </div>
            </button>
          </div>

          {!user && (
            <>
              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-[#232D42]" />
                <span className="shrink mx-3 text-[11px] text-slate-500">or Email & Password</span>
                <div className="flex-grow border-t border-[#232D42]" />
              </div>

              <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0F17] rounded-lg border border-[#1E2738]">
                <button
                  type="button"
                  onClick={() => setMode('signin')}
                  className={`py-1.5 text-xs font-medium rounded-md ${
                    mode === 'signin' ? 'bg-[#172033] text-white' : 'text-slate-400'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => setMode('signup')}
                  className={`py-1.5 text-xs font-medium rounded-md ${
                    mode === 'signup' ? 'bg-[#172033] text-white' : 'text-slate-400'
                  }`}
                >
                  Create Account
                </button>
              </div>

              <form onSubmit={handleEmailAuth} className="space-y-3">
                {mode === 'signup' && (
                  <input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Display Name"
                    className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                  />
                )}
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email address"
                  className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (min 6 characters)"
                  className="w-full h-9 px-3 rounded-md bg-[#0B0F17] border border-[#232D42] text-xs text-[#E6EDF7]"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-9 rounded-md bg-[#1C2740] hover:bg-[#253354] border border-[#344466] text-xs font-semibold text-[#E6EDF7] inline-flex items-center justify-center gap-2"
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                  <span>{mode === 'signup' ? 'Create Account' : 'Sign In with Email'}</span>
                </button>
              </form>
            </>
          )}

          {error && (
            <div className="p-2.5 rounded bg-red-500/10 border border-red-500/30 text-xs text-red-300 leading-relaxed">
              {error}
            </div>
          )}

          {notice && (
            <div className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 leading-relaxed">
              {notice}
            </div>
          )}

          <div className="pt-2 border-t border-[#1E2738] flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-[#00E5FF] shrink-0" />
            <span>Per-tenant Firestore security rules isolate every workflow and encrypted credential by your UID.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
