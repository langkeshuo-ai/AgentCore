import { createNarrowTokenService } from "@/services/narrowTokenService";
import type { SidecarWorkspacesAuth } from "@shared/sidecar-contract";

/**
 * 桌面侧「workspaces 窄票」获取器（sidecar 坐无本机绑定的云桌时写云卷）。
 *
 * 与 {@link ./foldersToken.ts} / {@link ./accountToken.ts} 同构：cookie 会话兑换
 * 作用域受限的短期令牌，拼出 sidecar 需要的 `{baseUrl, apiKey}`——**绝不**把
 * access / cookie 打进 sidecar。
 *
 * - `baseUrl` = `${BASE_URL}/v1/workspaces`：工作区文件 REST 根。
 * - `apiKey` = workspaces 窄票本身（非平台 key / 非 access / 非 folders / 非 account）。
 *
 * 铸票路径 `POST /v1/workspaces/token`，响应 `{token, expires_in_sec}`（亦兼容 `expires_at`）。
 * TTL+skew 内复用；`startTurn` / `resume` 走缓存。鉴权失败时由调用方
 * `clearSidecarWorkspacesAuth` + `force: true` remint 一次（见 `streamConversationViaSidecar`）。
 */

const workspacesTokenService = createNarrowTokenService({
  endpoint: "/v1/workspaces/token",
  errorPrefix: "workspaces",
  basePath: "/v1/workspaces",
});

export interface ResolveSidecarWorkspacesAuthOptions {
  /** 跳过缓存、立刻向云端兑换新令牌（401 remint 用）。 */
  force?: boolean;
}

/**
 * 解析出一次本地回合可用的云桌文件凭据；取不到则返回 `null`。
 *
 * 取不到时由调用方带 `undefined`——工具侧无凭据诚实失败，勿假装成功。
 */
export async function resolveSidecarWorkspacesAuth(
  options?: ResolveSidecarWorkspacesAuthOptions,
): Promise<SidecarWorkspacesAuth | null> {
  return workspacesTokenService.resolve(options);
}

/** 丢弃缓存令牌（登出 / 鉴权失败后调），使下次回合重新兑换。 */
export function clearSidecarWorkspacesAuth(): void {
  workspacesTokenService.clear();
}

/** 文案 / 错误码是否像「workspaces 窄票失效」（云桌文件 401/403）。 */
export function looksLikeWorkspacesTokenFailure(err: unknown): boolean {
  return workspacesTokenService.looksLikeFailure(err);
}
