// @vitest-environment jsdom
import { useBesideHydrate } from "@/components/chat/ConversationSplitView";
import { toMessage } from "@/services/messages";
import {
  beginLocalConversationStream,
  hasLocalConversationStream,
  resetStreamOwnershipForTests,
} from "@/services/turns/streamOwnership";
import { getRuntime, useConversationStore } from "@/stores/conversation";
import { useInteractionStore } from "@/stores/interactions";
import { usePausedTurnStore } from "@/stores/pausedTurns";
import type { SidecarRecoveryResponse } from "@shared/sidecar-contract";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/chat/ChatView", () => ({ ChatView: () => null }));
vi.mock("@/components/layout/SidePanelToggle", () => ({
  SidePanelToggle: () => null,
}));
vi.mock("@/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useConversations")>()),
  useConversations: () => [],
}));
const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("@/services/api", () => ({ api: { get: apiGet } }));

const CID = "beside-recovery";
const staleWindow = [
  {
    id: "u-delivery",
    conversation_id: CID,
    role: "user" as const,
    content: "quoted material",
    reasoning_content: null,
    trace_id: "a".repeat(32),
    created_at: "2026-12-07T00:00:00Z",
  },
  {
    id: "a-delivery",
    conversation_id: CID,
    role: "assistant" as const,
    content: "",
    reasoning_content: null,
    trace_id: "a".repeat(32),
    status: "running" as const,
    runs: null,
    created_at: "2026-12-07T00:00:01Z",
  },
];
const recovered: SidecarRecoveryResponse = {
  liveRunning: false,
  paused: [],
  unsynced: [
    {
      user_message_id: "u-delivery",
      user_message: "quoted material",
      message_id: "a-delivery",
      trace_id: "a".repeat(32),
      phase: "ready",
      updated_at: 1796601602,
      content: "durable sidecar answer",
      reasoning_content: null,
      citations: [],
      runs: { events: [], finish_reason: "stop" },
      finish_reason: "stop",
      input_tokens: 1,
      output_tokens: 2,
      reasoning_tokens: 0,
      cache_hit_tokens: 0,
      cache_miss_tokens: 0,
    },
  ],
};

beforeEach(() => {
  useConversationStore.setState({ currentConversationId: null, byId: {} });
  useConversationStore.getState().switchConversation("main");
  usePausedTurnStore.getState().clear();
  useInteractionStore.getState().clear();
  resetStreamOwnershipForTests();
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path === `/v1/conversations/${CID}/messages`) {
      return {
        data: staleWindow,
        total: 2,
        has_more_before: false,
        has_more_after: false,
        memory_updates: [],
      };
    }
    if (path === `/v1/conversations/${CID}/recovery`) {
      return { live_running: false, paused: [], pending_interactions: [] };
    }
    throw new Error(`Unexpected test HTTP path: ${path}`);
  });
  vi.stubGlobal("__WEB__", false);
  vi.stubGlobal("sidecarApi", { recovery: async () => recovered });
});

afterEach(() => {
  cleanup();
  resetStreamOwnershipForTests();
  vi.unstubAllGlobals();
});

function seedWarmPane() {
  const store = useConversationStore.getState();
  store.ensureResidentSlice(CID);
  store.setMessageWindow(
    staleWindow.map(toMessage),
    {
      hasMoreBefore: false,
      hasMoreAfter: false,
    },
    CID,
  );
}

describe("beside pane recovery without changing main focus", () => {
  it.each(["cold", "warm"])(
    "projects durable local result into a %s pane",
    async (kind) => {
      if (kind === "warm") seedWarmPane();
      const { result } = renderHook(() => useBesideHydrate(CID, true));
      await waitFor(() => {
        expect(getRuntime(CID).messages.at(-1)?.content).toBe(
          "durable sidecar answer",
        );
      });
      expect(result.current.phase).toBe("ready");
      expect(useConversationStore.getState().currentConversationId).toBe(
        "main",
      );
      expect(getRuntime(CID).messages.map((row) => row.id)).toEqual([
        "u-delivery",
        "a-delivery",
      ]);
      expect(getRuntime(CID).messages.at(-1)).toMatchObject({
        status: "complete",
        isStreaming: false,
      });
    },
  );

  it("does not overwrite a pane's existing local stream", async () => {
    seedWarmPane();
    const release = beginLocalConversationStream(CID);
    try {
      renderHook(() => useBesideHydrate(CID, true));
      await act(async () => {});
      expect(getRuntime(CID).messages.at(-1)?.content).toBe("");
      expect(hasLocalConversationStream(CID)).toBe(true);
      expect(useConversationStore.getState().currentConversationId).toBe(
        "main",
      );
    } finally {
      release();
    }
  });

  it("does not project a late recovery after unmount", async () => {
    let resolve!: (value: SidecarRecoveryResponse) => void;
    vi.stubGlobal("sidecarApi", {
      recovery: () =>
        new Promise<SidecarRecoveryResponse>((done) => {
          resolve = done;
        }),
    });
    const { unmount } = renderHook(() => useBesideHydrate(CID, true));
    await waitFor(() => expect(getRuntime(CID).messages).toHaveLength(2));
    unmount();
    await act(async () => resolve(recovered));
    expect(getRuntime(CID).messages.at(-1)?.content).toBe("");
    expect(useConversationStore.getState().currentConversationId).toBe("main");
  });
});
