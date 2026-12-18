"use client";

import {
  Archive,
  ArrowUpRight,
  CreditCard,
  History,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  ShieldAlert,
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
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import { listAdminPaymentMethods } from "@/features/payments/api/admin-payments-api";
import { AdminTagsList } from "@/features/shared/components/admin-tags-editor";
import { CopyableId } from "@/features/shared/components/copyable-id";
import { ModuleDetailSearch } from "@/features/shared/components/module-detail-search";
import { EntityNotesPanel } from "@/features/shared/components/entity-notes-panel";
import { RelatedEntityTree } from "@/features/shared/components/related-entity-tree";
import { RenewalActionsDropdown } from "@/features/shared/components/renewal-actions-dropdown";
import {
  activateAdminSubscription,
  addAdminSubscriptionNote,
  archiveAdminSubscription,
  cancelAdminSubscription,
  correctAdminSubscription,
  createPendingAdminRenewal,
  deleteAdminSubscription,
  getAdminSubscription,
  listAdminSubscriptionHistory,
  listAdminSubscriptionActivity,
  listAdminSubscriptionNotes,
  listAdminSubscriptionRenewals,
  listAdminSubscriptions,
  openAdminManualRenewal,
  overrideAdminSubscription,
  pauseAdminSubscription,
  restoreAdminSubscription,
  resumeAdminSubscription,
  retryAdminRenewalAttempt,
} from "@/features/subscriptions/api/admin-subscriptions-api";
import { SubscriptionBillingBanner } from "@/features/subscriptions/components/subscription-billing-banner";
import { SubscriptionRenewalsOrdersTab } from "@/features/subscriptions/components/subscription-renewals-orders-tab";
import {
  customerLabel,
  formatDateTime,
  formatMoneyCents,
  getErrorMessage,
  intervalLabel,
  productStatusLabel,
} from "@/features/subscriptions/lib/format";
import type {
  SubscriptionActivity,
  SubscriptionDetail,
  SubscriptionHistoryResponse,
  SubscriptionNote,
  SubscriptionRenewalAttempt,
  SubscriptionStatus,
} from "@/features/subscriptions/types";
import type { SavedPaymentMethod } from "@/features/users/types";

const ALL_STATUSES: SubscriptionStatus[] = [
  "PENDING_SETUP",
  "ACTIVE",
  "PAUSED",
  "PAST_DUE",
  "CANCELLED",
  "EXPIRED",
  "COMPLETED",
  "MIGRATED",
];

type SubscriptionDetailTab =
  | "overview"
  | "renewals"
  | "history"
  | "notes"
  | "admin";

const VALID_TABS = new Set<SubscriptionDetailTab>([
  "overview",
  "renewals",
  "history",
  "notes",
  "admin",
]);

function parseTab(value: string | null): SubscriptionDetailTab {
  if (value && VALID_TABS.has(value as SubscriptionDetailTab)) {
    return value as SubscriptionDetailTab;
  }
  return "overview";
}

function formatJson(value: unknown): string {
  if (value == null) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

type PendingConfirm = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  successMessage: string;
  work: () => Promise<unknown>;
};

type PendingClassDAction = {
  kind: "archive" | "delete" | "restore";
  title: string;
  description: string;
  confirmLabel: string;
  reasonLabel: string;
  destructive?: boolean;
};

export function GuardianSubscriptionDetailPage() {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const subscriptionId = params.id;
  const { can } = usePermissions();

  const returnQs = searchParams.get("return");
  const backHref =
    returnQs && returnQs.startsWith("?")
      ? `/guardian/subscriptions${returnQs}`
      : "/guardian/subscriptions";
  const activeTab = parseTab(searchParams.get("tab"));

  const [row, setRow] = useState<SubscriptionDetail | null>(null);
  const [notes, setNotes] = useState<SubscriptionNote[]>([]);
  const [activity, setActivity] = useState<SubscriptionActivity[]>([]);
  const [renewals, setRenewals] = useState<SubscriptionRenewalAttempt[]>([]);
  const [historyData, setHistoryData] =
    useState<SubscriptionHistoryResponse | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<SavedPaymentMethod[]>(
    [],
  );
  const [loadingMethods, setLoadingMethods] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [reason, setReason] = useState("");
  const [overrideTo, setOverrideTo] = useState<SubscriptionStatus | "">("");
  const [overrideReason, setOverrideReason] = useState("");
  const [correctFirstName, setCorrectFirstName] = useState("");
  const [correctLastName, setCorrectLastName] = useState("");
  const [correctEmail, setCorrectEmail] = useState("");
  const [correctPhone, setCorrectPhone] = useState("");
  const [correctReason, setCorrectReason] = useState("");

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null,
  );
  const [classDAction, setClassDAction] = useState<PendingClassDAction | null>(
    null,
  );

  const canEdit = can(Permissions.SUB_EDIT);
  const canLifecycle = can(Permissions.SUB_LIFECYCLE);
  const canRenew = can(Permissions.SUB_RENEW);
  const canRetryRenewal =
    can(Permissions.SUB_RENEW) || can(Permissions.SUB_ASSIST_RENEWAL);
  const canDelete = can(Permissions.SUB_DELETE);
  const canArchive = can(Permissions.SUB_ARCHIVE);
  const canRestore = can(Permissions.SUB_RESTORE);
  const canCorrect = can(Permissions.SUB_CORRECT);
  const canOverride = can(Permissions.SUB_OVERRIDE);
  const canViewOrders = can(Permissions.ORD_VIEW);

  function setTab(nextTab: SubscriptionDetailTab) {
    const next = new URLSearchParams(searchParams.toString());
    if (nextTab === "overview") next.delete("tab");
    else next.set("tab", nextTab);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const load = useCallback(
    async (opts?: { quiet?: boolean }) => {
      if (!opts?.quiet) setLoading(true);
      setError(null);
      try {
        const [detail, noteRows, activityRows, renewalRows, historyRes] =
          await Promise.all([
            getAdminSubscription(subscriptionId, true),
            listAdminSubscriptionNotes(subscriptionId),
            listAdminSubscriptionActivity(subscriptionId),
            listAdminSubscriptionRenewals(subscriptionId),
            listAdminSubscriptionHistory(subscriptionId),
          ]);
        setRow(detail);
        setNotes(noteRows);
        setActivity(activityRows);
        setRenewals(renewalRows);
        setHistoryData(historyRes);
      } catch (err) {
        setRow(null);
        setError(getErrorMessage(err, "Unable to load subscription."));
      } finally {
        setLoading(false);
      }
    },
    [subscriptionId],
  );

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const [detail, noteRows, activityRows, renewalRows, historyRes] =
          await Promise.all([
            getAdminSubscription(subscriptionId, true),
            listAdminSubscriptionNotes(subscriptionId),
            listAdminSubscriptionActivity(subscriptionId),
            listAdminSubscriptionRenewals(subscriptionId),
            listAdminSubscriptionHistory(subscriptionId),
          ]);
        if (cancelled) return;
        setRow(detail);
        setNotes(noteRows);
        setActivity(activityRows);
        setRenewals(renewalRows);
        setHistoryData(historyRes);
      } catch (err) {
        if (cancelled) return;
        setRow(null);
        setError(getErrorMessage(err, "Unable to load subscription."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [subscriptionId]);

  const patientUserId = row?.patientUserId ?? null;
  useEffect(() => {
    if (!canViewOrders || !patientUserId) return;
    let cancelled = false;
    async function run() {
      setLoadingMethods(true);
      try {
        const methods = await listAdminPaymentMethods(patientUserId!);
        if (!cancelled) setPaymentMethods(methods ?? []);
      } catch {
        if (!cancelled) setPaymentMethods([]);
      } finally {
        if (!cancelled) setLoadingMethods(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [canViewOrders, patientUserId]);

  async function executeAction(
    label: string,
    work: () => Promise<unknown>,
  ) {
    setBusy(true);
    setError(null);
    try {
      await work();
      toast.success(label);
      setReason("");
      await load({ quiet: true });
    } catch (err) {
      const msg = getErrorMessage(err, "Unable to complete action.");
      setError(msg);
      toast.error(msg);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  function runAction(
    label: string,
    work: () => Promise<unknown>,
    confirm?: {
      title: string;
      description: string;
      confirmLabel: string;
      destructive?: boolean;
    },
  ) {
    if (confirm) {
      setPendingConfirm({
        ...confirm,
        successMessage: label,
        work,
      });
      return;
    }
    void executeAction(label, work).catch(() => {});
  }

  async function handleClassDConfirm(reasonText: string) {
    if (!row || !classDAction) return;
    if (classDAction.kind === "archive" && canArchive) {
      await executeAction("Subscription archived.", () =>
        archiveAdminSubscription(row.id, reasonText),
      );
    } else if (classDAction.kind === "delete" && canDelete) {
      await executeAction("Subscription soft-deleted.", () =>
        deleteAdminSubscription(row.id, reasonText),
      );
    } else if (classDAction.kind === "restore" && canRestore) {
      await executeAction("Subscription restored.", () =>
        restoreAdminSubscription(row.id, reasonText),
      );
    }
  }

  if (loading) {
    return (
      <ClinexaPage width="wide">
        <PageSkeleton />
      </ClinexaPage>
    );
  }

  if (!row) {
    return (
      <ClinexaPage width="wide" className="gap-4">
        <EntityDetailLeading>
          <Link href={backHref} className="underline-offset-4 hover:underline">
            ← All subscriptions
          </Link>
        </EntityDetailLeading>
        <ErrorState title="Unable to load subscription">
          {error ?? "Subscription not found."}
        </ErrorState>
      </ClinexaPage>
    );
  }

  const matchedMethod = row.paymentMethodId
    ? paymentMethods.find((m) => m.id === row.paymentMethodId) ?? null
    : paymentMethods.find((m) => m.isDefault) ?? null;

  const statusHistoryRows = historyData?.status ?? [];
  const changeHistoryRows = historyData?.changes ?? [];
  const historyTotalCount =
    statusHistoryRows.length + changeHistoryRows.length + activity.length;

  const hasClassD =
    (canArchive && !row.archivedAt && !row.deletedAt) ||
    (canDelete && !row.deletedAt) ||
    (canRestore && Boolean(row.archivedAt || row.deletedAt));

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
                  ← All subscriptions
                </Link>
              </EntityDetailLeading>
            }
            title={row.subscriptionNumber ?? row.id}
            identifier={`Cycle ${row.cycleNumber} · Created ${formatDateTime(row.createdAt)}`}
            status={<StatusBadge status={row.status} />}
            metadata={
              <div className="flex flex-wrap items-center gap-1.5">
                {row.clinicalRequirement !== "NONE" ? (
                  <StatusBadge status={row.clinicalRequirement} />
                ) : null}
                {row.archivedAt ? (
                  <Badge variant="secondary">
                    Archived {formatDateTime(row.archivedAt)}
                  </Badge>
                ) : null}
                {row.deletedAt ? (
                  <Badge variant="destructive">
                    Deleted {formatDateTime(row.deletedAt)}
                  </Badge>
                ) : null}
              </div>
            }
            actions={
              <PageHeaderActions>
                {canEdit && !row.deletedAt ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <Link href={`/guardian/subscriptions/${row.id}/edit`} />
                    }
                  >
                    <Pencil className="size-3.5" aria-hidden />
                    Edit
                  </Button>
                ) : null}

                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        aria-label="More subscription actions"
                      />
                    }
                  >
                    <MoreHorizontal className="size-4" aria-hidden />
                    More
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() =>
                        router.push(`/guardian/subscriptions/${row.id}/history`)
                      }
                    >
                      <History className="size-3.5" aria-hidden />
                      Standalone history page
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        router.push(
                          `/guardian/subscriptions/${row.id}/activity`,
                        )
                      }
                    >
                      <History className="size-3.5" aria-hidden />
                      Standalone activity page
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        router.push(`/guardian/subscriptions/${row.id}/notes`)
                      }
                    >
                      <History className="size-3.5" aria-hidden />
                      Standalone notes page
                    </DropdownMenuItem>

                    {hasClassD ? <DropdownMenuSeparator /> : null}

                    {canArchive && !row.archivedAt && !row.deletedAt ? (
                      <DropdownMenuItem
                        onClick={() =>
                          setClassDAction({
                            kind: "archive",
                            title: "Archive this subscription?",
                            description:
                              "The subscription will be archived and hidden from the default active list.",
                            confirmLabel: "Archive",
                            reasonLabel: "Archive reason",
                          })
                        }
                      >
                        <Archive className="size-3.5" aria-hidden />
                        Archive
                      </DropdownMenuItem>
                    ) : null}
                    {canRestore && (row.archivedAt || row.deletedAt) ? (
                      <DropdownMenuItem
                        onClick={() =>
                          setClassDAction({
                            kind: "restore",
                            title: "Restore this subscription?",
                            description:
                              "Restores the subscription to active records.",
                            confirmLabel: "Restore",
                            reasonLabel: "Restore reason",
                          })
                        }
                      >
                        <RotateCcw className="size-3.5" aria-hidden />
                        Restore
                      </DropdownMenuItem>
                    ) : null}
                    {canDelete && !row.deletedAt ? (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() =>
                          setClassDAction({
                            kind: "delete",
                            title: "Soft-delete this subscription?",
                            description:
                              "The subscription will be soft-deleted and excluded from active records.",
                            confirmLabel: "Soft-delete",
                            reasonLabel: "Soft-delete reason",
                            destructive: true,
                          })
                        }
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                        Soft-delete
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </PageHeaderActions>
            }
          />
        </div>

        <div className="w-full shrink-0 lg:w-72">
          <ModuleDetailSearch
            placeholder="Jump to subscription #, customer…"
            inputClassName="bg-card border-border/90 shadow-xs text-foreground placeholder:text-muted-foreground/80"
            searchFn={async (q) => {
              const result = await listAdminSubscriptions({ q, take: 8 });
              return result.items.map((item) => ({
                id: item.id,
                label: item.subscriptionNumber ?? item.id,
                sublabel: customerLabel(item),
              }));
            }}
            onSelect={(id) => router.push(`/guardian/subscriptions/${id}`)}
          />
        </div>
      </div>

      <SubscriptionBillingBanner
        subscription={row}
        canViewPayments={canViewOrders}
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
              <TabsTrigger value="renewals" className="min-h-8 shrink-0 px-3">
                Renewals & Orders
                <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                  {renewals.length}
                </span>
              </TabsTrigger>
              <TabsTrigger value="history" className="min-h-8 shrink-0 px-3">
                History & Activity
                <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums">
                  {historyTotalCount}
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

            {/* OVERVIEW TAB */}
            <TabsContent value="overview" className="space-y-4">
              <DetailSection
                title="Plan & Snapshotted Items"
                description="Bound plan configuration and immutable catalog line snapshots."
              >
                <FieldGrid columns={3}>
                  <div>
                    <div className="text-xs text-muted-foreground">Plan</div>
                    <div className="text-sm font-medium">
                      {row.plan?.name ?? "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Billing interval
                    </div>
                    <div className="text-sm">
                      {intervalLabel(
                        row.plan?.billingInterval,
                        row.plan?.intervalCount,
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Plan price
                    </div>
                    <div className="text-sm font-medium tabular-nums">
                      {typeof row.plan?.priceCents === "number" &&
                      row.plan?.currency
                        ? formatMoneyCents(
                            row.plan.priceCents,
                            row.plan.currency,
                          )
                        : "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Clinical requirement
                    </div>
                    <div className="mt-0.5">
                      <StatusBadge status={row.clinicalRequirement} />
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Shipping preference notes
                    </div>
                    <div className="text-sm">
                      {row.shippingPreferenceNotes ?? "—"}
                    </div>
                  </div>
                </FieldGrid>

                {row.items.length === 0 ? (
                  <p className="mt-4 text-sm text-muted-foreground">
                    No snapshotted items.
                  </p>
                ) : (
                  <div className="mt-4 overflow-x-auto border-t border-border/80 pt-3">
                    <table className="w-full min-w-130 text-left text-sm">
                      <thead className="border-b border-border text-xs text-muted-foreground">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Product</th>
                          <th className="py-2 pr-3 font-medium">SKU</th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Qty
                          </th>
                          <th className="py-2 pr-3 font-medium text-right">
                            Price
                          </th>
                          <th className="py-2 font-medium text-center">Rx</th>
                        </tr>
                      </thead>
                      <tbody>
                        {row.items.map((item) => (
                          <tr
                            key={item.id}
                            className="border-b border-border/70"
                          >
                            <td className="py-2 pr-3 font-medium">
                              {item.productName}
                            </td>
                            <td className="py-2 pr-3 font-mono text-xs text-muted-foreground">
                              {item.sku}
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {item.quantity}
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {formatMoneyCents(
                                item.salePriceCents,
                                item.currency,
                              )}
                            </td>
                            <td className="py-2 text-center">
                              {item.isRxEligible ? (
                                <Badge variant="outline" className="text-[10px]">
                                  Rx
                                </Badge>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  No
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </DetailSection>

              {/* Billing & Payment Method Summary */}
              <DetailSection
                title="Billing & Payment References"
                description="Masked saved payment method summary (where permitted) and opaque provider references. Payments owns execution."
              >
                {canViewOrders ? (
                  <div className="mb-4 rounded-lg border border-border/80 bg-muted/30 px-3.5 py-2.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      Saved payment method summary
                    </div>
                    {loadingMethods ? (
                      <Skeleton className="mt-1.5 h-5 w-48" />
                    ) : matchedMethod ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                        <CreditCard
                          className="size-4 text-muted-foreground"
                          aria-hidden
                        />
                        <span className="font-medium capitalize">
                          {matchedMethod.brand ?? "Card"}
                        </span>
                        <span className="font-mono text-xs">
                          •••• {matchedMethod.last4 ?? "****"}
                        </span>
                        {matchedMethod.expMonth && matchedMethod.expYear ? (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            Exp{" "}
                            {String(matchedMethod.expMonth).padStart(2, "0")}/
                            {matchedMethod.expYear}
                          </span>
                        ) : null}
                        {matchedMethod.isDefault ? (
                          <Badge variant="secondary" className="text-[10px]">
                            Default
                          </Badge>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-1 text-xs text-muted-foreground">
                        No matching saved payment method found for this patient.
                      </p>
                    )}
                  </div>
                ) : null}

                <FieldGrid columns={2}>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Payment method ref
                    </div>
                    <div className="mt-1">
                      {row.paymentMethodId ? (
                        <CopyableId
                          value={row.paymentMethodId}
                          label="payment method reference"
                        />
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Latest payment
                    </div>
                    <div className="mt-1">
                      {row.latestPaymentId && canViewOrders ? (
                        <Link
                          href={`/guardian/payments/${row.latestPaymentId}`}
                          className="inline-flex items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline"
                        >
                          {row.latestPaymentId.slice(0, 12)}…
                          <ArrowUpRight className="size-3" aria-hidden />
                        </Link>
                      ) : row.latestPaymentId ? (
                        <CopyableId
                          value={row.latestPaymentId}
                          label="latest payment reference"
                        />
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Provider customer ref
                    </div>
                    <div className="mt-1">
                      {row.providerCustomerRef ? (
                        <CopyableId
                          value={row.providerCustomerRef}
                          label="provider customer reference"
                        />
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Provider subscription ref
                    </div>
                    <div className="mt-1">
                      {row.providerSubscriptionRef ? (
                        <CopyableId
                          value={row.providerSubscriptionRef}
                          label="provider subscription reference"
                        />
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                  </div>
                </FieldGrid>
              </DetailSection>
            </TabsContent>

            {/* RENEWALS & ORDERS TAB */}
            <TabsContent value="renewals">
              <SubscriptionRenewalsOrdersTab
                subscription={row}
                renewals={renewals}
                canViewOrders={canViewOrders}
                canRetryRenewal={canRetryRenewal}
                busy={busy}
                onRetryAttempt={(attemptId) =>
                  void runAction("Retry submitted.", () =>
                    retryAdminRenewalAttempt(row.id, attemptId),
                  )
                }
              />
            </TabsContent>

            {/* HISTORY & ACTIVITY TAB */}
            <TabsContent value="history" className="space-y-4">
              <DetailSection
                title="Status History"
                description="Lifecycle status transitions for this subscription."
              >
                {statusHistoryRows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No status transitions yet.
                  </p>
                ) : (
                  <ul className="space-y-2.5 text-sm">
                    {statusHistoryRows.map((entry) => (
                      <li
                        key={entry.id}
                        className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {entry.fromStatus ? (
                            <StatusBadge status={entry.fromStatus} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Created
                            </span>
                          )}
                          <span aria-hidden className="text-muted-foreground">
                            →
                          </span>
                          <StatusBadge status={entry.toStatus} />
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {entry.source}
                          {entry.actorUserId ? ` · ${entry.actorUserId}` : ""} ·{" "}
                          {formatDateTime(entry.createdAt)}
                          {entry.reason ? ` · ${entry.reason}` : ""}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </DetailSection>

              <DetailSection
                title="Field Change History"
                description="Audited administrative and snapshot field modifications."
              >
                {changeHistoryRows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No field changes recorded yet.
                  </p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {changeHistoryRows.map((entry) => (
                      <li
                        key={entry.id}
                        className="border-b border-border/70 pb-2 last:border-b-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{entry.action}</span>
                          <span className="text-xs text-muted-foreground">
                            {entry.actorId ?? "system"} ·{" "}
                            {formatDateTime(entry.createdAt)}
                          </span>
                        </div>
                        {entry.changes ? (
                          <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-2 font-mono text-xs">
                            {formatJson(entry.changes)}
                          </pre>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </DetailSection>

              <DetailSection
                title="Operational Activity"
                description="Operational events recorded against this subscription."
              >
                {activity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No activity yet.
                  </p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {activity.map((entry) => (
                      <li
                        key={entry.id}
                        className="border-b border-border/70 pb-2 last:border-b-0 last:pb-0"
                      >
                        <div>
                          <span className="font-medium">{entry.kind}</span> —{" "}
                          {entry.summary}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {entry.actorUserId ?? "system"} ·{" "}
                          {formatDateTime(entry.createdAt)}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </DetailSection>
            </TabsContent>

            {/* NOTES TAB */}
            <TabsContent value="notes">
              <DetailSection
                id="notes"
                title="Subscription Notes"
                description="Private internal staff notes and customer-visible notes. Separate from Activity & History."
              >
                <EntityNotesPanel
                  entityLabel="Subscription"
                  notes={notes}
                  canAdd={canEdit}
                  onAddNote={
                    canEdit
                      ? async (body, visibility) => {
                          await executeAction("Note added.", () =>
                            addAdminSubscriptionNote(row.id, body, visibility),
                          );
                        }
                      : undefined
                  }
                />
              </DetailSection>
            </TabsContent>

            {/* ADMIN & GOVERNANCE TAB */}
            <TabsContent value="admin" className="space-y-4">
              <DetailSection title="Operational & Admin Metadata">
                <FieldGrid columns={2}>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Subscription UUID
                    </div>
                    <div className="mt-1">
                      <CopyableId value={row.id} label="subscription UUID" />
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-muted-foreground">
                      Admin tags
                    </div>
                    <div className="mt-1 rounded-lg bg-muted/40 p-2.5 text-xs">
                      <AdminTagsList value={row.adminTags} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Ops flags
                    </div>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-muted/40 p-2.5 font-mono text-xs">
                      {formatJson(row.opsFlags)}
                    </pre>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Reconciliation flags
                    </div>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-muted/40 p-2.5 font-mono text-xs">
                      {formatJson(row.reconciliationFlags)}
                    </pre>
                  </div>
                </FieldGrid>
              </DetailSection>

              {canCorrect ? (
                <DetailSection
                  title="Customer Snapshot Correction"
                  description="Corrects the bound customer snapshot only. Does not rewrite historical product snapshots or execute Payments."
                  actions={
                    <Button
                      size="sm"
                      disabled={busy || correctReason.trim().length < 3}
                      onClick={() =>
                        void runAction("Customer snapshot corrected.", () =>
                          correctAdminSubscription(row.id, {
                            reason: correctReason.trim(),
                            firstName: correctFirstName || null,
                            lastName: correctLastName || null,
                            email: correctEmail || null,
                            phone: correctPhone || null,
                          }),
                        )
                      }
                    >
                      Apply correction
                    </Button>
                  }
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="correctFirstName">First name</Label>
                      <Input
                        id="correctFirstName"
                        value={correctFirstName}
                        onChange={(event) =>
                          setCorrectFirstName(event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="correctLastName">Last name</Label>
                      <Input
                        id="correctLastName"
                        value={correctLastName}
                        onChange={(event) =>
                          setCorrectLastName(event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="correctEmail">Email</Label>
                      <Input
                        id="correctEmail"
                        value={correctEmail}
                        onChange={(event) =>
                          setCorrectEmail(event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="correctPhone">Phone</Label>
                      <Input
                        id="correctPhone"
                        value={correctPhone}
                        onChange={(event) =>
                          setCorrectPhone(event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor="correctReason">
                        Reason (min 3 characters)
                      </Label>
                      <Input
                        id="correctReason"
                        value={correctReason}
                        onChange={(event) =>
                          setCorrectReason(event.target.value)
                        }
                      />
                    </div>
                  </div>
                </DetailSection>
              ) : null}

              {canOverride ? (
                <DetailSection
                  title="Administrative Override (Class D)"
                  description="Super Administrator only. Does not silently bypass clinical or payment gates."
                >
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                    <div className="space-y-1">
                      <Label htmlFor="overrideStatus">Target status</Label>
                      <AppSelect
                        value={overrideTo}
                        onValueChange={(next) =>
                          setOverrideTo(next as SubscriptionStatus | "")
                        }
                        aria-label="Target status"
                        className="w-full"
                        options={[
                          { value: "", label: "Select target status…" },
                          ...ALL_STATUSES.filter(
                            (status) => status !== row.status,
                          ).map((status) => ({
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
                        placeholder="Override reason"
                        value={overrideReason}
                        onChange={(event) =>
                          setOverrideReason(event.target.value)
                        }
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={
                        busy || !overrideTo || overrideReason.trim().length < 3
                      }
                      onClick={() =>
                        runAction(
                          "Override applied.",
                          () =>
                            overrideAdminSubscription(row.id, {
                              toStatus: overrideTo as SubscriptionStatus,
                              reason: overrideReason.trim(),
                            }),
                          {
                            title: "Force this status override?",
                            description:
                              "Administrative override will change the subscription status without bypassing clinical or payment gates.",
                            confirmLabel: "Override",
                            destructive: true,
                          },
                        )
                      }
                    >
                      <ShieldAlert className="size-3.5" aria-hidden />
                      Override
                    </Button>
                  </div>
                </DetailSection>
              ) : null}
            </TabsContent>
          </Tabs>
        </div>

        {/* Sticky Operational Right Rail */}
        <aside
          aria-label="Subscription customer and controls"
          className="space-y-4 xl:col-span-4 xl:sticky xl:top-20 xl:self-start"
        >
          {/* Customer Card */}
          <DetailSection
            title="Customer"
            className="bg-[#f7f4ed]/90 dark:bg-muted/35"
            actions={
              <Button
                size="sm"
                variant="ghost"
                render={<Link href={`/guardian/users/${row.patient.id}`} />}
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
                    {customerLabel(row)}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {row.customerEmail ?? "—"}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 border-t border-border/70 pt-2.5 text-xs">
                <div>
                  <div className="text-muted-foreground">Snapshot phone</div>
                  <div className="mt-0.5 text-foreground">
                    {row.customerPhone ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Live phone</div>
                  <div className="mt-0.5 text-foreground">
                    {row.patient.phone ?? "—"}
                  </div>
                </div>
              </div>
            </div>
          </DetailSection>

          {/* Lifecycle & Renewal Controls */}
          {canLifecycle || canRenew ? (
            <DetailSection
              title="Lifecycle & Renewals"
              description="Manage subscription state transitions and manual renewal operations."
              className="border-t-2 border-t-[#efd56a] bg-[#fbf8ee]/95 dark:bg-[#232018]/85"
            >
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="lifecycleReason">Reason (optional)</Label>
                  <Input
                    id="lifecycleReason"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="Document reason for lifecycle action…"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  {canLifecycle && row.status === "PENDING_SETUP" ? (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Subscription activated.", () =>
                          activateAdminSubscription(
                            row.id,
                            reason || undefined,
                          ),
                        )
                      }
                    >
                      Activate
                    </Button>
                  ) : null}
                  {canLifecycle && row.canPause ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Subscription paused.", () =>
                          pauseAdminSubscription(row.id, reason || undefined),
                        )
                      }
                    >
                      Pause
                    </Button>
                  ) : null}
                  {canLifecycle && row.canResume ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void runAction("Subscription resumed.", () =>
                          resumeAdminSubscription(row.id, reason || undefined),
                        )
                      }
                    >
                      Resume
                    </Button>
                  ) : null}
                  {canLifecycle && row.canCancel ? (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          "Subscription cancelled.",
                          () =>
                            cancelAdminSubscription(
                              row.id,
                              reason || undefined,
                            ),
                          {
                            title: "Cancel this subscription?",
                            description: "Future renewals will stop.",
                            confirmLabel: "Cancel subscription",
                            destructive: true,
                          },
                        )
                      }
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>

                {canRenew ? (
                  <div className="border-t border-border/70 pt-3">
                    <RenewalActionsDropdown
                      disabled={busy}
                      canCreatePending={row.status === "ACTIVE"}
                      onCreatePending={() =>
                        runAction(
                          "Pending renewal order created.",
                          () =>
                            createPendingAdminRenewal(
                              row.id,
                              reason || undefined,
                            ),
                          {
                            title: "Create a pending renewal order?",
                            description:
                              "Create a pending renewal order for the current period? Subscription will move to On Hold.",
                            confirmLabel: "Create pending renewal",
                          },
                        )
                      }
                      onProcessRenewal={() =>
                        runAction(
                          "Manual renewal started (order + payment).",
                          () => openAdminManualRenewal(row.id),
                          {
                            title: "Start a manual renewal?",
                            description:
                              "Start a manual renewal for the current period? This creates a renewal order and attempts payment via Payments.",
                            confirmLabel: "Process renewal",
                          },
                        )
                      }
                    />
                  </div>
                ) : null}
              </div>
            </DetailSection>
          ) : null}

          {/* Related Entities */}
          <DetailSection
            title="Related Entities"
            className="border-dashed bg-muted/25 shadow-none dark:bg-card/55"
          >
            <RelatedEntityTree
              context="guardian"
              user={{
                id: row.patient.id,
                label: customerLabel(row),
              }}
              parentOrder={
                row.initialOrder
                  ? {
                      id: row.initialOrder.id,
                      label: row.initialOrder.orderNumber,
                    }
                  : undefined
              }
              subscription={{
                id: row.id,
                label: row.subscriptionNumber ?? row.id,
              }}
              renewals={renewals
                .filter((attempt) => attempt.orderId)
                .map((attempt) => ({
                  id: attempt.orderId!,
                  label: attempt.billingPeriodKey,
                }))}
            />
          </DetailSection>
        </aside>
      </div>

      <ConfirmDialog
        open={pendingConfirm != null}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null);
        }}
        title={pendingConfirm?.title ?? ""}
        description={pendingConfirm?.description}
        confirmLabel={pendingConfirm?.confirmLabel}
        destructive={pendingConfirm?.destructive}
        loading={busy}
        onConfirm={async () => {
          if (!pendingConfirm) return;
          const { successMessage, work } = pendingConfirm;
          await executeAction(successMessage, work);
        }}
      />

      <ReasonConfirmDialog
        open={classDAction != null}
        onOpenChange={(open) => {
          if (!open) setClassDAction(null);
        }}
        title={classDAction?.title ?? ""}
        description={classDAction?.description}
        reasonLabel={classDAction?.reasonLabel ?? "Reason"}
        reasonRequired
        confirmLabel={classDAction?.confirmLabel ?? "Confirm"}
        destructive={classDAction?.destructive}
        loading={busy}
        onConfirm={handleClassDConfirm}
      />
    </ClinexaPage>
  );
}
