import {
  SIDE_CHAT_DELIVERY_ORIGIN,
  filterTimelineMessages,
  isSideChatMaterial,
} from "@/lib/sideChatMaterial";
import { describe, expect, it } from "vitest";

describe("side chat material filter", () => {
  it("自动同步资料消息不在聊天流里显示", () => {
    const messages = [
      { id: "u1", role: "user", origin: null },
      { id: "m1", role: "user", origin: SIDE_CHAT_DELIVERY_ORIGIN },
      { id: "a1", role: "assistant", origin: null },
    ];
    expect(isSideChatMaterial(messages[1])).toBe(true);
    expect(isSideChatMaterial(messages[0])).toBe(false);
    expect(
      filterTimelineMessages(messages, new Set()).map((m) => m.id),
    ).toEqual(["u1", "a1"]);
  });

  it("待发用户消息仍按 held 隐藏，助手消息不受影响", () => {
    const messages = [
      { id: "u1", role: "user", origin: null },
      { id: "u2", role: "user", origin: null },
      { id: "a1", role: "assistant", origin: null },
    ];
    expect(
      filterTimelineMessages(messages, new Set(["u2"])).map((m) => m.id),
    ).toEqual(["u1", "a1"]);
  });
});
