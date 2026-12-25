import { rewriteSelection } from "@/services/rewrite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROMPT_ENHANCE_INSTRUCTION,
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

  it("reuses rewriteSelection with the enhancement instruction", async () => {
    rewrite.mockResolvedValue("  更清晰的提示词  ");
    expect(await enhancePromptDraft("写个总结")).toBe("更清晰的提示词");
    expect(rewrite).toHaveBeenCalledWith({
      selection: "写个总结",
      instruction: PROMPT_ENHANCE_INSTRUCTION,
    });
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
