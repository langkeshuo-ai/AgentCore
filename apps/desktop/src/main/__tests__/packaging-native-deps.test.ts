/**
 * 打包契约：`dependencies` 只留必须落盘到 node_modules 的模块。
 * node-pty 是原生 addon；embedded-postgres 及其平台包需保留原生二进制路径。
 * 其余 JS 放 devDependencies，由 electron-vite 打进 out/（发布与门禁 §1.6）。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGED_ON_DISK_DEPS = ["embedded-postgres", "node-pty"] as const;

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const pkg = JSON.parse(
  readFileSync(join(packageDir, "package.json"), "utf8"),
) as {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

describe("desktop production deps", () => {
  it("only lists runtime modules that must exist on disk in the packaged app", () => {
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(
      [...PACKAGED_ON_DISK_DEPS].sort(),
    );
  });

  it("keeps the Windows PostgreSQL binary package on the wrapper version", () => {
    expect(pkg.optionalDependencies).toEqual({
      "@embedded-postgres/windows-x64": pkg.dependencies?.["embedded-postgres"],
    });
  });
});
