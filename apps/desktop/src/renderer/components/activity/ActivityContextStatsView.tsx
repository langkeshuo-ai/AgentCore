import { SectionLabel } from "@/components/ui";
import { memo } from "react";
import { ActivityContextView } from "./ActivityContextView";
import { ActivityStatsView } from "./ActivityStatsView";
import type { ActivityTurn } from "./activityProjection";

/** Merged 上下文 + 统计 destination with one shared empty state. */
export const ActivityContextStatsView = memo(function ActivityContextStatsView({
  turns,
}: { turns: ActivityTurn[] }) {
  if (!turns.length) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        此会话还没有已记录的编排活动。
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <section className="space-y-2" aria-label="上下文">
        <SectionLabel>上下文</SectionLabel>
        <ActivityContextView
          turns={turns}
          emptyState={
            <p className="text-xs text-muted-foreground">
              暂无已记录的上下文。
            </p>
          }
        />
      </section>
      <section
        className="space-y-2 border-t border-border pt-4"
        aria-label="统计"
      >
        <SectionLabel>统计</SectionLabel>
        <ActivityStatsView turns={turns} />
      </section>
    </div>
  );
});
