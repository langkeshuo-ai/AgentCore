import { create } from "zustand";

export type OrchestrationRecoveryAction = "retry" | "continue";

export type OrchestrationRecoveryEntry = {
  busy: OrchestrationRecoveryAction | null;
  error: string | null;
};

/** Stable key per failed turn: anchored on the user message so regenerate
 * (which mints a new assistant bubble) keeps the same in-flight/error state. */
export function orchestrationRecoveryKey(
  conversationId: string,
  anchorId: string,
): string {
  return `${conversationId}:${anchorId}`;
}

interface OrchestrationRecoveryState {
  byKey: Record<string, OrchestrationRecoveryEntry>;
  /**
   * Mark an action in flight. Returns false when another recovery action is
   * already running for this turn (防重复点击).
   */
  begin: (key: string, action: OrchestrationRecoveryAction) => boolean;
  /** Clear busy; a non-empty `error` keeps a failure hint until the next try. */
  finish: (key: string, error?: string | null) => void;
  clear: (key: string) => void;
  /** Drop every entry for a conversation (logout / conversation reset). */
  clearConversation: (conversationId: string) => void;
}

export const useOrchestrationRecoveryStore = create<OrchestrationRecoveryState>(
  (set) => ({
    byKey: {},

    begin: (key, action) => {
      let started = false;
      set((state) => {
        if (state.byKey[key]?.busy) return state;
        started = true;
        return {
          byKey: {
            ...state.byKey,
            [key]: { busy: action, error: null },
          },
        };
      });
      return started;
    },

    finish: (key, error) =>
      set((state) => {
        if (!state.byKey[key]) return state;
        const byKey = { ...state.byKey };
        if (error) {
          byKey[key] = { busy: null, error };
        } else {
          delete byKey[key];
        }
        return { byKey };
      }),

    clear: (key) =>
      set((state) => {
        if (!state.byKey[key]) return state;
        const byKey = { ...state.byKey };
        delete byKey[key];
        return { byKey };
      }),

    clearConversation: (conversationId) =>
      set((state) => {
        const prefix = `${conversationId}:`;
        const byKey: Record<string, OrchestrationRecoveryEntry> = {};
        let changed = false;
        for (const [key, entry] of Object.entries(state.byKey)) {
          if (key.startsWith(prefix)) {
            changed = true;
            continue;
          }
          byKey[key] = entry;
        }
        return changed ? { byKey } : state;
      }),
  }),
);
