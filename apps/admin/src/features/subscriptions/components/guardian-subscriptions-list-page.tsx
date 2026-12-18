"use client";

import {
  Copy,
  Inbox,
  Plus,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  AppSelect,
  ClearableSearchInput,
  ClickableTableRow,
  ClinexaPage,
  CollapsibleFilterFields,
  DataTable,
  DateField,
  DEFAULT_LIST_PAGE_SIZE,
  EmptyState,
  ErrorState,
  FilterControl,
  FilterFieldsToggle,
  FilterPanel,
  LIST_PAGE_SIZE_OPTIONS,
  ListPaginationBar,
  PageBody,
  PageHeader,
  PageHeaderActions,
  PageHeaderTitle,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  filterApplyButtonClassName,
  filterControlCompactClassName,
  filterInlineCheckboxClassName,
} from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import { QuickStatusBar } from "@/features/shared/components/quick-status-bar";
import { listAdminSubscriptionPlans } from "@/features/subscriptions/api/admin-subscription-plans-api";
import { listAdminSubscriptions } from "@/features/subscriptions/api/admin-subscriptions-api";
import {
  customerLabel,
  formatDateTime,
  formatMoneyCents,
  intervalLabel,
} from "@/features/subscriptions/lib/format";
import type {
  SubscriptionListItem,
  SubscriptionStatus,
} from "@/features/subscriptions/types";

const ALL_STATUS_OPTIONS: Array<{
  key: SubscriptionStatus | "ALL";
  label: string;
}> = [
  { key: "ALL", label: "All statuses" },
  { key: "PENDING_SETUP", label: "Pending Payment" },
  { key: "ACTIVE", label: "Active" },
  { key: "PAUSED", label: "On Hold" },
  { key: "PAST_DUE", label: "Past Due" },
  { key: "CANCELLED", label: "Cancelled" },
  { key: "EXPIRED", label: "Expired" },
  { key: "COMPLETED", label: "Completed" },
  { key: "MIGRATED", label: "Migrated" },
];

const QUICK_STATUS_KEYS: Array<{
  key: SubscriptionStatus | "ALL";
  label: string;
}> = [
  { key: "ALL", label: "All" },
  { key: "ACTIVE", label: "Active" },
  { key: "PAUSED", label: "On Hold" },
  { key: "PAST_DUE", label: "Past Due" },
  { key: "PENDING_SETUP", label: "Pending Payment" },
  { key: "CANCELLED", label: "Cancelled" },
  { key: "COMPLETED", label: "Completed" },
  { key: "EXPIRED", label: "Expired" },
];

const ARCHIVED_OPTIONS: Array<{
  key: "ALL" | "ACTIVE" | "ARCHIVED";
  label: string;
}> = [
  { key: "ACTIVE", label: "Active records" },
  { key: "ARCHIVED", label: "Archived" },
  { key: "ALL", label: "All records" },
];

const STATUS_KEYS = new Set(ALL_STATUS_OPTIONS.map((tab) => tab.key));
const ARCHIVED_KEYS = new Set(ARCHIVED_OPTIONS.map((opt) => opt.key));
const PAGE_SIZE_SET = new Set<number>(LIST_PAGE_SIZE_OPTIONS);

function parseStatus(value: string | null): SubscriptionStatus | "ALL" {
  if (value && STATUS_KEYS.has(value as SubscriptionStatus | "ALL")) {
    return value as SubscriptionStatus | "ALL";
  }
  return "ALL";
}

function parseArchived(value: string | null): "ALL" | "ACTIVE" | "ARCHIVED" {
  if (value && ARCHIVED_KEYS.has(value as "ALL" | "ACTIVE" | "ARCHIVED")) {
    return value as "ALL" | "ACTIVE" | "ARCHIVED";
  }
  return "ACTIVE";
}

function parsePage(value: string | null): number {
  const n = Number(value ?? "1");
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.floor(n) - 1;
}

function parsePageSize(value: string | null): number {
  const n = Number(value ?? DEFAULT_LIST_PAGE_SIZE);
  if (PAGE_SIZE_SET.has(n)) return n;
  return DEFAULT_LIST_PAGE_SIZE;
}

