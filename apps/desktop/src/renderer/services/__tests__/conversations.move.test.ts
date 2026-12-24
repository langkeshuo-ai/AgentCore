import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ patch: vi.fn() }));

vi.mock("@/services/api", () => ({
  BASE_URL: "http://test",
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), patch: mocks.patch },
}));

import { moveConversation } from "@/services/conversations";

const row = {
  id: "c1",
  title: "已经开始的对话",
  updated_at: "2026-08-01T00:00:00Z",
  created_at: "2026-08-01T00:00:00Z",
  message_count: 0,
  folder_id: "f-target",
};

beforeEach(() => vi.clearAllMocks());

describe("moveConversation service", () => {
  it("PATCHes the folder_id on the conversation and maps the returned row", async () => {
    mocks.patch.mockResolvedValue(row);
    const moved = await moveConversation("c1", "f-target");
    expect(mocks.patch).toHaveBeenCalledWith("/v1/conversations/c1", {
      folder_id: "f-target",
    });
    expect(moved).toMatchObject({ id: "c1", folderId: "f-target" });
  });

  it("sends explicit null to move back to quick chat", async () => {
    mocks.patch.mockResolvedValue({ ...row, folder_id: null });
    const moved = await moveConversation("c1", null);
    expect(mocks.patch).toHaveBeenCalledWith("/v1/conversations/c1", {
      folder_id: null,
    });
    expect(moved.folderId).toBeNull();
  });
});
