import crypto from 'crypto';
import nodemailer from 'nodemailer';
import type { ExecutionItem, WorkflowGraph, WorkflowNode } from '../src/shared/types';
import {
  evaluateExpressionString,
  resolveExpressionsDeep,
  runSandboxedCodeNode,
  type ExpressionContext,
  type NodeLineageRecord,
} from './expressionEngine';
import { decryptSecretPayload } from './cryptoVault';
import { store } from './storageAdapter';
import { validateOutboundUrl } from './ssrfGuard';
import {
  embedTextGemini,
  runGeminiAgent,
  runGeminiLlmChain,
  type AgentToolBinding,
} from './geminiService';
import { discoverExternalMcpTools, invokeExternalMcpTool } from './mcpEngine';

export interface NodeExecutionContext {
  workflow: WorkflowGraph;
  ownerId: string;
  nodeOutputs: Record<string, ExecutionItem[]>;
  lineageById?: Record<string, NodeLineageRecord>;
  parentNodeId?: string;
  workspaceAccessToken?: string;
}

export interface NodeExecutionOutcome {
  items: ExecutionItem[];
  branchOutputs?: Record<string, ExecutionItem[]>;
  toolCalls?: Array<{
    toolName: string;
    serverUrl?: string;
    args: Record<string, unknown>;
    result: unknown;
    durationMs: number;
  }>;
}

function buildExprContext(
  item: ExecutionItem,
  itemIndex: number,
  allItems: ExecutionItem[],
  ctx: NodeExecutionContext,
  nodeId: string
): ExpressionContext {
  const nowIso = new Date().toISOString();
  return {
    $json: item.json || {},
    $binary: item.binary,
    $items: allItems,
    $itemIndex: itemIndex,
    currentNodeId: nodeId,
    parentNodeId: ctx.parentNodeId,
    lineageById: ctx.lineageById,
    nodeOutputs: ctx.nodeOutputs,
    $now: nowIso,
    $today: nowIso.slice(0, 10),
    $vars: ctx.workflow.settings?.variables || {},
  };
}

function compareValues(left: unknown, operator: string, right: unknown): boolean {
  const lStr = left === undefined || left === null ? '' : String(left);
  const rStr = right === undefined || right === null ? '' : String(right);
  const lNum = Number(left);
  const rNum = Number(right);

  switch (operator) {
    case 'equals':
      return lStr.toLowerCase() === rStr.toLowerCase();
    case 'not_equals':
      return lStr.toLowerCase() !== rStr.toLowerCase();
    case 'contains':
      return lStr.toLowerCase().includes(rStr.toLowerCase());
    case 'not_contains':
      return !lStr.toLowerCase().includes(rStr.toLowerCase());
    case 'greater_than':
      return !Number.isNaN(lNum) && !Number.isNaN(rNum) && lNum > rNum;
    case 'less_than':
      return !Number.isNaN(lNum) && !Number.isNaN(rNum) && lNum < rNum;
    case 'is_empty':
      return lStr.trim() === '';
    case 'is_not_empty':
      return lStr.trim() !== '';
    default:
      return lStr === rStr;
  }
}

