import { beforeEach, describe, expect, it } from "vitest";
// @vitest-environment jsdom
import * as views from "../sideChatViews";
import { conversationUiSet } from "../uiStorage";

beforeEach(() => window.localStorage.clear());

describe("persistent side chat view references", () => {
  it("recovers the same IDs from local UI storage, isolated by account and owner", async () => {
    expect(views).toHaveProperty("writeSideChatViews", expect.any(Function));
    views.writeSideChatViews("a", "owner-1", ["side-1", "side-1", "side-2"]);
    views.writeSideChatViews("b", "owner-1", ["side-b"]);
    views.writeSideChatViews("a", "owner-2", ["side-other"]);
    expect(views.readSideChatViews("a", "owner-1")).toEqual([
      "side-1",
      "side-2",
    ]);
    expect(views.readSideChatViews("b", "owner-1")).toEqual(["side-b"]);
    expect(views.readSideChatViews("a", "owner-2")).toEqual(["side-other"]);
    expect(views.readSideChatViews("absent", "owner-1")).toEqual([]);
    const reloaded = await import("../sideChatViews");
    expect(reloaded.readSideChatViews("a", "owner-1")).toEqual([
      "side-1",
      "side-2",
    ]);
    views.writeSideChatViews("a", "owner-1", []);
    expect(views.readSideChatViews("a", "owner-1")).toEqual([]);
  });

  it("ignores malformed local data instead of manufacturing draft or owner IDs", () => {
    expect(views).toHaveProperty("readSideChatViews", expect.any(Function));
    conversationUiSet("owner", "side-chat-views:a", [
      null,
      "",
      7,
      "side",
      "side",
    ]);
    expect(views.readSideChatViews("a", "owner")).toEqual(["side"]);
    conversationUiSet("owner", "side-chat-views:a", { id: "not-an-array" });
    expect(views.readSideChatViews("a", "owner")).toEqual([]);
  });
});
