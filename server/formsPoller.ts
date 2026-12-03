import fs from 'fs';
import path from 'path';
import type { WorkflowGraph } from '../src/shared/types';
import { fetchGoogleFormResponses, resolveGoogleAuth } from './googleWorkspace';
import { store } from './storageAdapter';
import { workflowRunner } from './workflowRunner';

export interface FormPollCursor {
  key: string;
  workflowId: string;
  nodeId: string;
  formId: string;
  lastProcessedTimestamp: string;
  processedResponseIds: string[];
  lastPolledAt?: string;
  lastError?: string;
}

export interface ActiveFormPollerInfo {
  key: string;
  workflowId: string;
  ownerId: string;
  nodeId: string;
  formId: string;
  formTitle: string;
  pollIntervalSeconds: number;
  lastProcessedTimestamp?: string;
  lastPolledAt?: string;
  lastError?: string;
}

interface ActivePollerEntry {
  info: ActiveFormPollerInfo;
  timer: ReturnType<typeof setInterval>;
  inFlight: boolean;
}

/**
 * Persistent Google Forms Polling & Deduplication Manager.
 * Polls `forms.responses.list` using a persisted deduplication cursor (`lastProcessedTimestamp`
 * + `processedResponseIds`) so every new form submission triggers the workflow exactly once
 * and survives server restarts.
 */
class FormsPollerManager {
  private pollers = new Map<string, ActivePollerEntry>();
  private cursors = new Map<string, FormPollCursor>();
  private readonly dataDir: string;
  private readonly cursorFilePath: string;

  constructor() {
    this.dataDir = path.resolve(process.cwd(), 'server', 'data');
    this.cursorFilePath = path.resolve(this.dataDir, 'kshriflow-forms-cursors.json');
    if (!this.cursorFilePath.startsWith(this.dataDir + path.sep)) {
      throw new Error('Invalid forms cursor file boundary.');
    }
  }

  init(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (!fs.existsSync(this.cursorFilePath)) return;
      const raw = fs.readFileSync(this.cursorFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as { cursors?: FormPollCursor[] };
      for (const c of parsed.cursors || []) {
        if (c?.key) this.cursors.set(c.key, c);
      }
    } catch (err) {
      console.error('[Kshri Flow FormsPoller] Failed to hydrate cursors:', err);
    }
  }

