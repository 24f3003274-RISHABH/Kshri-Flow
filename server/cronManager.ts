import cron, { type ScheduledTask } from 'node-cron';
import type { WorkflowGraph } from '../src/shared/types';
import { store } from './storageAdapter';
import { workflowRunner } from './workflowRunner';

export interface RegisteredCronJob {
  key: string;
  workflowId: string;
  workflowName: string;
  ownerId: string;
  nodeId: string;
  cronExpression: string;
  timezone: string;
  registeredAt: string;
}

/**
 * Real server-side `node-cron` scheduler manager.
 * Automatically restores all active workflows on server boot, coordinates execution
 * with a persisted distributed lock (`store.acquireDistributedLock`) so horizontally
 * scaled replicas never duplicate a scheduled tick, and stops cleanly on SIGTERM/SIGINT.
 */
class CronManager {
  private tasks = new Map<string, ScheduledTask>();
  private metadata = new Map<string, RegisteredCronJob>();

  syncWorkflow(workflow: WorkflowGraph): number {
    this.disarmWorkflow(workflow.id);
    if (!workflow.active) return 0;

    let registered = 0;
    const scheduleNodes = workflow.nodes.filter((n) => n.type === 'schedule_trigger');
    for (const node of scheduleNodes) {
      const expr = String(node.config.cronExpression || '').trim();
      if (!expr || !cron.validate(expr)) continue;

      const timezone = String(node.config.timezone || workflow.settings?.timezone || 'UTC');
      const taskKey = `${workflow.id}:${node.id}`;
      const task = cron.schedule(
        expr,
        () => {
          void (async () => {
            const minuteBucket = Math.floor(Date.now() / 55_000);
            const lockKey = `cron:${taskKey}:${minuteBucket}`;
            const acquired = await store.acquireDistributedLock(lockKey, 50_000);
            if (!acquired) return;

            const latestWf = (await store.getWorkflow(workflow.id)) || workflow;
            if (!latestWf.active) return;

            await workflowRunner.execute({
              workflow: latestWf,
              ownerId: latestWf.ownerId,
              triggerNodeId: node.id,
              triggerType: `cron:${expr}`,
              triggerPayload: {
                scheduledAt: new Date().toISOString(),
                cronExpression: expr,
              },
            });
          })().catch((err) => {
            console.error(`[Kshri Flow CronManager] Failed run for ${taskKey}:`, err);
          });
        },
        { timezone }
      );

      this.tasks.set(taskKey, task);
      this.metadata.set(taskKey, {
        key: taskKey,
        workflowId: workflow.id,
        workflowName: workflow.name,
        ownerId: workflow.ownerId,
        nodeId: node.id,
        cronExpression: expr,
        timezone,
        registeredAt: new Date().toISOString(),
      });
      registered++;
    }
    return registered;
  }

  disarmWorkflow(workflowId: string): void {
    for (const [key, task] of this.tasks.entries()) {
      if (key.startsWith(`${workflowId}:`)) {
        task.stop();
        this.tasks.delete(key);
        this.metadata.delete(key);
      }
    }
  }

  stopAll(): void {
    for (const task of this.tasks.values()) {
      task.stop();
    }
    this.tasks.clear();
    this.metadata.clear();
  }

  listAll(): RegisteredCronJob[] {
    return Array.from(this.metadata.values());
  }

  listJobsByOwner(ownerId: string): RegisteredCronJob[] {
    return Array.from(this.metadata.values()).filter((j) => j.ownerId === ownerId);
  }

  getActiveJobCount(): number {
    return this.tasks.size;
  }
}

export const cronManager = new CronManager();
