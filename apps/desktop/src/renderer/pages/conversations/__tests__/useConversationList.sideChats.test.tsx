// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => [
    {
      id: "hidden",
      title: "隐藏",
      sideChatOwnerId: "owner",
      sideChatSaved: false,
      folderId: null,
    },
    {
      id: "saved",
      title: "已保存",
      sideChatOwnerId: "owner",
      sideChatSaved: true,
      folderId: null,
    },
    { id: "ordinary", title: "普通", folderId: null },
  ],
  useArchivedConversations: () => ({ data: [] }),
  useConversationTrash: () => ({ data: { items: [], total: 0 } }),
  useGroupedConversationsSettled: () => true,
}));
vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => [],
  useFolderTrash: () => ({ data: { items: [], total: 0 } }),
}));

import { ALL_KEY } from "../constants";
import { useConversationList } from "../useConversationList";

describe("management index side chat visibility", () => {
  it("excludes unsaved side chats from the list and live counts without removing metadata", () => {
    const { result } = renderHook(() => useConversationList(ALL_KEY, []));
    expect(result.current.list.map((row) => row.id)).toEqual([
      "saved",
      "ordinary",
    ]);
    expect(result.current.conversations.map((row) => row.id)).toEqual([
      "saved",
      "ordinary",
    ]);
    expect(result.current.counts.ungrouped).toBe(2);
  });
});
