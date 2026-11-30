"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import {
  ClinexaPage,
  DetailSection,
  EntityDetailLeading,
  ErrorState,
  PageBody,
  PageHeader,
  PageHeaderCopy,
  PageHeaderTitle,
  PageSkeleton,
} from "@/components/patterns";
import { usePermissions } from "@/features/auth/hooks/use-permissions";
import { Permissions } from "@/features/auth/permissions";
import { EntityNotesPanel } from "@/features/shared/components/entity-notes-panel";
import type { NoteVisibility } from "@/features/shared/types/notes";
import {
  addAdminSubscriptionNote,
  listAdminSubscriptionNotes,
} from "@/features/subscriptions/api/admin-subscriptions-api";
import { getErrorMessage } from "@/features/subscriptions/lib/format";
import type { SubscriptionNote } from "@/features/subscriptions/types";

export function GuardianSubscriptionNotesPage() {
  const params = useParams<{ id: string }>();
  const { can } = usePermissions();
  const canEdit = can(Permissions.SUB_EDIT);
  const [rows, setRows] = useState<SubscriptionNote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    const notes = await listAdminSubscriptionNotes(params.id);
    setRows(notes);
  }

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const notes = await listAdminSubscriptionNotes(params.id);
        if (cancelled) return;
        setRows(notes);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(getErrorMessage(err, "Unable to load notes."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [params.id]);

  async function handleAddNote(body: string, visibility: NoteVisibility) {
    if (!canEdit) return;
    setError(null);
    try {
      await addAdminSubscriptionNote(params.id, body, visibility);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Unable to add note."));
      throw err;
    }
  }

  return (
    <ClinexaPage width="form" className="gap-6">
      <PageHeader>
        <PageHeaderCopy>
          <EntityDetailLeading>
            <Link
              href={`/guardian/subscriptions/${params.id}`}
              className="underline-offset-4 hover:underline"
            >
              ← Subscription
            </Link>
          </EntityDetailLeading>
          <PageHeaderTitle>Subscription Notes</PageHeaderTitle>
        </PageHeaderCopy>
      </PageHeader>

      <PageBody>
        {loading ? (
          <PageSkeleton />
        ) : error ? (
          <ErrorState title="Unable to load notes">{error}</ErrorState>
        ) : (
          <DetailSection
            title="Notes"
            description="Private internal staff notes and customer-visible notes."
          >
            <EntityNotesPanel
              entityLabel="Subscription"
              notes={rows}
              canAdd={canEdit}
              onAddNote={canEdit ? handleAddNote : undefined}
            />
          </DetailSection>
        )}
      </PageBody>
    </ClinexaPage>
  );
}
