// @ts-check
/**
 * 运行 stdlib-only 的 fetch 脚本（fetch_ripgrep.py / fetch_7zip.py）：它们只用标准库
 * 下载并校验二进制，不需要 server 项目依赖。解释器按确定性优先：已构建的内置解释器
 * → 已存在的 server venv → `uv run --no-project` 临时环境。禁止裸 `uv run`（会同步
 * 整个 server 项目，onnxruntime 等 wheel 的 ABI 矩阵会绑死一个下载脚本，且在干净
 * 机器上可能选错 CPython 版本，如 3.14 无 cp314 wheel）；也禁止系统 `python` 候选
 * （Windows 商店存根别名“存在但不可用”，会抛非 ENOENT 错误打死 fallthrough）。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** fetch 兜底解释器版本（与 bundle-sidecar 内置 CPython 同源，避免两处漂移）。 */
export const PYTHON_VERSION = "3.13";

/**
 * 候选解释器（纯函数，便于单测锁定顺序）：内置 → server venv → uv --no-project。
 * @param {{ bundledPy: string, serverDir: string, isWin: boolean, script: string,
 *           scriptArgs: string[], pythonVersion: string }} opts
 */
export function stdlibPythonCandidates({ bundledPy, serverDir, isWin, script, scriptArgs, pythonVersion }) {
  const candidates = [];
  if (existsSync(bundledPy)) candidates.push([bundledPy, [script, ...scriptArgs]]);
  const venvPy = isWin
    ? join(serverDir, ".venv", "Scripts", "python.exe")
    : join(serverDir, ".venv", "bin", "python");
  if (existsSync(venvPy)) candidates.push([venvPy, [script, ...scriptArgs]]);
  candidates.push([
    "uv",
    ["run", "--no-project", "--python", pythonVersion, "python", script, ...scriptArgs],
  ]);
  return candidates;
}

/**
 * 按候选顺序执行；仅 ENOENT（命令不存在）换下一个，其余失败原样抛出（不吞脚本真失败）。
 * @param {{ bundledPy: string, serverDir: string, isWin: boolean, script: string,
 *           scriptArgs: string[], pythonVersion: string, cwd?: string,
 *           run?: (cmd: string, args: string[], opts?: Record<string, unknown>) => void }} opts
 */
export function runStdlibScript({ run, cwd, ...candOpts }) {
  const exec = run ?? ((cmd, args, opts = {}) => {
    console.log(`$ ${cmd} ${args.join(" ")}`);
    execFileSync(cmd, args, { stdio: "inherit", ...opts });
  });
  let lastErr;
  for (const [cmd, args] of stdlibPythonCandidates(candOpts)) {
    try {
      exec(cmd, args, cwd ? { cwd } : {});
      return;
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("无可用 Python 解释器运行 stdlib 脚本");
}
