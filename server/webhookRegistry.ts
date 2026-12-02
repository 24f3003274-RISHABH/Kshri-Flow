import type { WorkflowGraph } from '../src/shared/types';

export interface RegisteredWebhook {
  key: string;
  workflowId: string;
  workflowName: string;
  ownerId: string;
  nodeId: string;
  slug: string;
  httpMethod: string;
  requireHmac: boolean;
  registeredAt: string;
}

/**
 * Live Webhook Listener Registry.
 * Populated automatically on server startup from all persisted active workflows,
 * and synchronized whenever workflows are edited or toggled Active/Inactive.
 */
class WebhookRegistry {
  private listeners = new Map<string, RegisteredWebhook>();

  syncWorkflow(workflow: WorkflowGraph): number {
    this.disarmWorkflow(workflow.id);
    if (!workflow.active) return 0;

    let count = 0;
    const hookNodes = workflow.nodes.filter((n) => n.type === 'webhook_trigger');
    for (const node of hookNodes) {
      const slug = String(node.config.path || 'incoming-hook').replace(/^\/+/, '').trim() || 'incoming-hook';
      const key = `${workflow.id}:${slug}`;
      this.listeners.set(key, {
        key,
        workflowId: workflow.id,
        workflowName: workflow.name,
        ownerId: workflow.ownerId,
        nodeId: node.id,
        slug,
        httpMethod: String(node.config.httpMethod || 'POST').toUpperCase(),
        requireHmac: Boolean(node.config.requireHmac),
        registeredAt: new Date().toISOString(),
      });
      count++;
    }
    return count;
  }

  disarmWorkflow(workflowId: string): void {
    for (const key of this.listeners.keys()) {
      if (key.startsWith(`${workflowId}:`)) {
        this.listeners.delete(key);
      }
    }
  }

  getListener(workflowId: string, slug: string): RegisteredWebhook | undefined {
    const cleanSlug = slug.replace(/^\/+/, '').trim();
    return this.listeners.get(`${workflowId}:${cleanSlug}`);
  }

  listAll(): RegisteredWebhook[] {
    return Array.from(this.listeners.values());
  }

  listByOwner(ownerId: string): RegisteredWebhook[] {
    return Array.from(this.listeners.values()).filter((w) => w.ownerId === ownerId);
  }

  getActiveCount(): number {
    return this.listeners.size;
  }
}

export const webhookRegistry = new WebhookRegistry();
