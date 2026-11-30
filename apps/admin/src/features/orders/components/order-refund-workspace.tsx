"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  RefreshCw,
  RotateCcw,
} from "lucide-react";

import { ConfirmDialog } from "@/components/patterns";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  formatDateTime,
  formatMoneyCents,
} from "@/features/orders/lib/format";
import type { OrderDetail } from "@/features/orders/types";
import {
  getAdminPayment,
  initiateAdminRefund,
  listAdminPayments,
  reconcileAdminPayment,
} from "@/features/payments/api/admin-payments-api";
import {
  getCrmPayment,
  initiateCrmRefund,
  listCrmPayments,
  reconcileCrmPayment,
} from "@/features/payments/api/crm-payments-api";
import type { PaymentDetail } from "@/features/payments/types";
import { getErrorMessage } from "@/features/subscriptions/lib/format";
import { cn } from "@/lib/utils";

type OrderRefundWorkspaceProps = {
  mode: "guardian" | "crm";
  order: OrderDetail;
  canRefund: boolean;
  canReconcile: boolean;
  onRefundComplete: () => Promise<void> | void;
};

/**
 * Strict string-to-minor-units parser (no float arithmetic).
 * Accepts "12", "12.5", "12.50" -> integer cents; returns null if invalid.
 */
function parseAmountToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const [wholePart, fracPart = ""] = cleaned.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const frac = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) {
    return null;
  }
  const total = whole * 100 + frac;
  return total > 0 ? total : null;
}

