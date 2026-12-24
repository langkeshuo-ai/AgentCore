import { rewriteSelection } from "@/services/rewrite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROMPT_ENHANCE_INSTRUCTION,
  buildPromptEnhanceContext,
  enhancePromptDraft,
} from "../promptEnhance";

vi.mock("@/services/rewrite", () => ({ rewriteSelection: vi.fn() }));

const rewrite = vi.mocked(rewriteSelection);

beforeEach(() => {
  rewrite.mockReset();
});

describe("enhancePromptDraft", () => {
  it("returns null for blank drafts without calling the service", async () => {
    expect(await enhancePromptDraft("   ")).toBeNull();
    expect(rewrite).not.toHaveBeenCalled();
  });

  it("uses a strict instruction that preserves facts and output format", () => {
    expect(PROMPT_ENHANCE_INSTRUCTION).toContain("不编造");
    expect(PROMPT_ENHANCE_INSTRUCTION).toContain("只输出");
    expect(PROMPT_ENHANCE_INSTRUCTION).toContain("期望输出格式");
  });

  it("reuses rewriteSelection with the enhancement instruction", async () => {
    rewrite.mockResolvedValue("  更清晰的提示词  ");
    expect(await enhancePromptDraft("写个总结")).toBe("更清晰的提示词");
    expect(rewrite).toHaveBeenCalledWith({
      selection: "写个总结",
      instruction: PROMPT_ENHANCE_INSTRUCTION,
    });
  });

  it("appends user general rules to the built-in instruction", async () => {
    rewrite.mockResolvedValue("改写");
    await enhancePromptDraft("草稿", { rules: "始终用中文" });
    expect(rewrite).toHaveBeenCalledWith({
      selection: "草稿",
      instruction: expect.stringContaining("用户通用规则（必须遵守"),
    });
  });

  it("passes recent conversation context as contextBefore", async () => {
    rewrite.mockResolvedValue("改写");
    const context = buildPromptEnhanceContext([
      { role: "user", content: "之前的用户消息" },
      { role: "assistant", content: "之前的助手消息" },
    ]);
    await enhancePromptDraft("草稿", { context });
    expect(rewrite).toHaveBeenCalledWith({
      selection: "草稿",
      instruction: PROMPT_ENHANCE_INSTRUCTION,
      contextBefore: "用户：之前的用户消息\n\n助手：之前的助手消息",
    });
  });

  it("limits context to the latest messages and trims long content", () => {
    const context = buildPromptEnhanceContext(
      Array.from({ length: 8 }, (_, i) => ({
        role: "user",
        content: `m${i}`,
      })),
      2,
      3,
    );
    expect(context).toBe("用户：m6\n\n用户：m7");
  });

  it("keeps inline attachment/mention tokens after the rewritten text", async () => {
    rewrite.mockResolvedValue("改写");
    const token = "\uFFFC" + "A0" + "\uFFFC";
    expect(await enhancePromptDraft(`看看${token}`)).toBe(`改写${token}`);
    expect(rewrite).toHaveBeenCalledWith(
      expect.objectContaining({ selection: "看看" }),
    );
  });

  it("returns null when the service returns blank text", async () => {
    rewrite.mockResolvedValue("   ");
    expect(await enhancePromptDraft("草稿")).toBeNull();
  });

  it("propagates service errors", async () => {
    const err = new Error("LLM_KEY_REQUIRED");
    rewrite.mockRejectedValue(err);
    await expect(enhancePromptDraft("草稿")).rejects.toBe(err);
  });
});
