// @vitest-environment jsdom
import { FONT_SIZE_SCALE } from "@/lib/appearance";
import { useApplyTheme } from "@/lib/theme";
import { installUiPreferenceSync } from "@/lib/uiPreferenceSync";
import { useApplyAppearance } from "@/lib/useApplyAppearance";
import { useUIStore } from "@/stores/ui";
import {
  act,
  cleanup as cleanupRendered,
  render,
} from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const THEME_KEY = "agentcore:theme";
const FONT_SIZE_KEY = "agentcore:font-size";
const ZOOM_KEY = "agentcore:zoom";

let activeCleanup: (() => void) | undefined;

function installForTest(): () => void {
  activeCleanup = installUiPreferenceSync();
  return activeCleanup;
}

/** A same-origin window updates shared storage, then delivers a StorageEvent. */
function broadcast(key: string | null, newValue: string | null): void {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key,
      newValue,
      storageArea: key === null ? null : window.localStorage,
    }),
  );
}

function persistAndBroadcast(key: string, serialized: string): void {
  window.localStorage.setItem(key, serialized);
  broadcast(key, serialized);
}

beforeEach(() => {
  window.localStorage.clear();
  useUIStore.setState({
    theme: "system",
    fontSize: "md",
    zoom: 1,
    developerMode: false,
    sendOnEnter: true,
    osNotifications: true,
  });
});

afterEach(() => {
  cleanupRendered();
  activeCleanup?.();
  activeCleanup = undefined;
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  document.documentElement.style.removeProperty("--font-scale");
  document.documentElement.style.removeProperty("zoom");
  vi.restoreAllMocks();
});

describe("installUiPreferenceSync", () => {
  it("mirrors theme, font size and zoom persisted by another window", () => {
    installForTest();

    persistAndBroadcast(THEME_KEY, JSON.stringify("dark"));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(useUIStore.getState().fontSize).toBe("md");
    expect(useUIStore.getState().zoom).toBe(1);

    persistAndBroadcast(FONT_SIZE_KEY, JSON.stringify("lg"));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(useUIStore.getState().fontSize).toBe("lg");
    expect(useUIStore.getState().zoom).toBe(1);

    persistAndBroadcast(ZOOM_KEY, JSON.stringify(1.1));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(useUIStore.getState().fontSize).toBe("lg");
    expect(useUIStore.getState().zoom).toBe(1.1);
  });

  it("restores each safe default when the other window removes its key", () => {
    installForTest();
    useUIStore.setState({
      theme: "dark",
      fontSize: "xl",
      zoom: 1.2,
      developerMode: true,
      sendOnEnter: false,
      osNotifications: false,
    });

    // Removal notifications carry no value; they must not leave stale state.
    window.localStorage.removeItem(THEME_KEY);
    broadcast(THEME_KEY, null);
    expect(useUIStore.getState().theme).toBe("system");
    expect(useUIStore.getState().fontSize).toBe("xl");
    expect(useUIStore.getState().zoom).toBe(1.2);

    window.localStorage.removeItem(FONT_SIZE_KEY);
    broadcast(FONT_SIZE_KEY, null);
    expect(useUIStore.getState().fontSize).toBe("md");
    expect(useUIStore.getState().zoom).toBe(1.2);

    window.localStorage.removeItem(ZOOM_KEY);
    broadcast(ZOOM_KEY, null);
    const state = useUIStore.getState();
    expect(state.zoom).toBe(1);
    expect(state.theme).toBe("system");
    expect(state.fontSize).toBe("md");
    expect(state.developerMode).toBe(true);
    expect(state.sendOnEnter).toBe(false);
    expect(state.osNotifications).toBe(false);
  });

  it.each([
    [THEME_KEY, "theme", "system"],
    [FONT_SIZE_KEY, "fontSize", "md"],
    [ZOOM_KEY, "zoom", 1],
  ] as const)(
    "falls back safely for malformed %s JSON without touching sibling fields",
    (key, field, fallback) => {
      installForTest();
      useUIStore.setState({
        theme: "dark",
        fontSize: "xl",
        zoom: 1.2,
        developerMode: true,
        sendOnEnter: false,
      });

      persistAndBroadcast(key, '{"broken"');

      const state = useUIStore.getState();
      expect(state[field]).toBe(fallback);
      if (field !== "theme") expect(state.theme).toBe("dark");
      if (field !== "fontSize") expect(state.fontSize).toBe("xl");
      if (field !== "zoom") expect(state.zoom).toBe(1.2);
      expect(state.developerMode).toBe(true);
      expect(state.sendOnEnter).toBe(false);
    },
  );

  it.each([
    [THEME_KEY, "theme", JSON.stringify("neon"), "system"],
    [THEME_KEY, "theme", "null", "system"],
    [FONT_SIZE_KEY, "fontSize", JSON.stringify("huge"), "md"],
    [FONT_SIZE_KEY, "fontSize", "null", "md"],
    [ZOOM_KEY, "zoom", JSON.stringify("1.2"), 1],
    [ZOOM_KEY, "zoom", "null", 1],
    [ZOOM_KEY, "zoom", JSON.stringify(true), 1],
  ] as const)(
    "falls back safely for out-of-contract %s value %s",
    (key, field, serialized, fallback) => {
      installForTest();
      useUIStore.setState({ theme: "dark", fontSize: "xl", zoom: 1.2 });

      persistAndBroadcast(key, serialized);

      const state = useUIStore.getState();
      expect(state[field]).toBe(fallback);
      if (field !== "theme") expect(state.theme).toBe("dark");
      if (field !== "fontSize") expect(state.fontSize).toBe("xl");
      if (field !== "zoom") expect(state.zoom).toBe(1.2);
      expect(state.developerMode).toBe(false);
    },
  );

  it("clamps numeric zoom with the same appearance rule as initial load", () => {
    installForTest();

    persistAndBroadcast(ZOOM_KEY, JSON.stringify(9));
    expect(useUIStore.getState().zoom).toBe(1.5);

    persistAndBroadcast(ZOOM_KEY, JSON.stringify(0.1));
    expect(useUIStore.getState().zoom).toBe(0.8);

    persistAndBroadcast(ZOOM_KEY, JSON.stringify(1.24));
    expect(useUIStore.getState().zoom).toBe(1.2);
  });

  it("ignores unrelated, similarly-prefixed and cleared storage notifications", () => {
    installForTest();
    useUIStore.setState({
      theme: "dark",
      fontSize: "xl",
      zoom: 1.2,
      developerMode: true,
      sendOnEnter: false,
      osNotifications: false,
    });
    const updates = vi.fn();
    const unsubscribe = useUIStore.subscribe(updates);

    for (const [key, serialized] of [
      ["agentcore:developer-mode", JSON.stringify(false)],
      ["agentcore:send-on-enter", JSON.stringify(true)],
      ["agentcore:os-notifications", JSON.stringify(true)],
      ["agentcore:theme:copy", JSON.stringify("light")],
      ["agentcore:font-size-extra", JSON.stringify("sm")],
      ["agentcore:zoomer", JSON.stringify(1)],
      ["other:theme", JSON.stringify("light")],
      ["theme", JSON.stringify("light")],
    ] as const) {
      persistAndBroadcast(key, serialized);
    }
    window.localStorage.clear();
    broadcast(null, null);
    unsubscribe();

    expect(updates).not.toHaveBeenCalled();
    const state = useUIStore.getState();
    expect(state.theme).toBe("dark");
    expect(state.fontSize).toBe("xl");
    expect(state.zoom).toBe(1.2);
    expect(state.developerMode).toBe(true);
    expect(state.sendOnEnter).toBe(false);
    expect(state.osNotifications).toBe(false);
  });
});

