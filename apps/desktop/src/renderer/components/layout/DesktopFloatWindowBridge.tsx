import { sidePanelFloatTitle } from "@/components/layout/SidePanelSurfaceBody";
import {
  canUseOsFloatWindow,
  floatWindowDestroy,
  floatWindowDock,
  floatWindowOpen,
  onFloatWindowClosed,
} from "@/lib/floatWindowApi";
import {
  applyFloatProjectionSnapshot,
  buildFloatProjectionSnapshot,
  isFloatSyncMessage,
  isFloatSyncSupported,
  openFloatSyncChannel,
  postFloatSync,
} from "@/lib/floatWindowSync";
import { useConversationStore } from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import { useInteractionStore } from "@/stores/interactions";
import {
  CHANGES_TAB_ID,
  WORKSPACE_TAB_ID,
  sidePanelConversationId,
  useSidePanelStore,
} from "@/stores/sidePanel";
import { useEffect, useRef } from "react";

/**
 * Desktop-only bridge: open true OS float windows for Move'd tabs, publish
 * projection snapshots, and fold closed/focus events back into the main store.
 * Web keeps {@link SidePanelFloatHost} in-app floats — this component no-ops.
 */
export function DesktopFloatWindowBridge() {
  const enabled = canUseOsFloatWindow();
  const floats = useSidePanelStore((s) => s.floats);
  const tabs = useSidePanelStore((s) => s.tabs);
  const focusSurface = useSidePanelStore((s) => s.focusSurface);
  const conversationId = useConversationStore((s) => s.currentConversationId);
  const workspaceOwner = useSidePanelStore((s) => s.workspaceConversationId);
  const changesOwner = useSidePanelStore((s) => s.changesConversationId);
  const openedRef = useRef(new Map<string, string>());

  // Dedupe by tab AND captured owner; zIndex-only churn must not open peers.
  useEffect(() => {
    if (!enabled) return;
    const live = new Set(floats.map((f) => f.tabId));
    for (const id of openedRef.current.keys()) {
      if (!live.has(id)) openedRef.current.delete(id);
    }
    const side = {
      tabs,
      workspaceConversationId: workspaceOwner,
      changesConversationId: changesOwner,
    };
    for (const f of floats) {
      const owner = sidePanelConversationId(side, f.tabId, conversationId);
      if (!owner) {
        if (openedRef.current.delete(f.tabId))
          closeOsFloatWindowsForTabs([f.tabId]);
        continue;
      }
      if (openedRef.current.get(f.tabId) === owner) continue;
      openedRef.current.set(f.tabId, owner);
      void floatWindowOpen({
        tabId: f.tabId,
        conversationId: owner,
        title: sidePanelFloatTitle(f.tabId, tabs),
      }).then((ok) => {
        if (!ok && openedRef.current.get(f.tabId) === owner)
          openedRef.current.delete(f.tabId);
      });
    }
  }, [enabled, floats, tabs, conversationId, workspaceOwner, changesOwner]);

  const focusFloatTabId =
    focusSurface.type === "float" ? focusSurface.tabId : null;
  useEffect(() => {
    if (!enabled || !focusFloatTabId) return;
    const side = useSidePanelStore.getState();
    if (!side.floats.some((f) => f.tabId === focusFloatTabId)) return;
    const owner = sidePanelConversationId(
      {
        tabs,
        workspaceConversationId: workspaceOwner,
        changesConversationId: changesOwner,
      },
      focusFloatTabId,
      conversationId,
    );
    if (!owner) return;
    void floatWindowOpen({
      tabId: focusFloatTabId,
      conversationId: owner,
      title: sidePanelFloatTitle(focusFloatTabId, tabs),
    });
  }, [
    enabled,
    focusFloatTabId,
    conversationId,
    tabs,
    workspaceOwner,
    changesOwner,
  ]);

  // closed → dock / destroyFloat (user/dock → 钉回；destroy → 销毁可关 kind).
  useEffect(() => {
    if (!enabled) return;
    return onFloatWindowClosed(({ tabId, reason }) => {
      openedRef.current.delete(tabId);
      const panel = useSidePanelStore.getState();
      if (reason === "destroy") {
        if (!panel.destroyFloat(tabId)) panel.dockTab(tabId);
        return;
      }
      panel.dockTab(tabId);
    });
  }, [enabled]);

  // Publish snapshots + answer float requests / focus pings.
  useEffect(() => {
    if (!enabled) return;
    const channel = openFloatSyncChannel();
    if (!channel) return;

    let raf = 0;
    const publishAll = () => {
      const fallback = useConversationStore.getState().currentConversationId;
      const side = useSidePanelStore.getState();
      for (const f of side.floats) {
        const cid = sidePanelConversationId(side, f.tabId, fallback);
        if (!cid) continue;
        const snapshot = buildFloatProjectionSnapshot(cid, f.tabId);
        postFloatSync(channel, {
          type: "snapshot",
          conversationId: cid,
          tabId: f.tabId,
          snapshot,
        });
      }
    };
    const schedulePublish = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        publishAll();
      });
    };

    channel.onmessage = (ev) => {
      const data = ev.data;
      if (!isFloatSyncMessage(data)) return;
      if (data.type === "request") {
        const side = useSidePanelStore.getState();
        if (!side.floats.some((f) => f.tabId === data.tabId)) return;
        const owner = sidePanelConversationId(
          side,
          data.tabId,
          useConversationStore.getState().currentConversationId,
        );
        if (!owner || data.conversationId !== owner) return;
        const snapshot = buildFloatProjectionSnapshot(
          data.conversationId,
          data.tabId,
        );
        postFloatSync(channel, {
          type: "snapshot",
          conversationId: data.conversationId,
          tabId: data.tabId,
          snapshot,
        });
        return;
      }
      if (data.type === "focus") {
        useSidePanelStore.getState().focusFloat(data.tabId);
      }
    };

    schedulePublish();
    const unsubSide = useSidePanelStore.subscribe(schedulePublish);
    const unsubConv = useConversationStore.subscribe(schedulePublish);
    const unsubExec = useExecutionStore.subscribe(schedulePublish);
    const unsubIx = useInteractionStore.subscribe(schedulePublish);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      unsubSide();
      unsubConv();
      unsubExec();
      unsubIx();
      channel.onmessage = null;
      channel.close();
    };
    // `floats` must NOT be a dep: zIndex-only changes would tear down the
    // BroadcastChannel and republish full snapshots (flash). sidePanel
    // subscriptions already cover membership, conversation and projection updates.
  }, [enabled]);

  return null;
}

