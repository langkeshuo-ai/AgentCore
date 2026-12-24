import { memo } from "react";
import { ActivityStatsView } from "./ActivityStatsView";
import type { ActivityTurn } from "./activityProjection";

/** Stats destination with one shared empty state. */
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
  return <ActivityStatsView turns={turns} />;
});
