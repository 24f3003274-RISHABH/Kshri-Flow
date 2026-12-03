import crypto from 'crypto';
import { google } from 'googleapis';
import nodemailer from 'nodemailer';
import type { CredentialRecord } from '../src/shared/types';

type OAuth2Client = InstanceType<typeof google.auth.OAuth2>;
import { decryptSecretPayload, encryptSecretPayload, maskSecretValue } from './cryptoVault';
import { store } from './storageAdapter';

export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/forms.responses.readonly',
  'https://www.googleapis.com/auth/forms.body.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

interface PendingOAuthState {
  ownerId: string;
  createdAt: number;
  redirectUri: string;
}

const pendingStates = new Map<string, PendingOAuthState>();
const STATE_TTL_MS = 10 * 60 * 1000;

function pruneExpiredStates(): void {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (now - v.createdAt > STATE_TTL_MS) {
      pendingStates.delete(k);
    }
  }
}

const PLACEHOLDER_ENV_VALUES = new Set([
  '',
  'not_configured',
  'not-configured',
  'unconfigured',
  'none',
  'null',
  'undefined',
  'my_app_url',
  'my_gemini_api_key',
  'changeme',
  'your_client_id',
  'your_client_secret',
]);

/**
 * Checks whether an optional environment variable is actually configured
 * (treats empty strings, `"not_configured"`, and placeholder strings as unset).
 */
export function isConfiguredEnv(value?: string | null): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  if (!normalized || PLACEHOLDER_ENV_VALUES.has(normalized)) return false;
  if (normalized.startsWith('replace_with_') || normalized.startsWith('your_')) return false;
  return true;
}

function isLocalhostBaseUrl(url: string): boolean {
  const normalized = url.trim().toLowerCase().replace(/\/+$/, '');
  return (
    normalized === 'http://localhost:3000' ||
    normalized === 'http://127.0.0.1:3000' ||
    normalized === 'https://localhost:3000'
  );
}

/**
 * Dynamically derives the active public base URL from incoming request headers
 * (`x-forwarded-proto` / `req.protocol` + `x-forwarded-host` / `host`) whenever
 * `APP_BASE_URL` / `APP_URL` is missing, `"not_configured"`, or `http://localhost:3000`.
 */
export function resolveBaseUrl(reqOrigin?: string): string {
  const configuredBase = [process.env.APP_BASE_URL, process.env.APP_URL]
    .map((v) => v?.trim() || '')
    .find((v) => isConfiguredEnv(v) && !isLocalhostBaseUrl(v));

  if (configuredBase) {
    return configuredBase.replace(/\/+$/, '');
  }
  if (reqOrigin && isConfiguredEnv(reqOrigin)) {
    return reqOrigin.trim().replace(/\/+$/, '');
  }
  const fallback = (process.env.APP_BASE_URL || process.env.APP_URL || '').trim();
  if (isConfiguredEnv(fallback)) {
    return fallback.replace(/\/+$/, '');
  }
  return `http://localhost:${Number(process.env.PORT) || 3000}`;
}

export function getGoogleOAuthCallbackUrl(reqOrigin?: string): string {
  const base = resolveBaseUrl(reqOrigin);
  return `${base}/api/oauth/google/callback`;
}

export function isCustomGoogleOAuthConfigured(): boolean {
  const clientId = (process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID)?.trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_OAUTH_CLIENT_SECRET)?.trim();
  return isConfiguredEnv(clientId) && isConfiguredEnv(clientSecret);
}

function createBaseOAuth2Client(redirectUri?: string): OAuth2Client {
  const rawId = (process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID)?.trim();
  const rawSecret = (process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_OAUTH_CLIENT_SECRET)?.trim();
  const clientId = isConfiguredEnv(rawId) ? rawId : undefined;
  const clientSecret = isConfiguredEnv(rawSecret) ? rawSecret : undefined;
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

/**
 * Generates an authorized Google OAuth 2.0 consent URL with offline access + single-use CSRF state.
 */
export function createGoogleOAuthUrl(ownerId: string, reqOrigin?: string): {
  configured: boolean;
  url: string | null;
  callbackUrl: string;
  scopes: readonly string[];
} {
  pruneExpiredStates();
  const callbackUrl = getGoogleOAuthCallbackUrl(reqOrigin);
  if (!isCustomGoogleOAuthConfigured()) {
    return {
      configured: false,
      url: null,
      callbackUrl,
      scopes: GOOGLE_OAUTH_SCOPES,
    };
  }

  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, {
    ownerId,
    createdAt: Date.now(),
    redirectUri: callbackUrl,
  });

  const oauth2Client = createBaseOAuth2Client(callbackUrl);
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: true,
    scope: [...GOOGLE_OAUTH_SCOPES],
    state,
  });

  return {
    configured: true,
    url,
    callbackUrl,
    scopes: GOOGLE_OAUTH_SCOPES,
  };
}