  private persistCursors(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload = {
        version: 1,
        savedAt: new Date().toISOString(),
        cursors: Array.from(this.cursors.values()),
      };
      const tmpPath = `${this.cursorFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.cursorFilePath);
    } catch (err) {
      console.error('[Kshri Flow FormsPoller] Failed to persist cursors:', err);
    }
  }

  syncWorkflow(workflow: WorkflowGraph): void {
    this.disarmWorkflow(workflow.id);
    if (!workflow.active) return;

    const formTriggers = workflow.nodes.filter((n) => n.type === 'google_forms_trigger');
    for (const trig of formTriggers) {
      const formId = String(trig.config.formId || '').trim();
      if (!formId) continue;

      const key = `${workflow.id}:${trig.id}`;
      const intervalSec = Math.max(15, Math.min(Number(trig.config.pollIntervalSeconds || 60), 3600));
      const existingCursor = this.cursors.get(key);

      // Initialize cursor to "now" if first time arming this formId so historical responses don't flood
      if (!existingCursor || existingCursor.formId !== formId) {
        this.cursors.set(key, {
          key,
          workflowId: workflow.id,
          nodeId: trig.id,
          formId,
          lastProcessedTimestamp: new Date().toISOString(),
          processedResponseIds: [],
        });
        this.persistCursors();
      }

      const info: ActiveFormPollerInfo = {
        key,
        workflowId: workflow.id,
        ownerId: workflow.ownerId,
        nodeId: trig.id,
        formId,
        formTitle: String(trig.config.formTitle || 'Google Form'),
        pollIntervalSeconds: intervalSec,
        lastProcessedTimestamp: this.cursors.get(key)?.lastProcessedTimestamp,
        lastPolledAt: this.cursors.get(key)?.lastPolledAt,
      };

      const entry: ActivePollerEntry = {
        info,
        inFlight: false,
        timer: setInterval(() => {
          void this.pollOnce(key);
        }, intervalSec * 1000),
      };

      this.pollers.set(key, entry);
      // Kick off an immediate non-blocking check
      void this.pollOnce(key);
    }
  }

  private async pollOnce(key: string): Promise<void> {
    const entry = this.pollers.get(key);
    if (!entry || entry.inFlight) return;

    const lockKey = `forms_poll:${key}`;
    const lockTtlMs = Math.max(10_000, Math.min(entry.info.pollIntervalSeconds * 800, 55_000));
    const acquired = await store.acquireDistributedLock(lockKey, lockTtlMs);
    if (!acquired) return;

    entry.inFlight = true;

    try {
      const wf = await store.getWorkflow(entry.info.workflowId);
      if (!wf || !wf.active) {
        this.disarmWorkflow(entry.info.workflowId);
        return;
      }

      const trigNode = wf.nodes.find((n) => n.id === entry.info.nodeId && n.type === 'google_forms_trigger');
      if (!trigNode) return;

      const formId = String(trigNode.config.formId || '').trim();
      if (!formId) return;

      const auth = await resolveGoogleAuth({
        ownerId: wf.ownerId,
        credentialId: trigNode.credentialId,
      });

      if (!auth || auth.mode !== 'oauth2') {
        entry.info.lastError = 'No Google OAuth credential connected for background polling.';
        return;
      }

      const cursor = this.cursors.get(key) || {
        key,
        workflowId: wf.id,
        nodeId: trigNode.id,
        formId,
        lastProcessedTimestamp: new Date().toISOString(),
        processedResponseIds: [],
      };

      const { schema, submissions } = await fetchGoogleFormResponses(
        auth.client,
        formId,
        cursor.lastProcessedTimestamp
      );

      entry.info.formTitle = schema.title;
      entry.info.lastPolledAt = new Date().toISOString();
      entry.info.lastError = undefined;
      cursor.lastPolledAt = entry.info.lastPolledAt;

      const seenSet = new Set(cursor.processedResponseIds);
      const freshSubmissions = submissions.filter((s) => !seenSet.has(s.responseId));

      for (const sub of freshSubmissions) {
        seenSet.add(sub.responseId);
        if (
          !cursor.lastProcessedTimestamp ||
          new Date(sub.submittedAt).getTime() > new Date(cursor.lastProcessedTimestamp).getTime()
        ) {
          cursor.lastProcessedTimestamp = sub.submittedAt;
        }

        await workflowRunner.execute({
          workflow: wf,
          ownerId: wf.ownerId,
          triggerNodeId: trigNode.id,
          triggerType: 'google_forms',
          triggerPayload: sub.fields,
        });
      }

      cursor.processedResponseIds = Array.from(seenSet).slice(-500);
      entry.info.lastProcessedTimestamp = cursor.lastProcessedTimestamp;
      this.cursors.set(key, cursor);
      this.persistCursors();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      entry.info.lastError = msg;
      console.error(`[Kshri Flow FormsPoller] Poll error for ${key}:`, msg);
    } finally {
      entry.inFlight = false;
      await store.releaseDistributedLock(lockKey).catch(() => {});
    }
  }

  disarmWorkflow(workflowId: string): void {
    for (const [key, entry] of this.pollers.entries()) {
      if (entry.info.workflowId === workflowId) {
        clearInterval(entry.timer);
        this.pollers.delete(key);
      }
    }
  }

  stopAll(): void {
    for (const entry of this.pollers.values()) {
      clearInterval(entry.timer);
    }
    this.pollers.clear();
    this.persistCursors();
  }

  listActivePollers(ownerId?: string): ActiveFormPollerInfo[] {
    const all = Array.from(this.pollers.values()).map((e) => e.info);
    return ownerId ? all.filter((p) => p.ownerId === ownerId) : all;
  }

  getActiveCount(): number {
    return this.pollers.size;
  }
}

export const formsPoller = new FormsPollerManager();
