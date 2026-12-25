import {
  CHANGES_TAB_ID,
  type DetailTab,
  WORKSPACE_TAB_ID,
} from "@/stores/sidePanel";

/** Title for a float chrome from store tab id. */
export function sidePanelFloatTitle(
  tabId: string,
  tabs: readonly DetailTab[],
): string {
  if (tabId === WORKSPACE_TAB_ID) return "工作区";
  if (tabId === CHANGES_TAB_ID) return "改动";
  return tabs.find((t) => t.id === tabId)?.title ?? "浮窗";
}
