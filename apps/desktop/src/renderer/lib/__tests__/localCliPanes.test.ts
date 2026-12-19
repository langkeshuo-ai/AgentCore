import {
  __clearMemoryUiStorageForTests,
  __setUiStorageBackendForTests,
} from "@/lib/uiStorage";
import { afterEach, describe, expect, it } from "vitest";
import {
  LOCAL_CLI_MAX_PANES,
  LOCAL_CLI_PANE_STORAGE_KEY,
  addPane,
  assignPaneSession,
  defaultPaneLayout,
  focusPane,
  loadPaneLayout,
  normalizePaneLayout,
  openSessionInFocusedPane,
  paneGridColumns,
  paneGridRows,
  removePane,
  savePaneLayout,
  syncRouteSession,
} from "../localCliPanes";

afterEach(() => {
  __setUiStorageBackendForTests(null);
  __clearMemoryUiStorageForTests();
});

function memoryBackend() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    keys: () => [...store.keys()],
  };
}

describe("本地 CLI 并行窗格布局", () => {
  it("默认单窗格，非法布局回退并裁剪非法条目", () => {
    expect(defaultPaneLayout()).toEqual({
      panes: [{ id: "pane-1", sessionId: null }],
      focusedPaneId: "pane-1",
    });
    expect(normalizePaneLayout(undefined)).toEqual(defaultPaneLayout());
    expect(normalizePaneLayout("bad")).toEqual(defaultPaneLayout());
    expect(normalizePaneLayout({ panes: [] })).toEqual(defaultPaneLayout());
    expect(
      normalizePaneLayout({
        panes: [
          { id: "p1", sessionId: "s1" },
          { id: "p1", sessionId: "s2" },
          { id: "p2", sessionId: "s1" },
          { id: "p3", sessionId: 3 },
          "junk",
        ],
        focusedPaneId: "missing",
      }),
    ).toEqual({
      panes: [
        { id: "p1", sessionId: "s1" },
        { id: "p2", sessionId: null },
        { id: "p3", sessionId: null },
      ],
      focusedPaneId: "p1",
    });
    const tooMany = normalizePaneLayout({
      panes: Array.from({ length: 6 }, (_, index) => ({
        id: `p${index + 1}`,
        sessionId: `s${index + 1}`,
      })),
      focusedPaneId: "p6",
    });
    expect(tooMany.panes).toHaveLength(LOCAL_CLI_MAX_PANES);
    expect(tooMany.focusedPaneId).toBe("p1");
  });

  it("新增/聚焦/关闭窗格并保持至少一个窗格", () => {
    let layout = defaultPaneLayout();
    layout = addPane(layout);
    layout = addPane(layout);
    layout = addPane(layout);
    expect(layout.panes.map((pane) => pane.id)).toEqual([
      "pane-1",
      "pane-2",
      "pane-3",
      "pane-4",
    ]);
    expect(layout.focusedPaneId).toBe("pane-4");
    expect(addPane(layout)).toBe(layout);

    layout = focusPane(layout, "pane-2");
    expect(layout.focusedPaneId).toBe("pane-2");
    expect(paneGridColumns(2)).toBe(2);
    expect(paneGridColumns(4)).toBe(2);
    expect(paneGridRows(2)).toBe(1);
    expect(paneGridRows(4)).toBe(2);

    layout = removePane(layout, "pane-2");
    expect(layout.panes.map((pane) => pane.id)).toEqual([
      "pane-1",
      "pane-3",
      "pane-4",
    ]);
    expect(layout.focusedPaneId).toBe("pane-1");

    const single = removePane(defaultPaneLayout(), "pane-1");
    expect(single).toEqual(defaultPaneLayout());
    expect(removePane(layout, "missing")).toBe(layout);
  });

  it("会话放进聚焦窗格、切换时同会话交换且不重复", () => {
    let layout = defaultPaneLayout();
    layout = addPane(layout); // focus pane-2
    layout = assignPaneSession(layout, "pane-2", "s1");
    expect(layout.panes).toEqual([
      { id: "pane-1", sessionId: null },
      { id: "pane-2", sessionId: "s1" },
    ]);

    layout = focusPane(layout, "pane-1");
    layout = assignPaneSession(layout, "pane-1", "s2");
    expect(layout.panes).toEqual([
      { id: "pane-1", sessionId: "s2" },
      { id: "pane-2", sessionId: "s1" },
    ]);

    // 把已在 pane-2 的 s1 放进 pane-1：两窗格交换会话而不是重复。
    layout = assignPaneSession(layout, "pane-1", "s1");
    expect(layout.panes).toEqual([
      { id: "pane-1", sessionId: "s1" },
      { id: "pane-2", sessionId: "s2" },
    ]);

    const opened = openSessionInFocusedPane(layout, "s2");
    expect(opened.focusedPaneId).toBe("pane-2");
    expect(opened.panes).toEqual(layout.panes);

    const routed = syncRouteSession(layout, "s2");
    expect(routed.focusedPaneId).toBe("pane-2");
    expect(syncRouteSession(layout, undefined)).toBe(layout);
  });

  it("布局经统一 UI 存储持久化并可恢复", () => {
    __setUiStorageBackendForTests(memoryBackend());
    expect(loadPaneLayout()).toEqual(defaultPaneLayout());
    let layout = defaultPaneLayout();
    layout = addPane(layout);
    layout = assignPaneSession(layout, "pane-2", "s2");
    savePaneLayout(layout);
    expect(loadPaneLayout()).toEqual(layout);
    expect(LOCAL_CLI_PANE_STORAGE_KEY).toBe("local-cli:panes");
  });
});
