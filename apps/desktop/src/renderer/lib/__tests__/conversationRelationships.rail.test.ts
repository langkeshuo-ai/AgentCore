import {
  listVisibleRailConversations,
  railHotkeySlots,
} from "@/lib/sidebarRailVisibility";
import type { Conversation } from "@/stores/conversation";
import { describe, expect, it } from "vitest";

function row(
  id: string,
  parentConversationId: string | null = null,
  folderId: string | null = null,
): Conversation {
  return {
    id,
    title: id,
    parentConversationId,
    folderId,
    updatedAt: "2026-12-07T00:00:00Z",
    messageCount: 0,
    lastMessagePreview: null,
  };
}

function visible(conversations: Conversation[], grouped = false) {
  return listVisibleRailConversations({
    conversations,
    ownedGroups: grouped
      ? [{ folder: { id: "project" }, convs: conversations }]
      : [],
    sharedGroups: [],
    expandedSections: { project: true },
    currentId: null,
    requiredIds: new Set(),
  });
}

describe("organization tree is also the keyboard rail order", () => {
  it.each(["bare", "pinned", "project"])(
    "keeps unsaved side chats out of %s hotkey slots",
    (zone) => {
      const rows = [
        { ...row("hidden"), sideChatOwnerId: "owner", sideChatSaved: false },
        { ...row("saved"), sideChatOwnerId: "owner", sideChatSaved: true },
        row("ordinary"),
      ].map((c) => ({
        ...c,
        pinned: zone === "pinned",
        folderId: zone === "project" ? "project" : null,
      }));
      const ordered = visible(rows, zone === "project");
      expect(ordered.map((c) => c.id)).toEqual(["saved", "ordinary"]);
      expect(railHotkeySlots(ordered).has("hidden")).toBe(false);
    },
  );
  it.each(["bare", "pinned", "project"])(
    "places a child after its parent in the %s zone",
    (zone) => {
      const rows = [row("child", "parent"), row("other"), row("parent")].map(
        (c) => ({
          ...c,
          pinned: zone === "pinned",
          folderId: zone === "project" ? "project" : null,
        }),
      );
      const ordered = visible(rows, zone === "project");
      expect(ordered.map((c) => c.id)).toEqual(["other", "parent", "child"]);
      expect(railHotkeySlots(ordered).get("child")).toBe(3);
    },
  );

  it("never loses a child when its parent is deleted, archived, or in another zone", () => {
    const ordered = visible([
      row("orphan", "missing"),
      { ...row("pinned-parent"), pinned: true },
      row("child", "pinned-parent"),
    ]);
    expect(ordered.map((c) => c.id)).toEqual([
      "pinned-parent",
      "orphan",
      "child",
    ]);
    expect(new Set(ordered.map((c) => c.id)).size).toBe(3);
  });

  it("renders every corrupted cycle row once rather than hiding or recursing forever", () => {
    expect(
      visible([row("a", "b"), row("b", "a")])
        .map((c) => c.id)
        .sort(),
    ).toEqual(["a", "b"]);
  });
});
