"use client";

import { useState } from "react";
import { CircleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type ReasonConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  reasonRequired?: boolean;
  minReasonLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: (reason: string) => void | Promise<void>;
};

export function ReasonConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  reasonLabel = "Reason",
  reasonPlaceholder = "Enter a brief reason…",
  reasonRequired = false,
  minReasonLength = 1,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  loading = false,
  onConfirm,
}: ReasonConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const busy = loading || pending;

  function resetAndClose() {
    if (busy) return;
    setReason("");
    setValidationError(null);
    onOpenChange(false);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = reason.trim();
    if (reasonRequired && trimmed.length < minReasonLength) {
      setValidationError(
        minReasonLength > 1
          ? `Reason must be at least ${minReasonLength} characters.`
          : "Reason is required.",
      );
      return;
    }

    setValidationError(null);
    setPending(true);
    try {
      await onConfirm(trimmed);
      setReason("");
      onOpenChange(false);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetAndClose();
        else onOpenChange(true);
      }}
    >
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md max-h-[85dvh] overflow-y-auto">
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <DialogHeader>
            <div className="flex items-start gap-3">
              {destructive ? (
                <span
                  className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-destructive/12 text-destructive"
                  aria-hidden
                >
                  <CircleAlert className="size-4" />
                </span>
              ) : null}
              <div className="min-w-0 space-y-1">
                <DialogTitle>{title}</DialogTitle>
                {description ? (
                  <DialogDescription>{description}</DialogDescription>
                ) : null}
              </div>
            </div>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="reason-confirm-input">
              {reasonLabel}
              {reasonRequired ? (
                <span className="ml-1 text-destructive" aria-hidden>
                  *
                </span>
              ) : (
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  (optional)
                </span>
              )}
            </Label>
            <Input
              id="reason-confirm-input"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={reasonPlaceholder}
              disabled={busy}
              autoFocus
              aria-invalid={Boolean(validationError)}
            />
            {validationError ? (
              <p className="text-xs text-destructive" role="alert">
                {validationError}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={resetAndClose}
            >
              {cancelLabel}
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              loading={busy}
              disabled={
                busy || (reasonRequired && reason.trim().length < minReasonLength)
              }
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
