"use client";

import {
  Copy,
  Inbox,
  Plus,
  Repeat,
  RotateCcw,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import { listAdminOrders } from "@/features/orders/api/admin-orders-api";
import {
  customerLabel,
  formatDateTime,
  formatMoneyCents,
} from "@/features/orders/lib/format";
import type {
  OrderListItem,
  OrderStatus,
  OrderType,
} from "@/features/orders/types";
import { QuickStatusBar } from "@/features/shared/components/quick-status-bar";

const ALL_STATUS_OPTIONS: Array<{ key: OrderStatus | "ALL"; label: string }> = [
  { key: "ALL", label: "All statuses" },
  { key: "DRAFT", label: "Draft" },
  { key: "PAYMENT_PENDING", label: "Pending Payment" },
  { key: "AWAITING_CLINICAL_REVIEW", label: "Medical Review" },
  { key: "CLINICAL_APPROVED", label: "Clinical Approved" },
  { key: "CLINICAL_DECLINED", label: "Failed (Clinical Declined)" },
  { key: "AWAITING_FULFILLMENT", label: "Processing" },
  { key: "FULFILLED", label: "Shipping" },
  { key: "CANCELLED", label: "Cancelled" },
  { key: "FAILED", label: "Failed" },
  { key: "REFUNDED", label: "Refunded" },
];

const QUICK_STATUS_KEYS: Array<{ key: OrderStatus | "ALL"; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "PAYMENT_PENDING", label: "Pending Payment" },
  { key: "AWAITING_CLINICAL_REVIEW", label: "Medical Review" },
  { key: "AWAITING_FULFILLMENT", label: "Processing" },
  { key: "FULFILLED", label: "Shipping" },
  { key: "CANCELLED", label: "Cancelled" },
  { key: "FAILED", label: "Failed" },
  { key: "REFUNDED", label: "Refunded" },
];

const TYPE_OPTIONS: Array<{ key: OrderType | "ALL"; label: string }> = [
  { key: "ALL", label: "All types" },
  { key: "ONE_TIME", label: "One-time" },
  { key: "SUBSCRIPTION_INITIAL", label: "Subscription initial" },
  { key: "SUBSCRIPTION_RENEWAL", label: "Subscription renewal" },
];

const ARCHIVED_OPTIONS: Array<{
  key: "ALL" | "ACTIVE" | "ARCHIVED";
  label: string;
}> = [
  { key: "ACTIVE", label: "Active records" },
  { key: "ARCHIVED", label: "Archived" },
  { key: "ALL", label: "All records" },
];

const STATUS_KEYS = new Set(ALL_STATUS_OPTIONS.map((t) => t.key));
const TYPE_KEYS = new Set(TYPE_OPTIONS.map((t) => t.key));
const ARCHIVED_KEYS = new Set(ARCHIVED_OPTIONS.map((t) => t.key));
const PAGE_SIZE_SET = new Set<number>(LIST_PAGE_SIZE_OPTIONS);

function parseStatus(value: string | null): OrderStatus | "ALL" {
  if (value && STATUS_KEYS.has(value as OrderStatus | "ALL")) {
    return value as OrderStatus | "ALL";
  }
  return "ALL";
}