/**
 * Exchanges OAuth callback code for access_token & refresh_token, fetches account email,
 * encrypts with AES-256-GCM, and saves into Credential Vault.
 */
export async function handleGoogleOAuthCallback(code: string, state: string): Promise<{
  credential: CredentialRecord;
  email: string;
}> {
  pruneExpiredStates();
  const entry = pendingStates.get(state);
  if (!entry) {
    throw new Error('Invalid or expired OAuth state parameter. Please restart Google sign-in.');
  }
  pendingStates.delete(state);

  const oauth2Client = createBaseOAuth2Client(entry.redirectUri);
  const { tokens } = await oauth2Client.getToken(code);
  if (!tokens.access_token) {
    throw new Error('Google OAuth token exchange did not return an access_token.');
  }

  oauth2Client.setCredentials(tokens);

  let email = 'google-account@gmail.com';
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const info = await oauth2.userinfo.get();
    if (info.data.email) email = info.data.email;
  } catch {
    // Fallback if userinfo scope wasn't returned
  }

  const secrets: Record<string, string> = {
    provider: 'google_oauth2',
    email,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token || '',
    expiry_date: String(tokens.expiry_date || Date.now() + 3500 * 1000),
    scope: tokens.scope || GOOGLE_OAUTH_SCOPES.join(' '),
  };

  const encryptedPayload = encryptSecretPayload(secrets);
  const credId = `cred_google_${crypto.createHash('sha256').update(`${entry.ownerId}:${email}`).digest('hex').slice(0, 12)}`;
  const nowIso = new Date().toISOString();

  const existing = await store.getCredential(credId, entry.ownerId);
  const record: CredentialRecord = {
    id: credId,
    ownerId: entry.ownerId,
    name: `Google Account (${email})`,
    type: 'oauth2',
    encryptedPayload,
    keyHint: `${email} · ${tokens.refresh_token ? 'auto-refresh' : maskSecretValue(tokens.access_token)}`,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await store.upsertCredential(record);
  return { credential: record, email };
}

/**
 * Encrypts and stores an active 1P Google Workspace session token into the user's Vault
 * so nodes (Google Forms Trigger, Gmail, Google Sheets) can select it explicitly.
 */
