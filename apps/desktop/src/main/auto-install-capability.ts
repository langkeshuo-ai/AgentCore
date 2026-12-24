/**
 * 本机能否走 electron-updater 的「下载 + 自动安装」路径。
 *
 * - Windows：NSIS 安装包，electron-updater 原生支持下载、校验与 `quitAndInstall`。
 * - macOS：仅 Developer ID / Apple Distribution 签名的包可走 Squirrel.Mac；未签名
 *   必须降级为「下载 dmg → 用户打开安装器」。
 * - Linux：仅 AppImage（`APPIMAGE` 环境变量存在）可自更新；其它包型降级手动。
 * - 其它平台：不支持自动安装。
 *
 * 探测结果只决定「安装方式」，不拦截下载：不支持自动安装的平台仍走 GitHub 手动回退。
 */
import { isMacAutoUpdateInstallCapable } from "./mac-auto-update-capable";

/** `null` 表示需要异步探测（macOS 签名身份）。 */
export function autoInstallCapableForPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean | null {
  if (platform === "win32") return true;
  if (platform === "linux") return Boolean(env.APPIMAGE);
  if (platform === "darwin") return null;
  return false;
}

/** 打包态调用：返回本机是否支持 electron-updater 自动安装。 */
export async function detectAutoInstallCapability(): Promise<boolean> {
  const quick = autoInstallCapableForPlatform(process.platform);
  if (quick !== null) return quick;
  return isMacAutoUpdateInstallCapable();
}
