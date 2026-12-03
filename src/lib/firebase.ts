import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  CredentialRecord,
  McpEndpointRecord,
  PlanTier,
  WorkflowExecution,
  WorkflowGraph,
} from '../shared/types';
import { getCurrentBillingPeriod } from '../shared/plans';

// Exact 1P Google Workspace scopes configured via set_up_oauth
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/forms.responses.readonly',
  'https://www.googleapis.com/auth/forms.body.readonly',
] as const;

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const auth = getAuth(app);

// In-memory ONLY cache for Google Workspace OAuth access token (never localStorage/sessionStorage)
let cachedWorkspaceToken: string | null = null;
let isSigningIn = false;

export function getWorkspaceAccessToken(): string | null {
  return cachedWorkspaceToken;
}

export function clearWorkspaceAccessToken(): void {
  cachedWorkspaceToken = null;
}

// -----------------------------------------------------------------------------
// Structured Firestore Error Handling (Mandatory per Firebase Skill)
// -----------------------------------------------------------------------------
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Mandatory startup connectivity check
async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: client is offline.');
    }
  }
}
void testConnection();

// -----------------------------------------------------------------------------
// Authentication (Google Sign-In + Google Workspace OAuth + Email/Password)
// -----------------------------------------------------------------------------
export function subscribeAuth(callback: (user: User | null, hasWorkspaceToken: boolean) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user && !isSigningIn) {
      cachedWorkspaceToken = null;
    }
    callback(user, Boolean(cachedWorkspaceToken));
  });
}

export async function signInWithGoogle(includeWorkspaceScopes = true): Promise<{
  user: User;
  workspaceToken: string | null;
}> {
  const provider = new GoogleAuthProvider();
  if (includeWorkspaceScopes) {
    for (const scope of WORKSPACE_SCOPES) {
      provider.addScope(scope);
    }
  }
  provider.setCustomParameters({ prompt: 'select_account' });

  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken && includeWorkspaceScopes) {
      cachedWorkspaceToken = credential.accessToken;
    }
    await ensureUserProfileDoc(result.user);
    return { user: result.user, workspaceToken: cachedWorkspaceToken };
  } finally {
    isSigningIn = false;
  }
}

export async function signInEmailPassword(email: string, password: string): Promise<User> {
  const res = await signInWithEmailAndPassword(auth, email.trim(), password);
  if (res.user.emailVerified) {
    await ensureUserProfileDoc(res.user);
  }
  return res.user;
}

export async function registerEmailPassword(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
  const res = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(res.user, { displayName: displayName.trim().slice(0, 120) });
  }
  await sendEmailVerification(res.user).catch(() => {});
  return res.user;
}

export async function signOutUser(): Promise<void> {
  cachedWorkspaceToken = null;
  await signOut(auth);
}

// -----------------------------------------------------------------------------
// Defensive Payload Sanitizers (Synchronized with firebase-blueprint.json)
// -----------------------------------------------------------------------------
function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `id_${Date.now()}`;
}

function normalizeTimestamp(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return new Date(val).toISOString();
  return new Date().toISOString();
}

