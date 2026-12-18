"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import {
  AppSelect,
  ClinexaPage,
  ConfirmDialog,
  DetailSection,
  EntityDetailHeader,
  EntityDetailLeading,
  ErrorState,
  FieldGrid,
  PageBody,
  PageHeaderActions,
  PageSkeleton,
  crossAppNavButtonClassName,
} from "@/components/patterns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import {
  addCrmOrderNote,
  cancelCrmOrder,
  fulfillCrmOrder,
  getCrmOrder,
  listCrmOrderActivity,
  listCrmOrderHistory,
  listCrmOrderNotes,
  listCrmOrders,
  retryCrmOrderPayment,
  transitionCrmOrder,
  updateCrmOrder,
} from "@/features/orders/api/orders-api";
import { InlineDispatchCard } from "@/features/orders/components/inline-dispatch-card";
import { OrderPaymentRetryPanel } from "@/features/orders/components/order-payment-retry-panel";
import { OrderRefundWorkspace } from "@/features/orders/components/order-refund-workspace";
import {
  evaluateCancelConsequence,
  type CancelConsequence,
} from "@/features/orders/lib/cancel-consequence";
import {
  customerLabel,
  formatDateTime,
  formatMoneyCents,
  isOrderDispatched,
  productStatusLabel,
  shippingSubLabel,
  statusLabel,
} from "@/features/orders/lib/format";
import { EntityNotesPanel } from "@/features/shared/components/entity-notes-panel";
import { ModuleDetailSearch } from "@/features/shared/components/module-detail-search";
import { RelatedEntityTree } from "@/features/shared/components/related-entity-tree";
import type {
  OrderActivity,
  OrderDetail,
  OrderNote,
  OrderStatus,
  OrderStatusHistory,
} from "@/features/orders/types";
import {
  getCrmPayment,
  listCrmPayments,
} from "@/features/payments/api/crm-payments-api";

function getErrorMessage(error: unknown, fallback: string): string {
  if (
    error &&
    typeof error === "object" &&
    "response" in error &&
    error.response &&
    typeof error.response === "object" &&
    "data" in error.response &&
    error.response.data &&
    typeof error.response.data === "object" &&
    "message" in error.response.data
  ) {
    const message = (error.response.data as { message?: unknown }).message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.join(", ");
  }
  return fallback;
}

