import cron, { type ScheduledTask } from 'node-cron';
import type { WorkflowGraph } from '../src/shared/types';
import { workflowRunner } from './workflowRunner';

/**
 * Real server-side `node-cron` scheduler manager.
 * Automatically arms and disarms cron tasks whenever workflows toggle Active/Inactive.
 */
class CronManager {
  private tasks = new Map<string, ScheduledTask>();

  syncWorkflow(workflow: WorkflowGraph): void {
    // Disarm any existing jobs for this workflow first
    this.disarmWorkflow(workflow.id);

    if (!workflow.active) return;

    const scheduleNodes = workflow.nodes.filter((n) => n.type === 'schedule_trigger');
    for (const node of scheduleNodes) {
      const expr = String(node.config.cronExpression || '').trim();
      if (!expr || !cron.validate(expr)) continue;

      const taskKey = `${workflow.id}:${node.id}`;
      const task = cron.schedule(
        expr,
        () => {
          workflowRunner
            .execute({
              workflow,
              ownerId: workflow.ownerId,
              triggerNodeId: node.id,
              triggerType: `cron:${expr}`,
              triggerPayload: {
                scheduledAt: new Date().toISOString(),
                cronExpression: expr,
              },
            })
            .catch((err) => {
              console.error(`[CronManager] Failed run for ${taskKey}:`, err);
            });
        },
        {
          timezone: String(node.config.timezone || workflow.settings?.timezone || 'UTC'),
        }
      );

      this.tasks.set(taskKey, task);
    }
  }

  disarmWorkflow(workflowId: string): void {
    for (const [key, task] of this.tasks.entries()) {
      if (key.startsWith(`${workflowId}:`)) {
        task.stop();
        this.tasks.delete(key);
      }
    }
  }

  getActiveJobCount(): number {
    return this.tasks.size;
  }
}

export const cronManager = new CronManager();