async function ensureUserProfileDoc(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email: (user.email || 'user@kshriflow.dev').slice(0, 256),
        displayName: (user.displayName || user.email?.split('@')[0] || 'Kshri Operator').slice(0, 128),
        photoURL: (user.photoURL || '').slice(0, 512),
        plan: 'free',
        executionsThisMonth: 0,
        billingPeriod: getCurrentBillingPeriod(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: (user.displayName || user.email?.split('@')[0] || 'Kshri Operator').slice(0, 128),
        photoURL: (user.photoURL || '').slice(0, 512),
        email: (user.email || 'user@kshriflow.dev').slice(0, 256),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserBillingInFirestore(
  plan: PlanTier,
  executionsThisMonth: number,
  billingPeriod: string
): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const uid = sanitizeId(auth.currentUser.uid);
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      plan,
      executionsThisMonth: Math.max(0, Math.min(Math.floor(executionsThisMonth), 1000000)),
      billingPeriod: /^[0-9]{4}-[0-9]{2}$/.test(billingPeriod) ? billingPeriod : getCurrentBillingPeriod(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// -----------------------------------------------------------------------------
// Multi-Tenant Firestore Repositories (Strict ownerId == uid)
// -----------------------------------------------------------------------------
export function subscribeWorkflows(
  ownerId: string,
  onData: (workflows: WorkflowGraph[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, 'workflows'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: WorkflowGraph[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          ownerId: String(data.ownerId || ownerId),
          name: String(data.name || 'Untitled Workflow'),
          description: String(data.description || ''),
          active: Boolean(data.active),
          version: Number(data.version || 1),
          tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          nodes: Array.isArray(data.nodes) ? data.nodes : [],
          edges: Array.isArray(data.edges) ? data.edges : [],
          settings: data.settings || {
            timezone: 'UTC',
            executionTimeoutMs: 60000,
            saveExecutionData: true,
          },
          createdAt: normalizeTimestamp(data.createdAt),
          updatedAt: normalizeTimestamp(data.updatedAt),
        };
      });
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'workflows');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveWorkflowToFirestore(workflow: WorkflowGraph): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const wfId = sanitizeId(workflow.id);
  const path = `workflows/${wfId}`;
  const ref = doc(db, 'workflows', wfId);

  const sanitizedTags = (workflow.tags || [])
    .map((t) => String(t).trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 10);

  const rawVars = workflow.settings?.variables;
  const sanitizedVariables: Record<string, string> = {};
  if (rawVars && typeof rawVars === 'object') {
    for (const [k, v] of Object.entries(rawVars).slice(0, 50)) {
      const cleanKey = String(k).trim().slice(0, 64);
      if (cleanKey) {
        sanitizedVariables[cleanKey] = String(v ?? '').slice(0, 500);
      }
    }
  }

  const settings: Record<string, unknown> = {
    timezone: String(workflow.settings?.timezone || 'UTC').slice(0, 64),
    executionTimeoutMs: Math.min(Math.max(Number(workflow.settings?.executionTimeoutMs || 60000), 1000), 300000),
    saveExecutionData: Boolean(workflow.settings?.saveExecutionData ?? true),
    ...(Object.keys(sanitizedVariables).length > 0 ? { variables: sanitizedVariables } : {}),
  };

  // Strip undefined values so Firestore native Maps stay clean
  const cleanNodes = JSON.parse(JSON.stringify((workflow.nodes || []).slice(0, 100)));
  const cleanEdges = JSON.parse(JSON.stringify((workflow.edges || []).slice(0, 200)));

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: wfId,
        ownerId: auth.currentUser.uid,
        name: (workflow.name || 'Untitled Workflow').trim().slice(0, 160),
        description: String(workflow.description || '').slice(0, 1000),
        active: Boolean(workflow.active),
        version: Math.max(1, Math.floor(Number(workflow.version || 1))),
        tags: sanitizedTags,
        nodes: cleanNodes,
        edges: cleanEdges,
        settings,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: (workflow.name || 'Untitled Workflow').trim().slice(0, 160),
        description: String(workflow.description || '').slice(0, 1000),
        active: Boolean(workflow.active),
        version: Math.max(1, Math.floor(Number(workflow.version || 1))),
        tags: sanitizedTags,
        nodes: cleanNodes,
        edges: cleanEdges,
        settings,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteWorkflowFromFirestore(workflowId: string): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const wfId = sanitizeId(workflowId);
  const path = `workflows/${wfId}`;
  try {
    await deleteDoc(doc(db, 'workflows', wfId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeCredentials(
  ownerId: string,
  onData: (creds: CredentialRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, 'credentials'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: CredentialRecord[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          ownerId: String(data.ownerId || ownerId),
          name: String(data.name || 'Credential'),
          type: data.type,
          encryptedPayload: String(data.encryptedPayload || ''),
          keyHint: String(data.keyHint || '••••'),
          createdAt: normalizeTimestamp(data.createdAt),
          updatedAt: normalizeTimestamp(data.updatedAt),
        };
      });
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'credentials');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveCredentialToFirestore(cred: CredentialRecord): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const credId = sanitizeId(cred.id);
  const path = `credentials/${credId}`;
  const ref = doc(db, 'credentials', credId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: credId,
        ownerId: auth.currentUser.uid,
        name: cred.name.trim().slice(0, 120),
        type: cred.type,
        encryptedPayload: cred.encryptedPayload.slice(0, 16384),
        keyHint: cred.keyHint.slice(0, 64),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: cred.name.trim().slice(0, 120),
        type: cred.type,
        encryptedPayload: cred.encryptedPayload.slice(0, 16384),
        keyHint: cred.keyHint.slice(0, 64),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCredentialFromFirestore(credentialId: string): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const credId = sanitizeId(credentialId);
  const path = `credentials/${credId}`;
  try {
    await deleteDoc(doc(db, 'credentials', credId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeExecutions(
  ownerId: string,
  onData: (execs: WorkflowExecution[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, 'executions'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: WorkflowExecution[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            ownerId: String(data.ownerId || ownerId),
            workflowId: String(data.workflowId || ''),
            workflowName: String(data.workflowName || 'Workflow'),
            status: data.status,
            triggerType: String(data.triggerType || 'manual'),
            triggerPayload: (data.triggerPayload || {}) as Record<string, unknown>,
            startedAt: normalizeTimestamp(data.startedAt),
            finishedAt: data.finishedAt ? normalizeTimestamp(data.finishedAt) : undefined,
            durationMs: Number(data.durationMs || 0),
            nodeLogs: Array.isArray(data.nodeLogs) ? data.nodeLogs : [],
            error: data.error ? String(data.error) : undefined,
          };
        })
        .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
        .slice(0, 50);
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'executions');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveExecutionToFirestore(exec: WorkflowExecution): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const execId = sanitizeId(exec.id);
  const wfId = sanitizeId(exec.workflowId);
  const path = `executions/${execId}`;
  const ref = doc(db, 'executions', execId);

  // Truncate oversized log payloads to stay well below Firestore 1MB document ceiling
  const compactLogs = JSON.parse(
    JSON.stringify(
      (exec.nodeLogs || []).slice(0, 150).map((log) => ({
        ...log,
        inputItems: (log.inputItems || []).slice(0, 20),
        outputItems: (log.outputItems || []).slice(0, 20),
      }))
    )
  );
  const cleanPayload = JSON.parse(JSON.stringify(exec.triggerPayload || {}));

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const docBody: Record<string, unknown> = {
        id: execId,
        ownerId: auth.currentUser.uid,
        workflowId: wfId,
        workflowName: (exec.workflowName || 'Workflow').slice(0, 160),
        status: exec.status,
        triggerType: (exec.triggerType || 'manual').slice(0, 64),
        triggerPayload: cleanPayload,
        startedAt: serverTimestamp(),
        durationMs: Math.max(0, Number(exec.durationMs || 0)),
        nodeLogs: compactLogs,
      };
      if (exec.finishedAt) docBody.finishedAt = serverTimestamp();
      if (exec.error) docBody.error = String(exec.error).slice(0, 2000);
      await setDoc(ref, docBody);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveMcpEndpointToFirestore(ep: McpEndpointRecord): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const serverId = sanitizeId(ep.id);
  const wfId = sanitizeId(ep.workflowId);
  const path = `mcpEndpoints/${serverId}`;
  const ref = doc(db, 'mcpEndpoints', serverId);
  const cleanTools = JSON.parse(JSON.stringify((ep.tools || []).slice(0, 30)));

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: serverId,
        ownerId: auth.currentUser.uid,
        workflowId: wfId,
        name: (ep.name || 'MCP Server').slice(0, 120),
        description: String(ep.description || '').slice(0, 500),
        active: Boolean(ep.active),
        apiKeyHash: ep.apiKeyHash.slice(0, 128),
        keyPrefix: ep.keyPrefix.slice(0, 24),
        tools: cleanTools,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: (ep.name || 'MCP Server').slice(0, 120),
        description: String(ep.description || '').slice(0, 500),
        active: Boolean(ep.active),
        apiKeyHash: ep.apiKeyHash.slice(0, 128),
        keyPrefix: ep.keyPrefix.slice(0, 24),
        tools: cleanTools,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
