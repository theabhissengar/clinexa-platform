"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  ClinexaPage,
  EntityDetailHeader,
  EntityDetailLeading,
  ErrorState,
  FormSection,
  PageBody,
  PageSkeleton,
} from "@/components/patterns";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  getAdminOrder,
  updateAdminOrder,
} from "@/features/orders/api/admin-orders-api";
import { formatDateTime } from "@/features/orders/lib/format";
import type { OrderDetail } from "@/features/orders/types";
import { AdminTagsEditor } from "@/features/shared/components/admin-tags-editor";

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

function jsonToTextarea(value: unknown): string {
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function parseJsonObject(
  text: string,
  label: string,
): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null) return null;
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${label} must be a JSON object.`);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof Error && err.message.includes(label)) throw err;
    throw new Error(`${label} must be valid JSON.`);
  }
}

export function GuardianOrderEditPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const orderId = params.id;

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [trackingNumber, setTrackingNumber] = useState("");
  const [carrier, setCarrier] = useState("");
  const [shippedAt, setShippedAt] = useState("");
  const [shippingPhone, setShippingPhone] = useState("");
  const [adminTags, setAdminTags] = useState<
    Record<string, unknown> | string[] | null
  >(null);
  const [reconciliationFlagsText, setReconciliationFlagsText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const detail = await getAdminOrder(orderId, true);
        if (cancelled) return;
        setOrder(detail);
        setTrackingNumber(detail.trackingNumber ?? "");
        setCarrier(detail.carrier ?? "");
        setShippedAt(detail.shippedAt ? detail.shippedAt.slice(0, 16) : "");
        const shipping = detail.addresses.find((a) => a.kind === "SHIPPING");
        setShippingPhone(shipping?.phone ?? "");
        setAdminTags(
          (detail.adminTags as Record<string, unknown> | string[] | null) ??
            null,
        );
        setReconciliationFlagsText(jsonToTextarea(detail.reconciliationFlags));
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

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!order) return;
    setSaving(true);
    setError(null);
    try {
      const reconciliationFlags = parseJsonObject(
        reconciliationFlagsText,
        "Reconciliation flags",
      );
      await updateAdminOrder(order.id, {
        trackingNumber: trackingNumber || null,
        carrier: carrier || null,
        shippedAt: shippedAt ? new Date(shippedAt).toISOString() : null,
        shippingPhone: shippingPhone || null,
        adminTags,
        reconciliationFlags,
      });
      toast.success("Order updated.");
      router.push(`/guardian/orders/${order.id}`);
    } catch (err) {
      setError(
        err instanceof Error &&
          (err.message.includes("JSON") || err.message.includes("must be"))
          ? err.message
          : getErrorMessage(err, "Unable to save order."),
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <ClinexaPage width="form">
        <PageSkeleton />
      </ClinexaPage>
    );
  }

  if (!order) {
    return (
      <ClinexaPage width="form" className="gap-6">
        <EntityDetailLeading>
          <Link
            href="/guardian/orders"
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

  return (
    <ClinexaPage width="form" className="gap-6">
      <EntityDetailHeader
        leading={
          <EntityDetailLeading>
            <Link
              href={`/guardian/orders/${order.id}`}
              className="underline-offset-4 hover:underline"
            >
              ← {order.orderNumber}
            </Link>
          </EntityDetailLeading>
        }
        title="Edit order"
        identifier={`Updated ${formatDateTime(order.updatedAt)} · Guardian fulfillment & metadata`}
        status={<StatusBadge status={order.status} />}
      />

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <PageBody dense>
        <form className="space-y-5" onSubmit={onSubmit}>
          <FormSection
            title="Fulfillment & Contact"
            description="Tracking, carrier, and shipped timestamp follow backend edit policy for the order's current status."
          >
            <div className="grid gap-3 sm:grid-cols-2">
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
              <div className="space-y-1">
                <Label htmlFor="shippedAt">Shipped at</Label>
                <Input
                  id="shippedAt"
                  type="datetime-local"
                  value={shippedAt}
                  onChange={(event) => setShippedAt(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="shippingPhone">Shipping phone</Label>
                <Input
                  id="shippingPhone"
                  value={shippingPhone}
                  onChange={(event) => setShippingPhone(event.target.value)}
                />
              </div>
            </div>
          </FormSection>

          <FormSection
            title="Guardian Metadata"
            description="Admin tags and structured reconciliation flags."
          >
            <div className="space-y-4">
              <AdminTagsEditor
                key={order.id}
                value={adminTags}
                onChange={setAdminTags}
              />
              <div className="space-y-1">
                <Label htmlFor="reconciliationFlags">
                  Reconciliation flags (JSON object)
                </Label>
                <textarea
                  id="reconciliationFlags"
                  className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={reconciliationFlagsText}
                  onChange={(event) =>
                    setReconciliationFlagsText(event.target.value)
                  }
                  placeholder='{"needsReview":true}'
                />
              </div>
            </div>
          </FormSection>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" loading={saving} disabled={saving}>
              Save changes
            </Button>
            <Button
              type="button"
              variant="outline"
              render={<Link href={`/guardian/orders/${order.id}`} />}
            >
              Cancel
            </Button>
          </div>
        </form>
      </PageBody>
    </ClinexaPage>
  );
}
