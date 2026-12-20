// @vitest-environment jsdom
import { useMoveConversation } from "@/hooks/useConversations";
import {
  getConversations,
  patchConversationCache,
} from "@/hooks/useConversations";
import { queryClient } from "@/lib/queryClient";
import { conversationKeys, workspaceKeys } from "@/lib/queryKeys";
import type { Conversation } from "@/stores/conversation";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiMove: vi.fn() }));

vi.mock("@/services/conversations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/conversations")>();
  return { ...actual, moveConversation: mocks.apiMove };
});

const conv: Conversation = {
  id: "c1",
  title: "已开始的对话",
  updatedAt: "2026-08-01T00:00:00Z",
  messageCount: 1,
  lastMessagePreview: "预览",
  folderId: null,
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  queryClient.clear();
  mocks.apiMove.mockReset();
  queryClient.setQueryData(conversationKeys.grouped, {
    folders: [],
    conversations: [{ ...conv }],
  });
});

afterEach(() => vi.restoreAllMocks());

describe("useMoveConversation", () => {
  it("patches cached membership only after server success and refreshes workspaces", async () => {
    mocks.apiMove.mockResolvedValue({ ...conv, folderId: "f-target" });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useMoveConversation(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "c1", folderId: "f-target" });
    });

    expect(mocks.apiMove).toHaveBeenCalledWith("c1", "f-target");
    expect(getConversations()[0]).toMatchObject({
      id: "c1",
      folderId: "f-target",
      title: "已开始的对话",
      messageCount: 1,
      lastMessagePreview: "预览",
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceKeys.list });
  });

  it("keeps the old membership when the server refuses the move", async () => {
    mocks.apiMove.mockRejectedValue(new Error("只有对话创建者可以移动对话"));
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useMoveConversation(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ id: "c1", folderId: "f-target" }),
      ).rejects.toThrow("只有对话创建者可以移动对话");
    });

    expect(getConversations()[0].folderId).toBeNull();
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: workspaceKeys.list,
    });
  });

  it("does not invent a cache row for an unlisted conversation", async () => {
    mocks.apiMove.mockResolvedValue({
      ...conv,
      id: "other",
      folderId: "f-target",
    });
    const { result } = renderHook(() => useMoveConversation(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ id: "other", folderId: "f-target" });
    });
    expect(getConversations().map((c) => c.id)).toEqual(["c1"]);
    patchConversationCache("missing", { folderId: "f-target" });
    expect(getConversations()[0].folderId).toBeNull();
  });
});
