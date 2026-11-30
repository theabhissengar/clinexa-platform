import { formatMoneyCents, isOrderDispatched } from "./format";
import type { OrderDetail } from "../types";
import type { PaymentDetail } from "@/features/payments/types";

export type CancelConsequence = {
  blocked: boolean;
  blockMessage: string | null;
  title: string;
  description: string;
  confirmLabel: string;
  totalRefundableCents: number;
  hasCapturedFunds: boolean;
  hasOpenAuthorization: boolean;
  hasAmbiguousCapture: boolean;
};

export function evaluateCancelConsequence(
  order: OrderDetail,
  payments: PaymentDetail[],
): CancelConsequence {
  if (order.status === "FULFILLED" && isOrderDispatched(order)) {
    return {
      blocked: true,
      blockMessage:
        "This order has already been dispatched. Ordinary cancellation is disabled — use Refund Order instead.",
      title: `Cannot cancel dispatched order ${order.orderNumber}`,
      description:
        "Dispatched orders cannot be cancelled. Use the Refund tab / Refund Order workspace to refund captured funds.",
      confirmLabel: "Use Refund Order",
      totalRefundableCents: 0,
      hasCapturedFunds: false,
      hasOpenAuthorization: false,
      hasAmbiguousCapture: false,
    };
  }

  let totalRefundableCents = 0;
  let hasCapturedFunds = false;
  let hasOpenAuthorization = false;
  let hasAmbiguousCapture = false;

  for (const p of payments) {
    if (p.lifecycleState === "CAPTURE_PENDING") {
      hasAmbiguousCapture = true;
    }
    if (
      p.lifecycleState === "CAPTURED" ||
      p.lifecycleState === "REFUND_PENDING"
    ) {
      hasCapturedFunds = true;
      totalRefundableCents += p.refundableCents;
    }
    if (
      p.lifecycleState === "AUTHORIZED" ||
      p.lifecycleState === "CAPTURE_FAILED"
    ) {
      hasOpenAuthorization = true;
    }
  }

  if (hasAmbiguousCapture) {
    return {
      blocked: true,
      blockMessage:
        "A capture on this order is still pending provider confirmation. Reconcile the payment before cancelling so funds are never voided uncertainly.",
      title: `Reconcile pending capture before cancelling ${order.orderNumber}`,
      description:
        "Capture outcome is uncertain at the payment provider. Run payment reconciliation first before attempting cancellation.",
      confirmLabel: "Close",
      totalRefundableCents,
      hasCapturedFunds,
      hasOpenAuthorization,
      hasAmbiguousCapture,
    };
  }

  const subSuffix =
    order.orderType === "SUBSCRIPTION_INITIAL" && order.subscriptionId
      ? " This will also cancel the linked initial subscription."
      : order.orderType === "SUBSCRIPTION_RENEWAL" && order.subscriptionId
        ? " The parent subscription will NOT be automatically cancelled."
        : "";

  if (hasCapturedFunds && totalRefundableCents > 0) {
    const formatted = formatMoneyCents(totalRefundableCents, order.currency);
    return {
      blocked: false,
      blockMessage: null,
      title: `Cancel order ${order.orderNumber} and initiate full refund?`,
      description: `This order has captured payment funds. Confirming cancellation will initiate a full refund of ${formatted} and move the order to Refunded once confirmed by the provider.${subSuffix}`,
      confirmLabel: `Cancel & Refund ${formatted}`,
      totalRefundableCents,
      hasCapturedFunds,
      hasOpenAuthorization,
      hasAmbiguousCapture,
    };
  }

  if (hasOpenAuthorization) {
    return {
      blocked: false,
      blockMessage: null,
      title: `Cancel order ${order.orderNumber} and void open authorization?`,
      description: `This order has an uncaptured payment authorization. Confirming cancellation will void the open authorization (no charge will be captured) and mark the order Cancelled.${subSuffix}`,
      confirmLabel: "Cancel & Void Authorization",
      totalRefundableCents: 0,
      hasCapturedFunds: false,
      hasOpenAuthorization: true,
      hasAmbiguousCapture: false,
    };
  }

  return {
    blocked: false,
    blockMessage: null,
    title: `Cancel order ${order.orderNumber}?`,
    description: `No captured funds or open authorizations were found. Confirming will mark the order Cancelled (terminal).${subSuffix}`,
    confirmLabel: "Cancel Order",
    totalRefundableCents: 0,
    hasCapturedFunds: false,
    hasOpenAuthorization: false,
    hasAmbiguousCapture: false,
  };
}