async function resolveCredentialSecrets(
  credentialId: string | undefined,
  ownerId: string
): Promise<{ type: string; secrets: Record<string, string> } | null> {
  if (!credentialId) return null;
  const record = await store.getCredential(credentialId, ownerId);
  if (!record) return null;
  return {
    type: record.type,
    secrets: decryptSecretPayload(record.encryptedPayload),
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function chunkText(text: string, chunkSize: number): string[] {
  const size = Math.max(100, Math.min(chunkSize || 500, 4000));
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    const slice = text.slice(i, i + size).trim();
    if (slice) chunks.push(slice);
  }
  return chunks.length > 0 ? chunks : [text];
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2
): Promise<globalThis.Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function executeWorkflowNode(
  node: WorkflowNode,
  inputItems: ExecutionItem[],
  ctx: NodeExecutionContext
): Promise<NodeExecutionOutcome> {
  const items = inputItems.length > 0 ? inputItems : [{ json: {} }];
  const cfg = node.config || {};

  switch (node.type) {
    // -----------------------------------------------------------------------
    // TRIGGERS (Root items start lineage at index i)
    // -----------------------------------------------------------------------
    case 'manual_trigger': {
      if (inputItems.length > 0 && Object.keys(inputItems[0].json || {}).length > 0) {
        return {
          items: inputItems.map((it, idx) => ({
            ...it,
            pairedItem: { item: idx, input: 0 },
          })),
        };
      }
      let parsed: unknown = {};
      if (typeof cfg.payloadJson === 'string' && cfg.payloadJson.trim()) {
        parsed = JSON.parse(cfg.payloadJson);
      }
      if (Array.isArray(parsed)) {
        return {
          items: parsed.map((entry, idx) => ({
            json: entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : { value: entry },
            pairedItem: { item: idx, input: 0 },
          })),
        };
      }
      return {
        items: [
          {
            json: (parsed && typeof parsed === 'object' ? parsed : { value: parsed }) as Record<string, unknown>,
            pairedItem: { item: 0, input: 0 },
          },
        ],
      };
    }

    case 'webhook_trigger':
    case 'chat_trigger':
    case 'mcp_server_trigger': {
      return {
        items: items.map((it, idx) => ({
          ...it,
          pairedItem: { item: idx, input: 0 },
        })),
      };
    }

    case 'schedule_trigger': {
      return {
        items: [
          {
            json: {
              ...items[0]?.json,
              triggeredBy: 'schedule_cron',
              cronExpression: cfg.cronExpression || '*/15 * * * *',
              triggeredAt: new Date().toISOString(),
            },
            pairedItem: { item: 0, input: 0 },
          },
        ],
      };
    }

    // -----------------------------------------------------------------------
    // CORE LOGIC & CODE (Strict pairedItem Lineage Preservation)
    // -----------------------------------------------------------------------
    case 'if_condition': {
      const combinator = String(cfg.combinator || 'AND').toUpperCase();
      const conditions = Array.isArray(cfg.conditions)
        ? (cfg.conditions as Array<{ left: string; operator: string; right: string }>)
        : [];
      const trueItems: ExecutionItem[] = [];
      const falseItems: ExecutionItem[] = [];

      items.forEach((item, idx) => {
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const results = conditions.map((c) => {
          const leftVal = evaluateExpressionString(String(c.left ?? ''), exprCtx);
          const rightVal = evaluateExpressionString(String(c.right ?? ''), exprCtx);
          return compareValues(leftVal, c.operator || 'equals', rightVal);
        });
        const matched =
          results.length === 0
            ? true
            : combinator === 'OR'
              ? results.some(Boolean)
              : results.every(Boolean);

        const linkedItem: ExecutionItem = {
          json: item.json,
          ...(item.binary ? { binary: item.binary } : {}),
          pairedItem: { item: idx, input: 0 },
        };

        if (matched) trueItems.push(linkedItem);
        else falseItems.push(linkedItem);
      });

      return {
        items: trueItems.length > 0 ? trueItems : falseItems,
        branchOutputs: { true: trueItems, false: falseItems },
      };
    }

    case 'switch_router': {
      const valueExpr = String(cfg.valueExpression || '');
      const cases = Array.isArray(cfg.cases)
        ? (cfg.cases as Array<{ handle: string; match: string }>)
        : [];
      const branches: Record<string, ExecutionItem[]> = { default: [] };
      for (const c of cases) branches[c.handle] = [];
      const allRouted: ExecutionItem[] = [];

      items.forEach((item, idx) => {
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const evaluated = String(evaluateExpressionString(valueExpr, exprCtx) ?? '').toLowerCase();
        const found = cases.find((c) => evaluated === String(c.match || '').toLowerCase());
        const linkedItem: ExecutionItem = {
          json: item.json,
          ...(item.binary ? { binary: item.binary } : {}),
          pairedItem: { item: idx, input: 0 },
        };
        allRouted.push(linkedItem);
        if (found) {
          branches[found.handle].push(linkedItem);
        } else {
          branches.default.push(linkedItem);
        }
      });

      return { items: allRouted, branchOutputs: branches };
    }

    case 'filter_items': {
      const fieldExpr = String(cfg.field || '');
      const operator = String(cfg.operator || 'is_not_empty');
      const valueExpr = String(cfg.value ?? '');
      const kept: ExecutionItem[] = [];

      items.forEach((item, idx) => {
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const leftVal = evaluateExpressionString(fieldExpr, exprCtx);
        const rightVal = evaluateExpressionString(valueExpr, exprCtx);
        if (compareValues(leftVal, operator, rightVal)) {
          kept.push({
            json: item.json,
            ...(item.binary ? { binary: item.binary } : {}),
            pairedItem: { item: idx, input: 0 },
          });
        }
      });
      return { items: kept };
    }

    case 'set_fields': {
      const keepOnlySet = Boolean(cfg.keepOnlySet);
      const fields = Array.isArray(cfg.fields)
        ? (cfg.fields as Array<{ key: string; value: string }>)
        : [];
      const out: ExecutionItem[] = items.map((item, idx) => {
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const nextJson: Record<string, unknown> = keepOnlySet ? {} : { ...item.json };
        for (const f of fields) {
          if (!f.key?.trim()) continue;
          nextJson[f.key.trim()] = evaluateExpressionString(String(f.value ?? ''), exprCtx);
        }
        return {
          ...(item.binary ? { binary: item.binary } : {}),
          json: nextJson,
          pairedItem: { item: idx, input: 0 },
        };
      });
      return { items: out };
    }

    case 'merge_data': {
      const mode = String(cfg.mode || 'append');
      const joinKey = String(cfg.joinKey || 'id');
      if (mode === 'combine_by_key' && joinKey) {
        const mergedMap = new Map<string, { json: Record<string, unknown>; refs: Array<{ item: number; input: number }> }>();
        items.forEach((item, idx) => {
          const key = String(item.json[joinKey] ?? crypto.randomUUID());
          const prev = mergedMap.get(key) || { json: {}, refs: [] };
          mergedMap.set(key, {
            json: { ...prev.json, ...item.json },
            refs: [...prev.refs, { item: idx, input: 0 }],
          });
        });
        return {
          items: Array.from(mergedMap.values()).map((entry) => ({
            json: entry.json,
            pairedItem: entry.refs.length === 1 ? entry.refs[0] : entry.refs,
          })),
        };
      }
      return {
        items: items.map((it, idx) => ({
          ...it,
          pairedItem: { item: idx, input: 0 },
        })),
      };
    }

    case 'split_out': {
      const fieldName = String(cfg.fieldToSplit || 'items').trim();
      const out: ExecutionItem[] = [];
      items.forEach((item, idx) => {
        const target = item.json[fieldName];
        if (Array.isArray(target)) {
          for (const elem of target) {
            out.push({
              json:
                elem && typeof elem === 'object'
                  ? (elem as Record<string, unknown>)
                  : { value: elem, parent: item.json },
              pairedItem: { item: idx, input: 0 },
            });
          }
        } else {
          out.push({
            ...item,
            pairedItem: { item: idx, input: 0 },
          });
        }
      });
      return { items: out };
    }

    case 'aggregate_items': {
      const dest = String(cfg.destinationField || 'aggregated').trim() || 'aggregated';
      return {
        items: [
          {
            json: {
              [dest]: items.map((i) => i.json),
              count: items.length,
            },
            pairedItem: items.map((_, idx) => ({ item: idx, input: 0 })),
          },
        ],
      };
    }

    case 'loop_over_items': {
      const batchSize = Math.max(1, Number(cfg.batchSize || 5));
      const batches: ExecutionItem[] = [];
      for (let i = 0; i < items.length; i += batchSize) {
        const chunk = items.slice(i, i + batchSize);
        batches.push({
          json: {
            batchIndex: Math.floor(i / batchSize),
            batchSize: chunk.length,
            items: chunk.map((c) => c.json),
          },
          pairedItem: chunk.map((_, offset) => ({ item: i + offset, input: 0 })),
        });
      }
      return {
        items: batches,
        branchOutputs: {
          loop: batches,
          done: [
            {
              json: { totalItems: items.length, totalBatches: batches.length, completed: true },
              pairedItem: items.map((_, idx) => ({ item: idx, input: 0 })),
            },
          ],
        },
      };
    }

    case 'wait_delay': {
      const delayMs = Math.max(0, Math.min(Number(cfg.delayMs || 500), 15000));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return {
        items: items.map((item, idx) => ({
          ...item,
          json: { ...item.json, waitedMs: delayMs },
          pairedItem: { item: idx, input: 0 },
        })),
      };
    }

    case 'code_js': {
      const code = String(cfg.code || 'return items;');
      const nowIso = new Date().toISOString();
      const out = runSandboxedCodeNode(code, items, {
        $items: items,
        currentNodeId: node.id,
        parentNodeId: ctx.parentNodeId,
        lineageById: ctx.lineageById,
        nodeOutputs: ctx.nodeOutputs,
        $now: nowIso,
        $today: nowIso.slice(0, 10),
        $vars: ctx.workflow.settings?.variables || {},
      });
      return { items: out };
    }

    // -----------------------------------------------------------------------
    // ACTIONS & INTEGRATIONS (Preserve pairedItem per input item)
    // -----------------------------------------------------------------------
    case 'http_request': {
      const cred = await resolveCredentialSecrets(node.credentialId, ctx.ownerId);
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const method = String(cfg.method || 'GET').toUpperCase();
        const rawUrl = String(evaluateExpressionString(String(cfg.url || ''), exprCtx));
        const safeUrl = validateOutboundUrl(rawUrl, { allowLocalMcpPath: true });

        const urlObj = new URL(safeUrl);
        if (typeof cfg.queryParamsJson === 'string' && cfg.queryParamsJson.trim()) {
          const qp = resolveExpressionsDeep(JSON.parse(cfg.queryParamsJson) as Record<string, unknown>, exprCtx);
          for (const [k, v] of Object.entries(qp)) {
            if (v !== undefined && v !== null) urlObj.searchParams.set(k, String(v));
          }
        }

        const headers: Record<string, string> = {
          'User-Agent': 'Kshri-Flow/1.0',
        };
        if (typeof cfg.headersJson === 'string' && cfg.headersJson.trim()) {
          const parsedH = resolveExpressionsDeep(JSON.parse(cfg.headersJson) as Record<string, unknown>, exprCtx);
          for (const [k, v] of Object.entries(parsedH)) {
            if (v !== undefined && v !== null) headers[k] = String(v);
          }
        }

        if (cred) {
          if (cred.type === 'bearer_token' && cred.secrets.token) {
            headers.Authorization = `Bearer ${cred.secrets.token}`;
          } else if (cred.type === 'api_key' && cred.secrets.apiKey) {
            const headerName = cred.secrets.headerName || 'x-api-key';
            headers[headerName] = cred.secrets.apiKey;
          } else if (cred.type === 'basic_auth' && cred.secrets.username) {
            const encoded = Buffer.from(`${cred.secrets.username}:${cred.secrets.password || ''}`).toString('base64');
            headers.Authorization = `Basic ${encoded}`;
          } else if (cred.type === 'custom_header' && cred.secrets.headerName && cred.secrets.headerValue) {
            headers[cred.secrets.headerName] = cred.secrets.headerValue;
          }
        }

        const init: RequestInit = { method, headers };
        if (!['GET', 'HEAD'].includes(method)) {
          if (typeof cfg.bodyJson === 'string' && cfg.bodyJson.trim()) {
            const resolvedBody = resolveExpressionsDeep(JSON.parse(cfg.bodyJson), exprCtx);
            headers['Content-Type'] = headers['Content-Type'] || 'application/json';
            init.body = JSON.stringify(resolvedBody);
          }
        }

        const res = await fetchWithRetry(urlObj.toString(), init, 2);
        const contentType = res.headers.get('content-type') || '';
        const body = contentType.includes('application/json') ? await res.json() : await res.text();
        if (!res.ok) {
          throw new Error(
            `HTTP ${res.status} ${res.statusText}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`
          );
        }

        out.push({
          json: {
            statusCode: res.status,
            url: urlObj.toString(),
            data: body,
          },
          pairedItem: { item: idx, input: 0 },
        });
      }
      return { items: out };
    }

    case 'gmail_action': {
      const token = ctx.workspaceAccessToken;
      if (!token) {
        throw new Error('Google Workspace sign-in required. Connect Google Workspace in the top bar to run Gmail nodes.');
      }
      const operation = String(cfg.operation || 'search');
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        if (operation === 'send') {
          const to = String(evaluateExpressionString(String(cfg.to || ''), exprCtx));
          const subject = String(evaluateExpressionString(String(cfg.subject || ''), exprCtx));
          const bodyText = String(evaluateExpressionString(String(cfg.body || ''), exprCtx));
          const rawMessage = [`To: ${to}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset=utf-8', '', bodyText].join('\r\n');
          const encoded = Buffer.from(rawMessage, 'utf8').toString('base64url');
          const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ raw: encoded }),
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Gmail API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({
            json: { sent: true, to, subject, messageId: data.id, threadId: data.threadId },
            pairedItem: { item: idx, input: 0 },
          });
        } else {
          const query = String(evaluateExpressionString(String(cfg.query || 'is:unread'), exprCtx));
          const maxResults = Math.min(Number(cfg.maxResults || 5), 25);
          const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
          url.searchParams.set('q', query);
          url.searchParams.set('maxResults', String(maxResults));
          const res = await fetch(url.toString(), {
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Gmail API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({
            json: { query, resultSizeEstimate: data.resultSizeEstimate, messages: data.messages || [] },
            pairedItem: { item: idx, input: 0 },
          });
        }
      }
      return { items: out };
    }

    case 'google_sheets_action': {
      const token = ctx.workspaceAccessToken;
      if (!token) {
        throw new Error('Google Workspace sign-in required. Connect Google Workspace in the top bar to run Google Sheets nodes.');
      }
      const operation = String(cfg.operation || 'read');
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const spreadsheetId = String(evaluateExpressionString(String(cfg.spreadsheetId || ''), exprCtx)).trim();
        const range = String(evaluateExpressionString(String(cfg.range || 'A1:F20'), exprCtx)).trim();
        if (!spreadsheetId) {
          throw new Error('Google Sheets Spreadsheet ID is required.');
        }

        if (operation === 'append') {
          const rawVals = typeof cfg.valuesJson === 'string' ? JSON.parse(cfg.valuesJson) : [[]];
          const values = resolveExpressionsDeep(rawVals, exprCtx);
          const res = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ values }),
            }
          );
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Sheets API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({
            json: { appended: true, spreadsheetId, updates: data.updates },
            pairedItem: { item: idx, input: 0 },
          });
        } else {
          const res = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          );
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Sheets API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({
            json: { spreadsheetId, range: data.range, rows: data.values || [] },
            pairedItem: { item: idx, input: 0 },
          });
        }
      }
      return { items: out };
    }

    case 'google_drive_action': {
      const token = ctx.workspaceAccessToken;
      if (!token) {
        throw new Error('Google Workspace sign-in required. Connect Google Workspace in the top bar to run Google Drive nodes.');
      }
      const operation = String(cfg.operation || 'list');
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        if (operation === 'create') {
          const fileName = String(evaluateExpressionString(String(cfg.fileName || 'kshri-flow-output.txt'), exprCtx));
          const fileContent = String(evaluateExpressionString(String(cfg.fileContent || ''), exprCtx));
          const boundary = 'kshri_flow_multipart_boundary';
          const multipartBody = [
            `--${boundary}`,
            'Content-Type: application/json; charset=UTF-8',
            '',
            JSON.stringify({ name: fileName, mimeType: 'text/plain' }),
            `--${boundary}`,
            'Content-Type: text/plain; charset=UTF-8',
            '',
            fileContent,
            `--${boundary}--`,
          ].join('\r\n');

          const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body: multipartBody,
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Drive API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({ json: { created: true, file: data }, pairedItem: { item: idx, input: 0 } });
        } else {
          const q = String(evaluateExpressionString(String(cfg.query || 'trashed = false'), exprCtx));
          const pageSize = Math.min(Number(cfg.pageSize || 10), 50);
          const url = new URL('https://www.googleapis.com/drive/v3/files');
          url.searchParams.set('q', q);
          url.searchParams.set('pageSize', String(pageSize));
          url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,webViewLink)');
          const res = await fetch(url.toString(), {
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Drive API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({ json: { files: data.files || [] }, pairedItem: { item: idx, input: 0 } });
        }
      }
      return { items: out };
    }

    case 'google_calendar_action': {
      const token = ctx.workspaceAccessToken;
      if (!token) {
        throw new Error('Google Workspace sign-in required. Connect Google Workspace in the top bar to run Google Calendar nodes.');
      }
      const operation = String(cfg.operation || 'list');
      const calendarId = encodeURIComponent(String(cfg.calendarId || 'primary'));
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        if (operation === 'create') {
          const summary = String(evaluateExpressionString(String(cfg.summary || 'Kshri Flow Event'), exprCtx));
          const description = String(evaluateExpressionString(String(cfg.description || ''), exprCtx));
          const startIso = String(evaluateExpressionString(String(cfg.startIso || new Date().toISOString()), exprCtx));
          const startDate = new Date(startIso);
          const durationMin = Math.max(5, Number(cfg.durationMinutes || 30));
          const endDate = new Date(startDate.getTime() + durationMin * 60000);
          const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              summary,
              description,
              start: { dateTime: startDate.toISOString() },
              end: { dateTime: endDate.toISOString() },
            }),
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Calendar API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({
            json: { created: true, eventId: data.id, htmlLink: data.htmlLink, summary },
            pairedItem: { item: idx, input: 0 },
          });
        } else {
          const maxResults = Math.min(Number(cfg.maxResults || 10), 25);
          const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`);
          url.searchParams.set('maxResults', String(maxResults));
          url.searchParams.set('singleEvents', 'true');
          url.searchParams.set('orderBy', 'startTime');
          url.searchParams.set('timeMin', new Date().toISOString());
          const res = await fetch(url.toString(), {
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(`Google Calendar API error (${res.status}): ${JSON.stringify(data)}`);
          out.push({ json: { events: data.items || [] }, pairedItem: { item: idx, input: 0 } });
        }
      }
      return { items: out };
    }

    case 'slack_discord_telegram': {
      const cred = await resolveCredentialSecrets(node.credentialId, ctx.ownerId);
      const provider = String(cfg.provider || 'slack');
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const message = String(evaluateExpressionString(String(cfg.message || ''), exprCtx));
        const rawWebhook = String(cfg.webhookUrl || cred?.secrets.webhookUrl || '').trim();

        if (provider === 'telegram') {
          const botToken = cred?.secrets.token || cred?.secrets.apiKey || '';
          const chatId = String(evaluateExpressionString(String(cfg.telegramChatId || ''), exprCtx));
          if (!botToken || !chatId) {
            throw new Error('Telegram requires a Bearer/API Key credential with Bot Token and a Chat ID.');
          }
          const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: message }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(`Telegram API error: ${JSON.stringify(data)}`);
          out.push({ json: { provider: 'telegram', delivered: true, response: data }, pairedItem: { item: idx, input: 0 } });
        } else {
          if (!rawWebhook) {
            throw new Error(`${provider} Webhook URL is required (or attach a Credential Vault secret).`);
          }
          const safeUrl = validateOutboundUrl(rawWebhook);
          const payload = provider === 'discord' ? { content: message } : { text: message };
          const res = await fetch(safeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const text = await res.text();
          if (!res.ok) throw new Error(`${provider} webhook failed (${res.status}): ${text}`);
          out.push({
            json: { provider, delivered: true, statusCode: res.status, response: text },
            pairedItem: { item: idx, input: 0 },
          });
        }
      }
      return { items: out };
    }

    case 'smtp_email': {
      const cred = await resolveCredentialSecrets(node.credentialId, ctx.ownerId);
      const host = cred?.secrets.host || String(cfg.host || '');
      const port = Number(cred?.secrets.port || cfg.port || 587);
      const user = cred?.secrets.username || '';
      const pass = cred?.secrets.password || '';
      if (!host || !user || !pass) {
        throw new Error('SMTP Email requires an SMTP credential in Credential Vault (host, username, password).');
      }

      const transporter = nodemailer.createTransport({
        host,
        port,
        secure: Boolean(cfg.secure) || port === 465,
        auth: { user, pass },
      });

      const out: ExecutionItem[] = [];
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const info = await transporter.sendMail({
          from: String(evaluateExpressionString(String(cfg.from || user), exprCtx)),
          to: String(evaluateExpressionString(String(cfg.to || ''), exprCtx)),
          subject: String(evaluateExpressionString(String(cfg.subject || 'Kshri Flow Notification'), exprCtx)),
          text: String(evaluateExpressionString(String(cfg.text || ''), exprCtx)),
        });
        out.push({
          json: { sent: true, messageId: info.messageId, accepted: info.accepted },
          pairedItem: { item: idx, input: 0 },
        });
      }
      return { items: out };
    }

    case 'database_query': {
      const cred = await resolveCredentialSecrets(node.credentialId, ctx.ownerId);
      const endpointUrl = String(cfg.endpointUrl || cred?.secrets.endpointUrl || '').trim();
      const table = String(cfg.table || '').trim();
      const operation = String(cfg.operation || 'select');
      if (!endpointUrl || !table) {
        throw new Error('Database Query requires a REST/Supabase Endpoint URL and Table name.');
      }
      const safeBase = validateOutboundUrl(endpointUrl);
      const out: ExecutionItem[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const filterQuery = String(evaluateExpressionString(String(cfg.filterQuery || 'select=*&limit=10'), exprCtx));
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (cred?.secrets.apiKey) {
          headers.apikey = cred.secrets.apiKey;
          headers.Authorization = `Bearer ${cred.secrets.apiKey}`;
        } else if (cred?.secrets.token) {
          headers.Authorization = `Bearer ${cred.secrets.token}`;
        }

        const url = `${safeBase.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(table)}${filterQuery ? `?${filterQuery}` : ''}`;
        const method = operation === 'insert' ? 'POST' : operation === 'update' ? 'PATCH' : operation === 'delete' ? 'DELETE' : 'GET';
        const init: RequestInit = { method, headers };
        if (operation === 'insert' || operation === 'update') {
          const parsedBody = resolveExpressionsDeep(JSON.parse(String(cfg.payloadJson || '{}')), exprCtx);
          init.body = JSON.stringify(parsedBody);
        }

        const res = await fetchWithRetry(url, init, 1);
        const data = await res.json();
        if (!res.ok) throw new Error(`Database query failed (${res.status}): ${JSON.stringify(data)}`);
        out.push({ json: { table, operation, rows: data }, pairedItem: { item: idx, input: 0 } });
      }
      return { items: out };
    }

    // -----------------------------------------------------------------------
    // AI & AGENTIC NODES
    // -----------------------------------------------------------------------
    case 'ai_agent': {
      const toolEdges = ctx.workflow.edges.filter(
        (e) => e.target === node.id && (e.targetHandle === 'tool' || e.sourceHandle === 'tool')
      );
      const toolBindings: AgentToolBinding[] = [];

      for (const edge of toolEdges) {
        const toolNode = ctx.workflow.nodes.find((n) => n.id === edge.source && n.type === 'mcp_client_tool');
        if (!toolNode) continue;

        const serverUrl = String(toolNode.config.serverUrl || '').trim();
        if (!serverUrl) continue;
        const transport = (toolNode.config.transport === 'sse' ? 'sse' : 'streamable_http') as
          | 'streamable_http'
          | 'sse';

        const headers: Record<string, string> = {};
        const toolCred = await resolveCredentialSecrets(toolNode.credentialId, ctx.ownerId);
        if (toolCred) {
          const headerName = String(toolNode.config.authHeaderName || 'Authorization');
          if (toolCred.secrets.token) headers[headerName] = `Bearer ${toolCred.secrets.token}`;
          else if (toolCred.secrets.apiKey) headers[headerName] = toolCred.secrets.apiKey;
          else if (toolCred.secrets.headerValue) headers[toolCred.secrets.headerName || headerName] = toolCred.secrets.headerValue;
        }

        const discovered = await discoverExternalMcpTools({ serverUrl, transport, headers });
        const selectedSet =
          Array.isArray(toolNode.config.selectedTools) && toolNode.config.selectedTools.length > 0
            ? new Set(toolNode.config.selectedTools.map(String))
            : null;

        for (const t of discovered) {
          if (selectedSet && !selectedSet.has(t.name)) continue;
          toolBindings.push({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            serverUrl,
            invoke: async (args) =>
              invokeExternalMcpTool({
                serverUrl,
                transport,
                headers,
                toolName: t.name,
                args,
              }),
          });
        }
      }

      const out: ExecutionItem[] = [];
      const allToolCalls: NodeExecutionOutcome['toolCalls'] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const systemPrompt = String(evaluateExpressionString(String(cfg.systemPrompt || ''), exprCtx));
        const userPrompt = String(evaluateExpressionString(String(cfg.userPrompt || ''), exprCtx));
        const enforceJsonSchema = Boolean(cfg.enforceJsonSchema);
        let responseSchemaRaw: Record<string, unknown> | undefined;
        if (enforceJsonSchema && typeof cfg.responseSchemaJson === 'string' && cfg.responseSchemaJson.trim()) {
          responseSchemaRaw = JSON.parse(cfg.responseSchemaJson) as Record<string, unknown>;
        }

        const sessionKey = cfg.memorySessionId
          ? `${ctx.ownerId}:${ctx.workflow.id}:${String(cfg.memorySessionId)}`
          : undefined;

        const agentRes = await runGeminiAgent({
          model: String(cfg.model || 'gemini-4-hydrogen'),
          systemPrompt,
          userPrompt,
          memorySessionKey: sessionKey,
          memoryWindow: Number(cfg.memoryWindow ?? 8),
          enforceJsonSchema,
          responseSchemaRaw,
          tools: toolBindings,
          maxToolIterations: Number(cfg.maxToolIterations || 5),
        });

        allToolCalls.push(...agentRes.toolCalls);

        if (agentRes.parsedJson) {
          out.push({
            json: {
              ...agentRes.parsedJson,
              _agentMeta: {
                model: agentRes.model,
                toolsInvoked: agentRes.toolCalls.length,
              },
              toolCalls: agentRes.toolCalls,
            },
            pairedItem: { item: idx, input: 0 },
          });
        } else {
          out.push({
            json: {
              output: agentRes.text,
              model: agentRes.model,
              toolCalls: agentRes.toolCalls,
            },
            pairedItem: { item: idx, input: 0 },
          });
        }
      }

      return { items: out, toolCalls: allToolCalls };
    }

    case 'llm_chain': {
      const out: ExecutionItem[] = [];
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const prompt = String(evaluateExpressionString(String(cfg.prompt || ''), exprCtx));
        const taskMode = (['generate', 'classify', 'summarize'].includes(String(cfg.taskMode))
          ? String(cfg.taskMode)
          : 'generate') as 'generate' | 'classify' | 'summarize';

        const result = await runGeminiLlmChain({
          model: String(cfg.model || 'gemini-4-hydrogen'),
          taskMode,
          prompt,
          categories: String(cfg.categories || ''),
        });
        out.push({ json: { ...item.json, ...result }, pairedItem: { item: idx, input: 0 } });
      }
      return { items: out };
    }

    case 'vector_store_rag': {
      const operation = String(cfg.operation || 'query');
      const namespace = String(cfg.namespace || 'default').trim() || 'default';
      const chunkSize = Number(cfg.chunkSize || 500);
      const topK = Math.max(1, Math.min(Number(cfg.topK || 3), 20));
      const out: ExecutionItem[] = [];

      const existingDocs = await store.listVectorDocuments(ctx.ownerId, namespace);
      if (existingDocs.length === 0 && typeof cfg.seedDocument === 'string' && cfg.seedDocument.trim()) {
        const seedChunks = chunkText(cfg.seedDocument.trim(), chunkSize);
        const embeddings = await embedTextGemini(seedChunks);
        for (let i = 0; i < seedChunks.length; i++) {
          await store.addVectorDocument({
            id: `vec_${crypto.randomBytes(6).toString('hex')}`,
            ownerId: ctx.ownerId,
            namespace,
            content: seedChunks[i],
            metadata: { source: 'seed', chunkIndex: i },
            embedding: embeddings[i] || [],
            createdAt: new Date().toISOString(),
          });
        }
      }

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const exprCtx = buildExprContext(item, idx, items, ctx, node.id);
        const text = String(evaluateExpressionString(String(cfg.textExpression || ''), exprCtx)).trim();

        if (operation === 'upsert') {
          if (!text) throw new Error('Vector Store RAG upsert requires non-empty text.');
          const chunks = chunkText(text, chunkSize);
          const embeddings = await embedTextGemini(chunks);
          for (let i = 0; i < chunks.length; i++) {
            await store.addVectorDocument({
              id: `vec_${crypto.randomBytes(6).toString('hex')}`,
              ownerId: ctx.ownerId,
              namespace,
              content: chunks[i],
              metadata: { chunkIndex: i },
              embedding: embeddings[i] || [],
              createdAt: new Date().toISOString(),
            });
          }
          out.push({
            json: { namespace, operation: 'upsert', chunksIndexed: chunks.length },
            pairedItem: { item: idx, input: 0 },
          });
        } else {
          const queryText = text || 'overview';
          const [queryEmbedding] = await embedTextGemini([queryText]);
          const docs = await store.listVectorDocuments(ctx.ownerId, namespace);
          const scored = docs
            .map((d) => ({
              id: d.id,
              content: d.content,
              metadata: d.metadata,
              score: Number(cosineSimilarity(queryEmbedding || [], d.embedding).toFixed(4)),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);

          out.push({
            json: {
              ...item.json,
              query: queryText,
              namespace,
              matches: scored,
            },
            pairedItem: { item: idx, input: 0 },
          });
        }
      }
      return { items: out };
    }

    case 'mcp_client_tool': {
      const serverUrl = String(cfg.serverUrl || '').trim();
      if (!serverUrl) throw new Error('MCP Client Tool requires a Server URL.');
      const transport = (cfg.transport === 'sse' ? 'sse' : 'streamable_http') as 'streamable_http' | 'sse';
      const headers: Record<string, string> = {};
      const toolCred = await resolveCredentialSecrets(node.credentialId, ctx.ownerId);
      if (toolCred?.secrets.token) {
        headers[String(cfg.authHeaderName || 'Authorization')] = `Bearer ${toolCred.secrets.token}`;
      } else if (toolCred?.secrets.apiKey) {
        headers[String(cfg.authHeaderName || 'Authorization')] = toolCred.secrets.apiKey;
      }
      const tools = await discoverExternalMcpTools({ serverUrl, transport, headers });
      return {
        items: [{ json: { serverUrl, transport, toolCount: tools.length, tools }, pairedItem: { item: 0, input: 0 } }],
      };
    }

    case 'sticky_note':
      return { items };

    default:
      throw new Error(`Unsupported node type: ${String(node.type)}`);
  }
}