function renewalTimingCue(
  row: SubscriptionListItem,
): { label: string; tone: "overdue" | "soon" } | null {
  if (!row.nextRenewalAt) return null;
  if (row.status !== "ACTIVE" && row.status !== "PAST_DUE") return null;
  const targetMs = Date.parse(row.nextRenewalAt);
  if (!Number.isFinite(targetMs)) return null;
  const diffDays = (targetMs - Date.now()) / (1000 * 60 * 60 * 24);
  if (diffDays < 0) return { label: "Renewal date passed", tone: "overdue" };
  if (diffDays <= 7) return { label: "Due within 7d", tone: "soon" };
  return null;
}

export function GuardianSubscriptionsListPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { can } = usePermissions();

  const appliedStatus = parseStatus(searchParams.get("status"));
  const appliedQ = searchParams.get("q") ?? "";
  const appliedPlan = searchParams.get("planId") ?? "";
  const appliedFrom = searchParams.get("nextRenewalFrom") ?? "";
  const appliedTo = searchParams.get("nextRenewalTo") ?? "";
  const appliedCreatedFrom = searchParams.get("createdFrom") ?? "";
  const appliedCreatedTo = searchParams.get("createdTo") ?? "";
  const appliedArchived = parseArchived(searchParams.get("archived"));
  const includeDeleted = searchParams.get("includeDeleted") === "1";
  const page = parsePage(searchParams.get("page"));
  const pageSize = parsePageSize(searchParams.get("take"));

  const [draftQ, setDraftQ] = useState(appliedQ);
  const [syncedQ, setSyncedQ] = useState(appliedQ);
  const [items, setItems] = useState<SubscriptionListItem[]>([]);
  const [plans, setPlans] = useState<
    Array<{ id: string; name: string; lifecycleStatus: string }>
  >([]);
  const [planPricingById, setPlanPricingById] = useState<
    Record<string, { priceCents: number; currency: string }>
  >({});
  const [total, setTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const canCreate = can(Permissions.SUB_CREATE);
  const canManagePlans = can(Permissions.SUB_CONFIGURE_PLANS);

  useEffect(() => {
    if (!canManagePlans) return;
    let cancelled = false;
    void listAdminSubscriptionPlans({ take: 100 })
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, { priceCents: number; currency: string }> = {};
        for (const p of res.items ?? []) {
          if (typeof p.priceCents === "number" && p.currency) {
            map[p.id] = { priceCents: p.priceCents, currency: p.currency };
          }
        }
        setPlanPricingById(map);
      })
      .catch(() => {
        // Non-fatal: Total column gracefully falls back when plan pricing is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [canManagePlans]);

  if (appliedQ !== syncedQ) {
    setSyncedQ(appliedQ);
    setDraftQ(appliedQ);
  }

  function writeParams(patch: Record<string, string | null | undefined>) {
    const next = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "" || value === "ALL") next.delete(key);
      else next.set(key, value);
    }
    if (patch.archived === "ALL") next.set("archived", "ALL");
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      try {
        const result = await listAdminSubscriptions({
          q: appliedQ || undefined,
          status: appliedStatus === "ALL" ? undefined : appliedStatus,
          planId: appliedPlan || undefined,
          nextRenewalFrom: appliedFrom || undefined,
          nextRenewalTo: appliedTo || undefined,
          createdFrom: appliedCreatedFrom || undefined,
          createdTo: appliedCreatedTo || undefined,
          archived: appliedArchived,
          includeDeleted: includeDeleted || undefined,
          skip: page * pageSize,
          take: pageSize,
        });
        if (cancelled) return;
        setItems(result.items);
        setTotal(result.total);
        setStatusCounts(result.statusCounts ?? {});
        setPlans(result.plans ?? []);
        setError(null);
      } catch {
        if (cancelled) return;
        setError("Unable to load subscriptions.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [
    appliedQ,
    appliedStatus,
    appliedPlan,
    appliedFrom,
    appliedTo,
    appliedCreatedFrom,
    appliedCreatedTo,
    appliedArchived,
    includeDeleted,
    page,
    pageSize,
  ]);

  const advancedFilterCount =
    (appliedPlan ? 1 : 0) +
    (appliedArchived !== "ACTIVE" ? 1 : 0) +
    (appliedFrom ? 1 : 0) +
    (appliedTo ? 1 : 0) +
    (appliedCreatedFrom ? 1 : 0) +
    (appliedCreatedTo ? 1 : 0) +
    (includeDeleted ? 1 : 0);

  const hasFilters =
    Boolean(appliedQ) || appliedStatus !== "ALL" || advancedFilterCount > 0;

  function applySearch() {
    writeParams({ q: draftQ.trim() || null, page: "1" });
  }

  function clearAllFilters() {
    setDraftQ("");
    router.push(pathname);
  }

  const quickStatusOptions = [
    ...QUICK_STATUS_KEYS,
    ...((statusCounts.MIGRATED ?? 0) > 0 || appliedStatus === "MIGRATED"
      ? [{ key: "MIGRATED" as const, label: "Migrated" }]
      : []),
  ].map((opt) => ({
    key: opt.key,
    label: opt.label,
    count:
      opt.key === "ALL"
        ? statusCounts.ALL
        : typeof statusCounts[opt.key] === "number"
          ? statusCounts[opt.key]
          : undefined,
  }));

  async function copySubscriptionNumber(label: string) {
    try {
      await navigator.clipboard.writeText(label);
      toast.success(`Copied ${label}`);
    } catch {
      toast.error("Unable to copy subscription identifier.");
    }
  }

  return (
    <ClinexaPage width="wide" className="gap-5">
      <PageHeader className="border-b-0 pb-0 sm:justify-end">
        <PageHeaderTitle className="sr-only">Subscriptions</PageHeaderTitle>
        <PageHeaderActions className="w-full sm:w-auto">
          {canManagePlans ? (
            <Button
              size="sm"
              variant="outline"
              className="min-h-9 flex-1 sm:flex-none"
              render={<Link href="/guardian/subscriptions/plans" />}
            >
              <SlidersHorizontal className="size-3.5" aria-hidden />
              Manage plans
            </Button>
          ) : null}
          {canCreate ? (
            <Button
              size="sm"
              className="min-h-9 flex-1 sm:flex-none"
              render={<Link href="/guardian/subscriptions/new" />}
            >
              <Plus className="size-3.5" aria-hidden />
              Create subscription
            </Button>
          ) : null}
        </PageHeaderActions>
      </PageHeader>

      <PageBody dense>
        <FilterPanel className="gap-3">
          <QuickStatusBar
            options={quickStatusOptions}
            value={appliedStatus}
            onChange={(next) =>
              writeParams({
                status: next === "ALL" ? null : next,
                page: "1",
              })
            }
            ariaLabel="Quick filter subscriptions by status"
          />

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <form
              className="w-full min-w-0 sm:max-w-md flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                applySearch();
              }}
            >
              <ClearableSearchInput
                value={draftQ}
                onChange={setDraftQ}
                onClear={() => {
                  setDraftQ("");
                  if (appliedQ) writeParams({ q: null, page: "1" });
                }}
                placeholder="Subscription #, customer, email, initial order…"
                className="w-full"
                aria-label="Search subscriptions"
              />
              <button type="submit" className="sr-only">
                Apply
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <FilterFieldsToggle
                open={filtersOpen}
                onOpenChange={setFiltersOpen}
                activeCount={advancedFilterCount}
              />
              {hasFilters ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  onClick={clearAllFilters}
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                  Clear
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                className={filterApplyButtonClassName}
                onClick={() => applySearch()}
              >
                Apply
              </Button>
            </div>
          </div>

          <CollapsibleFilterFields open={filtersOpen}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:flex xl:flex-wrap xl:items-end">
              <FilterControl
                label="Status"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <AppSelect
                  value={appliedStatus}
                  onValueChange={(next) =>
                    writeParams({
                      status: next === "ALL" ? null : next,
                      page: "1",
                    })
                  }
                  aria-label="Filter by status"
                  className="w-full"
                  options={ALL_STATUS_OPTIONS.map((tab) => {
                    const count =
                      tab.key === "ALL"
                        ? statusCounts.ALL
                        : statusCounts[tab.key];
                    return {
                      value: tab.key,
                      label:
                        typeof count === "number"
                          ? `${tab.label} (${count})`
                          : tab.label,
                    };
                  })}
                />
              </FilterControl>
              <FilterControl
                label="Plan"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <AppSelect
                  value={appliedPlan}
                  onValueChange={(next) =>
                    writeParams({ planId: next || null, page: "1" })
                  }
                  placeholder="All plans"
                  aria-label="Filter by plan"
                  className="w-full"
                  options={[
                    { value: "", label: "All plans" },
                    ...plans.map((plan) => ({
                      value: plan.id,
                      label: plan.name,
                    })),
                  ]}
                />
              </FilterControl>
              <FilterControl
                label="Records"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <AppSelect
                  value={appliedArchived}
                  onValueChange={(next) =>
                    writeParams({ archived: next, page: "1" })
                  }
                  aria-label="Filter by archive status"
                  className="w-full"
                  options={ARCHIVED_OPTIONS.map((opt) => ({
                    value: opt.key,
                    label: opt.label,
                  }))}
                />
              </FilterControl>
              <FilterControl
                label="Next renewal from"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <DateField
                  value={appliedFrom.slice(0, 10)}
                  onChange={(day) =>
                    writeParams({
                      nextRenewalFrom: day ? new Date(day).toISOString() : null,
                      page: "1",
                    })
                  }
                  aria-label="Next renewal from"
                />
              </FilterControl>
              <FilterControl
                label="Next renewal to"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <DateField
                  value={appliedTo.slice(0, 10)}
                  onChange={(day) =>
                    writeParams({
                      nextRenewalTo: day
                        ? new Date(`${day}T23:59:59.999Z`).toISOString()
                        : null,
                      page: "1",
                    })
                  }
                  aria-label="Next renewal to"
                />
              </FilterControl>
              <FilterControl
                label="Created from"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <DateField
                  value={appliedCreatedFrom.slice(0, 10)}
                  onChange={(day) =>
                    writeParams({
                      createdFrom: day ? new Date(day).toISOString() : null,
                      page: "1",
                    })
                  }
                  aria-label="Created from"
                />
              </FilterControl>
              <FilterControl
                label="Created to"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <DateField
                  value={appliedCreatedTo.slice(0, 10)}
                  onChange={(day) =>
                    writeParams({
                      createdTo: day
                        ? new Date(`${day}T23:59:59.999Z`).toISOString()
                        : null,
                      page: "1",
                    })
                  }
                  aria-label="Created to"
                />
              </FilterControl>
              <label className={filterInlineCheckboxClassName}>
                <input
                  type="checkbox"
                  className="size-4 rounded border-border"
                  checked={includeDeleted}
                  onChange={(event) =>
                    writeParams({
                      includeDeleted: event.target.checked ? "1" : null,
                      page: "1",
                    })
                  }
                />
                Include deleted
              </label>
            </div>
          </CollapsibleFilterFields>
        </FilterPanel>

        <DataTable
          framed
          stickyFirstColumn
          loading={loading}
          empty={!loading && !error && items.length === 0}
          emptyState={
            <EmptyState
              icon={<Inbox />}
              title="No subscriptions found"
              description={
                hasFilters
                  ? "No subscriptions match the current search or filter criteria."
                  : "Subscriptions will appear here once created."
              }
            >
              {hasFilters ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={clearAllFilters}
                >
                  Clear filters
                </Button>
              ) : null}
            </EmptyState>
          }
          error={
            error ? (
              <ErrorState title="Unable to load subscriptions">
                {error}
              </ErrorState>
            ) : undefined
          }
          footer={
            <ListPaginationBar
              total={total}
              page={page}
              pageCount={pageCount}
              pageSize={pageSize}
              onPageSizeChange={(next) =>
                writeParams({
                  take: next === DEFAULT_LIST_PAGE_SIZE ? null : String(next),
                  page: "1",
                })
              }
              onPrev={() =>
                writeParams({ page: page <= 0 ? null : String(page) })
              }
              onNext={() =>
                writeParams({ page: String(Math.min(pageCount, page + 2)) })
              }
            />
          }
        >
          <TableHeader>
            <TableRow>
              <TableHead>Subscription</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Plan & Cadence</TableHead>
              <TableHead className="pr-10! text-right">Total</TableHead>
              <TableHead className="pl-10!">Status & Health</TableHead>
              <TableHead>Next Renewal</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((row) => {
              const returnParam = searchParams.toString()
                ? `?return=${encodeURIComponent(`?${searchParams.toString()}`)}`
                : "";
              const href = `/guardian/subscriptions/${row.id}${returnParam}`;
              const displayId = row.subscriptionNumber ?? row.id.slice(0, 8);
              const cue = renewalTimingCue(row);

              return (
                <ClickableTableRow
                  href={href}
                  key={row.id}
                  className="align-top"
                >
                  <TableCell className="group/sub">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-1">
                        <Link
                          href={href}
                          className="font-mono text-xs font-semibold text-foreground hover:text-primary hover:underline"
                        >
                          {displayId}
                        </Link>
                        <button
                          type="button"
                          data-row-ignore
                          onClick={(e) => {
                            e.stopPropagation();
                            void copySubscriptionNumber(displayId);
                          }}
                          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/sub:opacity-100"
                          aria-label={`Copy subscription ID ${displayId}`}
                          title="Copy ID"
                        >
                          <Copy className="size-3" aria-hidden />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                          Cycle #{row.cycleNumber}
                        </span>
                        {row.archivedAt ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            Archived
                          </span>
                        ) : null}
                        {row.deletedAt ? (
                          <span className="rounded bg-destructive/12 px-1.5 py-0.5 text-[11px] text-destructive">
                            Deleted
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="max-w-56 truncate font-medium text-foreground">
                      {customerLabel(row)}
                    </div>
                    <div className="max-w-56 truncate text-xs text-muted-foreground">
                      {row.customerEmail ?? "—"}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="max-w-52 truncate font-medium text-foreground">
                      {row.plan?.name ?? "—"}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {intervalLabel(
                        row.plan?.billingInterval,
                        row.plan?.intervalCount,
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="pr-10! text-right whitespace-nowrap">
                    {(() => {
                      const priceCents =
                        typeof row.plan?.priceCents === "number"
                          ? row.plan.priceCents
                          : planPricingById[row.planId]?.priceCents;
                      const currency =
                        row.plan?.currency ??
                        planPricingById[row.planId]?.currency;
                      if (typeof priceCents === "number" && currency) {
                        return (
                          <div>
                            <div className="font-semibold text-foreground tabular-nums">
                              {formatMoneyCents(priceCents, currency)}
                            </div>
                            <div className="text-[11px] text-muted-foreground uppercase">
                              {currency}
                            </div>
                          </div>
                        );
                      }
                      return (
                        <span className="text-xs text-muted-foreground">—</span>
                      );
                    })()}
                  </TableCell>
                  <TableCell className="pl-10!">
                    <div className="flex flex-col items-start gap-1">
                      <StatusBadge status={row.status} />
                      {row.clinicalRequirement &&
                      row.clinicalRequirement !== "NONE" ? (
                        <StatusBadge status={row.clinicalRequirement} />
                      ) : null}
                      {row.paymentStatusSummary ? (
                        <span className="text-[11px] text-muted-foreground">
                          Pay: {row.paymentStatusSummary}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="flex flex-col items-start gap-0.5">
                      <div className="text-sm font-medium text-foreground">
                        {formatDateTime(row.nextRenewalAt)}
                      </div>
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
                      <div className="text-xs text-muted-foreground">
                        Period ends {formatDateTime(row.currentPeriodEnd)}
                      </div>
                    </div>
                  </TableCell>
                </ClickableTableRow>
              );
            })}
          </TableBody>
        </DataTable>
      </PageBody>
    </ClinexaPage>
  );
}
