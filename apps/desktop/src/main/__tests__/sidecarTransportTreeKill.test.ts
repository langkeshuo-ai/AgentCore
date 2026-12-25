import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ appIsPackaged: true, appPath: "" }));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return h.appIsPackaged;
    },
    getAppPath: () => h.appPath,
    getPath: () => "/tmp",
    on: vi.fn(),
  },
  ipcMain: { handle: vi.fn() },
}));

import { spawnTransport } from "../sidecar/transport";

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** Grandchild: append a byte every 50ms — a frozen file means it stopped running. */
const GRANDCHILD_JS = `
const fs = require("node:fs");
const beat = process.argv[2];
setInterval(() => {
  try {
    fs.appendFileSync(beat, ".");
  } catch {}
}, 50);
`;

/** Child (the "sidecar"): emit an RPC-ish line, spawn a detached grandchild, hang. */
const CHILD_JS = `
const { spawn } = require("node:child_process");
const [grandScript, beat] = process.argv.slice(2);
const detached = process.platform === "win32";
spawn(process.execPath, [grandScript, beat], { stdio: "inherit", detached });
process.stdout.write("sidecar-ready\\n");
setInterval(() => {}, 1000);
`;

function beatSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

describe("spawnTransport close kills the process tree", () => {
  let dir: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sidecar-tree-kill-")));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("close() kills the grandchild too", async () => {
    const grandScript = join(dir, "grand.cjs");
    const childScript = join(dir, "child.cjs");
    const beat = join(dir, "beat.txt");
    await (await import("node:fs/promises")).writeFile(
      grandScript,
      GRANDCHILD_JS,
      "utf-8",
    );
    await (await import("node:fs/promises")).writeFile(
      childScript,
      CHILD_JS,
      "utf-8",
    );

    const transport = spawnTransport({
      cmd: process.execPath,
      args: [childScript, grandScript, beat],
      cwd: dir,
    });

    // Prove the grandchild is actually running so "it died" cannot pass vacuously.
    await vi.waitFor(() => expect(beatSize(beat)).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const aliveA = beatSize(beat);
    await sleep(300);
    expect(beatSize(beat)).toBeGreaterThan(aliveA);

    transport.close();

    // taskkill /T + SIGKILL is best-effort async: one last 50ms heartbeat can land
    // before the tree kill arrives, so wait out that window before sampling.
    await sleep(1_200);
    const afterKill = beatSize(beat);
    await sleep(800);
    expect(beatSize(beat)).toBe(afterKill);
  }, 30_000);
});
