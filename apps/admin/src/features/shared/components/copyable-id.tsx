"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { cn } from "@/lib/utils";

type CopyableIdProps = {
  value: string;
  display?: string;
  label?: string;
  className?: string;
};

export function CopyableId({
  value,
  display,
  label,
  className,
}: CopyableIdProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy(event: React.MouseEvent) {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in insecure context
    }
  }

  return (
    <span
      data-row-ignore
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5 font-mono text-xs text-foreground ring-1 ring-border/70",
        className,
      )}
    >
      <span className="truncate" title={value}>
        {display ?? value}
      </span>
      <button
        type="button"
        onClick={(event) => void handleCopy(event)}
        aria-label={copied ? "Copied" : `Copy ${label ?? value}`}
        title={copied ? "Copied" : `Copy ${label ?? value}`}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <Check className="size-3 text-success" aria-hidden />
        ) : (
          <Copy className="size-3" aria-hidden />
        )}
      </button>
    </span>
  );
}
