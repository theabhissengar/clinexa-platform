"use client";

import { useMemo, useState } from "react";
import { Eye, Lock, MessageSquarePlus, Send } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/features/orders/lib/format";
import { cn } from "@/lib/utils";

export type EntityNoteItem = {
  id: string;
  authorUserId: string;
  authorName?: string | null;
  author?: {
    id: string;
    displayName: string;
    email: string;
  } | null;
  body: string;
  visibility: "PRIVATE" | "USER_VISIBLE";
  createdAt: string;
};

type EntityNotesPanelProps = {
  entityLabel: "Order" | "Subscription";
  notes: EntityNoteItem[];
  loading?: boolean;
  canAdd: boolean;
  onAddNote?: (
    body: string,
    visibility: "PRIVATE" | "USER_VISIBLE",
  ) => Promise<void>;
  className?: string;
};

type VisibilityFilter = "ALL" | "PRIVATE" | "USER_VISIBLE";

function authorLabel(note: EntityNoteItem): string {
  const name = note.authorName?.trim() || note.author?.displayName?.trim();
  if (name) return name;
  if (note.author?.email) return note.author.email;
  return note.authorUserId
    ? `Staff (${note.authorUserId.slice(0, 8)})`
    : "Staff";
}

export function EntityNotesPanel({
  entityLabel,
  notes,
  loading = false,
  canAdd,
  onAddNote,
  className,
}: EntityNotesPanelProps) {
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"PRIVATE" | "USER_VISIBLE">(
    "PRIVATE",
  );
  const [filter, setFilter] = useState<VisibilityFilter>("ALL");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const counts = useMemo(() => {
    let privateCount = 0;
    let userVisibleCount = 0;
    for (const n of notes) {
      if (n.visibility === "USER_VISIBLE") userVisibleCount += 1;
      else privateCount += 1;
    }
    return {
      all: notes.length,
      privateCount,
      userVisibleCount,
    };
  }, [notes]);

  const filtered = useMemo(() => {
    if (filter === "ALL") return notes;
    return notes.filter((n) => n.visibility === filter);
  }, [notes, filter]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canAdd || !onAddNote || submitting) return;
    const trimmed = body.trim();
    if (!trimmed) {
      setError("Please enter a note before submitting.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      await onAddNote(trimmed, visibility);
      setBody("");
      setSuccess(
        visibility === "USER_VISIBLE"
          ? `${entityLabel} note saved and marked Send to User.`
          : `${entityLabel} private note saved.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to save note. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={cn("min-w-0 space-y-4", className)}>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert role="status">
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      {canAdd && onAddNote ? (
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3.5 sm:p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label
              htmlFor={`${entityLabel.toLowerCase()}-note-body`}
              className="flex items-center gap-1.5 text-sm font-medium"
            >
              <MessageSquarePlus className="size-4 text-muted-foreground" aria-hidden />
              Add {entityLabel} Note
            </Label>
            <span className="text-xs text-muted-foreground">
              Shared between Guardian &amp; CRM · Append-only
            </span>
          </div>

          <textarea
            id={`${entityLabel.toLowerCase()}-note-body`}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (error) setError(null);
            }}
            placeholder={`Write an operational or customer-facing note for this ${entityLabel.toLowerCase()}…`}
            rows={3}
            disabled={submitting}
            className="flex min-h-20 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          />

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="radiogroup"
              aria-label="Note visibility"
              className="flex flex-wrap items-center gap-2"
            >
              <button
                type="button"
                role="radio"
                aria-checked={visibility === "PRIVATE"}
                disabled={submitting}
                onClick={() => setVisibility("PRIVATE")}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                  visibility === "PRIVATE"
                    ? "border-primary bg-primary/10 text-foreground ring-1 ring-primary/30"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                <Lock className="size-3.5" aria-hidden />
                Private (Internal)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={visibility === "USER_VISIBLE"}
                disabled={submitting}
                onClick={() => setVisibility("USER_VISIBLE")}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                  visibility === "USER_VISIBLE"
                    ? "border-primary bg-primary/10 text-foreground ring-1 ring-primary/30"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                <Send className="size-3.5" aria-hidden />
                Send to User
              </button>
            </div>

            <Button
              type="submit"
              size="sm"
              disabled={submitting || !body.trim()}
              className="w-full sm:w-auto"
            >
              {submitting ? "Saving…" : "Add Note"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">
          You have view-only access to {entityLabel.toLowerCase()} notes.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label={`Filter ${entityLabel.toLowerCase()} notes`}
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              { key: "ALL", label: `All (${counts.all})` },
              { key: "PRIVATE", label: `Private (${counts.privateCount})` },
              {
                key: "USER_VISIBLE",
                label: `Sent to User (${counts.userVisibleCount})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter === tab.key}
              onClick={() => setFilter(tab.key)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                filter === tab.key
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="space-y-2.5">
          <Skeleton className="h-20 w-full rounded-lg" />
          <Skeleton className="h-20 w-full rounded-lg" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/80 px-4 py-6 text-center text-sm text-muted-foreground">
          {notes.length === 0
            ? `No ${entityLabel.toLowerCase()} notes yet.`
            : "No notes match the selected visibility filter."}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {filtered.map((note) => {
            const isUserVisible = note.visibility === "USER_VISIBLE";
            return (
              <li
                key={note.id}
                className="min-w-0 rounded-lg border border-border/80 bg-card p-3.5 shadow-2xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {authorLabel(note)}
                    </span>
                    <Badge
                      variant={isUserVisible ? "default" : "secondary"}
                      className="inline-flex items-center gap-1 text-[11px]"
                    >
                      {isUserVisible ? (
                        <Eye className="size-3" aria-hidden />
                      ) : (
                        <Lock className="size-3" aria-hidden />
                      )}
                      {isUserVisible ? "Sent to User" : "Private (Internal)"}
                    </Badge>
                  </div>
                  <time
                    dateTime={note.createdAt}
                    className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  >
                    {formatDateTime(note.createdAt)}
                  </time>
                </div>
                <p className="mt-2 whitespace-pre-wrap wrap-break-word text-sm text-foreground/95">
                  {note.body}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
