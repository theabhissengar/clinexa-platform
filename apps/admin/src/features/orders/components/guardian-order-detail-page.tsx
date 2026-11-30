"use client";

import {
  Archive,
  ArrowUpRight,
  MapPin,
  MoreHorizontal,
  Package,
  Pencil,
  RotateCcw,
  ShieldAlert,
  Stethoscope,
  Trash2,
  User,
} from "lucide-react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import {
  AppSelect,
  ClinexaPage,
  ConfirmDialog,
  DetailSection,
  EntityDetailHeader,
  EntityDetailLeading,
  ErrorState,
  FieldGrid,
  PageHeaderActions,
  PageSkeleton,
  ReasonConfirmDialog,
} from "@/components/patterns";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import {
  addAdminOrderNote,
  archiveAdminOrder,
  correctAdminOrder,
  deleteAdminOrder,
  getAdminOrder,
  listAdminOrderActivity,
  listAdminOrderHistory,
  listAdminOrderNotes,
  listAdminOrders,
  overrideAdminOrder,
  restoreAdminOrder,
  transitionAdminOrder,
  updateAdminOrder,
} from "@/features/orders/api/admin-orders-api";
import { InlineDispatchCard } from "@/features/orders/components/inline-dispatch-card";
import { OrderLifecycleStepper } from "@/features/orders/components/order-lifecycle-stepper";
import { OrderPaymentsCard } from "@/features/orders/components/order-payments-card";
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
import {
  getAdminPayment,
  listAdminPayments,
} from "@/features/payments/api/admin-payments-api";
import type {
  OrderActivity,
  OrderDetail,
  OrderNote,
  OrderStatus,
  OrderStatusHistory,
} from "@/features/orders/types";
import { AdminTagsList } from "@/features/shared/components/admin-tags-editor";
import { CopyableId } from "@/features/shared/components/copyable-id";
import { EntityNotesPanel } from "@/features/shared/components/entity-notes-panel";
import { ModuleDetailSearch } from "@/features/shared/components/module-detail-search";
import { RelatedEntityTree } from "@/features/shared/components/related-entity-tree";
import type { NoteVisibility } from "@/features/shared/types/notes";

// Class D override never permits REFUNDED (automatic only after confirmed full refund).
const OVERRIDE_STATUSES: OrderStatus[] = [
  "DRAFT",
  "PAYMENT_PENDING",
  "AWAITING_CLINICAL_REVIEW",
  "CLINICAL_APPROVED",
  "CLINICAL_DECLINED",
  "AWAITING_FULFILLMENT",
  "FULFILLED",
  "CANCELLED",
  "FAILED",
];

type OrderDetailTab = "overview" | "refunds" | "history" | "notes" | "admin";
const VALID_TABS = new Set<OrderDetailTab>([
  "overview",
  "refunds",
  "history",
  "notes",
  "admin",
]);

function parseTab(value: string | null): OrderDetailTab {
  if (value && VALID_TABS.has(value as OrderDetailTab)) {
    return value as OrderDetailTab;
  }
  return "overview";
}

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

