"use client";

import { ArrowUpRight, CreditCard, Receipt, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { DetailSection } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { listAdminOrders } from "@/features/orders/api/admin-orders-api";
import { statusLabel as orderTypeLabel } from "@/features/orders/lib/format";
import type { OrderListItem } from "@/features/orders/types";
import { listAdminPayments } from "@/features/payments/api/admin-payments-api";
import type { PaymentListItem } from "@/features/payments/types";
import {
  formatDateTime,
  formatMoneyCents,
} from "@/features/subscriptions/lib/format";
import type {
  SubscriptionDetail,
  SubscriptionRenewalAttempt,
} from "@/features/subscriptions/types";

type SubscriptionRenewalsOrdersTabProps = {
  subscription: SubscriptionDetail;
  renewals: SubscriptionRenewalAttempt[];
  canViewOrders: boolean;
  canRetryRenewal: boolean;
  busy: boolean;
  onRetryAttempt: (attemptId: string) => void;
};

export function SubscriptionRenewalsOrdersTab({
  subscription,
  renewals,
  canViewOrders,
  canRetryRenewal,
  busy,
  onRetryAttempt,
}: SubscriptionRenewalsOrdersTabProps) {
  const [orders, setOrders] = useState<OrderListItem[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(canViewOrders);
  const [ordersError, setOrdersError] = useState<string | null>(null);

  const [payments, setPayments] = useState<PaymentListItem[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(canViewOrders);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  useEffect(() => {
    if (!canViewOrders) return;

    let cancelled = false;
    async function run() {
      setLoadingOrders(true);
      setLoadingPayments(true);
      setOrdersError(null);
      setPaymentsError(null);

      const [ordersResult, paymentsResult] = await Promise.allSettled([
        listAdminOrders({ q: subscription.id, take: 20, archived: "ALL" }),
        listAdminPayments({ subscriptionId: subscription.id, take: 20 }),
      ]);

      if (cancelled) return;

      if (ordersResult.status === "fulfilled") {
        setOrders(ordersResult.value.items ?? []);
      } else {
        setOrders([]);
        setOrdersError("Associated orders could not be loaded.");
      }
      setLoadingOrders(false);

      if (paymentsResult.status === "fulfilled") {
        setPayments(paymentsResult.value.items ?? []);
      } else {
        setPayments([]);
        setPaymentsError("Payment history could not be loaded.");
      }
      setLoadingPayments(false);
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [subscription.id, subscription.updatedAt, canViewOrders]);

  return (
    <div className="space-y-4">
      {/* Renewal Attempts */}
      <DetailSection
        title="Renewal Attempts"
        description="Per-period renewal executions, payment snapshots, error codes, and retry controls."
      >
        {renewals.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No renewal attempts recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-160 text-left text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Billing Period</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Payment</th>
                  <th className="py-2 pr-3 font-medium">Order</th>
                  <th className="py-2 pr-3 font-medium">Retries</th>
                  <th className="py-2 pr-3 font-medium">Created</th>
                  {canRetryRenewal ? (
                    <th className="py-2 text-right font-medium">Action</th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {renewals.map((attempt) => (
                  <tr
                    key={attempt.id}
                    className="border-b border-border/70 align-top"
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-mono font-medium text-foreground">
                        {attempt.billingPeriodKey}
                      </div>
                      {attempt.lastErrorCode ? (
                        <div className="mt-0.5 text-[11px] text-destructive">
                          {attempt.lastErrorCode}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge status={attempt.status} />
                    </td>
                    <td className="py-2.5 pr-3 text-muted-foreground">
                      {attempt.paymentStatusSummary ?? "—"}
                    </td>
                    <td className="py-2.5 pr-3">
                      {attempt.orderId ? (
                        <Link
                          href={`/guardian/orders/${attempt.orderId}`}
                          className="inline-flex items-center gap-1 font-mono text-primary underline-offset-4 hover:underline"
                        >
                          {attempt.orderId.slice(0, 8)}…
                          <ArrowUpRight className="size-3" aria-hidden />
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums text-muted-foreground">
                      {attempt.retryCount}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-muted-foreground">
                      {formatDateTime(attempt.createdAt)}
                    </td>
                    {canRetryRenewal ? (
                      <td className="py-2.5 text-right">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => onRetryAttempt(attempt.id)}
                        >
                          <RefreshCw className="size-3" aria-hidden />
                          Retry
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DetailSection>

      {/* Associated Orders */}
      <DetailSection
        title="Associated Orders"
        description="Initial and renewal orders linked to this subscription."
      >
        {/* Always surface quick links to initial & latest orders */}
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-muted/50 px-2.5 py-1 text-muted-foreground">
            <Receipt className="size-3" aria-hidden />
            Initial:{" "}
            {subscription.initialOrder ? (
              <Link
                href={`/guardian/orders/${subscription.initialOrder.id}`}
                className="font-mono font-medium text-primary underline-offset-4 hover:underline"
              >
                {subscription.initialOrder.orderNumber}
              </Link>
            ) : (
              "—"
            )}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-muted/50 px-2.5 py-1 text-muted-foreground">
            <Receipt className="size-3" aria-hidden />
            Latest:{" "}
            {subscription.latestOrder ? (
              <Link
                href={`/guardian/orders/${subscription.latestOrder.id}`}
                className="font-mono font-medium text-primary underline-offset-4 hover:underline"
              >
                {subscription.latestOrder.orderNumber}
              </Link>
            ) : (
              "—"
            )}
          </span>
        </div>

        {!canViewOrders ? (
          <p className="text-xs text-muted-foreground">
            Full order ledger requires Orders view permission.
          </p>
        ) : loadingOrders ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : ordersError ? (
          <p className="text-xs text-muted-foreground">{ordersError}</p>
        ) : orders.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No additional linked orders found.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-135 text-left text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Order #</th>
                  <th className="py-2 pr-3 font-medium">Type</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium text-right">Total</th>
                  <th className="py-2 font-medium">Created</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id} className="border-b border-border/70">
                    <td className="py-2 pr-3">
                      <Link
                        href={`/guardian/orders/${order.id}`}
                        className="inline-flex items-center gap-1 font-mono font-medium text-primary underline-offset-4 hover:underline"
                      >
                        {order.orderNumber}
                        <ArrowUpRight className="size-3" aria-hidden />
                      </Link>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {orderTypeLabel(order.orderType)}
                    </td>
                    <td className="py-2 pr-3">
                      <StatusBadge status={order.status} />
                    </td>
                    <td className="py-2 pr-3 text-right font-medium tabular-nums">
                      {formatMoneyCents(order.totalCents, order.currency)}
                    </td>
                    <td className="py-2 whitespace-nowrap text-muted-foreground">
                      {formatDateTime(order.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DetailSection>

      {/* Payment History */}
      <DetailSection
        title="Payment History"
        description="Authorizations, captures, and refunds recorded under Payments for this subscription."
      >
        {!canViewOrders ? (
          <p className="text-xs text-muted-foreground">
            Payment history requires Orders view permission.
          </p>
        ) : loadingPayments ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : paymentsError ? (
          <p className="text-xs text-muted-foreground">{paymentsError}</p>
        ) : payments.length === 0 ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CreditCard className="size-3.5" aria-hidden />
            No payment records linked to this subscription yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-135 text-left text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Payment</th>
                  <th className="py-2 pr-3 font-medium">Lifecycle</th>
                  <th className="py-2 pr-3 font-medium">Purpose</th>
                  <th className="py-2 pr-3 font-medium text-right">Amount</th>
                  <th className="py-2 font-medium">Created</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id} className="border-b border-border/70">
                    <td className="py-2 pr-3">
                      <Link
                        href={`/guardian/payments/${payment.id}`}
                        className="inline-flex items-center gap-1 font-mono font-medium text-primary underline-offset-4 hover:underline"
                      >
                        {payment.id.slice(0, 8)}…
                        <ArrowUpRight className="size-3" aria-hidden />
                      </Link>
                    </td>
                    <td className="py-2 pr-3">
                      <StatusBadge status={payment.lifecycleState} />
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {payment.purpose}
                    </td>
                    <td className="py-2 pr-3 text-right font-medium tabular-nums">
                      {formatMoneyCents(payment.amountCents, payment.currency)}
                    </td>
                    <td className="py-2 whitespace-nowrap text-muted-foreground">
                      {formatDateTime(payment.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DetailSection>
    </div>
  );
}
