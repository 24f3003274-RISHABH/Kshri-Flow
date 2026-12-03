import type { PlanQuotaConfig, PlanTier } from './types';

export const PLAN_CATALOG: Record<PlanTier, PlanQuotaConfig> = {
  free: {
    id: 'free',
    name: 'Free Starter',
    tagline: 'Self-service automation & MCP experimentation',
    priceMonthlyUsd: 0,
    priceMonthlyInr: 0,
    maxExecutionsPerMonth: 500,
    maxActiveWorkflows: 3,
    maxMcpEndpoints: 2,
    webhookRateLimitPerMin: 60,
    highlights: [
      '500 workflow executions / month',
      'Up to 3 active armed workflows (Webhooks, Cron, Forms)',
      'Up to 2 live MCP Server endpoints',
      'AES-256-GCM encrypted Credential Vault',
      'Google Workspace & Gemini AI Agent nodes',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro Builder',
    tagline: 'Production automations for teams & SaaS builders',
    priceMonthlyUsd: 29,
    priceMonthlyInr: 2499,
    maxExecutionsPerMonth: 10000,
    maxActiveWorkflows: 25,
    maxMcpEndpoints: 15,
    webhookRateLimitPerMin: 300,
    highlights: [
      '10,000 workflow executions / month',
      'Up to 25 active armed workflows',
      'Up to 15 live MCP Server endpoints with key rotation',
      'Priority Gemini AI Agent tool-calling & RAG vectors',
      'Full n8n JSON import/export & replay history',
    ],
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise Scale',
    tagline: 'High-throughput orchestration & dedicated SLAs',
    priceMonthlyUsd: 149,
    priceMonthlyInr: 12499,
    maxExecutionsPerMonth: 250000,
    maxActiveWorkflows: 500,
    maxMcpEndpoints: 200,
    webhookRateLimitPerMin: 1200,
    highlights: [
      '250,000 workflow executions / month',
      'Unlimited active workflows & MCP tool servers',
      'Pluggable PostgreSQL / MongoDB persistence',
      'Custom SSRF egress allowlists & audit logs',
      'Dedicated Cloud Run / VPC deployment support',
    ],
  },
};

export const PLAN_ORDER: PlanTier[] = ['free', 'pro', 'enterprise'];

export function isValidPlanTier(val: unknown): val is PlanTier {
  return val === 'free' || val === 'pro' || val === 'enterprise';
}

export function getPlanConfig(plan?: string | null): PlanQuotaConfig {
  if (isValidPlanTier(plan)) {
    return PLAN_CATALOG[plan];
  }
  return PLAN_CATALOG.free;
}

export function getCurrentBillingPeriod(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}
