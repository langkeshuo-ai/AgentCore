/**
 * 本地 CLI 并行窗格布局（纯函数 + uiStorage 持久化）。
 *
 * 最多 4 个窗格，每个窗格绑定一个会话或留空；同一会话只出现在一个窗格里，
 * 把已在别处的会话放进当前窗格时与原窗格交换。布局写入统一 UI 存储，
 * 重开页面后恢复；非法数据回退为单个空窗格。
 */
import { uiGet, uiSet } from "@/lib/uiStorage";

export const LOCAL_CLI_MAX_PANES = 4;
export const LOCAL_CLI_PANE_STORAGE_KEY = "local-cli:panes";

export interface LocalCliPane {
  id: string;
  sessionId: string | null;
}

export interface LocalCliPaneLayout {
  panes: LocalCliPane[];
  focusedPaneId: string;
}

export function defaultPaneLayout(): LocalCliPaneLayout {
  return {
    panes: [{ id: "pane-1", sessionId: null }],
    focusedPaneId: "pane-1",
  };
}

function nextPaneId(panes: readonly LocalCliPane[]): string | null {
  const used = new Set(panes.map((pane) => pane.id));
  for (let index = 1; index <= LOCAL_CLI_MAX_PANES + panes.length; index += 1) {
    const id = `pane-${index}`;
    if (!used.has(id)) return id;
  }
  return null;
}

export function normalizePaneLayout(value: unknown): LocalCliPaneLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return defaultPaneLayout();
  }
  const raw = value as { panes?: unknown; focusedPaneId?: unknown };
  if (!Array.isArray(raw.panes)) return defaultPaneLayout();
  const panes: LocalCliPane[] = [];
  const seenIds = new Set<string>();
  const seenSessions = new Set<string>();
  for (const item of raw.panes) {
    if (panes.length >= LOCAL_CLI_MAX_PANES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as { id?: unknown; sessionId?: unknown };
    if (typeof record.id !== "string" || !record.id) continue;
    if (seenIds.has(record.id)) continue;
    seenIds.add(record.id);
    let sessionId: string | null = null;
    if (
      typeof record.sessionId === "string" &&
      record.sessionId &&
      !seenSessions.has(record.sessionId)
    ) {
      sessionId = record.sessionId;
      seenSessions.add(sessionId);
    }
    panes.push({ id: record.id, sessionId });
  }
  if (panes.length === 0) return defaultPaneLayout();
  const focusedPaneId =
    typeof raw.focusedPaneId === "string" &&
    panes.some((pane) => pane.id === raw.focusedPaneId)
      ? raw.focusedPaneId
      : panes[0].id;
  return { panes, focusedPaneId };
}

export function loadPaneLayout(): LocalCliPaneLayout {
  return normalizePaneLayout(uiGet<unknown>(LOCAL_CLI_PANE_STORAGE_KEY));
}

export function savePaneLayout(layout: LocalCliPaneLayout): void {
  uiSet(LOCAL_CLI_PANE_STORAGE_KEY, layout);
}

export function addPane(layout: LocalCliPaneLayout): LocalCliPaneLayout {
  if (layout.panes.length >= LOCAL_CLI_MAX_PANES) return layout;
  const id = nextPaneId(layout.panes);
  if (!id) return layout;
  return {
    panes: [...layout.panes, { id, sessionId: null }],
    focusedPaneId: id,
  };
}

export function removePane(
  layout: LocalCliPaneLayout,
  paneId: string,
): LocalCliPaneLayout {
  if (!layout.panes.some((pane) => pane.id === paneId)) return layout;
  if (layout.panes.length === 1) return defaultPaneLayout();
  const panes = layout.panes.filter((pane) => pane.id !== paneId);
  const focusedPaneId =
    layout.focusedPaneId === paneId
      ? (panes[0]?.id ?? defaultPaneLayout().focusedPaneId)
      : layout.focusedPaneId;
  return { panes, focusedPaneId };
}

export function focusPane(
  layout: LocalCliPaneLayout,
  paneId: string,
): LocalCliPaneLayout {
  if (!layout.panes.some((pane) => pane.id === paneId)) return layout;
  if (layout.focusedPaneId === paneId) return layout;
  return { ...layout, focusedPaneId: paneId };
}

export function assignPaneSession(
  layout: LocalCliPaneLayout,
  paneId: string,
  sessionId: string | null,
): LocalCliPaneLayout {
  const target = layout.panes.find((pane) => pane.id === paneId);
  if (!target || target.sessionId === sessionId) return layout;
  const previous = target.sessionId;
  const panes = layout.panes.map((pane) => {
    if (pane.id === paneId) return { ...pane, sessionId };
    if (sessionId && pane.sessionId === sessionId) {
      return { ...pane, sessionId: previous };
    }
    return pane;
  });
  return { panes, focusedPaneId: layout.focusedPaneId };
}

/** 把会话放进当前聚焦窗格；若已在某窗格则聚焦该窗格。 */
export function openSessionInFocusedPane(
  layout: LocalCliPaneLayout,
  sessionId: string,
): LocalCliPaneLayout {
  const existing = layout.panes.find((pane) => pane.sessionId === sessionId);
  if (existing) return focusPane(layout, existing.id);
  return assignPaneSession(layout, layout.focusedPaneId, sessionId);
}

/**
 * 路由 `#/local-cli/:sessionId` 与布局同步：有会话则聚焦已有窗格或放进聚焦窗格；
 * 没有会话时保持当前布局不变。
 */
export function syncRouteSession(
  layout: LocalCliPaneLayout,
  sessionId: string | undefined,
): LocalCliPaneLayout {
  if (!sessionId) return layout;
  return openSessionInFocusedPane(layout, sessionId);
}

export function paneGridColumns(count: number): 1 | 2 {
  return count <= 1 ? 1 : 2;
}

export function paneGridRows(count: number): 1 | 2 {
  return count <= 2 ? 1 : 2;
}
