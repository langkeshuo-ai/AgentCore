/**
 * stdlib fetch 脚本的解释器选取契约（scripts/stdlib-python.mjs）：
 * 内置解释器 → 已有 server venv → `uv run --no-project`；禁止裸 `uv run`
 * （会同步整个 server 项目）与系统 python 候选（Windows 商店存根会打死 fallthrough）。
 * 原 bug 的回归特征：干净机器上经裸 `uv run` 同步出 `apps/server/.venv` 且因
 * CPython 版本不匹配在 onnxruntime wheel 上失败。
 */
// @ts-ignore -- 纯 .mjs 无类型声明，vitest 运行时直接导入
import { runStdlibScript, stdlibPythonCandidates } from "../../../scripts/stdlib-python.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "../../..");
// 存在的任意文件充当“内置解释器”替身（候选构建只做 existsSync）。
const existingFile = join(desktopDir, "package.json");
const missingBundled = join(desktopDir, "no-such-python.exe");
const fakeServerDir = mkdtempSync(join(tmpdir(), "stdlib-fetch-"));

type CandidateCommand = [string, ...string[]];

function candidates(bundledPy: string): CandidateCommand[] {
  return stdlibPythonCandidates({
    bundledPy,
    serverDir: fakeServerDir,
    isWin: process.platform === "win32",
    script: "fetch_ripgrep.py",
    scriptArgs: ["--install-desktop"],
    pythonVersion: "3.13",
  }) as CandidateCommand[];
}

describe("stdlib fetch interpreter candidates", () => {
  it("prefers bundled python, then uv --no-project; never bare uv run or system python", () => {
    const cmds = candidates(existingFile);
    expect(cmds[0][0]).toBe(existingFile);
    const uv = cmds[cmds.length - 1];
    expect(uv[0]).toBe("uv");
    expect(uv[1]).toEqual(
      expect.arrayContaining(["run", "--no-project", "--python", "3.13", "python"]),
    );
    expect(cmds.map(([cmd]) => cmd)).not.toContain(
      process.platform === "win32" ? "python" : "python3",
    );
  });

  it("falls back to uv --no-project when bundled python is absent", () => {
    const cmds = candidates(missingBundled);
    expect(cmds.map(([cmd]) => cmd)).toEqual(["uv"]);
  });

  it("falls through only on ENOENT, propagates real script failures", () => {
    let calls = 0;
    runStdlibScript({
      bundledPy: existingFile,
      serverDir: fakeServerDir,
      isWin: process.platform === "win32",
      script: "fetch_ripgrep.py",
      scriptArgs: ["--install-desktop"],
      pythonVersion: "3.13",
      run: () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    });
    expect(calls).toBe(2);

    expect(() =>
      runStdlibScript({
        bundledPy: existingFile,
        serverDir: fakeServerDir,
        isWin: process.platform === "win32",
        script: "fetch_ripgrep.py",
        scriptArgs: ["--install-desktop"],
        pythonVersion: "3.13",
        run: () => {
          throw Object.assign(new Error("script failed"), { status: 1 });
        },
      }),
    ).toThrow("script failed");
  });
});
