/** Read-only discovery of user-installed SKILL.md files; never executes or writes them. */

export const LOCAL_SKILLS_CHANNELS = {
  list: "localSkills:list",
} as const;

export type LocalSkillSource = "claude" | "codex" | "agents";

export interface LocalSkill {
  id: string;
  name: string;
  description: string;
  sources: LocalSkillSource[];
}

export interface LocalSkillsSnapshot {
  skills: LocalSkill[];
  scannedRoots: number;
  skipped: number;
}

export type LocalSkillsResult =
  | { ok: true; data: LocalSkillsSnapshot }
  | { ok: false; message: string };

export interface LocalSkillsApi {
  list(): Promise<LocalSkillsResult>;
}
