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
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { AdminTagsEditor } from "@/features/shared/components/admin-tags-editor";
import {
  getAdminSubscription,
  updateAdminSubscription,
} from "@/features/subscriptions/api/admin-subscriptions-api";
import {
  formatDateTime,
  getErrorMessage,
  parseJsonObject,
} from "@/features/subscriptions/lib/format";
import type { SubscriptionDetail } from "@/features/subscriptions/types";

export function GuardianSubscriptionEditPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const subscriptionId = params.id;

  const [row, setRow] = useState<SubscriptionDetail | null>(null);
  const [shippingNotes, setShippingNotes] = useState("");
  const [opsFlagsText, setOpsFlagsText] = useState("");
  const [adminTags, setAdminTags] = useState<
    Record<string, unknown> | string[] | null
  >(null);
  const [reconciliationText, setReconciliationText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getAdminSubscription(subscriptionId, true)
      .then((detail) => {
        setRow(detail);
        setShippingNotes(detail.shippingPreferenceNotes ?? "");
        setOpsFlagsText(
          detail.opsFlags ? JSON.stringify(detail.opsFlags, null, 2) : "",
        );
        setAdminTags(
          (detail.adminTags as Record<string, unknown> | string[] | null) ??
            null,
        );
        setReconciliationText(
          detail.reconciliationFlags
            ? JSON.stringify(detail.reconciliationFlags, null, 2)
            : "",
        );
      })
      .catch((err) =>
        setError(getErrorMessage(err, "Unable to load subscription.")),
      )
      .finally(() => setLoading(false));
  }, [subscriptionId]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!row) return;
    const opsFlags = parseJsonObject(opsFlagsText, "Ops flags");
    const reconciliationFlags = parseJsonObject(
      reconciliationText,
      "Reconciliation flags",
    );
    if (!opsFlags.ok) {
      setError(opsFlags.error);
      return;
    }
    if (!reconciliationFlags.ok) {
      setError(reconciliationFlags.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateAdminSubscription(row.id, {
        shippingPreferenceNotes: shippingNotes || null,
        opsFlags: opsFlags.value,
        adminTags,
        reconciliationFlags: reconciliationFlags.value,
      });
      toast.success("Subscription updated.");
      router.push(`/guardian/subscriptions/${row.id}`);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to save subscription."));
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

  if (!row) {
    return (
      <ClinexaPage width="form" className="gap-6">
        <EntityDetailLeading>
          <Link
            href="/guardian/subscriptions"
            className="underline-offset-4 hover:underline"
          >
            ← All subscriptions
          </Link>
        </EntityDetailLeading>
        <ErrorState title="Unable to load subscription">
          {error ?? "Subscription not found."}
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
              href={`/guardian/subscriptions/${row.id}`}
              className="underline-offset-4 hover:underline"
            >
              ← {row.subscriptionNumber ?? row.id}
            </Link>
          </EntityDetailLeading>
        }
        title="Edit administrative fields"
        identifier={`Updated ${formatDateTime(row.updatedAt)} · Snapshots and payment execution are immutable here`}
        status={<StatusBadge status={row.status} />}
      />

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <PageBody dense>
        <form className="space-y-5" onSubmit={onSubmit}>
          <FormSection
            title="Shipping Preferences"
            description="Operational delivery notes attached to this subscription."
          >
            <div className="space-y-1">
              <Label htmlFor="shippingNotes">Shipping preference notes</Label>
              <textarea
                id="shippingNotes"
                className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={shippingNotes}
                onChange={(event) => setShippingNotes(event.target.value)}
              />
            </div>
          </FormSection>

          <FormSection
            title="Guardian Flags & Tags"
            description="Structured JSON objects for operational and reconciliation metadata."
          >
            <div className="space-y-4">
              <AdminTagsEditor
                key={row.id}
                value={adminTags}
                onChange={setAdminTags}
              />
              <div className="space-y-1">
                <Label htmlFor="opsFlags">Ops flags (JSON object)</Label>
                <textarea
                  id="opsFlags"
                  className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={opsFlagsText}
                  onChange={(event) => setOpsFlagsText(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="reconciliationFlags">
                  Reconciliation flags (JSON object)
                </Label>
                <textarea
                  id="reconciliationFlags"
                  className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={reconciliationText}
                  onChange={(event) =>
                    setReconciliationText(event.target.value)
                  }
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
              render={<Link href={`/guardian/subscriptions/${row.id}`} />}
            >
              Cancel
            </Button>
          </div>
        </form>
      </PageBody>
    </ClinexaPage>
  );
}
