"use client";

import { AlertTriangle, Check, CircleDot, RotateCcw, XCircle } from "lucide-react";

import { StatusBadge } from "@/components/ui/status-badge";
import type { OrderStatus, OrderStatusHistory } from "@/features/orders/types";
import { cn } from "@/lib/utils";

type OrderLifecycleStepperProps = {
  status: OrderStatus;
  isRxOrder: boolean;
  requiresClinicalReview: boolean;
  history: OrderStatusHistory[];
};

type StepDef = {
  key: OrderStatus;
  label: string;
};

const NON_RX_STEPS: StepDef[] = [
  { key: "DRAFT", label: "Draft" },
  { key: "PAYMENT_PENDING", label: "Pending Payment" },
  { key: "AWAITING_FULFILLMENT", label: "Processing" },
  { key: "FULFILLED", label: "Shipping" },
];

const RX_STEPS: StepDef[] = [
  { key: "DRAFT", label: "Draft" },
  { key: "PAYMENT_PENDING", label: "Pending Payment" },
  { key: "AWAITING_CLINICAL_REVIEW", label: "Medical Review" },
  { key: "CLINICAL_APPROVED", label: "Clinical Approved" },
  { key: "AWAITING_FULFILLMENT", label: "Processing" },
  { key: "FULFILLED", label: "Shipping" },
];

const CLINICAL_STATUSES = new Set<OrderStatus>([
  "AWAITING_CLINICAL_REVIEW",
  "CLINICAL_APPROVED",
  "CLINICAL_DECLINED",
]);

export function OrderLifecycleStepper({
  status,
  isRxOrder,
  requiresClinicalReview,
  history,
}: OrderLifecycleStepperProps) {
  const visitedStatuses = new Set<OrderStatus>([status]);
  for (const row of history) {
    if (row.fromStatus) visitedStatuses.add(row.fromStatus);
    visitedStatuses.add(row.toStatus);
  }

  const hasClinicalBranch =
    isRxOrder ||
    requiresClinicalReview ||
    Array.from(visitedStatuses).some((s) => CLINICAL_STATUSES.has(s));

  const steps = hasClinicalBranch ? RX_STEPS : NON_RX_STEPS;

  const isDeclined = status === "CLINICAL_DECLINED";
  const isFailed = status === "FAILED";
  const isCancelled = status === "CANCELLED";
  const isRefunded = status === "REFUNDED";
  const isExceptional = isDeclined || isFailed || isCancelled || isRefunded;

  // Determine the highest linear step index reached
  let highestLinearIndex = steps.findIndex((s) => s.key === status);
  if (highestLinearIndex === -1) {
    // Exceptional state: anchor to the furthest linear step present in history
    for (let i = steps.length - 1; i >= 0; i--) {
      if (visitedStatuses.has(steps[i].key)) {
        highestLinearIndex = i;
        break;
      }
    }
    if (isDeclined && highestLinearIndex < 2) {
      highestLinearIndex = 2; // Medical Review step
    }
  }

  const postFulfillmentRefund =
    isRefunded &&
    history.some(
      (row) => row.toStatus === "REFUNDED" && row.fromStatus === "FULFILLED",
    );

  return (
    <div
      aria-label="Order lifecycle progress"
      className="rounded-xl border border-border border-t-2 border-t-[#1d1d22] bg-[#faf7f0]/90 px-4 py-3.5 shadow-sm ring-1 ring-foreground/4 backdrop-blur-xs dark:border-t-[#efd56a] dark:bg-card/85"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {hasClinicalBranch ? "Rx Clinical Fulfillment Flow" : "Standard Fulfillment Flow"}
        </span>
        {isExceptional ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {isDeclined ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <AlertTriangle className="size-3.5" aria-hidden />
                Clinical Declined · open authorization voided; eligible for Cancel or Failed closure
              </span>
            ) : isFailed ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <XCircle className="size-3.5" aria-hidden />
                Order failed (terminal)
              </span>
            ) : isCancelled ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <XCircle className="size-3.5" aria-hidden />
                Order cancelled (terminal)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <RotateCcw className="size-3.5" aria-hidden />
                {postFulfillmentRefund
                  ? "Refunded after shipping"
                  : "Refunded prior to shipping"}
              </span>
            )}
            <StatusBadge status={status} />
          </div>
        ) : null}
      </div>

      <ol className="mt-3 flex flex-col gap-2 md:flex-row md:items-center md:gap-0">
        {steps.map((step, index) => {
          const isCurrent = !isExceptional && step.key === status;
          const isCompleted =
            (!isExceptional && index < highestLinearIndex) ||
            (isExceptional &&
              index <= highestLinearIndex &&
              !(isDeclined && index === highestLinearIndex) &&
              !(isCancelled && index === highestLinearIndex && !visitedStatuses.has(step.key)));
          const isHaltedHere =
            isExceptional && index === highestLinearIndex && highestLinearIndex >= 0;

          return (
            <li
              key={step.key}
              className={cn(
                "flex items-center gap-2 md:flex-1",
                index === steps.length - 1 && "md:flex-none",
              )}
            >
              <div className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold transition-colors",
                    isCurrent
                      ? "border-[#1c1c1c] bg-[#1c1c1c] text-[#efd56a] dark:border-[#efd56a] dark:bg-[#efd56a] dark:text-[#1c1c1c]"
                      : isCompleted
                        ? "border-success bg-success/15 text-success"
                        : isHaltedHere
                          ? "border-destructive bg-destructive/12 text-destructive"
                          : "border-border bg-muted/50 text-muted-foreground",
                  )}
                >
                  {isCompleted ? (
                    <Check className="size-3.5" />
                  ) : isCurrent ? (
                    <CircleDot className="size-3.5" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span
                  className={cn(
                    "text-xs whitespace-nowrap",
                    isCurrent
                      ? "font-semibold text-foreground"
                      : isCompleted
                        ? "font-medium text-foreground/85"
                        : isHaltedHere
                          ? "font-medium text-destructive"
                          : "text-muted-foreground",
                  )}
                >
                  {step.label}
                </span>
              </div>

              {index < steps.length - 1 ? (
                <div
                  aria-hidden
                  className={cn(
                    "hidden h-px flex-1 mx-2 md:block",
                    isCompleted ? "bg-success/50" : "bg-border",
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
