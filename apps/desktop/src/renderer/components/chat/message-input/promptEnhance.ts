import { plainText } from "@/lib/inlineBody";
import { rewriteSelection } from "@/services/rewrite";

const INLINE_TOKEN_RE = /\uFFFC[AM]\d+\uFFFC/g;

export const PROMPT_ENHANCE_INSTRUCTION =
  "你是提示词增强助手。请把用户的草稿改写为可直接发送给 AI 的高质量提示词：保留原意、事实、约束、语言和语气，不编造用户未提供的信息；明确任务目标、必要背景、输入材料、执行步骤、约束条件与期望输出格式；把含糊表述改成具体、可执行、可验收的要求；保留原有 @提及、附件、代码、命令、URL、数字和专有名词。只输出增强后的提示词正文，不要解释、不要加标题或代码围栏。";

export interface PromptEnhanceOptions {
  /** 用户通用规则，追加在内置指令之后；空串不追加。 */
  rules?: string;
  /** 当前会话最近消息的只读上下文，作为 rewriteSelection 的 contextBefore。 */
  context?: string;
  /** 当前会话 id：增强跟随该会话的模型。 */
  conversationId?: string;
  /** 新建会话（无 conversationId）时跟随输入框当前选中的模型。 */
  model?: {
    origin: "byok" | "platform" | "magpie";
    provider_id: string | null;
    model: string;
  };
}

export function buildPromptEnhanceInstruction(rules?: string): string {
  const extra = rules?.trim();
  return extra
    ? `${PROMPT_ENHANCE_INSTRUCTION}\n\n用户通用规则（必须遵守，且不得违反上面的输出约束）：\n${extra}`
    : PROMPT_ENHANCE_INSTRUCTION;
}

/** 只取最近几条消息，单条截断，避免把整段会话塞进增强请求。 */
export function buildPromptEnhanceContext(
  messages: readonly { role: string; content: string }[],
  maxMessages = 6,
  maxCharsPerMessage = 600,
): string {
  return messages
    .filter((message) => message.content.trim())
    .slice(-maxMessages)
    .map((message) => {
      const role = message.role === "user" ? "用户" : "助手";
      return `${role}：${message.content.trim().slice(0, maxCharsPerMessage)}`;
    })
    .join("\n\n");
}

/**
 * 用现有 assist/rewrite 接口增强输入框草稿（不新增后端契约）。
 * 空草稿返回 null；行内附件 / 点名 token 原样保留在改写文本末尾。
 */
export async function enhancePromptDraft(
  draft: string,
  options: PromptEnhanceOptions = {},
): Promise<string | null> {
  const selection = plainText(draft).trim();
  if (!selection) return null;
  const tokens = draft.match(INLINE_TOKEN_RE)?.join("") ?? "";
  const rewritten = (
    await rewriteSelection({
      selection,
      instruction: buildPromptEnhanceInstruction(options.rules),
      ...(options.context ? { contextBefore: options.context } : {}),
      ...(options.conversationId
        ? { conversationId: options.conversationId }
        : {}),
      ...(options.model ? { model: options.model } : {}),
    })
  ).trim();
  if (!rewritten) return null;
  return `${rewritten}${tokens}`;
}
