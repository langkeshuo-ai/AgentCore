import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";

export async function defaultValidateWorkspace(cwd: string): Promise<void> {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) {
    throw new Error("工作区必须是绝对路径");
  }
  const resolved = resolve(cwd);
  if (dirname(resolved) === resolved) {
    throw new Error("工作区不能是磁盘根目录");
  }
  if (resolved === resolve(homedir())) {
    throw new Error("工作区不能是用户主目录");
  }
  const info = await stat(resolved);
  if (!info.isDirectory()) {
    throw new Error("工作区必须是目录");
  }
}