export function CrmOrderDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const orderId = params.id;
  const { can } = usePermissions();

  const returnQs = searchParams.get("return");
  const backHref =
    returnQs && returnQs.startsWith("?")
      ? `/crm/orders${returnQs}`
      : "/crm/orders";

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [notes, setNotes] = useState<OrderNote[]>([]);
  const [history, setHistory] = useState<OrderStatusHistory[]>([]);
  const [activity, setActivity] = useState<OrderActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelConsequence, setCancelConsequence] =
    useState<CancelConsequence | null>(null);
  const [cancelSource, setCancelSource] = useState<"header" | "transition">(
    "header",
  );
  const [checkingCancel, setCheckingCancel] = useState(false);
  const [fulfillConfirmOpen, setFulfillConfirmOpen] = useState(false);

  const [transitionTo, setTransitionTo] = useState<OrderStatus | "">("");
  const [transitionReason, setTransitionReason] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [carrier, setCarrier] = useState("");
  const [shippingPhone, setShippingPhone] = useState("");
  const [cancelReason, setCancelReason] = useState("");

  const canEdit = can(Permissions.ORD_EDIT);
  const canCancel = can(Permissions.ORD_CANCEL);
  const canFulfill = can(Permissions.ORD_FULFILL);
  const canRefund = can(Permissions.PAY_INITIATE_REFUND);

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (!opts?.quiet) {
      setLoading(true);
    }
    setError(null);
    try {
      const [detail, noteRows, historyRows, activityRows] = await Promise.all([
        getCrmOrder(orderId),
        listCrmOrderNotes(orderId),
        listCrmOrderHistory(orderId),
        listCrmOrderActivity(orderId),
      ]);
      setOrder(detail);
      setNotes(noteRows);
      setHistory(historyRows);
      setActivity(activityRows);
      setTrackingNumber(detail.trackingNumber ?? "");
      setCarrier(detail.carrier ?? "");
      const shipping = detail.addresses.find((a) => a.kind === "SHIPPING");
      setShippingPhone(shipping?.phone ?? "");
      setTransitionTo("");
    } catch (err) {
      setOrder(null);
      setError(getErrorMessage(err, "Unable to load order."));
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  async function runAction(
    action: () => Promise<unknown>,
    successMessage: string,
    fallbackError: string,
  ) {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await action();
      setMessage(successMessage);
      await load({ quiet: true });
    } catch (err) {
      setError(getErrorMessage(err, fallbackError));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const [detail, noteRows, historyRows, activityRows] = await Promise.all([
          getCrmOrder(orderId),
          listCrmOrderNotes(orderId),
          listCrmOrderHistory(orderId),
          listCrmOrderActivity(orderId),
        ]);
        if (cancelled) return;
        setOrder(detail);
        setNotes(noteRows);
        setHistory(historyRows);
        setActivity(activityRows);
        setTrackingNumber(detail.trackingNumber ?? "");
        setCarrier(detail.carrier ?? "");
        const shipping = detail.addresses.find((a) => a.kind === "SHIPPING");
        setShippingPhone(shipping?.phone ?? "");
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setOrder(null);
        setError(getErrorMessage(err, "Unable to load order."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  async function onSaveOps(event: React.FormEvent) {
    event.preventDefault();
    if (!order || !canEdit) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await updateCrmOrder(order.id, {
        trackingNumber: trackingNumber || null,
        carrier: carrier || null,
        shippingPhone: shippingPhone || null,
      });
      setMessage("Order updated.");
      await load({ quiet: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to update order."));
    } finally {
      setBusy(false);
    }
  }

  async function requestCancelPreview(source: "header" | "transition") {
    if (!order) return;
    setCheckingCancel(true);
    setError(null);
    setMessage(null);
    try {
      const list = await listCrmPayments({ orderId: order.id, take: 50 });
      const details = await Promise.all(
        list.items.map((p) => getCrmPayment(p.id)),
      );
      const consequence = evaluateCancelConsequence(order, details);
      if (consequence.blocked) {
        setError(
          consequence.blockMessage ??
            "This order cannot be cancelled in its current state.",
        );
        return;
      }
      setCancelSource(source);
      setCancelConsequence(consequence);
      setCancelConfirmOpen(true);
    } catch (err) {
      setError(
        getErrorMessage(
          err,
          "Unable to verify payment state before cancelling.",
        ),
      );
    } finally {
      setCheckingCancel(false);
    }
  }

  async function onCancelConfirm() {
    if (!order) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      if (cancelSource === "transition") {
        await transitionCrmOrder(order.id, {
          toStatus: "CANCELLED",
          reason: transitionReason.trim() || undefined,
        });
        setTransitionReason("");
      } else {
        await cancelCrmOrder(order.id, cancelReason.trim() || undefined);
        setCancelReason("");
      }
      setMessage(
        cancelConsequence?.hasCapturedFunds
          ? "Cancellation submitted — refund initiated."
          : "Order cancelled.",
      );
      await load({ quiet: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to cancel order."));
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function onFulfillConfirm() {
    if (!order || !canFulfill) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await fulfillCrmOrder(order.id, {
        trackingNumber: trackingNumber || undefined,
        carrier: carrier || undefined,
      });
      setMessage("Order moved to Shipping.");
      await load({ quiet: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to move order to Shipping."));
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function onTransition(event: React.FormEvent) {
    event.preventDefault();
    if (!order || !canEdit || !transitionTo) return;
    if (transitionTo === "FAILED" && transitionReason.trim().length < 3) {
      setError(
        "Marking an order Failed requires a documented reason (at least 3 characters).",
      );
      return;
    }
    if (transitionTo === "CANCELLED") {
      await requestCancelPreview("transition");
      return;
    }
    await runAction(
      () =>
        transitionCrmOrder(order.id, {
          toStatus: transitionTo,
          reason: transitionReason.trim() || undefined,
        }),
      "Status transition applied.",
      "Unable to transition order.",
    );
    setTransitionReason("");
  }

  async function handleAddNote(body: string, visibility: "PRIVATE" | "USER_VISIBLE") {
    if (!order || !canEdit) return;
    setMessage(null);
    setError(null);
    try {
      await addCrmOrderNote(order.id, body, visibility);
      setMessage("Note added.");
      await load({ quiet: true });
    } catch (err) {
      setError(getErrorMessage(err, "Unable to add note."));
      throw err;
    }
  }

  if (loading) {
    return (
      <ClinexaPage width="wide">
        <PageSkeleton />
      </ClinexaPage>
    );
  }

  if (!order) {
    return (
      <ClinexaPage width="wide" className="gap-6">
        <EntityDetailLeading>
          <Link
            href={backHref}
            className="underline-offset-4 hover:underline"
          >
            ← All orders
          </Link>
        </EntityDetailLeading>
        <ErrorState title="Unable to load order">
          {error ?? "Order not found."}
        </ErrorState>
      </ClinexaPage>
    );
  }

  const shipping = order.addresses.find((a) => a.kind === "SHIPPING");
  const billing = order.addresses.find((a) => a.kind === "BILLING");

  return (
    <ClinexaPage width="wide" className="gap-6">
      <EntityDetailHeader
        leading={
          <EntityDetailLeading>
            <Link
              href={backHref}
              className="underline-offset-4 hover:underline"
            >
              ← All orders
            </Link>
          </EntityDetailLeading>
        }
        title={order.orderNumber}
        identifier={`${statusLabel(order.orderType)} · ${formatDateTime(order.createdAt)}`}
        status={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={order.status} />
            {order.status === "FULFILLED" ? (
              <Badge variant={isOrderDispatched(order) ? "secondary" : "outline"}>
                {shippingSubLabel(order)}
              </Badge>
            ) : null}
            {order.status === "CLINICAL_DECLINED" ? (
              <Badge variant="destructive">Clinical Declined</Badge>
            ) : null}
          </div>
        }
        actions={
          <PageHeaderActions>
            <Button
              size="sm"
              className={crossAppNavButtonClassName}
              render={
                <a
                  href={`/guardian/orders/${order.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              Open in Guardian
            </Button>
            {canEdit ? (
              <Button
                size="sm"
                variant="outline"
                render={<Link href={`/crm/orders/${order.id}/edit`} />}
              >
                Edit ops fields
              </Button>
            ) : null}
            {canFulfill && order.canFulfill ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => setFulfillConfirmOpen(true)}
              >
                Move to Shipping
              </Button>
            ) : null}
            {canCancel && order.canCancel && !(order.status === "FULFILLED" && isOrderDispatched(order)) ? (
              <Button
                size="sm"
                variant="destructive"
                disabled={busy || checkingCancel}
                onClick={() => void requestCancelPreview("header")}
              >
                {checkingCancel ? "Checking payments…" : "Cancel order"}
              </Button>
            ) : null}
            {order.status === "FULFILLED" && isOrderDispatched(order) && canRefund ? (
              <Button
                size="sm"
                variant="outline"
                render={<a href="#refunds" />}
              >
                Refund order
              </Button>
            ) : null}
          </PageHeaderActions>
        }
      />

      <ModuleDetailSearch
        placeholder="Order number, customer, id…"
        searchFn={async (q) => {
          const result = await listCrmOrders({ q, take: 8 });
          return result.items.map((item) => ({
            id: item.id,
            label: item.orderNumber,
            sublabel: customerLabel(item),
          }));
        }}
        onSelect={(id) => router.push(`/crm/orders/${id}`)}
      />

      {message ? (
        <p className="text-sm text-success" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <PageBody dense>
        <DetailSection title="Order header">
          <FieldGrid columns={2}>
            <div>
              <div className="text-xs text-muted-foreground">Order ID</div>
              <div className="font-mono text-xs">{order.id}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="tabular-nums font-medium">
                {formatMoneyCents(order.totalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Customer (snapshot)
              </div>
              <div className="text-sm">{customerLabel(order)}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Patient user</div>
              <div className="text-sm">
                <Link
                  href={`/crm/users/${order.patientUserId}`}
                  className="text-primary hover:underline"
                >
                  {order.patient.displayName ||
                    order.patient.email ||
                    order.patientUserId}
                </Link>
              </div>
            </div>
          </FieldGrid>
          {canCancel && order.canCancel && !(order.status === "FULFILLED" && isOrderDispatched(order)) ? (
            <div className="mt-4 space-y-2 border-t border-border pt-3">
              <Label htmlFor="cancel-reason">Cancel reason (optional)</Label>
              <Input
                id="cancel-reason"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="Reason for cancellation"
              />
            </div>
          ) : null}
        </DetailSection>

        <DetailSection title="Customer">
          <FieldGrid columns={2}>
            <div>
              <div className="text-xs text-muted-foreground">Snapshot name</div>
              <div className="text-sm">{customerLabel(order)}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Snapshot email</div>
              <div className="text-sm">{order.customerEmail ?? "—"}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Snapshot phone</div>
              <div className="text-sm">{order.customerPhone ?? "—"}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Live account phone
              </div>
              <div className="text-sm">{order.patient.phone ?? "—"}</div>
            </div>
          </FieldGrid>
        </DetailSection>

        <DetailSection
          id="items"
          title="Order items"
          description="Historical snapshots — not live catalog data."
        >
          {order.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No line items.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-180 text-left text-sm">
                <thead className="border-b border-border text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-2 font-medium">Product</th>
                    <th className="py-2 pr-2 font-medium">SKU</th>
                    <th className="py-2 pr-2 font-medium">Qty</th>
                    <th className="py-2 pr-2 font-medium">Unit</th>
                    <th className="py-2 pr-2 font-medium">Discount</th>
                    <th className="py-2 pr-2 font-medium">Line total</th>
                    <th className="py-2 font-medium">Rx</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => (
                    <tr key={item.id} className="border-b border-border">
                      <td className="py-2 pr-2">
                        <div>{item.productName}</div>
                        <div className="text-xs text-muted-foreground">
                          {item.productType}
                        </div>
                      </td>
                      <td className="py-2 pr-2 font-mono text-xs">{item.sku}</td>
                      <td className="py-2 pr-2">{item.quantity}</td>
                      <td className="py-2 pr-2 tabular-nums">
                        {formatMoneyCents(item.salePriceCents, order.currency)}
                      </td>
                      <td className="py-2 pr-2 tabular-nums">
                        {formatMoneyCents(item.discountCents, order.currency)}
                      </td>
                      <td className="py-2 pr-2 tabular-nums">
                        {formatMoneyCents(item.lineTotalCents, order.currency)}
                      </td>
                      <td className="py-2">{item.isRxEligible ? "Yes" : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DetailSection>

        <div className="grid gap-4 md:grid-cols-2">
          <DetailSection title="Shipping address (snapshot)">
            {shipping ? (
              <address className="text-sm not-italic leading-relaxed">
                {shipping.fullName ? <div>{shipping.fullName}</div> : null}
                <div>{shipping.line1}</div>
                {shipping.line2 ? <div>{shipping.line2}</div> : null}
                <div>
                  {[shipping.city, shipping.region, shipping.postalCode]
                    .filter(Boolean)
                    .join(", ")}
                </div>
                <div>{shipping.country}</div>
                <div className="mt-1 text-muted-foreground">
                  Phone: {shipping.phone ?? "—"}
                </div>
              </address>
            ) : (
              <p className="text-sm text-muted-foreground">
                No shipping snapshot.
              </p>
            )}
          </DetailSection>
          <DetailSection title="Billing address (snapshot)">
            {billing ? (
              <address className="text-sm not-italic leading-relaxed">
                {billing.fullName ? <div>{billing.fullName}</div> : null}
                <div>{billing.line1}</div>
                {billing.line2 ? <div>{billing.line2}</div> : null}
                <div>
                  {[billing.city, billing.region, billing.postalCode]
                    .filter(Boolean)
                    .join(", ")}
                </div>
                <div>{billing.country}</div>
                <div className="mt-1 text-muted-foreground">
                  Phone: {billing.phone ?? "—"}
                </div>
              </address>
            ) : (
              <p className="text-sm text-muted-foreground">
                No billing snapshot.
              </p>
            )}
          </DetailSection>
        </div>

        <DetailSection
          title="Payment summary"
          description="Refund assist calls Payments. Guardian owns financial correction."
        >
          <FieldGrid columns={2}>
            <div>
              <div className="text-xs text-muted-foreground">Status summary</div>
              <div className="text-sm">{order.paymentStatusSummary ?? "—"}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Payment intent ref
              </div>
              <div className="font-mono text-xs">
                {order.paymentIntentId ?? "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Latest payment ref
              </div>
              <div className="font-mono text-xs">
                {order.latestPaymentId ? (
                  <Link
                    href={`/guardian/payments/${order.latestPaymentId}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {order.latestPaymentId}
                  </Link>
                ) : (
                  "—"
                )}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Refunded</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.refundedTotalCents, order.currency)}
              </div>
            </div>
          </FieldGrid>
          {order.status === "PAYMENT_PENDING" ? (
            <OrderPaymentRetryPanel
              orderId={order.id}
              patientUserId={order.patientUserId}
              context="crm"
              onRetry={async (paymentMethodId) => {
                await retryCrmOrderPayment(order.id, paymentMethodId);
                await load({ quiet: true });
              }}
            />
          ) : null}
        </DetailSection>

        <div id="refunds">
          <OrderRefundWorkspace
            mode="crm"
            order={order}
            canRefund={canRefund}
            canReconcile={canEdit}
            onRefundComplete={async () => {
              await load({ quiet: true });
            }}
          />
        </div>

        <DetailSection title="Clinical references">
          <FieldGrid columns={2}>
            <div>
              <div className="text-xs text-muted-foreground">Consultation</div>
              <div className="font-mono text-xs">
                {order.consultationId ?? "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Prescription</div>
              <div className="font-mono text-xs">
                {order.prescriptionId ?? "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Questionnaire response
              </div>
              <div className="font-mono text-xs">
                {order.questionnaireResponseId ?? "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                Rx / clinical flags
              </div>
              <div className="text-sm">
                {order.isRxOrder ? "Rx order" : "Non-Rx"}
                {order.requiresClinicalReview ? " · requires review" : ""}
              </div>
            </div>
          </FieldGrid>
        </DetailSection>

        <DetailSection title="Subscription">
          <p className="text-sm">
            Type: {statusLabel(order.orderType)}
            <br />
            Subscription ref:{" "}
            <span className="font-mono text-xs">
              {order.subscriptionId ?? "—"}
            </span>
          </p>
        </DetailSection>

        <DetailSection
          title="Inventory"
          description="Inventory mutations are deferred (P13e). CRM does not write stock tables."
        >
          <p className="text-sm">
            Reservation ref:{" "}
            <span className="font-mono text-xs">
              {order.reservationId ?? "—"}
            </span>
          </p>
        </DetailSection>

        <DetailSection title="Totals">
          <FieldGrid columns={2}>
            <div>
              <div className="text-xs text-muted-foreground">Subtotal</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.subtotalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Discounts</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.discountTotalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Shipping</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.shippingTotalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Tax</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.taxTotalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Adjustments</div>
              <div className="tabular-nums text-sm">
                {formatMoneyCents(order.adjustmentTotalCents, order.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="tabular-nums text-sm font-medium">
                {formatMoneyCents(order.totalCents, order.currency)}
              </div>
            </div>
          </FieldGrid>
        </DetailSection>

        {canEdit && order.allowedNextStatuses.length > 0 ? (() => {
          const dispatched =
            order.status === "FULFILLED" && isOrderDispatched(order);
          const transitionOptions = order.allowedNextStatuses.filter(
            (s) => !(dispatched && s === "CANCELLED"),
          );
          if (dispatched && transitionOptions.length === 0) {
            return (
              <DetailSection title="Status transition">
                <p className="text-xs text-muted-foreground">
                  This order has been dispatched. Ordinary cancellation is
                  disabled — use the{" "}
                  <a href="#refunds" className="text-primary underline">
                    Refund Order
                  </a>{" "}
                  section to refund captured funds.
                </p>
              </DetailSection>
            );
          }
          return (
            <DetailSection
              title="Status transition"
              actions={
                <Button
                  type="submit"
                  form="crm-order-transition-form"
                  size="sm"
                  disabled={busy || checkingCancel || !transitionTo}
                >
                  {transitionTo === "CANCELLED"
                    ? "Review cancellation"
                    : "Apply transition"}
                </Button>
              }
            >
              <form
                id="crm-order-transition-form"
                className="grid gap-3 sm:grid-cols-2"
                onSubmit={onTransition}
              >
                <div className="space-y-1">
                  <Label htmlFor="transitionTo">Next status</Label>
                  <AppSelect
                    value={transitionTo}
                    onValueChange={(next) =>
                      setTransitionTo(next as OrderStatus | "")
                    }
                    aria-label="Next status"
                    className="w-full"
                    options={[
                      { value: "", label: "Select…" },
                      ...transitionOptions.map((status) => ({
                        value: status,
                        label:
                          status === "CLINICAL_DECLINED"
                            ? "Failed (Clinical Declined)"
                            : productStatusLabel(status),
                      })),
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="transitionReason">
                    {transitionTo === "FAILED"
                      ? "Reason (required, min 3 characters)"
                      : "Reason (optional)"}
                  </Label>
                  <Input
                    id="transitionReason"
                    value={transitionReason}
                    onChange={(event) => setTransitionReason(event.target.value)}
                    required={transitionTo === "FAILED"}
                  />
                </div>
              </form>
            </DetailSection>
          );
        })() : null}

        {order.status === "FULFILLED" ? (
          <DetailSection title="Shipping dispatch">
            <InlineDispatchCard
              order={order}
              canEdit={canEdit}
              onDispatch={async (payload) => {
                await updateCrmOrder(order.id, payload);
                setMessage("Order marked as dispatched.");
                await load({ quiet: true });
              }}
            />
          </DetailSection>
        ) : null}

        {canEdit ? (
          <DetailSection
            title="Operational fulfillment fields"
            description="Domain lifecycle rules still apply — invalid status edits are rejected by the API."
            actions={
              <Button
                type="submit"
                form="crm-order-ops-form"
                size="sm"
                disabled={busy}
              >
                Save operational fields
              </Button>
            }
          >
            <form
              id="crm-order-ops-form"
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={onSaveOps}
            >
              <div className="space-y-1">
                <Label htmlFor="tracking">Tracking number</Label>
                <Input
                  id="tracking"
                  value={trackingNumber}
                  onChange={(event) => setTrackingNumber(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="carrier">Carrier</Label>
                <Input
                  id="carrier"
                  value={carrier}
                  onChange={(event) => setCarrier(event.target.value)}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="ship-phone">Shipping phone assist</Label>
                <Input
                  id="ship-phone"
                  value={shippingPhone}
                  onChange={(event) => setShippingPhone(event.target.value)}
                />
              </div>
            </form>
          </DetailSection>
        ) : null}

        <DetailSection
          id="notes"
          title="Order Notes"
          description="Private internal staff notes and customer-visible notes. Separate from Activity & History."
        >
          <EntityNotesPanel
            entityLabel="Order"
            notes={notes}
            canAdd={canEdit}
            onAddNote={canEdit ? handleAddNote : undefined}
          />
        </DetailSection>

        <DetailSection title="Hardcopy documents">
          <p className="text-sm text-muted-foreground">
            Hardcopy document management is not available in this phase.
          </p>
        </DetailSection>

        <DetailSection title="Scanned documents">
          <p className="text-sm text-muted-foreground">
            Scanned document upload and viewing is not available in this phase.
          </p>
        </DetailSection>

        <DetailSection title="Related entities">
          <RelatedEntityTree
            context="crm"
            user={{
              id: order.patientUserId,
              label: customerLabel(order),
            }}
            parentOrder={
              order.orderType === "SUBSCRIPTION_INITIAL"
                ? { id: order.id, label: order.orderNumber }
                : undefined
            }
            subscription={
              order.subscriptionId
                ? { id: order.subscriptionId, label: order.subscriptionId }
                : undefined
            }
          />
        </DetailSection>

        <DetailSection
          id="history"
          title="History"
          description="Status transitions only — not Platform Audit."
        >
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No history yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {history.map((row) => (
                <li key={row.id} className="border-b border-border pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {row.fromStatus ? (
                      <StatusBadge status={row.fromStatus} />
                    ) : (
                      "—"
                    )}
                    <span aria-hidden>→</span>
                    <StatusBadge status={row.toStatus} />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {row.source}
                    {row.actorUserId ? ` · ${row.actorUserId}` : ""} ·{" "}
                    {formatDateTime(row.createdAt)}
                    {row.reason ? ` · ${row.reason}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DetailSection>

        <DetailSection
          id="activity"
          title="Activity"
          description="Operational events — separate from History and Platform Audit."
        >
          {activity.length === 0 ? (
            <p className="text-sm text-muted-foreground">No activity yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {activity.map((row) => (
                <li key={row.id} className="border-b border-border pb-2">
                  <div>
                    <span className="font-medium">{row.kind}</span> —{" "}
                    {row.summary}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {row.actorUserId ?? "system"} ·{" "}
                    {formatDateTime(row.createdAt)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DetailSection>
      </PageBody>

      <ConfirmDialog
        open={cancelConfirmOpen}
        onOpenChange={setCancelConfirmOpen}
        title={
          cancelConsequence?.title ?? `Cancel order ${order.orderNumber}?`
        }
        description={
          cancelConsequence?.description ??
          "This uses the Orders lifecycle cancel transition."
        }
        confirmLabel={cancelConsequence?.confirmLabel ?? "Cancel order"}
        destructive
        loading={busy}
        onConfirm={onCancelConfirm}
      />
      <ConfirmDialog
        open={fulfillConfirmOpen}
        onOpenChange={setFulfillConfirmOpen}
        title={`Move order ${order.orderNumber} to Shipping?`}
        description="Commits reserved inventory and marks this order ready to ship."
        confirmLabel="Move to Shipping"
        loading={busy}
        onConfirm={onFulfillConfirm}
      />
    </ClinexaPage>
  );
}
