"use client";

import { useState } from "react";
import { Truck } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isOrderDispatched } from "@/features/orders/lib/format";
import type { OrderDetail } from "@/features/orders/types";

type InlineDispatchCardProps = {
  order: OrderDetail;
  canEdit: boolean;
  onDispatch: (payload: {
    trackingNumber: string | null;
    carrier: string | null;
    shippedAt: string;
  }) => Promise<void>;
};

export function InlineDispatchCard({
  order,
  canEdit,
  onDispatch,
}: InlineDispatchCardProps) {
  const [trackingNumber, setTrackingNumber] = useState(
    order.trackingNumber ?? "",
  );
  const [carrier, setCarrier] = useState(order.carrier ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (order.status !== "FULFILLED" || isOrderDispatched(order) || !canEdit) {
    return null;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onDispatch({
        trackingNumber: trackingNumber.trim() || null,
        carrier: carrier.trim() || null,
        shippedAt: new Date().toISOString(),
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to mark order dispatched.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3 space-y-3 rounded-lg border border-border/80 bg-muted/25 p-3"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <Truck className="size-3.5 text-primary" aria-hidden />
        Ready to Ship — Mark Dispatched
      </div>
      <p className="text-xs text-muted-foreground">
        Recording dispatch persists the shipment timestamp (and optional
        tracking details). Dispatched orders cannot be cancelled and must use
        Refund Order instead.
      </p>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="dispatch-tracking" className="text-xs">
            Tracking Number (optional)
          </Label>
          <Input
            id="dispatch-tracking"
            value={trackingNumber}
            onChange={(e) => setTrackingNumber(e.target.value)}
            placeholder="e.g. 1Z999AA10123456784"
            disabled={submitting}
            className="h-9 bg-background"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="dispatch-carrier" className="text-xs">
            Carrier (optional)
          </Label>
          <Input
            id="dispatch-carrier"
            value={carrier}
            onChange={(e) => setCarrier(e.target.value)}
            placeholder="e.g. UPS, FedEx, USPS"
            disabled={submitting}
            className="h-9 bg-background"
          />
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={submitting} className="w-full sm:w-auto">
          <Truck className="size-3.5" aria-hidden />
          {submitting ? "Recording dispatch…" : "Mark Dispatched"}
        </Button>
      </div>
    </form>
  );
}