function formatJson(value: unknown): string {
  if (value == null) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

type PendingClassDAction = {
  kind: "archive" | "delete" | "restore";
  title: string;
  description: string;
  confirmLabel: string;
  reasonLabel: string;
  destructive?: boolean;
};

export function GuardianOrderDetailPage() {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const orderId = params.id;
  const { can } = usePermissions();

  const returnQs = searchParams.get("return");
  const backHref =
    returnQs && returnQs.startsWith("?")
      ? `/guardian/orders${returnQs}`
      : "/guardian/orders";
  const activeTab = parseTab(searchParams.get("tab"));

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [notes, setNotes] = useState<OrderNote[]>([]);
  const [history, setHistory] = useState<OrderStatusHistory[]>([]);
  const [activity, setActivity] = useState<OrderActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [transitionTo, setTransitionTo] = useState<OrderStatus | "">("");
  const [transitionReason, setTransitionReason] = useState("");
  const [correctAmountCents, setCorrectAmountCents] = useState("");
  const [correctReason, setCorrectReason] = useState("");
  const [overrideTo, setOverrideTo] = useState<OrderStatus | "">("");
  const [overrideReason, setOverrideReason] = useState("");

  const [classDAction, setClassDAction] = useState<PendingClassDAction | null>(
    null,
  );
  const [correctConfirmOpen, setCorrectConfirmOpen] = useState(false);
  const [overrideConfirmOpen, setOverrideConfirmOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelConsequence, setCancelConsequence] =
    useState<CancelConsequence | null>(null);
  const [checkingCancel, setCheckingCancel] = useState(false);

  const canEdit = can(Permissions.ORD_EDIT);
  const canRefund = can(Permissions.PAY_INITIATE_REFUND);
  const canArchive = can(Permissions.ORD_ARCHIVE);
  const canDelete = can(Permissions.ORD_DELETE);
  const canRestore = can(Permissions.ORD_RESTORE);
  const canCorrect = can(Permissions.ORD_CORRECT);
  const canOverride = can(Permissions.ORD_OVERRIDE);

  function setTab(nextTab: OrderDetailTab) {
    const next = new URLSearchParams(searchParams.toString());
    if (nextTab === "overview") next.delete("tab");
    else next.set("tab", nextTab);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const load = useCallback(async () => {
    const [detail, noteRows, historyRows, activityRows] = await Promise.all([
      getAdminOrder(orderId, true),
      listAdminOrderNotes(orderId),
      listAdminOrderHistory(orderId),
      listAdminOrderActivity(orderId),
    ]);
    setOrder(detail);
    setNotes(noteRows);
    setHistory(historyRows);
    setActivity(activityRows);
    setTransitionTo("");
    setOverrideTo("");
  }, [orderId]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      try {
        const [detail, noteRows, historyRows, activityRows] = await Promise.all(
          [
            getAdminOrder(orderId, true),
            listAdminOrderNotes(orderId),
            listAdminOrderHistory(orderId),
            listAdminOrderActivity(orderId),
          ],
        );
        if (cancelled) return;
        setOrder(detail);
        setNotes(noteRows);
        setHistory(historyRows);
        setActivity(activityRows);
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

  async function handleAddNote(body: string, visibility: NoteVisibility) {
    if (!order || !canEdit) return;
    setError(null);
    try {
      await addAdminOrderNote(order.id, body, visibility);
      toast.success("Note added.");
      const noteRows = await listAdminOrderNotes(orderId);
      setNotes(noteRows);
    } catch (err) {
      const msg = getErrorMessage(err, "Unable to add note.");
      setError(msg);
      toast.error(msg);
      throw err;
    }
  }

  async function runAction(
    action: () => Promise<unknown>,
    successMessage: string,
    fallbackError: string,
  ) {
    setBusy(true);
    setError(null);
    try {
      await action();
      toast.success(successMessage);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, fallbackError);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleClassDConfirm(reason: string) {
    if (!order || !classDAction) return;
    const trimmed = reason.trim() || undefined;
    if (classDAction.kind === "archive" && canArchive) {
      await runAction(
        () => archiveAdminOrder(order.id, trimmed),
        "Order archived.",
        "Unable to archive order.",
      );
    } else if (classDAction.kind === "delete" && canDelete) {
      await runAction(
        () => deleteAdminOrder(order.id, trimmed),
        "Order soft-deleted.",
        "Unable to soft-delete order.",
      );
    } else if (classDAction.kind === "restore" && canRestore) {
      await runAction(
        () => restoreAdminOrder(order.id, trimmed),
        "Order restored.",
        "Unable to restore order.",
      );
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
      setCheckingCancel(true);
      setError(null);
      try {
        const list = await listAdminPayments({ orderId: order.id, take: 50 });
        const details = await Promise.all(
          list.items.map((p) => getAdminPayment(p.id)),
        );
        const consequence = evaluateCancelConsequence(order, details);
        if (consequence.blocked) {
          setError(
            consequence.blockMessage ??
              "This order cannot be cancelled in its current state.",
          );
          if (order.status === "FULFILLED" && isOrderDispatched(order)) {
            setTab("refunds");
          }
          return;
        }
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
      return;
    }
    await runAction(
      () =>
        transitionAdminOrder(order.id, {
          toStatus: transitionTo,
          reason: transitionReason.trim() || undefined,
        }),
      "Status transition applied.",
      "Unable to transition order.",
    );
    setTransitionReason("");
  }

  async function onCancelTransitionConfirm() {
    if (!order || !canEdit) return;
    setCancelConfirmOpen(false);
    await runAction(
      () =>
        transitionAdminOrder(order.id, {
          toStatus: "CANCELLED",
          reason: transitionReason.trim() || undefined,
        }),
      cancelConsequence?.hasCapturedFunds
        ? "Cancellation submitted — refund initiated."
        : "Order cancelled.",
      "Unable to cancel order.",
    );
    setTransitionReason("");
  }

  function requestCorrectConfirm(event: React.FormEvent) {
    event.preventDefault();
    if (!order || !canCorrect) return;
    const amountCents = Number(correctAmountCents);
    if (!Number.isFinite(amountCents) || amountCents === 0) {
      setError("Correction amount (cents) must be a non-zero number.");
      return;
    }
    setCorrectConfirmOpen(true);
  }

  async function onCorrectConfirm() {
    if (!order || !canCorrect) return;
    const amountCents = Number(correctAmountCents);
    if (!Number.isFinite(amountCents) || amountCents === 0) {
      setError("Correction amount (cents) must be a non-zero number.");
      return;
    }
    await runAction(
      () =>
        correctAdminOrder(order.id, {
          amountCents,
          reason: correctReason.trim() || undefined,
        }),
      "Financial correction recorded.",
      "Unable to apply correction.",
    );
    setCorrectAmountCents("");
    setCorrectReason("");
  }

  function requestOverrideConfirm(event: React.FormEvent) {
    event.preventDefault();
    if (!order || !canOverride || !overrideTo) return;
    if (overrideReason.trim().length < 3) {
      setError("Override reason must be at least 3 characters.");
      return;
    }
    setOverrideConfirmOpen(true);
  }

  async function onOverrideConfirm() {
    if (!order || !canOverride || !overrideTo) return;
    if (overrideReason.trim().length < 3) {
      setError("Override reason must be at least 3 characters.");
      return;
    }
    await runAction(
      () =>
        overrideAdminOrder(order.id, {
          toStatus: overrideTo,
          reason: overrideReason.trim(),
        }),
      "Administrative override applied.",
      "Unable to override order.",
    );
    setOverrideReason("");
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
          <Link href={backHref} className="underline-offset-4 hover:underline">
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
  const adjustments = order.adjustments ?? [];
  const correctAmountNumber = Number(correctAmountCents);

  const hasClassDActions =
    (canArchive && !order.archivedAt && !order.deletedAt) ||
    (canDelete && !order.deletedAt) ||
    (canRestore && Boolean(order.archivedAt || order.deletedAt));

  return (
    <ClinexaPage width="wide" className="gap-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 flex-1">
          <EntityDetailHeader
            className="border-b-0 pb-0"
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
            identifier={`${statusLabel(order.orderType)} · Created ${formatDateTime(order.createdAt)}`}
            status={<StatusBadge status={order.status} />}
            metadata={
              <div className="flex flex-wrap items-center gap-1.5">
                {order.status === "FULFILLED" ? (
                  <Badge variant={isOrderDispatched(order) ? "secondary" : "outline"}>
                    {shippingSubLabel(order)}
                  </Badge>
                ) : null}
                {order.status === "CLINICAL_DECLINED" ? (
                  <Badge variant="destructive">Clinical Declined</Badge>
                ) : null}
                {order.isRxOrder ? (
                  <Badge variant="outline">Rx Order</Badge>
                ) : null}
                {order.requiresClinicalReview ? (
                  <Badge variant="secondary">Clinical Review</Badge>
                ) : null}
                {order.archivedAt ? (
                  <Badge variant="secondary">
                    Archived {formatDateTime(order.archivedAt)}
                  </Badge>
                ) : null}
                {order.deletedAt ? (
                  <Badge variant="destructive">
                    Deleted {formatDateTime(order.deletedAt)}
                  </Badge>
                ) : null}
              </div>
            }
            actions={
              <PageHeaderActions>
                {canEdit ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={<Link href={`/guardian/orders/${order.id}/edit`} />}
                  >
                    <Pencil className="size-3.5" aria-hidden />
                    Edit
                  </Button>
                ) : null}
                {hasClassDActions ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          aria-label="More order actions"
                        />
                      }
                    >
                      <MoreHorizontal className="size-4" aria-hidden />
                      More
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {canArchive && !order.archivedAt && !order.deletedAt ? (
                        <DropdownMenuItem
                          onClick={() =>
                            setClassDAction({
                              kind: "archive",
                              title: `Archive order ${order.orderNumber}?`,
                              description:
                                "This is a Class D administrative action. Archived orders are hidden from the default active list.",
                              confirmLabel: "Archive order",
                              reasonLabel: "Archive reason",
                            })
                          }
                        >
                          <Archive className="size-3.5" aria-hidden />
                          Archive
                        </DropdownMenuItem>
                      ) : null}
                      {canRestore && (order.archivedAt || order.deletedAt) ? (
                        <DropdownMenuItem
                          onClick={() =>
                            setClassDAction({
                              kind: "restore",
                              title: `Restore order ${order.orderNumber}?`,
                              description:
                                "This is a Class D administrative action. Restores the order to active records.",
                              confirmLabel: "Restore order",
                              reasonLabel: "Restore reason",
                            })
                          }
                        >
                          <RotateCcw className="size-3.5" aria-hidden />
                          Restore
                        </DropdownMenuItem>
                      ) : null}
                      {canDelete && !order.deletedAt ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() =>
                              setClassDAction({
                                kind: "delete",
                                title: `Soft-delete order ${order.orderNumber}?`,
                                description:
                                  "This is a Class D administrative action. The order will be excluded from active records.",
                                confirmLabel: "Soft-delete order",
                                reasonLabel: "Soft-delete reason",
                                destructive: true,
                              })
                            }
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                            Soft-delete
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </PageHeaderActions>
            }
          />
        </div>

        <div className="w-full shrink-0 lg:w-72">
          <ModuleDetailSearch
            placeholder="Jump to order #, customer…"
            inputClassName="bg-card border-border/90 shadow-xs text-foreground placeholder:text-muted-foreground/80"
            searchFn={async (q) => {
              const result = await listAdminOrders({ q, take: 8 });
              return result.items.map((item) => ({
                id: item.id,
                label: item.orderNumber,
                sublabel: customerLabel(item),
              }));
            }}
            onSelect={(id) => router.push(`/guardian/orders/${id}`)}
          />
        </div>
      </div>

      <OrderLifecycleStepper
        status={order.status}
        isRxOrder={order.isRxOrder}
        requiresClinicalReview={order.requiresClinicalReview}
        history={history}
      />

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Main Operational Workspace */}
        <div className="min-w-0 xl:col-span-8">
          <Tabs
            value={activeTab}
            onValueChange={(next) => setTab(parseTab(String(next)))}
            className="gap-4"
          >
            <TabsList className="h-auto! max-w-full justify-start overflow-x-auto overflow-y-hidden bg-card/90 p-1 ring-1 ring-border no-scrollbar">
              <TabsTrigger value="overview" className="min-h-8 shrink-0 px-3">
                Overview
              </TabsTrigger>
              <TabsTrigger value="refunds" className="min-h-8 shrink-0 px-3">
                Refunds
                {order.refundedTotalCents > 0 ? (
                  <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                    {formatMoneyCents(order.refundedTotalCents, order.currency)}
                  </span>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="history" className="min-h-8 shrink-0 px-3">
                Activity & History
                <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                  {history.length + activity.length}
                </span>
              </TabsTrigger>
              <TabsTrigger value="notes" className="min-h-8 shrink-0 px-3">
                Notes
                <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                  {notes.length}
                </span>
              </TabsTrigger>
              <TabsTrigger value="admin" className="min-h-8 shrink-0 px-3">
                Admin & Governance
              </TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-4">
              {/* Items & Financial Summary */}
              <DetailSection
                id="items"
                title="Items & Financial Summary"
                description="Historical line-item snapshots captured at order creation."
              >
                {order.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No line items.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-160 text-left text-sm">
                      <thead className="border-b border-border text-xs text-muted-foreground">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Product</th>
                          <th className="py-2 pr-3 font-medium">SKU</th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Qty
                          </th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Unit
                          </th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Discount
                          </th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Line Total
                          </th>
                          <th className="py-2 font-medium text-center">Rx</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.items.map((item) => (
                          <tr
                            key={item.id}
                            className="border-b border-border/70"
                          >
                            <td className="py-2.5 pr-3">
                              <div className="font-medium text-foreground">
                                {item.productName}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {item.productType}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-xs text-muted-foreground">
                              {item.sku}
                            </td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">
                              {item.quantity}
                            </td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">
                              {formatMoneyCents(
                                item.salePriceCents,
                                order.currency,
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">
                              {formatMoneyCents(
                                item.discountCents,
                                order.currency,
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-medium tabular-nums">
                              {formatMoneyCents(
                                item.lineTotalCents,
                                order.currency,
                              )}
                            </td>
                            <td className="py-2.5 text-center">
                              {item.isRxEligible ? (
                                <Badge variant="outline" className="text-[10px]">
                                  Rx
                                </Badge>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  —
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="mt-4 flex flex-col gap-4 border-t border-border/80 pt-4 sm:flex-row sm:justify-between">
                  <div className="min-w-0 flex-1">
                    {adjustments.length > 0 ? (
                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                          Recorded Adjustments ({adjustments.length})
                        </h3>
                        <ul className="space-y-1.5 text-xs">
                          {adjustments.map((row) => (
                            <li
                              key={row.id}
                              className="rounded-lg border border-border/70 bg-muted/35 px-3 py-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-foreground">
                                  {row.kind}
                                </span>
                                <span className="font-semibold tabular-nums">
                                  {formatMoneyCents(
                                    row.amountCents,
                                    order.currency,
                                  )}
                                </span>
                              </div>
                              <div className="mt-0.5 text-muted-foreground">
                                {row.actorUserId ?? "system"} ·{" "}
                                {formatDateTime(row.createdAt)}
                                {row.reason ? ` · ${row.reason}` : ""}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Currency: <span className="font-mono uppercase">{order.currency}</span> · No financial adjustments recorded.
                      </p>
                    )}
                  </div>

                  <dl className="w-full space-y-1.5 text-sm sm:w-64 shrink-0">
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Subtotal</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(order.subtotalCents, order.currency)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Discounts</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(
                          order.discountTotalCents,
                          order.currency,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Shipping</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(
                          order.shippingTotalCents,
                          order.currency,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Tax</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(order.taxTotalCents, order.currency)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Adjustments</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(
                          order.adjustmentTotalCents,
                          order.currency,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4 border-t border-border pt-2 font-semibold text-foreground">
                      <dt>Total</dt>
                      <dd className="tabular-nums">
                        {formatMoneyCents(order.totalCents, order.currency)}
                      </dd>
                    </div>
                    {order.refundedTotalCents > 0 ? (
                      <div className="flex justify-between gap-4 text-xs text-muted-foreground">
                        <dt>Refunded</dt>
                        <dd className="tabular-nums">
                          {formatMoneyCents(
                            order.refundedTotalCents,
                            order.currency,
                          )}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </div>
              </DetailSection>

              {/* Payments & Reconciliation */}
              <OrderPaymentsCard
                order={order}
                canEdit={canEdit}
                onOrderRefreshed={load}
              />

              {/* Fulfillment & Clinical Split */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <DetailSection title="Fulfillment & Inventory">
                  <div className="space-y-3 text-sm">
                    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <Package className="size-3.5" aria-hidden />
                      Shipment & Reservation
                    </div>
                    <FieldGrid columns={1}>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Tracking & Carrier
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          {order.trackingNumber ? (
                            <CopyableId
                              value={order.trackingNumber}
                              label="tracking number"
                            />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                          {order.carrier ? (
                            <Badge variant="secondary">{order.carrier}</Badge>
                          ) : null}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Shipped At
                        </div>
                        <div>{formatDateTime(order.shippedAt)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Inventory Reservation
                        </div>
                        <div className="mt-1">
                          {order.reservationId ? (
                            <CopyableId
                              value={order.reservationId}
                              label="reservation reference"
                            />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </div>
                      </div>
                    </FieldGrid>
                    {order.status === "FULFILLED" ? (
                      <div className="border-t border-border pt-3">
                        <InlineDispatchCard
                          order={order}
                          canEdit={canEdit}
                          onDispatch={async (payload) => {
                            await updateAdminOrder(order.id, payload);
                            await load();
                            toast.success("Order marked as dispatched.");
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                </DetailSection>

                <DetailSection title="Clinical Review">
                  <div className="space-y-3 text-sm">
                    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <Stethoscope className="size-3.5" aria-hidden />
                      {order.isRxOrder ? "Prescription Order" : "Non-Rx Order"}
                      {order.requiresClinicalReview
                        ? " · Review Required"
                        : ""}
                    </div>
                    <FieldGrid columns={1}>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Consultation Ref
                        </div>
                        <div className="mt-0.5">
                          {order.consultationId ? (
                            <CopyableId
                              value={order.consultationId}
                              label="consultation ID"
                            />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Prescription Ref
                        </div>
                        <div className="mt-0.5">
                          {order.prescriptionId ? (
                            <CopyableId
                              value={order.prescriptionId}
                              label="prescription ID"
                            />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">
                          Questionnaire Response
                        </div>
                        <div className="mt-0.5">
                          {order.questionnaireResponseId ? (
                            <CopyableId
                              value={order.questionnaireResponseId}
                              label="questionnaire response ID"
                            />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </div>
                      </div>
                    </FieldGrid>
                  </div>
                </DetailSection>
              </div>

              {/* Shipping & Billing Address Snapshots */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <DetailSection title="Shipping Address (Snapshot)">
                  {shipping ? (
                    <address className="space-y-0.5 text-sm not-italic leading-relaxed">
                      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <MapPin className="size-3.5" aria-hidden />
                        Destination
                      </div>
                      {shipping.fullName ? (
                        <div className="font-medium">{shipping.fullName}</div>
                      ) : null}
                      <div>{shipping.line1}</div>
                      {shipping.line2 ? <div>{shipping.line2}</div> : null}
                      <div>
                        {[shipping.city, shipping.region, shipping.postalCode]
                          .filter(Boolean)
                          .join(", ")}
                      </div>
                      <div>{shipping.country}</div>
                      <div className="pt-1 text-xs text-muted-foreground">
                        Phone: {shipping.phone ?? "—"}
                      </div>
                    </address>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No shipping snapshot.
                    </p>
                  )}
                </DetailSection>

                <DetailSection title="Billing Address (Snapshot)">
                  {billing ? (
                    <address className="space-y-0.5 text-sm not-italic leading-relaxed">
                      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <MapPin className="size-3.5" aria-hidden />
                        Billing
                      </div>
                      {billing.fullName ? (
                        <div className="font-medium">{billing.fullName}</div>
                      ) : null}
                      <div>{billing.line1}</div>
                      {billing.line2 ? <div>{billing.line2}</div> : null}
                      <div>
                        {[billing.city, billing.region, billing.postalCode]
                          .filter(Boolean)
                          .join(", ")}
                      </div>
                      <div>{billing.country}</div>
                      <div className="pt-1 text-xs text-muted-foreground">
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
            </TabsContent>

            <TabsContent value="refunds" className="space-y-4">
              <OrderRefundWorkspace
                mode="guardian"
                order={order}
                canRefund={canRefund}
                canReconcile={canEdit}
                onRefundComplete={load}
              />
            </TabsContent>

            <TabsContent value="history" className="space-y-4">
              <DetailSection
                id="history"
                title="Status Transition History"
                description="Lifecycle state transitions only — separate from Platform Audit."
              >
                {history.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No status transitions recorded yet.
                  </p>
                ) : (
                  <ul className="space-y-2.5 text-sm">
                    {history.map((row) => (
                      <li
                        key={row.id}
                        className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {row.fromStatus ? (
                            <StatusBadge status={row.fromStatus} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Created
                            </span>
                          )}
                          <span aria-hidden className="text-muted-foreground">
                            →
                          </span>
                          <StatusBadge status={row.toStatus} />
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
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
                title="Operational Activity"
                description="Operational events recorded against this order."
              >
                {activity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No operational activity yet.
                  </p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {activity.map((row) => (
                      <li
                        key={row.id}
                        className="border-b border-border/70 pb-2 last:border-b-0 last:pb-0"
                      >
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
            </TabsContent>

            <TabsContent value="notes" className="space-y-4">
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
            </TabsContent>

            <TabsContent value="admin" className="space-y-4">
              <DetailSection title="Admin Identifiers & Metadata">
                <FieldGrid columns={2}>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Order UUID
                    </div>
                    <div className="mt-1">
                      <CopyableId value={order.id} label="order UUID" />
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Admin tags
                    </div>
                    <div className="mt-1 rounded-lg bg-muted/40 p-2.5 text-xs">
                      <AdminTagsList value={order.adminTags} />
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Reconciliation flags
                    </div>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-muted/40 p-2.5 font-mono text-xs">
                      {formatJson(order.reconciliationFlags)}
                    </pre>
                  </div>
                </FieldGrid>
              </DetailSection>

              {canCorrect ? (
                <DetailSection
                  title="Financial Correction"
                  description="Records an order adjustment only. Does not execute Payments."
                  actions={
                    <Button
                      type="submit"
                      form="guardian-order-correct-form"
                      size="sm"
                      disabled={busy}
                    >
                      Apply correction
                    </Button>
                  }
                >
                  <form
                    id="guardian-order-correct-form"
                    className="grid gap-3 sm:grid-cols-2"
                    onSubmit={requestCorrectConfirm}
                  >
                    <div className="space-y-1">
                      <Label htmlFor="correctAmount">Amount (cents)</Label>
                      <Input
                        id="correctAmount"
                        type="number"
                        value={correctAmountCents}
                        onChange={(event) =>
                          setCorrectAmountCents(event.target.value)
                        }
                        placeholder="e.g. -500 or 500"
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="correctReason">Reason</Label>
                      <Input
                        id="correctReason"
                        value={correctReason}
                        onChange={(event) =>
                          setCorrectReason(event.target.value)
                        }
                        placeholder="Document why this adjustment is needed"
                      />
                    </div>
                  </form>
                </DetailSection>
              ) : null}

              {canOverride && order.status !== "FULFILLED" ? (
                <DetailSection
                  title="Administrative Override (Class D)"
                  description="Bypasses normal lifecycle transitions. Super Administrator only; documented reason required."
                  actions={
                    <Button
                      type="submit"
                      form="guardian-order-override-form"
                      size="sm"
                      variant="destructive"
                      disabled={
                        busy || !overrideTo || overrideReason.trim().length < 3
                      }
                    >
                      <ShieldAlert className="size-3.5" aria-hidden />
                      Apply override
                    </Button>
                  }
                >
                  <form
                    id="guardian-order-override-form"
                    className="grid gap-3 sm:grid-cols-2"
                    onSubmit={requestOverrideConfirm}
                  >
                    <div className="space-y-1">
                      <Label htmlFor="overrideTo">To status</Label>
                      <AppSelect
                        value={overrideTo}
                        onValueChange={(next) =>
                          setOverrideTo(next as OrderStatus | "")
                        }
                        aria-label="Override to status"
                        className="w-full"
                        options={[
                          { value: "", label: "Select status…" },
                          ...OVERRIDE_STATUSES.map((status) => ({
                            value: status,
                            label: productStatusLabel(status),
                          })),
                        ]}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="overrideReason">
                        Reason (min 3 characters)
                      </Label>
                      <Input
                        id="overrideReason"
                        value={overrideReason}
                        onChange={(event) =>
                          setOverrideReason(event.target.value)
                        }
                        required
                      />
                    </div>
                  </form>
                </DetailSection>
              ) : null}

              <DetailSection title="Documents">
                <p className="text-xs text-muted-foreground">
                  Hardcopy and scanned document management are not available in
                  this phase.
                </p>
              </DetailSection>
            </TabsContent>
          </Tabs>
        </div>

        {/* Sticky Operational Right Rail */}
        <aside
          aria-label="Order customer and actions"
          className="space-y-4 xl:col-span-4 xl:sticky xl:top-20 xl:self-start"
        >
          {/* Customer Summary */}
          <DetailSection
            title="Customer"
            className="bg-[#f7f4ed]/90 dark:bg-muted/35"
            actions={
              <Button
                size="sm"
                variant="ghost"
                render={<Link href={`/guardian/users/${order.patientUserId}`} />}
              >
                Profile
                <ArrowUpRight className="size-3.5" aria-hidden />
              </Button>
            }
          >
            <div className="space-y-2.5 text-sm">
              <div className="flex items-start gap-2.5">
                <span
                  className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#1c1c1c] text-[#efd56a] dark:bg-[#efd56a]/15 dark:text-[#efd56a]"
                  aria-hidden
                >
                  <User className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">
                    {customerLabel(order)}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {order.customerEmail ?? "—"}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 border-t border-border/70 pt-2.5 text-xs">
                <div>
                  <div className="text-muted-foreground">Snapshot phone</div>
                  <div className="mt-0.5 text-foreground">
                    {order.customerPhone ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Live phone</div>
                  <div className="mt-0.5 text-foreground">
                    {order.patient.phone ?? "—"}
                  </div>
                </div>
              </div>
            </div>
          </DetailSection>

          {/* Status Transition Action Card */}
          {canEdit && order.allowedNextStatuses.length > 0 ? (() => {
            const dispatched =
              order.status === "FULFILLED" && isOrderDispatched(order);
            const transitionOptions = order.allowedNextStatuses.filter(
              (s) => !(dispatched && s === "CANCELLED"),
            );
            return (
              <DetailSection
                title="Status Transition"
                description="Move this order to its next valid lifecycle stage."
                className="border-t-2 border-t-[#efd56a] bg-[#fbf8ee]/95 dark:bg-[#232018]/85"
              >
                {dispatched && transitionOptions.length === 0 ? (
                  <div className="space-y-2 text-xs text-muted-foreground">
                    <p>
                      This order has been dispatched. Ordinary cancellation is
                      disabled — use the Refunds tab to refund captured funds.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setTab("refunds")}
                    >
                      Open Refunds
                    </Button>
                  </div>
                ) : (
                  <form
                    id="guardian-order-transition-form"
                    className="space-y-3"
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
                          { value: "", label: "Select next status…" },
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
                        onChange={(event) =>
                          setTransitionReason(event.target.value)
                        }
                        placeholder={
                          transitionTo === "FAILED"
                            ? "Document why this order failed"
                            : "Optional note for history"
                        }
                        required={transitionTo === "FAILED"}
                      />
                    </div>
                    <Button
                      type="submit"
                      size="sm"
                      className="w-full"
                      loading={busy || checkingCancel}
                      disabled={busy || checkingCancel || !transitionTo}
                    >
                      {transitionTo === "CANCELLED"
                        ? "Review cancellation"
                        : "Apply transition"}
                    </Button>
                  </form>
                )}
              </DetailSection>
            );
          })() : null}

          {/* Related Entities */}
          <DetailSection
            title="Related Entities"
            className="border-dashed bg-muted/25 shadow-none dark:bg-card/55"
          >
            <RelatedEntityTree
              context="guardian"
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
        </aside>
      </div>

      <ReasonConfirmDialog
        open={classDAction != null}
        onOpenChange={(open) => {
          if (!open) setClassDAction(null);
        }}
        title={classDAction?.title ?? ""}
        description={classDAction?.description}
        reasonLabel={classDAction?.reasonLabel ?? "Reason"}
        confirmLabel={classDAction?.confirmLabel ?? "Confirm"}
        destructive={classDAction?.destructive}
        loading={busy}
        onConfirm={handleClassDConfirm}
      />

      <ConfirmDialog
        open={correctConfirmOpen}
        onOpenChange={setCorrectConfirmOpen}
        title={`Apply financial correction of ${correctAmountNumber} cents to ${order.orderNumber}?`}
        description="Records an order adjustment only. Does not execute Payments."
        confirmLabel="Apply correction"
        loading={busy}
        onConfirm={onCorrectConfirm}
      />

      <ConfirmDialog
        open={overrideConfirmOpen}
        onOpenChange={setOverrideConfirmOpen}
        title={`Administrative override (Class D): set ${order.orderNumber} to ${overrideTo}?`}
        description="Bypasses normal lifecycle transitions."
        confirmLabel="Apply override"
        destructive
        loading={busy}
        onConfirm={onOverrideConfirm}
      />

      <ConfirmDialog
        open={cancelConfirmOpen}
        onOpenChange={setCancelConfirmOpen}
        title={
          cancelConsequence?.title ?? `Cancel order ${order.orderNumber}?`
        }
        description={
          cancelConsequence?.description ??
          "Confirm cancellation of this order."
        }
        confirmLabel={cancelConsequence?.confirmLabel ?? "Cancel Order"}
        destructive
        loading={busy}
        onConfirm={onCancelTransitionConfirm}
      />
    </ClinexaPage>
  );
}