export async function saveGoogleWorkspaceSessionCredential(params: {
  ownerId: string;
  email: string;
  accessToken: string;
}): Promise<CredentialRecord> {
  const email = (params.email || 'google-workspace').trim().slice(0, 180);
  const secrets: Record<string, string> = {
    provider: 'google_workspace_session',
    email,
    access_token: params.accessToken,
    expiry_date: String(Date.now() + 55 * 60 * 1000),
    scope: GOOGLE_OAUTH_SCOPES.join(' '),
  };

  const encryptedPayload = encryptSecretPayload(secrets);
  const credId = `cred_gws_${crypto.createHash('sha256').update(`${params.ownerId}:${email}`).digest('hex').slice(0, 12)}`;
  const nowIso = new Date().toISOString();
  const existing = await store.getCredential(credId, params.ownerId);

  const record: CredentialRecord = {
    id: credId,
    ownerId: params.ownerId,
    name: `Google Account (${email})`,
    type: 'oauth2',
    encryptedPayload,
    keyHint: `${email} · Workspace OAuth`,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await store.upsertCredential(record);
  return record;
}

export type ResolvedGoogleAuth =
  | {
      mode: 'oauth2';
      client: OAuth2Client;
      email?: string;
      source: 'vault' | 'workspace_header';
    }
  | {
      mode: 'smtp_app_password';
      smtp: {
        host: string;
        port: number;
        username: string;
        password: string;
      };
      email: string;
    };

/**
 * Resolves Google authentication for a node or API route.
 * Priority:
 * 1. Explicit Vault credentialId (OAuth2 with automatic refresh_token rotation, or SMTP Google App Password)
 * 2. Active x-workspace-token Bearer header from 1P Google Sign-In
 * 3. Most recent Google OAuth2 Vault credential owned by ownerId
 */
export async function resolveGoogleAuth(params: {
  ownerId: string;
  credentialId?: string;
  workspaceAccessToken?: string;
  allowSmtpFallback?: boolean;
}): Promise<ResolvedGoogleAuth | null> {
  const { ownerId, credentialId, workspaceAccessToken, allowSmtpFallback } = params;

  const hydrateOAuthRecord = async (record: CredentialRecord): Promise<ResolvedGoogleAuth | null> => {
    const secrets = decryptSecretPayload(record.encryptedPayload);

    if (record.type === 'smtp') {
      if (!allowSmtpFallback) return null;
      const username = (secrets.username || '').trim();
      const password = (secrets.password || '').trim();
      if (!username || !password) return null;
      return {
        mode: 'smtp_app_password',
        smtp: {
          host: (secrets.host || 'smtp.gmail.com').trim(),
          port: Number(secrets.port || 465),
          username,
          password,
        },
        email: username,
      };
    }

    if (record.type !== 'oauth2') return null;

    let accessToken = (secrets.access_token || secrets.token || '').trim();
    const refreshToken = (secrets.refresh_token || '').trim();
    const expiryDate = Number(secrets.expiry_date || 0);

    const oauth2Client = createBaseOAuth2Client(getGoogleOAuthCallbackUrl());
    oauth2Client.setCredentials({
      access_token: accessToken || undefined,
      refresh_token: refreshToken || undefined,
      expiry_date: expiryDate || undefined,
    });

    // Automatically refresh expired OAuth2 access_token when refresh_token + custom OAuth client are present
    const isNearExpiry = expiryDate > 0 && expiryDate <= Date.now() + 60_000;
    if ((!accessToken || isNearExpiry) && refreshToken && isCustomGoogleOAuthConfigured()) {
      try {
        const refreshed = await oauth2Client.refreshAccessToken();
        const creds = refreshed.credentials;
        if (creds.access_token) {
          accessToken = creds.access_token;
          oauth2Client.setCredentials({
            access_token: creds.access_token,
            refresh_token: creds.refresh_token || refreshToken,
            expiry_date: creds.expiry_date || Date.now() + 3500 * 1000,
          });
          const nextSecrets: Record<string, string> = {
            ...secrets,
            access_token: creds.access_token,
            refresh_token: creds.refresh_token || refreshToken,
            expiry_date: String(creds.expiry_date || Date.now() + 3500 * 1000),
          };
          await store.upsertCredential({
            ...record,
            encryptedPayload: encryptSecretPayload(nextSecrets),
            updatedAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        console.error('[Kshri Flow] Google OAuth token refresh failed:', err);
        if (!accessToken) {
          throw new Error('Google OAuth access token expired and automatic refresh failed. Reconnect Google Account in Credentials Manager.');
        }
      }
    }

    if (!accessToken) return null;

    return {
      mode: 'oauth2',
      client: oauth2Client,
      email: secrets.email,
      source: 'vault',
    };
  };

  if (credentialId) {
    const explicit = await store.getCredential(credentialId, ownerId);
    if (explicit) {
      const resolved = await hydrateOAuthRecord(explicit);
      if (resolved) return resolved;
    }
  }

  if (workspaceAccessToken?.trim()) {
    const client = new google.auth.OAuth2();
    client.setCredentials({ access_token: workspaceAccessToken.trim() });
    return {
      mode: 'oauth2',
      client,
      source: 'workspace_header',
    };
  }

  // Fallback to user's saved Google OAuth2 (or SMTP App Password if allowed) credential in Vault
  const ownedCreds = await store.listCredentialsByOwner(ownerId);
  const googleOAuthCred = ownedCreds
    .filter((c) => c.type === 'oauth2')
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
  if (googleOAuthCred) {
    const resolved = await hydrateOAuthRecord(googleOAuthCred);
    if (resolved) return resolved;
  }

  if (allowSmtpFallback) {
    const gmailSmtpCred = ownedCreds.find(
      (c) => c.type === 'smtp' && (c.name.toLowerCase().includes('gmail') || c.name.toLowerCase().includes('google'))
    );
    if (gmailSmtpCred) {
      const resolved = await hydrateOAuthRecord(gmailSmtpCred);
      if (resolved) return resolved;
    }
  }

  return null;
}

// -----------------------------------------------------------------------------
// RFC 2822 MIME Email Builder (CRLF header injection hardened)
// -----------------------------------------------------------------------------
function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

export function buildMimeMessage(params: {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyType?: 'html' | 'text';
  inReplyTo?: string;
  references?: string;
}): { rawBase64Url: string; headers: Record<string, string>; mimeBytes: number } {
  const to = sanitizeHeaderValue(params.to);
  const cc = params.cc ? sanitizeHeaderValue(params.cc) : '';
  const bcc = params.bcc ? sanitizeHeaderValue(params.bcc) : '';
  const subject = sanitizeHeaderValue(params.subject);
  const inReplyTo = params.inReplyTo ? sanitizeHeaderValue(params.inReplyTo) : '';
  const references = params.references ? sanitizeHeaderValue(params.references) : '';
  const isHtml = params.bodyType === 'html';

  const headerLines: string[] = [
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    ...(bcc ? [`Bcc: ${bcc}`] : []),
    `Subject: ${subject}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references ? [`References: ${references}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: ${isHtml ? 'text/html' : 'text/plain'}; charset="UTF-8"`,
    '',
    params.body,
  ];

  const rawString = headerLines.join('\r\n');
  const rawBase64Url = Buffer.from(rawString, 'utf8').toString('base64url');
  return {
    rawBase64Url,
    mimeBytes: Buffer.byteLength(rawString, 'utf8'),
    headers: {
      To: to,
      ...(cc ? { Cc: cc } : {}),
      ...(bcc ? { Bcc: bcc } : {}),
      Subject: subject,
      'Content-Type': isHtml ? 'text/html; charset="UTF-8"' : 'text/plain; charset="UTF-8"',
    },
  };
}

// -----------------------------------------------------------------------------
// Real Google Forms APIs (drive.files.list + forms.get + forms.responses.list)
// -----------------------------------------------------------------------------
export interface GoogleFormSummary {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface GoogleFormQuestion {
  questionId: string;
  title: string;
  type: string;
}

export interface GoogleFormSchema {
  formId: string;
  title: string;
  description: string;
  responderUri?: string;
  questions: GoogleFormQuestion[];
  questionMap: Record<string, string>;
}

export async function listGoogleForms(auth: OAuth2Client): Promise<GoogleFormSummary[]> {
  const drive = google.drive({ version: 'v3', auth });
  const res = await drive.files.list({
    q: "mimeType='application/vnd.google-apps.form' and trashed=false",
    fields: 'files(id, name, modifiedTime, webViewLink)',
    orderBy: 'modifiedTime desc',
    pageSize: 50,
  });
  return (res.data.files || [])
    .filter((f): f is { id: string; name: string; modifiedTime?: string | null; webViewLink?: string | null } =>
      Boolean(f.id && f.name)
    )
    .map((f) => ({
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime || undefined,
      webViewLink: f.webViewLink || undefined,
    }));
}

export async function getGoogleFormSchema(auth: OAuth2Client, formId: string): Promise<GoogleFormSchema> {
  const cleanId = formId.trim();
  if (!cleanId) throw new Error('Google Form ID is required.');
  const forms = google.forms({ version: 'v1', auth });
  const res = await forms.forms.get({ formId: cleanId });
  const data = res.data;

  const questions: GoogleFormQuestion[] = [];
  const questionMap: Record<string, string> = {};

  for (const item of data.items || []) {
    const title = (item.title || 'Untitled Question').trim();
    const singleQuestion = item.questionItem?.question;
    if (singleQuestion?.questionId) {
      const qType = singleQuestion.textQuestion
        ? 'text'
        : singleQuestion.choiceQuestion
          ? 'choice'
          : singleQuestion.scaleQuestion
            ? 'scale'
            : singleQuestion.dateQuestion
              ? 'date'
              : singleQuestion.timeQuestion
                ? 'time'
                : 'question';
      questions.push({ questionId: singleQuestion.questionId, title, type: qType });
      questionMap[singleQuestion.questionId] = title;
    }

    const groupQuestions = item.questionGroupItem?.questions || [];
    for (const gq of groupQuestions) {
      if (gq.questionId) {
        const rowTitle = gq.rowQuestion?.title ? `${title} - ${gq.rowQuestion.title}` : title;
        questions.push({ questionId: gq.questionId, title: rowTitle, type: 'grid' });
        questionMap[gq.questionId] = rowTitle;
      }
    }
  }

  return {
    formId: cleanId,
    title: data.info?.title || data.info?.documentTitle || 'Untitled Google Form',
    description: data.info?.description || '',
    responderUri: data.responderUri || undefined,
    questions,
    questionMap,
  };
}

export interface MappedFormSubmission {
  responseId: string;
  submittedAt: string;
  formId: string;
  formTitle: string;
  respondentEmail?: string;
  fields: Record<string, unknown>;
}

export async function fetchGoogleFormResponses(
  auth: OAuth2Client,
  formId: string,
  sinceIso?: string
): Promise<{ schema: GoogleFormSchema; submissions: MappedFormSubmission[] }> {
  const schema = await getGoogleFormSchema(auth, formId);
  const forms = google.forms({ version: 'v1', auth });
  const filter = sinceIso ? `timestamp > ${sinceIso}` : undefined;

  const res = await forms.forms.responses.list({
    formId: schema.formId,
    ...(filter ? { filter } : {}),
  });

  const rawResponses = res.data.responses || [];
  const submissions: MappedFormSubmission[] = rawResponses
    .map((r) => {
      const fields: Record<string, unknown> = {
        'Response ID': r.responseId || '',
        'Submitted At': r.lastSubmittedTime || r.createTime || new Date().toISOString(),
        'Form Title': schema.title,
        formId: schema.formId,
      };
      if (r.respondentEmail) {
        fields['Respondent Email'] = r.respondentEmail;
      }

      const answers = r.answers || {};
      for (const [qId, answerObj] of Object.entries(answers)) {
        const label = schema.questionMap[qId] || qId;
        const textAnswers = answerObj.textAnswers?.answers?.map((a) => a.value || '').filter(Boolean) || [];
        const fileUploads =
          answerObj.fileUploadAnswers?.answers?.map((a) => a.fileName || a.fileId || '').filter(Boolean) || [];
        if (textAnswers.length === 1) {
          fields[label] = textAnswers[0];
        } else if (textAnswers.length > 1) {
          fields[label] = textAnswers.join(', ');
        } else if (fileUploads.length > 0) {
          fields[label] = fileUploads.join(', ');
        }
      }

      return {
        responseId: r.responseId || crypto.randomUUID(),
        submittedAt: r.lastSubmittedTime || r.createTime || new Date().toISOString(),
        formId: schema.formId,
        formTitle: schema.title,
        respondentEmail: r.respondentEmail || undefined,
        fields,
      };
    })
    .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());

  return { schema, submissions };
}

// -----------------------------------------------------------------------------
// Real Gmail APIs (Send, Reply to Thread, Get Many Messages + Nodemailer App Password)
// -----------------------------------------------------------------------------
export async function sendGmailMessage(
  auth: OAuth2Client,
  params: {
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    body: string;
    bodyType?: 'html' | 'text';
    threadId?: string;
    inReplyTo?: string;
    references?: string;
  }
): Promise<{
  sent: boolean;
  provider: 'gmail_oauth2';
  messageId: string;
  threadId: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  bodyType: 'html' | 'text';
  mimeBytes: number;
}> {
  if (!params.to.trim()) {
    throw new Error('Gmail recipient "To" address is required.');
  }
  const { rawBase64Url, mimeBytes } = buildMimeMessage(params);
  const gmail = google.gmail({ version: 'v1', auth });
  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: {
      raw: rawBase64Url,
      ...(params.threadId?.trim() ? { threadId: params.threadId.trim() } : {}),
    },
  });

  return {
    sent: true,
    provider: 'gmail_oauth2',
    messageId: res.data.id || '',
    threadId: res.data.threadId || params.threadId || '',
    to: params.to,
    ...(params.cc ? { cc: params.cc } : {}),
    ...(params.bcc ? { bcc: params.bcc } : {}),
    subject: params.subject,
    bodyType: params.bodyType === 'html' ? 'html' : 'text',
    mimeBytes,
  };
}

export async function sendGmailViaAppPassword(
  smtp: { host: string; port: number; username: string; password: string },
  params: {
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    body: string;
    bodyType?: 'html' | 'text';
    inReplyTo?: string;
    references?: string;
  }
): Promise<{
  sent: boolean;
  provider: 'gmail_app_password_smtp';
  messageId: string;
  accepted: string[];
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  bodyType: 'html' | 'text';
}> {
  if (!params.to.trim()) {
    throw new Error('Gmail recipient "To" address is required.');
  }
  const transporter = nodemailer.createTransport({
    host: smtp.host || 'smtp.gmail.com',
    port: smtp.port || 465,
    secure: (smtp.port || 465) === 465,
    auth: {
      user: smtp.username,
      pass: smtp.password,
    },
  });

  const isHtml = params.bodyType === 'html';
  const info = await transporter.sendMail({
    from: smtp.username,
    to: params.to,
    ...(params.cc ? { cc: params.cc } : {}),
    ...(params.bcc ? { bcc: params.bcc } : {}),
    subject: params.subject,
    ...(isHtml ? { html: params.body } : { text: params.body }),
    ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
    ...(params.references ? { references: params.references } : {}),
  });

  return {
    sent: true,
    provider: 'gmail_app_password_smtp',
    messageId: info.messageId || '',
    accepted: (info.accepted || []).map(String),
    to: params.to,
    ...(params.cc ? { cc: params.cc } : {}),
    ...(params.bcc ? { bcc: params.bcc } : {}),
    subject: params.subject,
    bodyType: isHtml ? 'html' : 'text',
  };
}

export async function listGmailMessages(
  auth: OAuth2Client,
  params: { query: string; maxResults: number }
): Promise<{
  query: string;
  resultSizeEstimate: number;
  messages: Array<{
    id: string;
    threadId: string;
    snippet: string;
    from: string;
    to: string;
    subject: string;
    date: string;
    messageIdHeader: string;
  }>;
}> {
  const gmail = google.gmail({ version: 'v1', auth });
  const maxResults = Math.max(1, Math.min(params.maxResults || 5, 25));
  const listRes = await gmail.users.messages.list({
    userId: 'me',
    q: params.query || 'is:unread',
    maxResults,
  });

  const refs = listRes.data.messages || [];
  const hydrated = await Promise.all(
    refs.slice(0, maxResults).map(async (ref) => {
      if (!ref.id) return null;
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id: ref.id,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Subject', 'Date', 'Message-ID'],
      });
      const hdrs = msg.data.payload?.headers || [];
      const getH = (name: string) =>
        hdrs.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

      return {
        id: msg.data.id || ref.id,
        threadId: msg.data.threadId || ref.threadId || '',
        snippet: msg.data.snippet || '',
        from: getH('From'),
        to: getH('To'),
        subject: getH('Subject'),
        date: getH('Date'),
        messageIdHeader: getH('Message-ID'),
      };
    })
  );

  return {
    query: params.query || 'is:unread',
    resultSizeEstimate: listRes.data.resultSizeEstimate || hydrated.length,
    messages: hydrated.filter((m): m is NonNullable<typeof m> => Boolean(m)),
  };
}

// -----------------------------------------------------------------------------
// Real Google Sheets APIs (Append Row & Get Rows via official googleapis)
// -----------------------------------------------------------------------------
export async function appendGoogleSheetRows(
  auth: OAuth2Client,
  params: { spreadsheetId: string; range: string; values: unknown[][] }
): Promise<{
  appended: boolean;
  spreadsheetId: string;
  tableRange?: string;
  updatedRange?: string;
  updatedRows?: number;
  updatedCells?: number;
}> {
  const spreadsheetId = params.spreadsheetId.trim();
  if (!spreadsheetId) throw new Error('Google Sheets Spreadsheet ID is required.');
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: params.range.trim() || 'A1',
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: {
      values: params.values,
    },
  });

  return {
    appended: true,
    spreadsheetId,
    tableRange: res.data.tableRange || undefined,
    updatedRange: res.data.updates?.updatedRange || undefined,
    updatedRows: res.data.updates?.updatedRows || params.values.length,
    updatedCells: res.data.updates?.updatedCells || undefined,
  };
}

export async function readGoogleSheetRows(
  auth: OAuth2Client,
  params: { spreadsheetId: string; range: string }
): Promise<{
  spreadsheetId: string;
  range: string;
  rowCount: number;
  rows: unknown[][];
  records: Array<Record<string, unknown>>;
}> {
  const spreadsheetId = params.spreadsheetId.trim();
  if (!spreadsheetId) throw new Error('Google Sheets Spreadsheet ID is required.');
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: params.range.trim() || 'A1:Z100',
  });

  const rows = (res.data.values || []) as unknown[][];
  const records: Array<Record<string, unknown>> = [];
  if (rows.length > 1) {
    const headers = rows[0].map((h, i) => String(h || `col_${i + 1}`).trim());
    for (let r = 1; r < rows.length; r++) {
      const obj: Record<string, unknown> = {};
      headers.forEach((h, i) => {
        obj[h] = rows[r]?.[i] ?? '';
      });
      records.push(obj);
    }
  }

  return {
    spreadsheetId,
    range: res.data.range || params.range,
    rowCount: rows.length,
    rows,
    records,
  };
}

// -----------------------------------------------------------------------------
// Real Google Drive & Calendar Helpers (via official googleapis)
// -----------------------------------------------------------------------------
export async function listGoogleDriveFiles(
  auth: OAuth2Client,
  params: { query: string; pageSize: number }
): Promise<{ files: Array<Record<string, unknown>> }> {
  const drive = google.drive({ version: 'v3', auth });
  const res = await drive.files.list({
    q: params.query || 'trashed = false',
    pageSize: Math.max(1, Math.min(params.pageSize || 10, 50)),
    fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
  });
  return { files: (res.data.files || []) as Array<Record<string, unknown>> };
}

export async function createGoogleDriveTextFile(
  auth: OAuth2Client,
  params: { fileName: string; fileContent: string }
): Promise<{ created: boolean; file: Record<string, unknown> }> {
  const drive = google.drive({ version: 'v3', auth });
  const res = await drive.files.create({
    requestBody: {
      name: params.fileName || 'kshri-flow-output.txt',
      mimeType: 'text/plain',
    },
    media: {
      mimeType: 'text/plain',
      body: params.fileContent || '',
    },
    fields: 'id,name,mimeType,webViewLink',
  });
  return { created: true, file: res.data as Record<string, unknown> };
}

export async function listGoogleCalendarEvents(
  auth: OAuth2Client,
  params: { calendarId: string; maxResults: number }
): Promise<{ events: Array<Record<string, unknown>> }> {
  const calendar = google.calendar({ version: 'v3', auth });
  const res = await calendar.events.list({
    calendarId: params.calendarId || 'primary',
    maxResults: Math.max(1, Math.min(params.maxResults || 10, 25)),
    singleEvents: true,
    orderBy: 'startTime',
    timeMin: new Date().toISOString(),
  });
  return { events: (res.data.items || []) as Array<Record<string, unknown>> };
}

export async function createGoogleCalendarEvent(
  auth: OAuth2Client,
  params: { calendarId: string; summary: string; description: string; startIso: string; durationMinutes: number }
): Promise<{ created: boolean; eventId: string; htmlLink: string; summary: string }> {
  const calendar = google.calendar({ version: 'v3', auth });
  const startDate = new Date(params.startIso || Date.now());
  const endDate = new Date(startDate.getTime() + Math.max(5, params.durationMinutes || 30) * 60000);
  const res = await calendar.events.insert({
    calendarId: params.calendarId || 'primary',
    requestBody: {
      summary: params.summary || 'Kshri Flow Event',
      description: params.description || '',
      start: { dateTime: startDate.toISOString() },
      end: { dateTime: endDate.toISOString() },
    },
  });
  return {
    created: true,
    eventId: res.data.id || '',
    htmlLink: res.data.htmlLink || '',
    summary: res.data.summary || params.summary,
  };
}
