/**
 * 打包契约：`dependencies` 只留必须进 asar node_modules 的运行依赖。
 * 纯 JS 放 devDependencies，由 electron-vite 打进 out/（发布与门禁 §1.6）。
 * node-pty：原生模块；embedded-postgres：local-build 启动器（运行时动态 import
 * @embedded-postgres/* 平台包并 spawn pg_ctl，二进制须在 node_modules 磁盘上）。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGED_NATIVE_DEPS = ["embedded-postgres", "node-pty"] as const;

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
      [...PACKAGED_NATIVE_DEPS].sort(),
    );
  });

  it("keeps the Windows PostgreSQL binary package on the wrapper version", () => {
    expect(pkg.optionalDependencies).toEqual({
      "@embedded-postgres/windows-x64": pkg.dependencies?.["embedded-postgres"],
    });
  });
});
