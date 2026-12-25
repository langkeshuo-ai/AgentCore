import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

import { discoverLocalSkills, skillMetadata } from "../local-skills-service";

let home = "";

function skill(root: string, folder: string, content: string) {
  const dir = join(home, root, "skills", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content, "utf8");
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agentcore-local-skills-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("discoverLocalSkills", () => {
  it("reads only direct SKILL.md metadata, merges duplicates and skips hidden or broken entries", async () => {
    const shared = [
      "---",
      "name: Demo Skill",
      "description: >-",
      "  Reads the",
      "  local folder.",
      "allowed-tools: Bash",
      "---",
      "# Body is never returned",
      "SECRET_BODY_MARKER",
    ].join("\n");
    skill(".claude", "demo", shared);
    skill(".agents", "demo-copy", shared);
    skill(".codex", "bare", "---\nname: Bare\ndescription: Plain\n---\nbody");
    skill(".claude", ".system", "---\nname: Hidden\n---");
    skill(".claude", "broken", "no frontmatter");
    skill(".codex", "oversized", `---\nname: Huge\n---\n${"x".repeat(70_000)}`);
    mkdirSync(join(home, ".claude", "skills", "empty-dir"), {
      recursive: true,
    });
    writeFileSync(join(home, ".claude", "skills", "not-a-folder"), "ignored");

    const result = await discoverLocalSkills(home);
    expect(result.scannedRoots).toBe(3);
    expect(result.skills).toEqual([
      {
        id: "codex:bare",
        name: "Bare",
        description: "Plain",
        sources: ["codex"],
      },
      {
        id: "claude:demo",
        name: "Demo Skill",
        description: "Reads the local folder.",
        sources: ["claude", "agents"],
      },
    ]);
    expect(result.skipped).toBe(3);
    expect(JSON.stringify(result)).not.toContain("SECRET_BODY_MARKER");
    expect(JSON.stringify(result)).not.toContain("allowed-tools");
  });

  it("is an honest empty snapshot when none of the three roots exist", async () => {
    await expect(discoverLocalSkills(home)).resolves.toEqual({
      skills: [],
      scannedRoots: 0,
      skipped: 0,
    });
  });

  it("falls back to the folder name when frontmatter omits name", () => {
    expect(
      skillMetadata("---\ndescription: Useful\n---\n", "my-skill"),
    ).toEqual({ name: "my-skill", description: "Useful" });
  });

  it("keeps every paragraph of a folded description", () => {
    const markdown = [
      "---",
      "name: two-paragraph",
      "description: >-",
      "  First paragraph.",
      "",
      "  Second paragraph.",
      "allowed-tools: Read",
      "---",
      "body",
    ].join("\n");
    expect(skillMetadata(markdown, "fallback")).toEqual({
      name: "two-paragraph",
      description: "First paragraph. Second paragraph.",
    });
  });

  it.runIf(process.env.AGENTCORE_LIVE_SKILLS === "1")(
    "reads the actual local skill roots without returning bodies",
    async () => {
      const result = await discoverLocalSkills();
      expect(result.scannedRoots).toBeGreaterThan(0);
      expect(result.skills.length).toBeGreaterThan(0);
      expect(Object.keys(result.skills[0])).toEqual([
        "id",
        "name",
        "description",
        "sources",
      ]);
      console.info(
        `[local-skills-live] roots=${result.scannedRoots} skills=${result.skills.length} skipped=${result.skipped}`,
      );
    },
  );
});
