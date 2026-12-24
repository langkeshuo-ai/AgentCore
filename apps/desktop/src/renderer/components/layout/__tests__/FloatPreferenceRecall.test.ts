import { useConversationStore } from "@/stores/conversation";
// @vitest-environment jsdom
import {
  WORKSPACE_TAB_ID,
  runDetailTabId,
  useSidePanelStore,
} from "@/stores/sidePanel";
import { useUIStore } from "@/stores/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recallFloatingTabs } from "../DesktopFloatWindowBridge";

const dock = vi.fn(async () => undefined);
const destroy = vi.fn(async () => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  useConversationStore.setState({ currentConversationId: "c1" });
  useUIStore.setState({ sidebarFloatEnabled: true });
  window.floatWindowApi = {
    open: vi.fn(async () => true),
    dock,
    destroy,
    onClosed: () => () => undefined,
  };
  useSidePanelStore.setState({
    open: true,
    tabs: [],
    floats: [],
    activeTabId: WORKSPACE_TAB_ID,
    focusSurface: { type: "dock" },
    changesOpen: false,
  });
});
afterEach(() => {
  window.floatWindowApi = undefined;
  useUIStore.setState({ sidebarFloatEnabled: true });
});

describe("侧栏浮窗禁用回收", () => {
  it("docks every popped-out tab in the store and asks OS windows to dock without destroying tabs", () => {
    useSidePanelStore
      .getState()
      .showRunDetail("msg-1", "run-1", "worker", "c1");
    const runId = runDetailTabId("msg-1", "run-1");
    useSidePanelStore.getState().floatTab(WORKSPACE_TAB_ID);
    useSidePanelStore.getState().floatTab(runId);
    expect(useSidePanelStore.getState().floats).toHaveLength(2);

    useUIStore.setState({ sidebarFloatEnabled: false });
    recallFloatingTabs();

    expect(useSidePanelStore.getState().floats).toHaveLength(0);
    expect(
      useSidePanelStore.getState().tabs.some((tab) => tab.id === runId),
    ).toBe(true);
    expect(dock).toHaveBeenCalledWith({ tabId: WORKSPACE_TAB_ID });
    expect(dock).toHaveBeenCalledWith({ tabId: runId });
    expect(destroy).not.toHaveBeenCalled();
  });

  it("still removes in-app floats on a route with no active conversation", () => {
    useSidePanelStore
      .getState()
      .showRunDetail("msg-1", "run-1", "worker", "c1");
    const runId = runDetailTabId("msg-1", "run-1");
    useSidePanelStore.getState().floatTab(runId);
    useConversationStore.setState({ currentConversationId: null });
    useUIStore.setState({ sidebarFloatEnabled: false });
    recallFloatingTabs();
    expect(useSidePanelStore.getState().floats).toHaveLength(0);
    expect(
      useSidePanelStore.getState().tabs.some((tab) => tab.id === runId),
    ).toBe(true);
  });
});
