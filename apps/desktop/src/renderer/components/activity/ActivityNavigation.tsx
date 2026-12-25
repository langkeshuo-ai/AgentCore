import { Button } from "@/components/ui/button";
import type { ActivitySection } from "@/stores/sidePanel";
import {
  ACTIVITY_NAV_SECTIONS,
  type ActivitySectionGroup,
  normalizeActivitySection,
} from "./activitySections";

export function ActivityNavigation({
  selected,
  onSelect,
}: {
  selected: ActivitySection | null;
  onSelect: (section: ActivitySectionGroup) => void;
}) {
  const current = selected ? normalizeActivitySection(selected) : null;
  return (
    <nav
      aria-label="活动面板导航"
      className="flex shrink-0 flex-wrap gap-0.5 border-b border-border px-2 py-1"
    >
      {ACTIVITY_NAV_SECTIONS.map(({ id, label }) => (
        <Button
          key={id}
          variant="ghost"
          size="sm"
          aria-pressed={current === id}
          onClick={() => onSelect(id)}
          className={current === id ? "bg-accent" : "text-muted-foreground"}
        >
          {label}
        </Button>
      ))}
    </nav>
  );
}
