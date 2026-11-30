"use client";

import { ArrowUpRight, CalendarClock, CreditCard, Repeat, ShieldCheck } from "lucide-react";
import Link from "next/link";

import { StatusBadge } from "@/components/ui/status-badge";
import {
  formatDateTime,
  formatMoneyCents,
  intervalLabel,
} from "@/features/subscriptions/lib/format";
import type { SubscriptionDetail } from "@/features/subscriptions/types";

type SubscriptionBillingBannerProps = {
  subscription: SubscriptionDetail;
  canViewPayments: boolean;
};

function renewalCue(
  subscription: SubscriptionDetail,
): { label: string; tone: "overdue" | "soon" } | null {
  if (!subscription.nextRenewalAt) return null;
  if (subscription.status !== "ACTIVE" && subscription.status !== "PAST_DUE") {
    return null;
  }
  const targetMs = Date.parse(subscription.nextRenewalAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffDays = (targetMs - Date.now()) / (1000 * 60 * 60 * 24);
  if (diffDays < 0) return { label: "Renewal date passed", tone: "overdue" };
  if (diffDays <= 7) return { label: "Due within 7d", tone: "soon" };
  return null;
}

export function SubscriptionBillingBanner({
  subscription,
  canViewPayments,
}: SubscriptionBillingBannerProps) {
  const cue = renewalCue(subscription);

  return (
    <section
      aria-label="Subscription billing continuity"
      className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4"
    >
      {/* Plan & Price */}
      <div className="min-w-0 overflow-hidden rounded-xl border border-border border-t-2 border-t-[#1d1d22] bg-[#faf7f0]/95 px-4 py-3 shadow-sm ring-1 ring-foreground/4 dark:border-t-[#efd56a] dark:bg-card/90">
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
          <span>Plan & Cadence</span>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[#1d1d22] text-[#efd56a] dark:bg-[#efd56a]/15 dark:text-[#efd56a]">
            <Repeat className="size-3.5" aria-hidden />
          </span>
        </div>
        <div className="mt-1.5 truncate text-sm font-semibold text-foreground">
          {subscription.plan?.name ?? "—"}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {typeof subscription.plan?.priceCents === "number" &&
          subscription.plan?.currency
            ? `${formatMoneyCents(subscription.plan.priceCents, subscription.plan.currency)} · `
            : ""}
          {intervalLabel(
            subscription.plan?.billingInterval,
            subscription.plan?.intervalCount,
          )}
        </div>
      </div>

      {/* Current Period */}
      <div className="min-w-0 overflow-hidden rounded-xl border border-border border-t-2 border-t-slate-400/70 bg-muted/35 px-4 py-3 shadow-sm ring-1 ring-foreground/4 dark:border-t-slate-500/60 dark:bg-muted/25">
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
          <span>Current Period</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums">
            Cycle #{subscription.cycleNumber}
          </span>
        </div>
        <div className="mt-1.5 text-xs font-medium text-foreground">
          {formatDateTime(subscription.currentPeriodStart)}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          Ends {formatDateTime(subscription.currentPeriodEnd)}
        </div>
      </div>

      {/* Next Renewal */}
      <div
        className={
          cue?.tone === "overdue"
            ? "min-w-0 overflow-hidden rounded-xl border border-border border-t-2 border-t-destructive/80 bg-destructive/4 px-4 py-3 shadow-sm ring-1 ring-foreground/4 dark:bg-destructive/8"
            : "min-w-0 overflow-hidden rounded-xl border border-border border-t-2 border-t-[#efd56a] bg-[#fbf8ee]/95 px-4 py-3 shadow-sm ring-1 ring-foreground/4 dark:bg-[#232018]/80"
        }
      >
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
          <span>Next Renewal</span>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[#efd56a]/30 text-[#5c4810] dark:bg-[#efd56a]/15 dark:text-[#efd56a]">
            <CalendarClock className="size-3.5" aria-hidden />
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-semibold text-foreground">
            {formatDateTime(subscription.nextRenewalAt)}
          </span>
          {cue ? (
            <span
              className={
                cue.tone === "overdue"
                  ? "rounded bg-destructive/12 px-1.5 py-0.5 text-[11px] font-medium text-destructive"
                  : "rounded bg-[#efd56a]/35 px-1.5 py-0.5 text-[11px] font-medium text-[#5c4810] dark:bg-[#efd56a]/18 dark:text-[#efd56a]"
              }
            >
              {cue.label}
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {subscription.endsAt
            ? `Scheduled end ${formatDateTime(subscription.endsAt)}`
            : subscription.pausedAt
              ? `Paused ${formatDateTime(subscription.pausedAt)}`
              : "No fixed end date"}
        </div>
      </div>

      {/* Payment & Clinical Health */}
      <div className="min-w-0 overflow-hidden rounded-xl border border-border border-t-2 border-t-emerald-600/70 bg-card px-4 py-3 shadow-sm ring-1 ring-foreground/4 dark:border-t-emerald-400/60">
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
          <span>Payment & Clinical</span>
          {subscription.clinicalRequirement !== "NONE" ? (
            <ShieldCheck className="size-3.5 shrink-0 text-warning" aria-hidden />
          ) : (
            <CreditCard className="size-3.5 shrink-0" aria-hidden />
          )}
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
          {subscription.paymentStatusSummary ? (
            <StatusBadge
              status={subscription.paymentStatusSummary}
              className="h-auto max-w-full whitespace-normal wrap-break-word text-left"
            />
          ) : (
            <span className="text-xs text-muted-foreground">
              No payment snapshot
            </span>
          )}
          {subscription.clinicalRequirement !== "NONE" ? (
            <StatusBadge
              status={subscription.clinicalRequirement}
              className="h-auto max-w-full whitespace-normal wrap-break-word text-left"
            />
          ) : null}
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          {subscription.latestPaymentId && canViewPayments ? (
            <Link
              href={`/guardian/payments/${subscription.latestPaymentId}`}
              className="inline-flex items-center gap-1 font-mono text-primary underline-offset-4 hover:underline"
            >
              Payment {subscription.latestPaymentId.slice(0, 8)}…
              <ArrowUpRight className="size-3" aria-hidden />
            </Link>
          ) : subscription.latestPaymentId ? (
            <span className="font-mono">
              Ref {subscription.latestPaymentId.slice(0, 8)}…
            </span>
          ) : (
            "No payment recorded yet"
          )}
        </div>
      </div>
    </section>
  );
}
