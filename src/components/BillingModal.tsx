import { useEffect, useState } from 'react';
import { Check, Copy, CreditCard, Loader2, ShieldCheck, Sparkles, Webhook, X, Zap } from 'lucide-react';
import type { PlanTier, WorkspaceUsageRecord } from '../shared/types';
import { PLAN_CATALOG, PLAN_ORDER } from '../shared/plans';

interface BillingModalProps {
  open: boolean;
  onClose: () => void;
  usage: WorkspaceUsageRecord | null;
  onSelectPlan: (plan: PlanTier) => Promise<void>;
}

export function BillingModal({ open, onClose, usage, onSelectPlan }: BillingModalProps) {
  const [currency, setCurrency] = useState<'USD' | 'INR'>('USD');
  const [switchingPlan, setSwitchingPlan] = useState<PlanTier | null>(null);
  const [copiedHook, setCopiedHook] = useState<'stripe' | 'razorpay' | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [runtimeConfig, setRuntimeConfig] = useState<{
    detectedBaseUrl: string;
    stripeWebhook: boolean;
    razorpayWebhook: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    fetch('/api/config/runtime')
      .then((r) => r.json())
      .then(
        (d: {
          detectedBaseUrl?: string;
          optionalFeatures?: { stripeWebhook?: boolean; razorpayWebhook?: boolean };
        }) => {
          setRuntimeConfig({
            detectedBaseUrl: d.detectedBaseUrl || window.location.origin,
            stripeWebhook: Boolean(d.optionalFeatures?.stripeWebhook),
            razorpayWebhook: Boolean(d.optionalFeatures?.razorpayWebhook),
          });
        }
      )
      .catch(() => {});
  }, [open]);

  if (!open) return null;

  const currentPlan: PlanTier = usage?.plan || 'free';
  const execCount = usage?.executionsThisMonth ?? 0;
  const execLimit = usage?.limits.maxExecutionsPerMonth ?? PLAN_CATALOG.free.maxExecutionsPerMonth;
  const execPct = Math.min(100, Math.round((execCount / Math.max(1, execLimit)) * 100));

  const activeWfCount = usage?.activeWorkflowCount ?? 0;
  const activeWfLimit = usage?.limits.maxActiveWorkflows ?? PLAN_CATALOG.free.maxActiveWorkflows;
  const activeWfPct = Math.min(100, Math.round((activeWfCount / Math.max(1, activeWfLimit)) * 100));

  const mcpCount = usage?.mcpEndpointCount ?? 0;
  const mcpLimit = usage?.limits.maxMcpEndpoints ?? PLAN_CATALOG.free.maxMcpEndpoints;

  const activeBaseUrl = (runtimeConfig?.detectedBaseUrl || window.location.origin).replace(/\/+$/, '');
  const stripeWebhookUrl = `${activeBaseUrl}/api/billing/webhook/stripe`;
  const razorpayWebhookUrl = `${activeBaseUrl}/api/billing/webhook/razorpay`;

  const copyWebhook = (provider: 'stripe' | 'razorpay', url: string) => {
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedHook(provider);
    setTimeout(() => setCopiedHook(null), 1500);
  };

  const handlePlanChange = async (tier: PlanTier) => {
    if (tier === currentPlan) return;
    setSwitchingPlan(tier);
    setStatusMessage(null);
    try {
      await onSelectPlan(tier);
      setStatusMessage(`Workspace plan switched to ${PLAN_CATALOG[tier].name}. Quotas updated immediately.`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to update plan.');
    } finally {
      setSwitchingPlan(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[88vh] bg-[#131926] border border-[#232D42] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#1E2738] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <CreditCard className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">Workspace Plan & Execution Quotas</h2>
              <p className="text-xs text-slate-400">
                Real-time monthly execution metering with Stripe & Razorpay webhook readiness.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-md bg-[#0B0F17] border border-[#232D42] p-0.5 text-[11px] font-medium">
              <button
                onClick={() => setCurrency('USD')}
                className={`px-2.5 py-1 rounded transition-colors ${
                  currency === 'USD' ? 'bg-[#1A2438] text-[#00E5FF]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                USD ($) · Stripe
              </button>
              <button
                onClick={() => setCurrency('INR')}
                className={`px-2.5 py-1 rounded transition-colors ${
                  currency === 'INR' ? 'bg-[#1A2438] text-[#00E5FF]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                INR (₹) · Razorpay
              </button>
            </div>
            <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-[#0B0F17]">
          {/* Live Usage Meter Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Monthly Executions ({usage?.billingPeriod || 'Current'})</span>
                <span className="font-mono tabular-nums font-semibold text-[#E6EDF7]">
                  {execCount.toLocaleString()} / {execLimit.toLocaleString()}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0F17] overflow-hidden border border-[#1E2738]">
                <div
                  className={`h-full transition-all ${
                    execPct >= 90 ? 'bg-red-500' : execPct >= 70 ? 'bg-amber-400' : 'bg-[#00E5FF]'
                  }`}
                  style={{ width: `${execPct}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-500">
                {execLimit - execCount > 0
                  ? `${(execLimit - execCount).toLocaleString()} runs remaining this billing cycle`
                  : 'Quota reached — upgrade plan to resume live executions'}
              </div>
            </div>

            <div className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Active Armed Workflows</span>
                <span className="font-mono tabular-nums font-semibold text-[#E6EDF7]">
                  {activeWfCount} / {activeWfLimit}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0F17] overflow-hidden border border-[#1E2738]">
                <div
                  className={`h-full transition-all ${
                    activeWfPct >= 100 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                  style={{ width: `${activeWfPct}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-500">
                Live Webhooks, Cron schedules, Google Forms pollers & MCP Servers
              </div>
            </div>

            <div className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">MCP Server Endpoints</span>
                <span className="font-mono tabular-nums font-semibold text-[#E6EDF7]">
                  {mcpCount} / {mcpLimit}
                </span>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#00E5FF]">
                  {PLAN_CATALOG[currentPlan].name}
                </span>
                <span className="text-[11px] text-slate-500 font-mono">· Active Tier</span>
              </div>
              <div className="text-[11px] text-slate-500">
                Rate limit: {PLAN_CATALOG[currentPlan].webhookRateLimitPerMin} webhook req/min
              </div>
            </div>
          </div>

          {statusMessage && (
            <div className="px-4 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}

          {/* Plan Comparison Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {PLAN_ORDER.map((tier) => {
              const plan = PLAN_CATALOG[tier];
              const isCurrent = tier === currentPlan;
              const isPro = tier === 'pro';
              const priceLabel =
                currency === 'USD'
                  ? plan.priceMonthlyUsd === 0
                    ? '$0'
                    : `$${plan.priceMonthlyUsd}`
                  : plan.priceMonthlyInr === 0
                    ? '₹0'
                    : `₹${plan.priceMonthlyInr.toLocaleString('en-IN')}`;

              return (
                <div
                  key={tier}
                  className={`p-5 rounded-xl border flex flex-col justify-between gap-4 transition-colors ${
                    isCurrent
                      ? 'bg-[#151E30] border-[#00E5FF]'
                      : isPro
                        ? 'bg-[#131926] border-[#7C3AED]/60'
                        : 'bg-[#131926] border-[#232D42]'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-[#E6EDF7]">{plan.name}</span>
                      {isCurrent ? (
                        <span className="text-[10px] font-mono uppercase tracking-wider text-[#00E5FF]">
                          Current Plan
                        </span>
                      ) : isPro ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-violet-300">
                          <Sparkles className="w-3 h-3" />
                          Popular
                        </span>
                      ) : null}
                    </div>

                    <div>
                      <div className="flex items-baseline gap-1">
                        <span className="text-2xl font-bold font-mono tabular-nums text-white">{priceLabel}</span>
                        <span className="text-xs text-slate-400">/ month</span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">{plan.tagline}</p>
                    </div>

                    <ul className="space-y-2 pt-2 border-t border-[#1E2738]">
                      {plan.highlights.map((item) => (
                        <li key={item} className="flex items-start gap-2 text-xs text-slate-300">
                          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    onClick={() => handlePlanChange(tier)}
                    disabled={isCurrent || switchingPlan !== null}
                    className={`w-full h-9 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                      isCurrent
                        ? 'bg-[#0B0F17] border border-[#232D42] text-slate-400 cursor-default'
                        : isPro
                          ? 'bg-[#00E5FF] hover:bg-[#33ECFF] text-[#0B0F17] cursor-pointer'
                          : 'bg-[#1A2438] hover:bg-[#24324D] border border-[#2E3F60] text-[#E6EDF7] cursor-pointer'
                    }`}
                  >
                    {switchingPlan === tier ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Updating...</span>
                      </>
                    ) : isCurrent ? (
                      <span>Active Plan</span>
                    ) : (
                      <>
                        <Zap className="w-3.5 h-3.5" />
                        <span>
                          {tier === 'free'
                            ? 'Switch to Free'
                            : `Activate ${plan.name} (${currency === 'USD' ? 'Stripe' : 'Razorpay'})`}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Payment Webhook Readiness Panel */}
          <div className="p-4 rounded-lg bg-[#131926] border border-[#232D42] space-y-3">
            <div className="flex items-center gap-2">
              <Webhook className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-semibold text-[#E6EDF7]">
                Monetization Webhooks Ready (HMAC-SHA256 Verified)
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Connect your Stripe or Razorpay dashboard directly to these live endpoints. Set{' '}
              <code className="text-slate-200">STRIPE_WEBHOOK_SECRET</code> or{' '}
              <code className="text-slate-200">RAZORPAY_WEBHOOK_SECRET</code> in your deployment environment to
              automatically upgrade or downgrade tenant quotas on subscription events.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div
                className="p-2.5 rounded bg-[#0B0F17] border border-[#1E2738] flex items-center justify-between gap-2"
                title={
                  runtimeConfig?.stripeWebhook
                    ? 'STRIPE_WEBHOOK_SECRET is configured and verifying HMAC signatures'
                    : 'Optional: set STRIPE_WEBHOOK_SECRET in your deployment environment to enable live Stripe webhook verification'
                }
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                    <span>Stripe Webhook Endpoint</span>
                    <span className={runtimeConfig?.stripeWebhook ? 'text-emerald-400' : 'text-amber-400'}>
                      {runtimeConfig?.stripeWebhook ? '· Active' : '· Secret Optional'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-200 truncate">{stripeWebhookUrl}</div>
                </div>
                <button
                  onClick={() => copyWebhook('stripe', stripeWebhookUrl)}
                  className="text-[11px] text-[#00E5FF] inline-flex items-center gap-1 shrink-0"
                >
                  {copiedHook === 'stripe' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedHook === 'stripe' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <div
                className="p-2.5 rounded bg-[#0B0F17] border border-[#1E2738] flex items-center justify-between gap-2"
                title={
                  runtimeConfig?.razorpayWebhook
                    ? 'RAZORPAY_WEBHOOK_SECRET is configured and verifying HMAC signatures'
                    : 'Optional: set RAZORPAY_WEBHOOK_SECRET in your deployment environment to enable live Razorpay webhook verification'
                }
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                    <span>Razorpay Webhook Endpoint</span>
                    <span className={runtimeConfig?.razorpayWebhook ? 'text-emerald-400' : 'text-amber-400'}>
                      {runtimeConfig?.razorpayWebhook ? '· Active' : '· Secret Optional'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-200 truncate">{razorpayWebhookUrl}</div>
                </div>
                <button
                  onClick={() => copyWebhook('razorpay', razorpayWebhookUrl)}
                  className="text-[11px] text-[#00E5FF] inline-flex items-center gap-1 shrink-0"
                >
                  {copiedHook === 'razorpay' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedHook === 'razorpay' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
