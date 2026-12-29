// @ts-check
/**
 * 为本机平台拉取内嵌 ripgrep（产品 AI grep）。
 *
 * 产物：
 * - `apps/desktop/resources/rg/rg[.exe]`（gitignore）：主进程 opGrep 与 sidecar 共用
 * - `apps/server/bin/rg[.exe]`：仅 pytest / 本地 API；sidecar 不读这里
 *
 * 也可直接：`python apps/server/scripts/fetch_ripgrep.py --install-desktop`
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PYTHON_VERSION, runStdlibScript } from "./stdlib-python.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const serverDir = resolve(desktopDir, "..", "server");
const fetchScript = join(serverDir, "scripts", "fetch_ripgrep.py");
const isWin = process.platform === "win32";

// fetch_ripgrep.py 是 stdlib-only，解释器选取统一走 scripts/stdlib-python.mjs。
function runPython(scriptArgs) {
  runStdlibScript({
    bundledPy: join(
      desktopDir,
      "resources",
      "sidecar",
      "python",
      isWin ? "python.exe" : join("bin", "python3"),
    ),
    serverDir,
    isWin,
    script: fetchScript,
    scriptArgs,
    pythonVersion: PYTHON_VERSION,
    cwd: serverDir,
  });
}

function main() {
  if (!existsSync(fetchScript)) {
    throw new Error(`missing ${fetchScript}`);
  }
  runPython(["--install-desktop"]);
  runPython(["--install-server"]);
}

main();
