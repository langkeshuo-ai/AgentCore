import { createNarrowTokenService } from "@/services/narrowTokenService";
import type { SidecarFoldersAuth } from "@shared/sidecar-contract";

/**
 * 桌面侧「folders 窄票」获取器（定案甲 · sidecar 问云账号名册）。
 *
 * 与 {@link ./inferenceToken.ts} 同构：cookie 会话兑换作用域受限的短期令牌，拼出 sidecar
 * 需要的 `{baseUrl, apiKey}`——**绝不**把 access / cookie 打进 sidecar。
 *
 * - `baseUrl` = `${BASE_URL}/v1/folders`：folders 集合 URL（与 server sidecar 解析约定一致）。
 * - `apiKey` = folders 窄票本身（非平台 key / 非 access）。
 *
 * 铸票路径 `POST /v1/folders/token`，响应 `{token, expires_in_sec}`（亦兼容 `expires_at`）。
 * TTL+skew 内复用；`startTurn` / `resume` 走缓存。鉴权失败时由调用方
 * `clearSidecarFoldersAuth` + `force: true` remint 一次（见 `streamConversationViaSidecar`）。
 */

const foldersTokenService = createNarrowTokenService({
  endpoint: "/v1/folders/token",
  errorPrefix: "folders",
  basePath: "/v1/folders",
});

export interface ResolveSidecarFoldersAuthOptions {
  /** 跳过缓存、立刻向云端兑换新令牌（401 remint 用）。 */
  force?: boolean;
}

/**
 * 解析出一次本地回合可用的 folders 云名册凭据；取不到则返回 `null`。
 *
 * 取不到时由调用方带 `undefined`——工具侧无凭据走旧行为 / 诚实失败，勿假装成功。
 */
export async function resolveSidecarFoldersAuth(
  options?: ResolveSidecarFoldersAuthOptions,
): Promise<SidecarFoldersAuth | null> {
  return foldersTokenService.resolve(options);
}

/** 丢弃缓存令牌（登出 / 鉴权失败后调），使下次回合重新兑换。 */
export function clearSidecarFoldersAuth(): void {
  foldersTokenService.clear();
}

/** 文案 / 错误码是否像「folders 窄票失效」（云名册 401/403）。 */
export function looksLikeFoldersTokenFailure(err: unknown): boolean {
  return foldersTokenService.looksLikeFailure(err);
}