describe("installUiPreferenceSync lifecycle", () => {
  it("registers once for repeated installs and cleans up idempotently", () => {
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const updates = vi.fn();
    const unsubscribe = useUIStore.subscribe(updates);
    const first = installForTest();
    const second = installUiPreferenceSync();

    expect(
      added.mock.calls.filter(([type]) => type === "storage"),
    ).toHaveLength(1);
    persistAndBroadcast(THEME_KEY, JSON.stringify("dark"));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(updates).toHaveBeenCalledTimes(1);

    first();
    second();
    first();
    expect(
      removed.mock.calls.filter(([type]) => type === "storage"),
    ).toHaveLength(1);

    persistAndBroadcast(THEME_KEY, JSON.stringify("light"));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(updates).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("can reinstall after cleanup without a stale cleanup removing it", () => {
    const first = installForTest();
    first();
    persistAndBroadcast(THEME_KEY, JSON.stringify("dark"));
    expect(useUIStore.getState().theme).toBe("system");

    const second = installForTest();
    first();
    persistAndBroadcast(THEME_KEY, JSON.stringify("dark"));
    expect(useUIStore.getState().theme).toBe("dark");

    second();
    persistAndBroadcast(FONT_SIZE_KEY, JSON.stringify("lg"));
    expect(useUIStore.getState().fontSize).toBe("md");
  });

  it("reapplies theme, font scale and zoom through the mounted appearance hooks", () => {
    useUIStore.setState({ theme: "light", fontSize: "md", zoom: 1 });
    installForTest();
    function AppearanceProbe() {
      useApplyTheme();
      useApplyAppearance();
      return null;
    }
    render(createElement(AppearanceProbe));
    const root = document.documentElement;
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.getPropertyValue("--font-scale")).toBe("1");
    expect(root.style.getPropertyValue("zoom")).toBe("");

    act(() => {
      persistAndBroadcast(THEME_KEY, JSON.stringify("dark"));
    });
    expect(root.classList.contains("dark")).toBe(true);

    act(() => {
      persistAndBroadcast(FONT_SIZE_KEY, JSON.stringify("lg"));
    });
    expect(root.style.getPropertyValue("--font-scale")).toBe(
      String(FONT_SIZE_SCALE.lg),
    );

    act(() => {
      persistAndBroadcast(ZOOM_KEY, JSON.stringify(1.2));
    });
    expect(root.style.getPropertyValue("zoom")).toBe("1.2");
  });
});
