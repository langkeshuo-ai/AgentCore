import { BASE_URL, api } from "@/services/api";

/**
 * 桌面侧「窄票」获取器共享骨架（account / folders / workspaces）。
 *
 * cookie 会话兑换作用域受限的短期令牌，拼出 sidecar 需要的 `{baseUrl, apiKey}`——
 * **绝不**把 access / cookie 打进 sidecar。铸票响应 `{token, expires_in_sec}`（亦兼容
 * `expires_at`）；TTL+skew 内复用，鉴权失败时由调用方 clear + force remint 一次。
 */

export interface NarrowTokenResponse {
  token: string;
  /** ISO-8601 或 unix 秒/毫秒（server 落地形态）。 */
  expires_at?: string | number;
  /** 与 inference 铸票同形时的备选字段。 */
  expires_in_sec?: number;
}

export interface NarrowTokenAuth {
  baseUrl: string;
  apiKey: string;
}

export interface NarrowTokenServiceOptions {
  /** 铸票路径，如 `/v1/account/token`。 */
  endpoint: string;
  /** 令牌名，用于错误文案与失效判定，如 `account`。 */
  errorPrefix: string;
  /** sidecar baseUrl 路径前缀，如 `/v1/account`。 */
  basePath: string;
}

export interface NarrowTokenService {
  resolve(options?: { force?: boolean }): Promise<NarrowTokenAuth | null>;
  clear(): void;
  looksLikeFailure(err: unknown): boolean;
}

const RENEW_SKEW_MS = 60_000;

function expiresAtMsFromResponse(res: NarrowTokenResponse): number {
  if (
    typeof res.expires_in_sec === "number" &&
    Number.isFinite(res.expires_in_sec)
  ) {
    return Date.now() + res.expires_in_sec * 1000;
  }
  if (typeof res.expires_at === "string" && res.expires_at.trim()) {
    const ms = Date.parse(res.expires_at);
    if (Number.isFinite(ms)) return ms;
  }
  if (typeof res.expires_at === "number" && Number.isFinite(res.expires_at)) {
    // Heuristic: values that look like ms since epoch vs unix seconds.
    return res.expires_at > 1e12 ? res.expires_at : res.expires_at * 1000;
  }
  // No expiry in body → treat as already stale so the next resolve remints.
  return Date.now();
}

function failureMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : typeof err === "string"
      ? err
      : err && typeof err === "object" && "message" in err
        ? String((err as { message: unknown }).message)
        : String(err ?? "");
}

export function createNarrowTokenService(
  options: NarrowTokenServiceOptions,
): NarrowTokenService {
  const { endpoint, errorPrefix, basePath } = options;
  const unauthorizedCode = `${errorPrefix}_cloud_unauthorized`;
  let cached: { token: string; expiresAtMs: number } | null = null;

  async function mint(): Promise<{ token: string; expiresAtMs: number }> {
    const res = await api.post<NarrowTokenResponse>(endpoint);
    if (!res?.token || typeof res.token !== "string" || !res.token.trim()) {
      throw new Error(`${errorPrefix} token response missing token`);
    }
    return {
      token: res.token.trim(),
      expiresAtMs: expiresAtMsFromResponse(res),
    };
  }

  return {
    async resolve(resolveOptions) {
      try {
        const force = resolveOptions?.force === true;
        if (
          force ||
          !cached ||
          cached.expiresAtMs - RENEW_SKEW_MS <= Date.now()
        ) {
          cached = await mint();
        }
        return {
          baseUrl: `${BASE_URL}${basePath}`,
          apiKey: cached.token,
        };
      } catch (err) {
        console.error(`[sidecar] 取 ${errorPrefix} 令牌失败`, err);
        cached = null;
        return null;
      }
    },
    clear() {
      cached = null;
    },
    looksLikeFailure(err) {
      const lower = failureMessage(err).toLowerCase();
      if (
        lower.includes(unauthorizedCode) ||
        (lower.includes(errorPrefix) &&
          (lower.includes("unauthorized") ||
            lower.includes("401") ||
            lower.includes("403")))
      ) {
        return true;
      }
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === unauthorizedCode
      ) {
        return true;
      }
      return false;
    },
  };
}