function parseType(value: string | null): OrderType | "ALL" {
  if (value && TYPE_KEYS.has(value as OrderType | "ALL")) {
    return value as OrderType | "ALL";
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

function shortOrderTypeLabel(type: OrderType): string {
  if (type === "SUBSCRIPTION_INITIAL") return "Sub initial";
  if (type === "SUBSCRIPTION_RENEWAL") return "Renewal";
  return "One-time";
}

export function GuardianOrdersListPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { can } = usePermissions();

  const appliedStatus = parseStatus(searchParams.get("status"));
  const appliedType = parseType(searchParams.get("orderType"));
  const appliedQ = searchParams.get("q") ?? "";
  const appliedFrom = searchParams.get("createdFrom") ?? "";
  const appliedTo = searchParams.get("createdTo") ?? "";
  const appliedArchived = parseArchived(searchParams.get("archived"));
  const includeDeleted = searchParams.get("includeDeleted") === "1";
  const page = parsePage(searchParams.get("page"));
  const pageSize = parsePageSize(searchParams.get("take"));

  const [draftQ, setDraftQ] = useState(appliedQ);
  const [syncedQ, setSyncedQ] = useState(appliedQ);
  const [items, setItems] = useState<OrderListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const canCreate = can(Permissions.ORD_CREATE);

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
    // Keep archived=ALL explicit so parseArchived does not fall back to ACTIVE
    if (patch.archived === "ALL") next.set("archived", "ALL");
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      try {
        const result = await listAdminOrders({
          q: appliedQ || undefined,
          status: appliedStatus === "ALL" ? undefined : appliedStatus,
          orderType: appliedType === "ALL" ? undefined : appliedType,
          createdFrom: appliedFrom || undefined,
          createdTo: appliedTo || undefined,
          archived: appliedArchived,
          includeDeleted: includeDeleted || undefined,
          skip: page * pageSize,
          take: pageSize,
        });
        if (cancelled) return;
        setItems(result.items);
        setTotal(result.total);
        setStatusCounts(result.statusCounts ?? {});
        setError(null);
      } catch {
        if (cancelled) return;
        setError("Unable to load orders.");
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
    appliedType,
    appliedFrom,
    appliedTo,
    appliedArchived,
    includeDeleted,
    page,
    pageSize,
  ]);

  function applySearch() {
    writeParams({ q: draftQ.trim() || null, page: "1" });
  }

  function clearAllFilters() {
    setDraftQ("");
    router.push(pathname);
  }

  const advancedFilterCount =
    (appliedType !== "ALL" ? 1 : 0) +
    (appliedArchived !== "ACTIVE" ? 1 : 0) +
    (appliedFrom ? 1 : 0) +
    (appliedTo ? 1 : 0) +
    (includeDeleted ? 1 : 0);

  const hasAnyFilter =
    Boolean(appliedQ) || appliedStatus !== "ALL" || advancedFilterCount > 0;

  const quickStatusOptions = [
    ...QUICK_STATUS_KEYS,
    ...((statusCounts.CLINICAL_DECLINED ?? 0) > 0 ||
    appliedStatus === "CLINICAL_DECLINED"
      ? [{ key: "CLINICAL_DECLINED" as const, label: "Clinical Declined" }]
      : []),
    ...(appliedStatus === "DRAFT"
      ? [{ key: "DRAFT" as const, label: "Draft" }]
      : []),
    ...(appliedStatus === "CLINICAL_APPROVED"
      ? [{ key: "CLINICAL_APPROVED" as const, label: "Clinical Approved" }]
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

  async function copyOrderNumber(orderNumber: string) {
    try {
      await navigator.clipboard.writeText(orderNumber);
      toast.success(`Copied ${orderNumber}`);
    } catch {
      toast.error("Unable to copy order number.");
    }
  }

  return (
    <ClinexaPage width="wide" className="gap-5">
      <PageHeader className="border-b-0 pb-0 sm:justify-end">
        <PageHeaderTitle className="sr-only">Orders</PageHeaderTitle>
        <PageHeaderActions className="w-full sm:w-auto">
          {canCreate ? (
            <Button
              size="sm"
              className="min-h-9 w-full sm:w-auto"
              render={<Link href="/guardian/orders/new" />}
            >
              <Plus className="size-3.5" aria-hidden />
              Create order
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
            ariaLabel="Quick filter orders by status"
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
                placeholder="Order #, customer, email, tracking…"
                className="w-full"
                aria-label="Search orders"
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
              {hasAnyFilter ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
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
                label="Order type"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <AppSelect
                  value={appliedType}
                  onValueChange={(next) =>
                    writeParams({
                      orderType: next === "ALL" ? null : next,
                      page: "1",
                    })
                  }
                  aria-label="Filter by order type"
                  className="w-full"
                  options={TYPE_OPTIONS.map((opt) => ({
                    value: opt.key,
                    label: opt.label,
                  }))}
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
                label="Created from"
                className={`w-full xl:${filterControlCompactClassName}`}
              >
                <DateField
                  value={appliedFrom.slice(0, 10)}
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
                  value={appliedTo.slice(0, 10)}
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
              title="No orders found"
              description={
                hasAnyFilter
                  ? "No orders match the current search or filter criteria."
                  : "Orders will appear here once created."
              }
            >
              {hasAnyFilter ? (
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
              <ErrorState title="Unable to load orders">{error}</ErrorState>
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
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Order Date</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="pr-12! text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((order) => {
              const returnParam = searchParams.toString()
                ? `?return=${encodeURIComponent(`?${searchParams.toString()}`)}`
                : "";
              const href = `/guardian/orders/${order.id}${returnParam}`;

              return (
                <ClickableTableRow
                  href={href}
                  key={order.id}
                  className="align-top"
                >
                  <TableCell className="group/order">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-1">
                        <Link
                          href={href}
                          className="font-mono text-xs font-semibold text-foreground hover:text-primary hover:underline"
                        >
                          {order.orderNumber}
                        </Link>
                        <button
                          type="button"
                          data-row-ignore
                          onClick={(e) => {
                            e.stopPropagation();
                            void copyOrderNumber(order.orderNumber);
                          }}
                          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/order:opacity-100"
                          aria-label={`Copy order number ${order.orderNumber}`}
                          title="Copy order #"
                        >
                          <Copy className="size-3" aria-hidden />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {shortOrderTypeLabel(order.orderType)}
                        </span>
                        {order.subscriptionId ? (
                          <Link
                            href={`/guardian/subscriptions/${order.subscriptionId}`}
                            data-row-ignore
                            className="inline-flex items-center gap-1 rounded bg-[#efd56a]/28 px-1.5 py-0.5 text-[11px] font-medium text-[#5c4810] hover:bg-[#efd56a]/45 dark:bg-[#efd56a]/15 dark:text-[#efd56a]"
                            title="View linked subscription"
                          >
                            <Repeat className="size-2.5" aria-hidden />
                            Sub
                          </Link>
                        ) : null}
                        {order.archivedAt ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            Archived
                          </span>
                        ) : null}
                        {order.deletedAt ? (
                          <span className="rounded bg-destructive/12 px-1.5 py-0.5 text-[11px] text-destructive">
                            Deleted
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="max-w-56 truncate font-medium text-foreground">
                      {customerLabel(order)}
                    </div>
                    <div className="max-w-56 truncate text-xs text-muted-foreground">
                      {order.customerEmail ?? "—"}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="text-sm text-foreground">
                      {formatDateTime(order.createdAt)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Upd {formatDateTime(order.updatedAt)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <StatusBadge status={order.status} />
                      {order.isRxOrder || order.requiresClinicalReview ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {order.isRxOrder ? (
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              Rx
                            </Badge>
                          ) : null}
                          {order.requiresClinicalReview ? (
                            <span className="text-[11px] text-muted-foreground">
                              Clinical review
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="pr-12! text-right whitespace-nowrap">
                    <div className="font-semibold text-foreground tabular-nums">
                      {formatMoneyCents(order.totalCents, order.currency)}
                    </div>
                    <div className="text-[11px] text-muted-foreground uppercase">
                      {order.currency}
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
