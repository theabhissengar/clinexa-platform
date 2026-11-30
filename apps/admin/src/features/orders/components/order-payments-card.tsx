"use client";

import { ArrowUpRight, CreditCard } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { DetailSection, FieldGrid } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { retryAdminOrderPayment } from "@/features/orders/api/admin-orders-api";
import { OrderPaymentRetryPanel } from "@/features/orders/components/order-payment-retry-panel";
import { formatDateTime, formatMoneyCents } from "@/features/orders/lib/format";
import type { OrderDetail } from "@/features/orders/types";
import { listAdminPayments } from "@/features/payments/api/admin-payments-api";
import type { PaymentListItem } from "@/features/payments/types";
import { CopyableId } from "@/features/shared/components/copyable-id";

type OrderPaymentsCardProps = {
  order: OrderDetail;
  canEdit: boolean;
  onOrderRefreshed: () => Promise<void>;
};

export function OrderPaymentsCard({
  order,
  canEdit,
  onOrderRefreshed,
}: OrderPaymentsCardProps) {
  const [payments, setPayments] = useState<PaymentListItem[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoadingPayments(true);
      setPaymentsError(null);
      try {
        const res = await listAdminPayments({ orderId: order.id, take: 20 });
        if (cancelled) return;
        setPayments(res.items ?? []);
      } catch {
        if (cancelled) return;
        setPayments([]);
        setPaymentsError("Payment ledger is unavailable for this view.");
      } finally {
        if (!cancelled) setLoadingPayments(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [order.id, order.updatedAt]);

  return (
    <DetailSection
      title="Payment & Reconciliation"
      description="Payment execution, refunds, and gateway reconciliation are owned by Payments."
      actions={
        order.latestPaymentId ? (
          <Button
            size="sm"
            variant="outline"
            render={<Link href={`/guardian/payments/${order.latestPaymentId}`} />}
          >
            Open latest payment
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Button>
        ) : undefined
      }
    >
      <FieldGrid columns={2}>
        <div>
          <div className="text-xs text-muted-foreground">Status summary</div>
          <div className="mt-1">
            {order.paymentStatusSummary ? (
              <StatusBadge status={order.paymentStatusSummary} />
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Refunded total</div>
          <div className="mt-1 text-sm font-medium tabular-nums">
            {formatMoneyCents(order.refundedTotalCents, order.currency)}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Latest payment</div>
          <div className="mt-1">
            {order.latestPaymentId ? (
              <Link
                href={`/guardian/payments/${order.latestPaymentId}`}
                className="inline-flex items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline"
              >
                {order.latestPaymentId.slice(0, 12)}…
                <ArrowUpRight className="size-3" aria-hidden />
              </Link>
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Payment intent ref</div>
          <div className="mt-1">
            {order.paymentIntentId ? (
              <CopyableId
                value={order.paymentIntentId}
                label="payment intent reference"
              />
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </div>
        </div>
      </FieldGrid>

      <div className="mt-4 border-t border-border/80 pt-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <CreditCard className="size-3.5" aria-hidden />
            Payment History
          </h3>
          {payments.length > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {payments.length} record{payments.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>

        {loadingPayments ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : paymentsError ? (
          <p className="text-xs text-muted-foreground">{paymentsError}</p>
        ) : payments.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No payment attempts recorded for this order yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-130 text-left text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Payment</th>
                  <th className="py-2 pr-3 font-medium">Lifecycle</th>
                  <th className="py-2 pr-3 font-medium">Purpose</th>
                  <th className="py-2 pr-3 font-medium">Amount</th>
                  <th className="py-2 font-medium">Created</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id} className="border-b border-border/70">
                    <td className="py-2 pr-3">
                      <Link
                        href={`/guardian/payments/${payment.id}`}
                        className="inline-flex items-center gap-1 font-mono font-medium text-primary hover:underline"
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
                    <td className="py-2 pr-3 font-medium tabular-nums">
                      {formatMoneyCents(payment.amountCents, payment.currency)}
                    </td>
                    <td className="py-2 text-muted-foreground whitespace-nowrap">
                      {formatDateTime(payment.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {order.status === "PAYMENT_PENDING" && canEdit ? (
        <div className="mt-4">
          <OrderPaymentRetryPanel
            orderId={order.id}
            patientUserId={order.patientUserId}
            context="admin"
            onRetry={async (paymentMethodId) => {
              await retryAdminOrderPayment(order.id, paymentMethodId);
              await onOrderRefreshed();
            }}
          />
        </div>
      ) : null}
    </DetailSection>
  );
}
