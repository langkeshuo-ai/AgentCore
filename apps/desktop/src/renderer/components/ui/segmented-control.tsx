import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

export interface SegmentedControlItem<T extends string = string> {
  value: T;
  label: string;
  /** Optional glyph shown before the label; icon-only tabs use the label as their accessible name. */
  icon?: ReactNode;
  iconOnly?: boolean;
  id?: string;
  "aria-controls"?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  "aria-label": string;
  value: T;
  onChange: (value: T) => void;
  items: readonly SegmentedControlItem<T>[];
  /** Keep every segment on one line. Use when the option count fits the column. */
  fit?: boolean;
  /** `sm` is the compact settings capsule (32px track); `md` keeps existing callers unchanged. */
  size?: "md" | "sm";
  className?: string;
}

/**
 * In-place mutually exclusive capsule switch (login↔register).
 * Selected segment lifts as a card. Not SectionTabs (routed accent capsule) or TabChip (dock).
 */
export function SegmentedControl<T extends string>({
  "aria-label": ariaLabel,
  value,
  onChange,
  items,
  fit = false,
  size = "md",
  className,
}: SegmentedControlProps<T>) {
  const compact = size === "sm";
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "scrollbar-hidden flex min-w-0 gap-0.5 bg-muted",
        compact ? "rounded-full p-0.5" : "gap-1 rounded-lg p-1",
        fit ? "overflow-hidden" : "overflow-x-auto",
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.value === value;
        const iconOnly = Boolean(item.iconOnly && item.icon);
        return (
          <Button
            key={item.value}
            variant="ghost"
            size="md"
            role="tab"
            aria-label={iconOnly ? item.label : undefined}
            title={iconOnly ? item.label : undefined}
            id={item.id}
            aria-selected={selected}
            aria-controls={item["aria-controls"]}
            onClick={() => onChange(item.value)}
            className={cn(
              "min-w-0 flex-1 rounded-lg",
              compact ? "h-7 rounded-full px-2.5 text-xs" : "h-8 px-3 text-sm",
              iconOnly
                ? compact
                  ? "w-7 flex-none px-0"
                  : "w-9 flex-none px-0"
                : fit
                  ? "shrink truncate"
                  : "shrink-0 whitespace-nowrap",
              selected
                ? "bg-card text-foreground shadow-raised hover:bg-card"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.icon ? (
              <span
                aria-hidden="true"
                className="flex items-center justify-center"
              >
                {item.icon}
              </span>
            ) : null}
            {!iconOnly ? item.label : null}
          </Button>
        );
      })}
    </div>
  );
}
