import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  WORKSPACE_TAB_ID,
  runDetailTabId,
  useSidePanelStore,
} from "../sidePanel";
import { useUIStore } from "../ui";

const panel = () => useSidePanelStore.getState();
const tabId = runDetailTabId("msg-1", "run-1");

beforeEach(() => {
  useUIStore.setState({ sidebarFloatEnabled: true });
  useSidePanelStore.setState({
    open: true,
    tabs: [],
    activeTabId: WORKSPACE_TAB_ID,
    floats: [],
    focusSurface: { type: "dock" },
    changesOpen: false,
  });
  panel().showRunDetail("msg-1", "run-1", "worker", "conv-test");
});

afterEach(() => {
  useUIStore.setState({ sidebarFloatEnabled: true });
});

describe("侧栏浮窗偏好", () => {
  it("blocks new floating tabs when disabled and allows them at the default", () => {
    useUIStore.setState({ sidebarFloatEnabled: false });
    expect(panel().floatTab(tabId)).toBe(false);
    expect(panel().floats).toHaveLength(0);

    useUIStore.getState().setSidebarFloatEnabled(true);
    expect(panel().floatTab(tabId)).toBe(true);
    expect(panel().floats.map((f) => f.tabId)).toEqual([tabId]);
  });
});
