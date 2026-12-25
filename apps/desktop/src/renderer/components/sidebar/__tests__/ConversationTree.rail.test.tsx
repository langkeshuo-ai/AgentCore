// @vitest-environment jsdom
import type { Conversation } from "@/stores/conversation";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  conversations: [] as Conversation[],
  grouped: false,
  required: new Set<string>(),
}));
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => state.conversations,
}));
vi.mock("@/hooks/useWorkspaceGroups", () => ({
  useWorkspaceGroups: () =>
    state.grouped
      ? [
          {
            folder: { id: "project", name: "项目", mode: "local" },
            convs: state.conversations,
          },
        ]
      : [],
  useSharedWithMeWorkspaceGroups: () => [],
}));
vi.mock("@/stores/aiAttention", () => ({
  useRequiredConversationIds: () => state.required,
}));
vi.mock("@/stores/conversation", () => ({
  useConversationStore: (
    selector: (value: { currentConversationId: null }) => unknown,
  ) => selector({ currentConversationId: null }),
}));
vi.mock("@/stores/sidebar", () => ({
  useSidebarStore: (
    selector: (value: {
      expandedSections: Record<string, boolean>;
      setSection: () => void;
    }) => unknown,
  ) => selector({ expandedSections: { project: true }, setSection: () => {} }),
}));
vi.mock("../ConversationItem", () => ({
  ConversationItem: ({ conversation }: { conversation: Conversation }) => (
    <button type="button" data-testid="conversation-row">
      {conversation.id}
    </button>
  ),
}));
vi.mock("../WorkspaceGroupHeader", () => ({
  WorkspaceGroupHeader: () => <div>项目</div>,
}));
vi.mock("../useFolderGroupReorder", () => ({
  useFolderGroupReorder: () => ({
    getItemProps: () => ({}),
    draggingId: null,
    overId: null,
    place: null,
    dragPreview: null,
  }),
}));

import { PinnedConversations } from "../PinnedConversations";
import { RecentConversations } from "../RecentConversations";
import { WorkspaceGroups } from "../WorkspaceGroups";

afterEach(() => {
  cleanup();
  state.conversations = [];
  state.grouped = false;
  state.required.clear();
});

describe("rendered organization rows", () => {
  it.each(["bare", "pinned", "project"])(
    "hides an unsaved side chat in %s but keeps the saved ID",
    (zone) => {
      state.grouped = zone === "project";
      state.conversations = [
        { id: "hidden", sideChatOwnerId: "main", sideChatSaved: false },
        { id: "saved", sideChatOwnerId: "main", sideChatSaved: true },
        { id: "ordinary" },
      ].map((row) => ({
        ...row,
        title: row.id,
        updatedAt: "2026-12-07T00:00:00Z",
        messageCount: 0,
        lastMessagePreview: null,
        pinned: zone === "pinned",
        folderId: state.grouped ? "project" : null,
      }));
      render(
        <MemoryRouter>
          {zone === "bare" ? (
            <RecentConversations />
          ) : zone === "pinned" ? (
            <PinnedConversations />
          ) : (
            <WorkspaceGroups />
          )}
        </MemoryRouter>,
      );
      expect(
        screen
          .getAllByTestId("conversation-row")
          .map((node) => node.textContent),
      ).toEqual(["saved", "ordinary"]);
    },
  );
  it.each(["bare", "pinned", "project"])(
    "uses parent-first order and indentation in %s",
    (zone) => {
      state.grouped = zone === "project";
      state.conversations = [
        { id: "child", parentConversationId: "parent" },
        { id: "other" },
        { id: "parent" },
      ].map((row) => ({
        ...row,
        title: row.id,
        updatedAt: "2026-12-07T00:00:00Z",
        messageCount: 0,
        lastMessagePreview: null,
        pinned: zone === "pinned",
        folderId: state.grouped ? "project" : null,
      }));
      render(
        <MemoryRouter>
          {zone === "bare" ? (
            <RecentConversations />
          ) : zone === "pinned" ? (
            <PinnedConversations />
          ) : (
            <WorkspaceGroups />
          )}
        </MemoryRouter>,
      );
      const rows = screen.getAllByTestId("conversation-row");
      expect(rows.map((node) => node.textContent)).toEqual([
        "other",
        "parent",
        "child",
      ]);
      expect(rows[2]?.parentElement?.style.paddingInlineStart).toBe("12px");
      expect(rows[1]?.parentElement?.style.paddingInlineStart).toBe("0px");
    },
  );
});
