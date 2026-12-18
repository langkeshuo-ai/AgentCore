import type { ActivitySection } from "@/stores/sidePanel";

/** Visible destinations after merging 活动+编排队列 and 上下文+统计. */
export type ActivitySectionGroup = "activity" | "context" | "files" | "changes";

export const ACTIVITY_NAV_SECTIONS: readonly {
  id: ActivitySectionGroup;
  label: string;
}[] = [
  { id: "activity", label: "活动" },
  { id: "context", label: "上下文与统计" },
  { id: "files", label: "文件" },
  { id: "changes", label: "改动" },
];

/**
 * Legacy sections stay accepted by the store/deep links and fold into the
 * merged destinations: orchestration → activity, stats → context.
 */
export function normalizeActivitySection(
  section: ActivitySection,
): ActivitySectionGroup {
  switch (section) {
    case "orchestration":
      return "activity";
    case "stats":
      return "context";
    case "activity":
    case "context":
    case "files":
    case "changes":
      return section;
  }
}