function makeRefundIdempotencyKey(paymentId: string): string {
  const nonce =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${paymentId}:${nonce}`;
}

export function OrderRefundWorkspace({
  mode,
  order,
  canRefund,
  canReconcile,
  onRefundComplete,
}: OrderRefundWorkspaceProps) {
  const [paymentDetails, setPaymentDetails] = useState<PaymentDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedPaymentId, setSelectedPaymentId] = useState<string>("");
  const [refundType, setRefundType] = useState<"full" | "partial">("full");
  const [amountInput, setAmountInput] = useState<string>("");
  const [reason, setReason] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<
    string | null
  >(null);

  const fetchOrderPayments = useCallback(async (): Promise<PaymentDetail[]> => {
    const listFn = mode === "guardian" ? listAdminPayments : listCrmPayments;
    const getFn = mode === "guardian" ? getAdminPayment : getCrmPayment;
    const list = await listFn({ orderId: order.id, take: 50 });
    return Promise.all(list.items.map((item) => getFn(item.id)));
  }, [mode, order.id]);

  const applyFetchedPayments = useCallback((details: PaymentDetail[]) => {
    setPaymentDetails(details);
    const firstRefundable = details.find((p) => p.refundableCents > 0);
    const fallback =
      firstRefundable ??
      details.find(
        (p) =>
          p.lifecycleState === "CAPTURED" ||
          p.lifecycleState === "REFUND_PENDING" ||
          p.lifecycleState === "REFUNDED",
      ) ??
      details[0];

    setSelectedPaymentId((prev) => {
      if (prev && details.some((d) => d.id === prev && d.refundableCents > 0)) {
        return prev;
      }
      return fallback?.id ?? "";
    });
  }, []);

  const loadOrderPayments = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const details = await fetchOrderPayments();
      applyFetchedPayments(details);
    } catch (err) {
      setLoadError(getErrorMessage(err, "Unable to load order payment details."));
    } finally {
      setLoading(false);
    }
  }, [applyFetchedPayments, fetchOrderPayments]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const details = await fetchOrderPayments();
        if (cancelled) return;
        applyFetchedPayments(details);
        setLoadError(null);
      } catch (err) {
        if (cancelled) return;
        setLoadError(
          getErrorMessage(err, "Unable to load order payment details."),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [applyFetchedPayments, fetchOrderPayments]);

  const aggregate = useMemo(() => {
    let totalCapturedCents = 0;
    let totalRefundedCents = 0;
    let totalReservedRefundCents = 0;
    let totalRefundableCents = 0;
    let hasAmbiguousCapture = false;
    const refundablePayments: PaymentDetail[] = [];
    const allRefunds: Array<{
      paymentId: string;
      currency: string;
      refund: PaymentDetail["refunds"][number];
    }> = [];

    for (const p of paymentDetails) {
      const isCaptured =
        p.lifecycleState === "CAPTURED" ||
        p.lifecycleState === "REFUND_PENDING" ||
        p.lifecycleState === "REFUNDED";
      if (p.lifecycleState === "CAPTURE_PENDING") {
        hasAmbiguousCapture = true;
      }
      if (isCaptured) {
        totalCapturedCents += p.amountCents;
        totalRefundedCents += p.refundedCents;
        totalReservedRefundCents += p.reservedRefundCents ?? 0;
        totalRefundableCents += p.refundableCents;
      }
      if (p.refundableCents > 0) {
        refundablePayments.push(p);
      }
      for (const r of p.refunds) {
        allRefunds.push({ paymentId: p.id, currency: p.currency, refund: r });
      }
    }

    allRefunds.sort(
      (a, b) =>
        new Date(b.refund.createdAt).getTime() -
        new Date(a.refund.createdAt).getTime(),
    );

    return {
      totalCapturedCents,
      totalRefundedCents,
      totalReservedRefundCents,
      totalRefundableCents,
      hasAmbiguousCapture,
      refundablePayments,
      allRefunds,
    };
  }, [paymentDetails]);

  const selectedPayment = useMemo(
    () =>
      paymentDetails.find((p) => p.id === selectedPaymentId) ??
      aggregate.refundablePayments[0] ??
      null,
    [paymentDetails, selectedPaymentId, aggregate.refundablePayments],
  );

  const selectedCurrency = selectedPayment?.currency ?? order.currency;
  const selectedMaxCents = selectedPayment?.refundableCents ?? 0;

  const requestedCents = useMemo(() => {
    if (!selectedPayment || selectedMaxCents <= 0) return null;
    if (refundType === "full") return selectedMaxCents;
    return parseAmountToCents(amountInput);
  }, [selectedPayment, selectedMaxCents, refundType, amountInput]);

  const validationError = useMemo(() => {
    if (!selectedPayment || selectedMaxCents <= 0) return null;
    if (refundType === "partial") {
      if (!amountInput.trim()) return "Enter a refund amount.";
      if (requestedCents == null) {
        return "Enter a valid positive amount with up to 2 decimal places.";
      }
      if (requestedCents > selectedMaxCents) {
        return `Amount cannot exceed remaining refundable balance (${formatMoneyCents(selectedMaxCents, selectedCurrency)}).`;
      }
    }
    if (!reason.trim()) return "A refund reason is required.";
    return null;
  }, [
    selectedPayment,
    selectedMaxCents,
    refundType,
    amountInput,
    requestedCents,
    selectedCurrency,
    reason,
  ]);

  function openConfirmation(event: React.FormEvent) {
    event.preventDefault();
    if (!canRefund || validationError || !selectedPayment || !requestedCents) {
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    setPendingIdempotencyKey(makeRefundIdempotencyKey(selectedPayment.id));
    setConfirmOpen(true);
  }

  async function executeRefund() {
    if (!selectedPayment || !requestedCents || !reason.trim()) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    const key =
      pendingIdempotencyKey ?? makeRefundIdempotencyKey(selectedPayment.id);
    try {
      const refundFn =
        mode === "guardian" ? initiateAdminRefund : initiateCrmRefund;
      const result = (await refundFn(
        selectedPayment.id,
        {
          amountCents: requestedCents,
          reason: reason.trim(),
        },
        key,
      )) as { status?: string } | null;

      setReason("");
      setAmountInput("");
      setRefundType("full");
      setPendingIdempotencyKey(null);
      const isPending = result?.status === "PENDING";
      setActionSuccess(
        isPending
          ? `Refund of ${formatMoneyCents(requestedCents, selectedCurrency)} is pending provider confirmation. Reconcile once settled.`
          : `Refund of ${formatMoneyCents(requestedCents, selectedCurrency)} succeeded.`,
      );
      await loadOrderPayments();
      await onRefundComplete();
    } catch (err) {
      setActionError(getErrorMessage(err, "Unable to initiate refund."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReconcile(paymentId: string) {
    if (!canReconcile || reconcilingId) return;
    setReconcilingId(paymentId);
    setActionError(null);
    setActionSuccess(null);
    try {
      const reconcileFn =
        mode === "guardian" ? reconcileAdminPayment : reconcileCrmPayment;
      const res = await reconcileFn(paymentId);
      setActionSuccess(`Reconciliation completed (${res.outcome}).`);
      await loadOrderPayments();
      await onRefundComplete();
    } catch (err) {
      setActionError(getErrorMessage(err, "Unable to reconcile payment."));
    } finally {
      setReconcilingId(null);
    }
  }

  const pendingOrAmbiguousPayments = useMemo(
    () =>
      paymentDetails.filter(
        (p) =>
          p.lifecycleState === "CAPTURE_PENDING" ||
          p.lifecycleState === "REFUND_PENDING" ||
          p.refunds.some((r) => r.status === "PENDING"),
      ),
    [paymentDetails],
  );

  return (
    <div className="min-w-0 space-y-5">
      {loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {actionSuccess ? (
        <Alert role="status">
          <AlertDescription>{actionSuccess}</AlertDescription>
        </Alert>
      ) : null}

      {aggregate.hasAmbiguousCapture ? (
        <Alert role="status">
          <AlertTriangle className="size-4" aria-hidden />
          <AlertDescription>
            A capture on this order is currently pending provider confirmation.
            Reconcile before initiating refunds or cancellations.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left column (desktop 7 cols): Line items & original order totals */}
        <div className="min-w-0 space-y-4 lg:col-span-7">
          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <h3 className="text-sm font-semibold text-foreground">
                Order Line Items
              </h3>
              <span className="text-xs text-muted-foreground">
                {order.items.length} item{order.items.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-75 border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border/70 text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Item</th>
                    <th className="py-2 px-2 text-right font-medium">Qty</th>
                    <th className="py-2 pl-2 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {order.items.map((item) => (
                    <tr key={item.id}>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-foreground">
                          {item.productName}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          SKU: {item.sku}
                          {item.isRxEligible ? " · Rx" : ""}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        {item.quantity}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-medium tabular-nums">
                        {formatMoneyCents(item.lineTotalCents, order.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 space-y-1.5 border-t border-border/70 pt-3 text-xs">
              <div className="flex justify-between gap-2 text-muted-foreground">
                <span>Subtotal</span>
                <span className="tabular-nums">
                  {formatMoneyCents(order.subtotalCents, order.currency)}
                </span>
              </div>
              {order.shippingTotalCents > 0 ? (
                <div className="flex justify-between gap-2 text-muted-foreground">
                  <span>Shipping</span>
                  <span className="tabular-nums">
                    {formatMoneyCents(order.shippingTotalCents, order.currency)}
                  </span>
                </div>
              ) : null}
              {order.taxTotalCents > 0 ? (
                <div className="flex justify-between gap-2 text-muted-foreground">
                  <span>Tax</span>
                  <span className="tabular-nums">
                    {formatMoneyCents(order.taxTotalCents, order.currency)}
                  </span>
                </div>
              ) : null}
              {order.discountTotalCents > 0 ? (
                <div className="flex justify-between gap-2 text-muted-foreground">
                  <span>Discount</span>
                  <span className="tabular-nums">
                    −{formatMoneyCents(order.discountTotalCents, order.currency)}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between gap-2 border-t border-border/60 pt-2 text-sm font-semibold text-foreground">
                <span>Order Total</span>
                <span className="tabular-nums">
                  {formatMoneyCents(order.totalCents, order.currency)}
                </span>
              </div>
            </div>
          </div>

          {/* Refund History across all Order payments */}
          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <h3 className="text-sm font-semibold text-foreground">
                Refund History
              </h3>
              <span className="text-xs text-muted-foreground tabular-nums">
                {aggregate.allRefunds.length} record
                {aggregate.allRefunds.length === 1 ? "" : "s"}
              </span>
            </div>
            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : aggregate.allRefunds.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No refunds recorded for this order.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {aggregate.allRefunds.map(({ refund, currency, paymentId }) => (
                  <li
                    key={refund.id}
                    className="rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground tabular-nums">
                          {formatMoneyCents(refund.amountCents, currency)}
                        </span>
                        <StatusBadge status={refund.status} />
                      </div>
                      <time
                        dateTime={refund.createdAt}
                        className="text-muted-foreground tabular-nums"
                      >
                        {formatDateTime(refund.createdAt)}
                      </time>
                    </div>
                    {refund.reason ? (
                      <p className="mt-1.5 wrap-break-word text-foreground/90">
                        {refund.reason}
                      </p>
                    ) : null}
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      <span>Payment: {paymentId.slice(0, 8)}</span>
                      {refund.providerRefundRef ? (
                        <span>Ref: {refund.providerRefundRef}</span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right column (desktop 5 cols): Order-wide Financial Summary + Refund Form */}
        <div className="min-w-0 space-y-4 lg:col-span-5">
          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <h3 className="text-sm font-semibold text-foreground">
                Refund Summary
              </h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void loadOrderPayments()}
                disabled={loading}
                aria-label="Refresh payment summary"
              >
                <RefreshCw
                  className={cn("size-3.5", loading && "animate-spin")}
                  aria-hidden
                />
                Refresh
              </Button>
            </div>

            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-full" />
              </div>
            ) : (
              <dl className="space-y-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Captured Total</dt>
                  <dd className="font-medium tabular-nums">
                    {formatMoneyCents(
                      aggregate.totalCapturedCents,
                      order.currency,
                    )}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Previously Refunded</dt>
                  <dd className="font-medium tabular-nums">
                    {formatMoneyCents(
                      aggregate.totalRefundedCents,
                      order.currency,
                    )}
                  </dd>
                </div>
                {aggregate.totalReservedRefundCents > 0 ? (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">
                      Pending / Reserved
                    </dt>
                    <dd className="font-medium text-amber-600 tabular-nums dark:text-amber-400">
                      {formatMoneyCents(
                        aggregate.totalReservedRefundCents,
                        order.currency,
                      )}
                    </dd>
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
                  <dt className="font-semibold text-foreground">
                    Remaining Refundable
                  </dt>
                  <dd className="text-base font-bold text-foreground tabular-nums">
                    {formatMoneyCents(
                      aggregate.totalRefundableCents,
                      order.currency,
                    )}
                  </dd>
                </div>
              </dl>
            )}

            {canReconcile && pendingOrAmbiguousPayments.length > 0 ? (
              <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
                <p className="text-xs text-muted-foreground">
                  Pending provider operations detected on this order:
                </p>
                <div className="flex flex-wrap gap-2">
                  {pendingOrAmbiguousPayments.map((p) => (
                    <Button
                      key={p.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={reconcilingId === p.id}
                      onClick={() => void handleReconcile(p.id)}
                      className="w-full sm:w-auto"
                    >
                      <RefreshCw
                        className={cn(
                          "size-3.5",
                          reconcilingId === p.id && "animate-spin",
                        )}
                        aria-hidden
                      />
                      {reconcilingId === p.id
                        ? "Reconciling…"
                        : `Reconcile ${p.id.slice(0, 8)}`}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <RotateCcw className="size-4 text-muted-foreground" aria-hidden />
              Issue Refund
            </h3>

            {!canRefund ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Your role does not have permission to initiate refunds
                (requires refund authorization).
              </p>
            ) : loading ? (
              <div className="mt-3 space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-20 w-full" />
              </div>
            ) : aggregate.hasAmbiguousCapture ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Refunds are paused while a capture outcome is pending. Reconcile
                above first.
              </p>
            ) : aggregate.totalRefundableCents <= 0 || !selectedPayment ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {aggregate.totalCapturedCents === 0
                  ? "No captured payment funds are available to refund on this order."
                  : aggregate.totalReservedRefundCents > 0
                    ? "All remaining captured funds are currently reserved by a pending refund."
                    : "All captured funds on this order have been refunded."}
              </p>
            ) : (
              <form onSubmit={openConfirmation} className="mt-3 space-y-3.5">
                {aggregate.refundablePayments.length > 1 ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="refund-payment-select" className="text-xs">
                      Captured Payment Target
                    </Label>
                    <select
                      id="refund-payment-select"
                      value={selectedPayment.id}
                      onChange={(e) => setSelectedPaymentId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-2xs"
                    >
                      {aggregate.refundablePayments.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id.slice(0, 8)} · Remaining{" "}
                          {formatMoneyCents(p.refundableCents, p.currency)}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label className="text-xs">Refund Type</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setRefundType("full");
                        setAmountInput("");
                      }}
                      className={cn(
                        "min-h-9 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                        refundType === "full"
                          ? "border-primary bg-primary/10 text-foreground ring-1 ring-primary/30"
                          : "border-border bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Full ({formatMoneyCents(selectedMaxCents, selectedCurrency)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setRefundType("partial")}
                      className={cn(
                        "min-h-9 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                        refundType === "partial"
                          ? "border-primary bg-primary/10 text-foreground ring-1 ring-primary/30"
                          : "border-border bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Partial Amount
                    </button>
                  </div>
                </div>

                {refundType === "partial" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="refund-amount-input" className="text-xs">
                      Refund Amount ({selectedCurrency})
                    </Label>
                    <Input
                      id="refund-amount-input"
                      inputMode="decimal"
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      placeholder={`Up to ${(selectedMaxCents / 100).toFixed(2)}`}
                      disabled={submitting}
                      className="bg-background tabular-nums"
                    />
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="refund-reason-input" className="text-xs">
                    Reason (required)
                  </Label>
                  <textarea
                    id="refund-reason-input"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Explain why this refund is being issued…"
                    rows={3}
                    disabled={submitting}
                    className="flex min-h-20 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>

                {order.subscriptionId ? (
                  <div className="rounded-md border border-border/70 bg-muted/30 p-2.5 text-xs text-muted-foreground">
                    Refunding an order is a financial action only and does{" "}
                    <span className="font-medium text-foreground">not</span>{" "}
                    automatically cancel an Active subscription.
                  </div>
                ) : null}

                {validationError && (reason.length > 0 || amountInput.length > 0) ? (
                  <p className="text-xs text-destructive">{validationError}</p>
                ) : null}

                <Button
                  type="submit"
                  variant="destructive"
                  disabled={submitting || Boolean(validationError)}
                  className="w-full"
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                  {requestedCents
                    ? `Refund ${formatMoneyCents(requestedCents, selectedCurrency)}`
                    : "Review Refund"}
                </Button>
              </form>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        loading={submitting}
        title="Confirm Order Refund"
        description={
          requestedCents && selectedPayment ? (
            <div className="space-y-2 text-left text-sm">
              <p>
                You are about to refund{" "}
                <strong className="text-foreground">
                  {formatMoneyCents(requestedCents, selectedCurrency)}
                </strong>{" "}
                on order <strong>{order.orderNumber}</strong> (payment{" "}
                <code className="text-xs">{selectedPayment.id.slice(0, 8)}</code>
                ).
              </p>
              {requestedCents === aggregate.totalRefundableCents &&
              aggregate.totalReservedRefundCents === 0 ? (
                <p>
                  Once confirmed by the payment provider, this order will
                  automatically transition to <strong>Refunded</strong>.
                </p>
              ) : (
                <p>
                  This is a partial refund. The order will keep its operational
                  status while remaining refundable funds are updated.
                </p>
              )}
              {order.subscriptionId ? (
                <p className="text-xs text-muted-foreground">
                  Note: Refunding this order will not cancel any Active
                  subscription. Cancel the subscription separately if intended.
                </p>
              ) : null}
              <div className="rounded-md bg-muted/40 p-2 text-xs">
                <Badge variant="secondary" className="mr-1.5">
                  Reason
                </Badge>
                {reason.trim()}
              </div>
            </div>
          ) : null
        }
        confirmLabel={
          requestedCents
            ? `Confirm Refund (${formatMoneyCents(requestedCents, selectedCurrency)})`
            : "Confirm Refund"
        }
        onConfirm={executeRefund}
      />
    </div>
  );
}
