import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("local runtime ACL environment", () => {
  it(
    "pins Windows PowerShell 5.1 modules when launched with a PowerShell 7 module path",
    { timeout: 60_000 },
    () => {
      if (process.platform !== "win32") return;
      const path = mkdtempSync(join(tmpdir(), "agentcore-acl-env-"));
      roots.push(path);
      const profileModule = join(
        process.cwd(),
        "src",
        "main",
        "local-runtime",
        "profile.ts",
      );
      const runner = join(
        process.cwd(),
        "node_modules",
        "tsx",
        "dist",
        "cli.mjs",
      );
      // Run outside the Vitest worker so the child environment and PowerShell
      // module autoloading match a real Node/Electron launch.
      execFileSync(
        process.execPath,
        [
          runner,
          "-e",
          `import { protectDirectory } from ${JSON.stringify(profileModule)}; protectDirectory(${JSON.stringify(path)});`,
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
          },
          stdio: "pipe",
          timeout: 60_000,
        },
      );
    },
  );
});
