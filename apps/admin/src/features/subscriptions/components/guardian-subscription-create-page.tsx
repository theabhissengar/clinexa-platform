"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  AppSelect,
  ClinexaPage,
  EntityDetailHeader,
  EntityDetailLeading,
  FormSection,
  PageBody,
} from "@/components/patterns";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createAdminSubscription } from "@/features/subscriptions/api/admin-subscriptions-api";
import { listAdminSubscriptionPlans } from "@/features/subscriptions/api/admin-subscription-plans-api";
import {
  formatMoneyCents,
  getErrorMessage,
  intervalLabel,
} from "@/features/subscriptions/lib/format";
import type {
  PlanProductBinding,
  SubscriptionPlan,
} from "@/features/subscriptions/types";
import { listAdminUsers } from "@/features/users/api/users-api";
import type { AdminUser } from "@/features/users/types";

function userDisplayName(user: AdminUser): string {
  return (
    user.displayName ||
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.email
  );
}

export function GuardianSubscriptionCreatePage() {
  const router = useRouter();

  const [patientQuery, setPatientQuery] = useState("");
  const [patientResults, setPatientResults] = useState<AdminUser[]>([]);
  const [patientSearchLoading, setPatientSearchLoading] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState<AdminUser | null>(
    null,
  );

  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [planId, setPlanId] = useState("");
  const selectedPlan = plans.find((plan) => plan.id === planId) ?? null;

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [shippingNotes, setShippingNotes] = useState("");
  const [initialOrderId, setInitialOrderId] = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [providerCustomerRef, setProviderCustomerRef] = useState("");
  const [providerSubscriptionRef, setProviderSubscriptionRef] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void listAdminSubscriptionPlans({ status: "PUBLISHED", take: 100 })
      .then((result) => setPlans(result.items))
      .catch((err) =>
        setError(getErrorMessage(err, "Unable to load published plans.")),
      );
  }, []);

  async function searchPatients() {
    setPatientSearchLoading(true);
    setError(null);
    try {
      const result = await listAdminUsers({
        q: patientQuery.trim() || undefined,
        kind: "patient",
        take: 10,
      });
      setPatientResults(result.items);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to search patients."));
    } finally {
      setPatientSearchLoading(false);
    }
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedPatient || !planId) {
      setError("Patient and published plan are required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `sub-create:${crypto.randomUUID()}`
          : `sub-create:${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created = await createAdminSubscription(
        {
          patientUserId: selectedPatient.id,
          planId,
          customer: {
            firstName: firstName.trim() || null,
            lastName: lastName.trim() || null,
            email: email.trim() || null,
            phone: phone.trim() || null,
          },
          endsAt: endsAt ? new Date(endsAt).toISOString() : null,
          shippingPreferenceNotes: shippingNotes.trim() || null,
          initialOrderId: initialOrderId.trim() || null,
          opaquePayment: {
            paymentMethodId: paymentMethodId.trim() || null,
            providerCustomerRef: providerCustomerRef.trim() || null,
            providerSubscriptionRef: providerSubscriptionRef.trim() || null,
          },
        },
        idempotencyKey,
      );
      toast.success("Subscription created.");
      router.push(`/guardian/subscriptions/${created.id}`);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to create subscription."));
    } finally {
      setSaving(false);
    }
  }

  const bindings: PlanProductBinding[] = Array.isArray(
    selectedPlan?.productBindings,
  )
    ? (selectedPlan.productBindings as PlanProductBinding[])
    : [];

  return (
    <ClinexaPage width="form" className="gap-6">
      <EntityDetailHeader
        leading={
          <EntityDetailLeading>
            <Link
              href="/guardian/subscriptions"
              className="underline-offset-4 hover:underline"
            >
              ← All subscriptions
            </Link>
          </EntityDetailLeading>
        }
        title="Create subscription"
        identifier="Binds a published plan and snapshots catalog lines · Starts in Pending Payment"
      />

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <PageBody dense>
        <form className="space-y-5" onSubmit={onSubmit}>
          <FormSection
            title="Patient"
            description="Search and bind a patient account to this subscription."
          >
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={patientQuery}
                  onChange={(event) => setPatientQuery(event.target.value)}
                  placeholder="Search patients by name or email"
                  aria-label="Search patients"
                />
                <Button
                  type="button"
                  variant="outline"
                  loading={patientSearchLoading}
                  disabled={patientSearchLoading}
                  onClick={() => void searchPatients()}
                >
                  Search
                </Button>
              </div>

              {selectedPatient ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">
                      {userDisplayName(selectedPatient)}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      ({selectedPatient.email})
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedPatient(null)}
                  >
                    Clear
                  </Button>
                </div>
              ) : null}

              {patientResults.length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-background text-sm">
                  {patientResults.map((user) => (
                    <li key={user.id}>
                      <button
                        type="button"
                        className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-muted/60"
                        onClick={() => {
                          setSelectedPatient(user);
                          setPatientResults([]);
                          setFirstName(user.firstName ?? "");
                          setLastName(user.lastName ?? "");
                          setEmail(user.email ?? "");
                          setPhone(user.phone ?? "");
                        }}
                      >
                        <span className="font-medium">
                          {userDisplayName(user)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {user.email}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </FormSection>

          <FormSection
            title="Published plan"
            description="Only published plans can be bound to new subscriptions."
          >
            <div className="space-y-3">
              <AppSelect
                value={planId}
                onValueChange={setPlanId}
                aria-label="Published plan"
                className="w-full"
                placeholder="Select a published plan"
                options={[
                  { value: "", label: "Select a published plan" },
                  ...plans.map((plan) => ({
                    value: plan.id,
                    label: `${plan.name} · ${formatMoneyCents(plan.priceCents, plan.currency)}`,
                  })),
                ]}
              />
              {selectedPlan ? (
                <div className="grid gap-2 rounded-lg border border-border/80 bg-muted/30 p-3 text-sm sm:grid-cols-2">
                  <div>
                    <span className="text-xs text-muted-foreground">
                      Interval:{" "}
                    </span>
                    <span className="font-medium">
                      {intervalLabel(
                        selectedPlan.billingInterval,
                        selectedPlan.intervalCount,
                      )}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-muted-foreground">
                      Price:{" "}
                    </span>
                    <span className="font-medium tabular-nums">
                      {formatMoneyCents(
                        selectedPlan.priceCents,
                        selectedPlan.currency,
                      )}
                    </span>
                  </div>
                  <div className="sm:col-span-2 text-xs text-muted-foreground">
                    Bindings:{" "}
                    {bindings.length === 0
                      ? "none"
                      : bindings
                          .map(
                            (binding) =>
                              `${binding.variantId.slice(0, 8)} × ${binding.quantity}`,
                          )
                          .join(", ")}
                  </div>
                </div>
              ) : null}
            </div>
          </FormSection>

          <FormSection
            title="Customer snapshot overrides"
            description="Optional. Defaults from the selected patient at bind time."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="firstName">First name</Label>
                <Input
                  id="firstName"
                  value={firstName}
                  onChange={(event) => setFirstName(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="lastName">Last name</Label>
                <Input
                  id="lastName"
                  value={lastName}
                  onChange={(event) => setLastName(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="phone">Phone</Label>
                <Input
                  id="phone"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </div>
            </div>
          </FormSection>

          <FormSection
            title="Optional schedule & references"
            description="Payments and inventory are not executed here."
          >
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="endsAt">Ends at</Label>
                  <Input
                    id="endsAt"
                    type="datetime-local"
                    value={endsAt}
                    onChange={(event) => setEndsAt(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="initialOrderId">Initial order ID</Label>
                  <Input
                    id="initialOrderId"
                    value={initialOrderId}
                    onChange={(event) => setInitialOrderId(event.target.value)}
                    placeholder="Optional UUID"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="shippingNotes">Shipping preference notes</Label>
                <textarea
                  id="shippingNotes"
                  className="min-h-20 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={shippingNotes}
                  onChange={(event) => setShippingNotes(event.target.value)}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="paymentMethodId">Payment method ref</Label>
                  <Input
                    id="paymentMethodId"
                    value={paymentMethodId}
                    onChange={(event) => setPaymentMethodId(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="providerCustomerRef">
                    Provider customer ref
                  </Label>
                  <Input
                    id="providerCustomerRef"
                    value={providerCustomerRef}
                    onChange={(event) =>
                      setProviderCustomerRef(event.target.value)
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="providerSubscriptionRef">
                    Provider subscription ref
                  </Label>
                  <Input
                    id="providerSubscriptionRef"
                    value={providerSubscriptionRef}
                    onChange={(event) =>
                      setProviderSubscriptionRef(event.target.value)
                    }
                  />
                </div>
              </div>
            </div>
          </FormSection>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" loading={saving} disabled={saving}>
              Create subscription
            </Button>
            <Button
              type="button"
              variant="outline"
              render={<Link href="/guardian/subscriptions" />}
            >
              Cancel
            </Button>
          </div>
        </form>
      </PageBody>
    </ClinexaPage>
  );
}
