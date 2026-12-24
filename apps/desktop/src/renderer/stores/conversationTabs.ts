import { uiGet, uiSet } from "@/lib/uiStorage";
import type { NavigateFunction } from "react-router-dom";
import { create } from "zustand";

export const DRAFT_TAB_ID = "__draft__";
export const MAX_CONVERSATION_TABS = 20;
const MAX_CLOSED_TABS = 10;
const STORAGE_KEY = "conversation-tabs";

export interface ConversationTab {
  id: string;
  conversationId: string | null;
  title: string;
  pinned: boolean;
  createdAt: number;
  lastActiveAt: number;
}

export interface CloseTabResult {
  closed: ConversationTab;
  nextActiveId: string | null;
  wasActive: boolean;
}

interface PersistedConversationTabs {
  tabs: ConversationTab[];
  activeTabId: string | null;
  mru: string[];
  closedStack: ConversationTab[];
}

interface ConversationTabsState extends PersistedConversationTabs {
  openConversation: (conversationId: string, title?: string) => string | null;
  openDraft: () => string | null;
  activateTab: (id: string) => void;
  closeTab: (id: string) => CloseTabResult | null;
  closeOthers: (id: string) => ConversationTab[];
  closeLeft: (id: string) => ConversationTab[];
  closeRight: (id: string) => ConversationTab[];
  restoreClosed: () => ConversationTab | null;
  reorderTabs: (fromId: string, toIndex: number) => void;
  togglePinned: (id: string) => void;
  updateTab: (
    id: string,
    patch: Partial<Pick<ConversationTab, "title">>,
  ) => void;
  adoptDraft: (conversationId: string, title?: string) => void;
  syncRoute: (conversationId: string | null, title?: string) => void;
  removeConversation: (conversationId: string) => CloseTabResult | null;
  reset: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeTab(raw: unknown): ConversationTab | null {
  if (!isRecord(raw)) return null;
  const conversationId =
    typeof raw.conversationId === "string" && raw.conversationId
      ? raw.conversationId
      : null;
  const id = conversationId ?? DRAFT_TAB_ID;
  const title =
    typeof raw.title === "string" && raw.title.trim()
      ? raw.title
      : conversationId
        ? "对话"
        : "新会话";
  const createdAt =
    typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : Date.now();
  const lastActiveAt =
    typeof raw.lastActiveAt === "number" && Number.isFinite(raw.lastActiveAt)
      ? raw.lastActiveAt
      : createdAt;
  return {
    id,
    conversationId,
    title,
    pinned: raw.pinned === true,
    createdAt,
    lastActiveAt,
  };
}

function loadState(): PersistedConversationTabs {
  const raw = uiGet<unknown>(STORAGE_KEY);
  if (!isRecord(raw)) {
    return { tabs: [], activeTabId: null, mru: [], closedStack: [] };
  }
  const tabs: ConversationTab[] = [];
  const seen = new Set<string>();
  let hasDraft = false;
  if (Array.isArray(raw.tabs)) {
    for (const item of raw.tabs) {
      const tab = sanitizeTab(item);
      if (!tab) continue;
      if (tab.conversationId === null) {
        if (hasDraft) continue;
        hasDraft = true;
      }
      if (seen.has(tab.id)) continue;
      seen.add(tab.id);
      tabs.push(tab);
      if (tabs.length >= MAX_CONVERSATION_TABS) break;
    }
  }
  const activeTabId =
    typeof raw.activeTabId === "string" && seen.has(raw.activeTabId)
      ? raw.activeTabId
      : (tabs[0]?.id ?? null);
  const mru: string[] = [];
  if (Array.isArray(raw.mru)) {
    for (const id of raw.mru) {
      if (typeof id === "string" && seen.has(id) && !mru.includes(id)) {
        mru.push(id);
      }
    }
  }
  for (const tab of [...tabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)) {
    if (!mru.includes(tab.id)) mru.push(tab.id);
  }
  const closedStack: ConversationTab[] = [];
  if (Array.isArray(raw.closedStack)) {
    for (const item of raw.closedStack) {
      const tab = sanitizeTab(item);
      if (tab) closedStack.push(tab);
      if (closedStack.length >= MAX_CLOSED_TABS) break;
    }
  }
  return { tabs, activeTabId, mru, closedStack };
}

function persistState(
  state: Pick<
    ConversationTabsState,
    "tabs" | "activeTabId" | "mru" | "closedStack"
  >,
): void {
  if (state.tabs.length === 0 && state.closedStack.length === 0) {
    uiSet(STORAGE_KEY, undefined);
    return;
  }
  uiSet(STORAGE_KEY, {
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    mru: state.mru,
    closedStack: state.closedStack,
  });
}

function newTab(
  id: string,
  conversationId: string | null,
  title: string,
  now: number,
): ConversationTab {
  return {
    id,
    conversationId,
    title,
    pinned: false,
    createdAt: now,
    lastActiveAt: now,
  };
}

function normalizePinnedOrder(tabs: ConversationTab[]): ConversationTab[] {
  return [
    ...tabs.filter((tab) => tab.pinned),
    ...tabs.filter((tab) => !tab.pinned),
  ];
}

function insertAfterActive(
  tabs: ConversationTab[],
  tab: ConversationTab,
  activeTabId: string | null,
): ConversationTab[] {
  const activeIndex = tabs.findIndex((item) => item.id === activeTabId);
  const index = activeIndex >= 0 ? activeIndex + 1 : tabs.length;
  const next = [...tabs];
  next.splice(index, 0, tab);
  return next;
}

export const useConversationTabsStore = create<ConversationTabsState>(
  (set, get) => {
    const commit = (next: Partial<ConversationTabsState>) => {
      const normalized = next.tabs
        ? { ...next, tabs: normalizePinnedOrder(next.tabs) }
        : next;
      set(normalized);
      persistState(get());
    };
    return {
      ...loadState(),

      openConversation: (conversationId, title) => {
        const existing = get().tabs.find(
          (tab) => tab.conversationId === conversationId,
        );
        if (existing) {
          get().activateTab(existing.id);
          return existing.id;
        }
        if (get().tabs.length >= MAX_CONVERSATION_TABS) return null;
        const now = Date.now();
        const tab = newTab(
          conversationId,
          conversationId,
          title?.trim() || "对话",
          now,
        );
        const tabs = insertAfterActive(get().tabs, tab, get().activeTabId);
        const mru = [tab.id, ...get().mru.filter((id) => id !== tab.id)];
        commit({ tabs, activeTabId: tab.id, mru });
        return tab.id;
      },

      openDraft: () => {
        const existing = get().tabs.find((tab) => tab.conversationId === null);
        if (existing) {
          get().activateTab(existing.id);
          return existing.id;
        }
        if (get().tabs.length >= MAX_CONVERSATION_TABS) return null;
        const tab = newTab(DRAFT_TAB_ID, null, "新会话", Date.now());
        const tabs = insertAfterActive(get().tabs, tab, get().activeTabId);
        const mru = [tab.id, ...get().mru.filter((id) => id !== tab.id)];
        commit({ tabs, activeTabId: tab.id, mru });
        return tab.id;
      },

      activateTab: (id) => {
        const tab = get().tabs.find((item) => item.id === id);
        if (!tab) return;
        const now = Date.now();
        const tabs = get().tabs.map((item) =>
          item.id === id ? { ...item, lastActiveAt: now } : item,
        );
        const mru = [id, ...get().mru.filter((item) => item !== id)];
        commit({ tabs, activeTabId: id, mru });
      },

      closeTab: (id) => {
        const tab = get().tabs.find((item) => item.id === id);
        if (!tab) return null;
        const wasActive = get().activeTabId === id;
        const tabs = get().tabs.filter((item) => item.id !== id);
        const mru = get().mru.filter((item) => item !== id);
        const closedStack = [tab, ...get().closedStack].slice(
          0,
          MAX_CLOSED_TABS,
        );
        const nextActiveId = wasActive ? (mru[0] ?? null) : get().activeTabId;
        commit({ tabs, mru, closedStack, activeTabId: nextActiveId });
        return { closed: tab, nextActiveId, wasActive };
      },

      closeOthers: (id) => {
        const keep = get().tabs.find((item) => item.id === id);
        if (!keep) return [];
        const closed = get().tabs.filter(
          (item) => item.id !== id && !item.pinned,
        );
        if (closed.length === 0) return [];
        const kept = get().tabs.filter((item) => item.id === id || item.pinned);
        const closedStack = [...closed].reverse().concat(get().closedStack);
        commit({
          tabs: kept,
          activeTabId: id,
          mru: [
            id,
            ...get().mru.filter(
              (item) => item !== id && kept.some((tab) => tab.id === item),
            ),
          ],
          closedStack: closedStack.slice(0, MAX_CLOSED_TABS),
        });
        return closed;
      },

      closeLeft: (id) => {
        const index = get().tabs.findIndex((item) => item.id === id);
        if (index <= 0) return [];
        const closed = get()
          .tabs.slice(0, index)
          .filter((item) => !item.pinned);
        if (closed.length === 0) return [];
        const closedIds = new Set(closed.map((item) => item.id));
        const tabs = get().tabs.filter((item) => !closedIds.has(item.id));
        const ids = new Set(tabs.map((item) => item.id));
        const mru = get().mru.filter((item) => ids.has(item));
        const activeTabId =
          get().activeTabId && ids.has(get().activeTabId ?? "")
            ? get().activeTabId
            : id;
        const closedStack = [...closed].reverse().concat(get().closedStack);
        commit({
          tabs,
          mru,
          activeTabId,
          closedStack: closedStack.slice(0, MAX_CLOSED_TABS),
        });
        return closed;
      },

      closeRight: (id) => {
        const index = get().tabs.findIndex((item) => item.id === id);
        if (index < 0) return [];
        const closed = get()
          .tabs.slice(index + 1)
          .filter((item) => !item.pinned);
        if (closed.length === 0) return [];
        const closedIds = new Set(closed.map((item) => item.id));
        const tabs = get().tabs.filter((item) => !closedIds.has(item.id));
        const ids = new Set(tabs.map((item) => item.id));
        const mru = get().mru.filter((item) => ids.has(item));
        const activeTabId =
          get().activeTabId && ids.has(get().activeTabId ?? "")
            ? get().activeTabId
            : id;
        const closedStack = [...closed].reverse().concat(get().closedStack);
        commit({
          tabs,
          mru,
          activeTabId,
          closedStack: closedStack.slice(0, MAX_CLOSED_TABS),
        });
        return closed;
      },

      restoreClosed: () => {
        const closedStack = [...get().closedStack];
        while (closedStack.length > 0) {
          const tab = closedStack.shift();
          if (!tab) break;
          const existing = get().tabs.find(
            (item) =>
              item.id === tab.id ||
              (tab.conversationId !== null &&
                item.conversationId === tab.conversationId),
          );
          if (existing) {
            commit({ closedStack });
            get().activateTab(existing.id);
            return existing;
          }
          if (get().tabs.length >= MAX_CONVERSATION_TABS) {
            commit({ closedStack });
            return null;
          }
          const restored = { ...tab, lastActiveAt: Date.now() };
          const tabs = insertAfterActive(
            get().tabs,
            restored,
            get().activeTabId,
          );
          const mru = [
            restored.id,
            ...get().mru.filter((item) => item !== restored.id),
          ];
          commit({ tabs, activeTabId: restored.id, mru, closedStack });
          return restored;
        }
        return null;
      },

      reorderTabs: (fromId, toIndex) => {
        const tabs = [...get().tabs];
        const fromIndex = tabs.findIndex((item) => item.id === fromId);
        if (fromIndex < 0) return;
        const [moved] = tabs.splice(fromIndex, 1);
        if (!moved) return;
        const pinnedCount = tabs.filter((item) => item.pinned).length;
        const min = moved.pinned ? 0 : pinnedCount;
        const max = moved.pinned ? pinnedCount : tabs.length;
        const clamped = Math.max(min, Math.min(toIndex, max));
        tabs.splice(clamped, 0, moved);
        commit({ tabs });
      },

      togglePinned: (id) => {
        const tab = get().tabs.find((item) => item.id === id);
        if (!tab) return;
        const tabs = get().tabs.map((item) =>
          item.id === id ? { ...item, pinned: !item.pinned } : item,
        );
        commit({ tabs });
      },

      updateTab: (id, patch) => {
        const tabs = get().tabs.map((item) =>
          item.id === id ? { ...item, ...patch } : item,
        );
        commit({ tabs });
      },

      adoptDraft: (conversationId, title) => {
        const draft = get().tabs.find((item) => item.conversationId === null);
        if (!draft) {
          get().syncRoute(conversationId, title);
          return;
        }
        const existing = get().tabs.find(
          (item) => item.conversationId === conversationId,
        );
        if (existing) {
          const tabs = get().tabs.filter((item) => item.id !== draft.id);
          const mru = get().mru.filter((item) => item !== draft.id);
          commit({ tabs, mru, activeTabId: existing.id });
          get().activateTab(existing.id);
          return;
        }
        const adopted = newTab(
          conversationId,
          conversationId,
          title?.trim() || "对话",
          Date.now(),
        );
        const tabs = get().tabs.map((item) =>
          item.id === draft.id
            ? { ...adopted, createdAt: draft.createdAt, pinned: draft.pinned }
            : item,
        );
        const mru = [
          adopted.id,
          ...get().mru.filter(
            (item) => item !== draft.id && item !== adopted.id,
          ),
        ];
        commit({ tabs, activeTabId: adopted.id, mru });
      },

      syncRoute: (conversationId, title) => {
        if (conversationId) {
          const existing = get().tabs.find(
            (item) => item.conversationId === conversationId,
          );
          if (existing) {
            if (get().activeTabId !== existing.id)
              get().activateTab(existing.id);
            return;
          }
          get().openConversation(conversationId, title);
          return;
        }
        const existing = get().tabs.find(
          (item) => item.conversationId === null,
        );
        if (existing) {
          if (get().activeTabId !== existing.id) get().activateTab(existing.id);
          return;
        }
        get().openDraft();
      },

      removeConversation: (conversationId) => {
        const tab = get().tabs.find(
          (item) => item.conversationId === conversationId,
        );
        if (!tab) return null;
        const wasActive = get().activeTabId === tab.id;
        const tabs = get().tabs.filter((item) => item.id !== tab.id);
        const mru = get().mru.filter((item) => item !== tab.id);
        const nextActiveId = wasActive ? (mru[0] ?? null) : get().activeTabId;
        commit({ tabs, mru, activeTabId: nextActiveId });
        return { closed: tab, nextActiveId, wasActive };
      },

      reset: () => {
        commit({ tabs: [], activeTabId: null, mru: [], closedStack: [] });
      },
    };
  },
);

export function conversationTabPath(tab: ConversationTab): string {
  return tab.conversationId ? `/conversations/${tab.conversationId}` : "/";
}

export function switchConversationTabByDigit(
  digit: string,
  navigate: NavigateFunction,
): boolean {
  const index = Number(digit) - 1;
  if (!Number.isInteger(index) || index < 0) return false;
  const store = useConversationTabsStore.getState();
  const tab = store.tabs[index];
  if (!tab) return false;
  store.activateTab(tab.id);
  navigate(conversationTabPath(tab));
  return true;
}
