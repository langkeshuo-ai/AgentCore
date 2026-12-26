import type { ActivitySection } from "@/stores/sidePanel";

/** Visible destinations after merging 活动+编排队列 and 上下文+统计. */
export type ActivitySectionGroup = "activity" | "context" | "files" | "changes";

/**
 * 右坞活动导航只保留 活动 / 统计。文件管理唯一入口是侧栏「文件」；
 * 旧 `files` 仍被 store / 深链接受：SidePanel 定位当前工作区，ActivityPanel
 * 回落活动流，不再渲染第二套文件浏览面。
 */
export const ACTIVITY_NAV_SECTIONS: readonly {
  id: Extract<ActivitySectionGroup, "activity" | "context">;
  label: string;
}[] = [
  { id: "activity", label: "活动" },
  { id: "context", label: "统计" },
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
