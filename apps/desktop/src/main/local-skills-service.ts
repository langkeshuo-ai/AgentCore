/** Fixed-root, bounded, metadata-only scan of local Claude/Codex/Agents skills. */

import type { Dirent } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
  LOCAL_SKILLS_CHANNELS,
  type LocalSkill,
  type LocalSkillSource,
  type LocalSkillsResult,
  type LocalSkillsSnapshot,
} from "@shared/local-skills-contract";
import { ipcMain } from "electron";

const ROOTS: readonly { source: LocalSkillSource; path: string }[] = [
  { source: "claude", path: ".claude/skills" },
  { source: "codex", path: ".codex/skills" },
  { source: "agents", path: ".agents/skills" },
];
const MAX_DIRS_PER_ROOT = 250;
const MAX_SKILLS = 300;
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_DESCRIPTION = 240;

function insideRoot(root: string, candidate: string): boolean {
  const norm = (value: string) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  return norm(candidate).startsWith(`${norm(root)}${sep}`);
}

function cleanScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed.at(-1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/** Only reads two frontmatter scalars; folded/literal blocks are capped by the file limit. */
export function skillMetadata(
  markdown: string,
  fallbackName: string,
): { name: string; description: string } | null {
  const clean = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(clean);
  if (!match) return null;
  const fields: Record<string, string> = {};
  const lines = match[1].split("\n");
  for (let i = 0; i < lines.length; i++) {
    const pair = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(lines[i]);
    if (!pair) continue;
    const key = pair[1];
    const value = pair[2];
    if (key !== "name" && key !== "description") continue;
    if (/^[>|][+-]?$/.test(value.trim())) {
      const block: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (next.trim() === "") {
          i += 1;
          block.push("");
          continue;
        }
        if (!/^[ \t]+\S/.test(next)) break;
        i += 1;
        block.push(next.trim());
      }
      fields[key] = value.trim().startsWith("|")
        ? block.join("\n")
        : block.join(" ");
    } else {
      fields[key] = cleanScalar(value);
    }
  }
  const name = (fields.name || fallbackName).replace(/\s+/g, " ").trim();
  const description = (fields.description || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DESCRIPTION);
  if (!name) return null;
  return { name, description };
}

export async function discoverLocalSkills(
  home = homedir(),
): Promise<LocalSkillsSnapshot> {
  const found = new Map<string, LocalSkill>();
  let scannedRoots = 0;
  let skipped = 0;
  for (const root of ROOTS) {
    let rootReal: string;
    try {
      rootReal = await realpath(join(home, root.path));
      if (!(await lstat(rootReal)).isDirectory()) continue;
    } catch {
      continue;
    }
    scannedRoots += 1;
    let entries: Dirent[];
    try {
      entries = await readdir(rootReal, { withFileTypes: true });
    } catch {
      skipped += 1;
      continue;
    }
    let visited = 0;
    for (const entry of entries) {
      if (visited >= MAX_DIRS_PER_ROOT || found.size >= MAX_SKILLS) break;
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      visited += 1;
      try {
        const folder = await realpath(join(rootReal, entry.name));
        if (!insideRoot(rootReal, folder)) {
          skipped += 1;
          continue;
        }
        const file = join(folder, "SKILL.md");
        const stat = await lstat(file);
        if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) {
          skipped += 1;
          continue;
        }
        const meta = skillMetadata(await readFile(file, "utf8"), entry.name);
        if (!meta) {
          skipped += 1;
          continue;
        }
        const key = `${meta.name}\0${meta.description}`;
        const existing = found.get(key);
        if (existing) {
          if (!existing.sources.includes(root.source)) {
            existing.sources.push(root.source);
          }
        } else {
          found.set(key, {
            id: `${root.source}:${entry.name}`,
            ...meta,
            sources: [root.source],
          });
        }
      } catch {
        skipped += 1;
      }
    }
  }
  return {
    skills: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)),
    scannedRoots,
    skipped,
  };
}

let registered = false;

export function registerLocalSkillsIpc(): void {
  if (registered) return;
  registered = true;
  ipcMain.handle(
    LOCAL_SKILLS_CHANNELS.list,
    async (): Promise<LocalSkillsResult> => {
      try {
        return { ok: true, data: await discoverLocalSkills() };
      } catch {
        return { ok: false, message: "读取本机技能失败，请重试。" };
      }
    },
  );
}
