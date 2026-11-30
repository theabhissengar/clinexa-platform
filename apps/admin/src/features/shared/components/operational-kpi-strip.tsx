"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type OperationalKpiAccent =
  | "charcoal"
  | "gold"
  | "teal"
  | "sky"
  | "violet"
  | "rose"
  | "slate";

export type OperationalKpiItem = {
  id: string;
  label: string;
  value: number | string;
  hint?: string;
  icon?: React.ReactNode;
  accent?: OperationalKpiAccent;
  active?: boolean;
  onClick?: () => void;
};

type OperationalKpiStripProps = {
  items: OperationalKpiItem[];
  scopeLabel?: string;
  loading?: boolean;
  columnsClassName?: string;
  className?: string;
};

const TOP_BAR: Record<OperationalKpiAccent, string> = {
  charcoal: "bg-[#1c1c1c] dark:bg-[#efd56a]",
  gold: "bg-[#d4ae3b] dark:bg-[#efd56a]",
  teal: "bg-success",
  sky: "bg-info",
  violet: "bg-hold",
  rose: "bg-destructive",
  slate: "bg-muted-foreground/50",
};

const ICON_CHIP: Record<OperationalKpiAccent, string> = {
  charcoal:
    "bg-[#1c1c1c] text-[#efd56a] dark:bg-[#efd56a]/15 dark:text-[#efd56a]",
  gold: "bg-[#efd56a]/30 text-[#5c4810] dark:bg-[#efd56a]/18 dark:text-[#efd56a]",
  teal: "bg-success/14 text-success",
  sky: "bg-info/14 text-info",
  violet: "bg-hold/14 text-hold",
  rose: "bg-destructive/14 text-destructive",
  slate: "bg-muted text-muted-foreground",
};

export function OperationalKpiStrip({
  items,
  scopeLabel,
  loading = false,
  columnsClassName = "grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-4",
  className,
}: OperationalKpiStripProps) {
  return (
    <section aria-label="Operational summary" className={cn("space-y-2", className)}>
      {scopeLabel ? (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {scopeLabel}
          </span>
        </div>
      ) : null}

      <div className={cn("grid gap-3", columnsClassName)}>
        {items.map((item) => {
          const accent = item.accent ?? "charcoal";
          const clickable = typeof item.onClick === "function";
          const content = (
            <>
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-x-0 top-0 h-[3px] rounded-t-xl",
                  TOP_BAR[accent],
                )}
              />
              <div className="flex items-start justify-between gap-2.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {item.label}
                </span>
                {item.icon ? (
                  <span
                    className={cn(
                      "flex size-7 shrink-0 items-center justify-center rounded-lg [&_svg]:size-3.5",
                      ICON_CHIP[accent],
                    )}
                    aria-hidden
                  >
                    {item.icon}
                  </span>
                ) : null}
              </div>

              {loading ? (
                <div className="mt-2.5 space-y-1.5" role="status" aria-label={`Loading ${item.label}`}>
                  <Skeleton className="h-7 w-14" />
                  {item.hint ? <Skeleton className="h-3 w-24" /> : null}
                </div>
              ) : (
                <div className="mt-2 min-w-0">
                  <div className="font-heading text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                    {item.value}
                  </div>
                  {item.hint ? (
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {item.hint}
                    </p>
                  ) : null}
                </div>
              )}
            </>
          );

          const sharedClasses = cn(
            "relative flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border bg-card px-4 py-3.5 text-left shadow-sm transition-all",
            item.active
              ? "border-[#1c1c1c] ring-2 ring-[#efd56a]/80 dark:border-[#efd56a] dark:ring-[#efd56a]/45"
              : "border-border/90 ring-1 ring-foreground/4",
            clickable &&
              "cursor-pointer hover:border-foreground/30 hover:bg-card/95 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60",
          );

          if (clickable) {
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={Boolean(item.active)}
                onClick={item.onClick}
                className={sharedClasses}
              >
                {content}
              </button>
            );
          }

          return (
            <div key={item.id} className={sharedClasses}>
              {content}
            </div>
          );
        })}
      </div>
    </section>
  );
}
