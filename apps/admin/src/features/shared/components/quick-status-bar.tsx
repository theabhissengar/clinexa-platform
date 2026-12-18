"use client";

import { cn } from "@/lib/utils";

export type QuickStatusOption<T extends string = string> = {
  key: T;
  label: string;
  count?: number;
};

type QuickStatusBarProps<T extends string> = {
  options: Array<QuickStatusOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
};

export function QuickStatusBar<T extends string>({
  options,
  value,
  onChange,
  ariaLabel = "Filter by status",
  className,
}: QuickStatusBarProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "flex max-w-full items-center gap-1.5 overflow-x-auto pb-1",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.key)}
            className={cn(
              "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-[#1c1c1c] bg-[#1c1c1c] text-white shadow-xs dark:border-[#efd56a] dark:bg-[#efd56a] dark:text-[#1c1c1c]"
                : "border-border bg-muted/45 text-muted-foreground hover:border-foreground/25 hover:bg-muted/80 hover:text-foreground",
            )}
          >
            <span>{option.label}</span>
            {typeof option.count === "number" ? (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums",
                  active
                    ? "bg-white/18 text-white dark:bg-black/15 dark:text-[#1c1c1c]"
                    : "bg-background/80 text-foreground/75",
                )}
              >
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