/** Close OS windows for tab ids (切对话 / clearFloats). */
export function closeOsFloatWindowsForTabs(tabIds: readonly string[]): void {
  if (!canUseOsFloatWindow()) return;
  for (const tabId of tabIds) {
    if (tabId === WORKSPACE_TAB_ID || tabId === CHANGES_TAB_ID) {
      void floatWindowDock(tabId);
    } else {
      void floatWindowDestroy(tabId);
    }
  }
}

/** Recall existing OS floats without closing their dock tabs. */
export function dockOsFloatWindowsForTabs(tabIds: readonly string[]): void {
  if (!canUseOsFloatWindow()) return;
  for (const tabId of tabIds) void floatWindowDock(tabId);
}

/** Preference turned off: preserve tabs by docking both the store and OS windows. */
export function recallFloatingTabs(): void {
  const ids = useSidePanelStore.getState().floats.map((f) => f.tabId);
  if (ids.length === 0) return;
  const state = useSidePanelStore.getState();
  for (const id of ids) state.dockTab(id);
  // No active conversation (e.g. settings after a cold start): dockTab cannot
  // reveal the panel, but the preference still requires removing float entries.
  if (useSidePanelStore.getState().floats.length > 0) {
    useSidePanelStore.setState({ floats: [], focusSurface: { type: "dock" } });
  }
  dockOsFloatWindowsForTabs(ids);
}

/**
 * Consumer: float window page hydrates stores from main-window snapshots.
 * @returns whether BroadcastChannel sync is available (capability; not a wait).
 */
export function useFloatWindowProjectionConsumer(
  conversationId: string,
  tabId: string,
): boolean {
  const syncAvailable = isFloatSyncSupported();

  useEffect(() => {
    if (!syncAvailable || !conversationId || !tabId) return;
    const channel = openFloatSyncChannel();
    if (!channel) return;

    const onMsg = (ev: MessageEvent<unknown>) => {
      const data = ev.data;
      if (!isFloatSyncMessage(data)) return;
      if (data.type !== "snapshot") return;
      if (data.conversationId !== conversationId || data.tabId !== tabId) {
        return;
      }
      applyFloatProjectionSnapshot(data.snapshot);
    };
    channel.onmessage = onMsg;
    postFloatSync(channel, {
      type: "request",
      conversationId,
      tabId,
    });

    const onFocus = () => {
      postFloatSync(channel, { type: "focus", tabId });
    };
    window.addEventListener("focus", onFocus);

    return () => {
      window.removeEventListener("focus", onFocus);
      channel.onmessage = null;
      channel.close();
    };
  }, [conversationId, tabId, syncAvailable]);

  return syncAvailable;
}
