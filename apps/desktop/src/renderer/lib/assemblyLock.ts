/** Official recipes are catalogs, not editors. 极简 is picked in the composer. */

export const OFFICIAL_STANDARD_READONLY =
  "「标准」是只读官方模板。要改工具、信封或内置技能，请新建自己的方案；新方案从标准开始。";
export const OFFICIAL_FULL_READONLY =
  "「完整」是只读官方模板。要改工具、信封或内置技能，请新建自己的方案；新方案从标准开始，不复制完整配置。";
export const OFFICIAL_CHAT_READONLY =
  "这场只聊天，不能改工具、信封或内置技能。要配置，请新建自己的方案（从标准开始）。";

const PICKER_BLURB: Record<string, string> = {
  standard: "能改文件、跑命令、上网。",
  full: "含浏览器、辩论、搜旧对话。",
  chat: "这场只聊天。",
};

export function assemblyPickerBlurb(
  recipe: string | null | undefined,
): string | undefined {
  if (!recipe) return undefined;
  return PICKER_BLURB[recipe];
}

export function officialHint(
  profile:
    | {
        kind?: string;
        recipe?: string | null;
      }
    | null
    | undefined,
): string | null {
  if (profile?.kind !== "system") return null;
  if (profile.recipe === "chat") return OFFICIAL_CHAT_READONLY;
  if (profile.recipe === "full") return OFFICIAL_FULL_READONLY;
  return OFFICIAL_STANDARD_READONLY;
}

export function isToolboxCapsule(row: {
  kind?: string;
  recipe?: string | null;
}): boolean {
  if (row.kind === "user") return true;
  return row.kind === "system" && row.recipe !== "chat";
}

export function assemblyIsOfficial(
  profile: { kind?: string } | null | undefined,
): boolean {
  return profile?.kind === "system";
}

/** 极简目录：这场只聊天，输入区「统筹」没有下一步。 */
export function assemblyIsChatOnly(
  profile: { recipe?: string | null } | null | undefined,
): boolean {
  return profile?.recipe === "chat";
}
