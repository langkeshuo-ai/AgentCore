import { plainText } from "@/lib/inlineBody";
import { rewriteSelection } from "@/services/rewrite";

const INLINE_TOKEN_RE = /\uFFFC[AM]\d+\uFFFC/g;

export const PROMPT_ENHANCE_INSTRUCTION =
  "把这段用户发给 AI 的草稿改写为更清晰、具体、可执行的提示词：保留原意、约束与语言，补齐目标与输出要求，只输出改写后的文本，不要解释。";

/**
 * 用现有 assist/rewrite 接口增强输入框草稿（不新增后端契约）。
 * 空草稿返回 null；行内附件 / 点名 token 原样保留在改写文本末尾。
 */
export async function enhancePromptDraft(
  draft: string,
): Promise<string | null> {
  const selection = plainText(draft).trim();
  if (!selection) return null;
  const tokens = draft.match(INLINE_TOKEN_RE)?.join("") ?? "";
  const rewritten = (
    await rewriteSelection({
      selection,
      instruction: PROMPT_ENHANCE_INSTRUCTION,
    })
  ).trim();
  if (!rewritten) return null;
  return `${rewritten}${tokens}`;
}
