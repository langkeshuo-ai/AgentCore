/**
 * 本机 Magpie 网关只读发现与聊天模型目录投影（桌面主进程）。
 *
 * 规则与中文文案的参考真源：`apps/server/agentcore/llm/magpie.py`。
 * 防漂移契约：`apps/server/tests/fixtures/magpie_contract.json`，Python 的
 * `tests/test_magpie_shared_contract.py` 与桌面 vitest 同时读取它。
 *
 * 边界：
 * - 只 GET `/api/hello` 与 `/v1/models`；
 * - 不写 Magpie 配置、不拉起 Magpie、不扫描端口、不发推理请求；
 * - 端口来自 Magpie 既有 `settings.json`（`XDG_CONFIG_HOME` 或 `~/.config`）与默认 3425；
 * - 单请求 2s 超时、总预算 10s、成功缓存 60s / 失败缓存 3s、拒绝重定向、
 *   auth 拒绝不换端口。
 */
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_EFFORT_LEVELS,
  type LocalCliAgent,
  type LocalCliMagpieCatalog,
  type LocalCliMagpieErrorCode,
  type LocalCliMagpieModel,
  type LocalCliMagpiePricing,
  type LocalCliMagpieState,
  type LocalCliMagpieStatus,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
  effortOptionsFor,
} from "@shared/local-cli-contract";

// 文案与档位规则定义在共享契约里（renderer 也要用），这里保持原有导出面。
export {
  CLAUDE_EFFORT_LEVELS,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
  effortOptionsFor,
};

/** 公开应用归属标识，不是供应商密钥（与 magpie.py `_APPLICATION_KEY` 一致）。 */
export const MAGPIE_APPLICATION_KEY = "magpie-agentcore";

export const MAGPIE_DEFAULT_PORT = 3425;
export const MAGPIE_REQUEST_TIMEOUT_MS = 2_000;
export const MAGPIE_TOTAL_BUDGET_MS = 10_000;
export const MAGPIE_CACHE_OK_MS = 60_000;
export const MAGPIE_CACHE_FAIL_MS = 3_000;
const MAX_SETTINGS_BYTES = 65_536;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CATALOG_ROWS = 10_000;
const MAX_MODEL_ID_LENGTH = 2_048;

const STATES: readonly LocalCliMagpieState[] = [
  "ready",
  "unavailable",
  "incompatible",
  "auth_required",
  "empty_catalog",
];

export type MagpieFailureCode =
  | LocalCliMagpieState
  | "model_required"
  | "model_missing"
  | "effort_invalid";

function isState(value: string): value is LocalCliMagpieState {
  return (STATES as readonly string[]).includes(value);
}

export class MagpieError extends Error {
  readonly code: MagpieFailureCode;
  readonly state: LocalCliMagpieState | null;

  constructor(code: MagpieFailureCode, message?: string) {
    super(message ?? magpieErrorMessage(code));
    this.name = "MagpieError";
    this.code = code;
    this.state = isState(code) ? code : null;
  }

  /** `ErrorPayload.code` 使用的显式错误码。 */
  get eventCode(): LocalCliMagpieErrorCode {
    return `magpie_${this.code}` as LocalCliMagpieErrorCode;
  }
}

export function magpieErrorMessage(code: MagpieFailureCode): string {
  if (code === "model_required") return MAGPIE_MODEL_MESSAGES.required;
  if (code === "model_missing") return MAGPIE_MODEL_MESSAGES.missing;
  if (code === "effort_invalid") return "所选模型不支持该推理强度。";
  return MAGPIE_MESSAGES[code];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 只接受普通 HTTP 的 loopback origin；通配绑定地址规范化为回环，绝不作为目标。
 * 与 magpie.py `loopback_origin` 一致。
 */
export function loopbackOrigin(value: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    [...value].some((char) => char.charCodeAt(0) < 33)
  ) {
    throw new Error("Expected a plain loopback HTTP origin");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid local gateway origin");
  }
  if (
    url.protocol !== "http:" ||
    url.username !== "" ||
    url.password !== "" ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.search !== "" ||
    url.hash !== "" ||
    value.includes("?") ||
    value.includes("#")
  ) {
    throw new Error("Expected a plain loopback HTTP origin");
  }
  if (!url.port || url.port === "0") {
    throw new Error("Expected a plain loopback HTTP origin");
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "[::]"
  ) {
    return `http://127.0.0.1:${url.port}`;
  }
  if (host === "::1" || host === "[::1]") {
    return `http://[::1]:${url.port}`;
  }
  throw new Error("Remote gateway addresses are forbidden");
}

/** 只读解析 Magpie settings.json 的端口字段；返回去重后的候选端口。 */
export async function discoverPorts(
  options: {
    configRoot?: string;
  } = {},
): Promise<number[]> {
  const base =
    options.configRoot ??
    (process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));
  const path = join(base, "magpie", "settings.json");
  const raw = await readSettingsBytes(path);
  if (raw === null) return [MAGPIE_DEFAULT_PORT];
  if (raw.length > MAX_SETTINGS_BYTES) {
    throw new MagpieError("incompatible");
  }
  let data: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    data = JSON.parse(text);
  } catch {
    throw new MagpieError("incompatible");
  }
  if (!isPlainObject(data)) throw new MagpieError("incompatible");
  const port = Object.prototype.hasOwnProperty.call(data, "port")
    ? data.port
    : MAGPIE_DEFAULT_PORT;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new MagpieError("incompatible");
  }
  return [...new Set([port, MAGPIE_DEFAULT_PORT])];
}

async function readSettingsBytes(path: string): Promise<Uint8Array | null> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new MagpieError("unavailable");
  }
  try {
    const buffer = Buffer.alloc(MAX_SETTINGS_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } catch {
    throw new MagpieError("unavailable");
  } finally {
    await handle.close().catch(() => {});
  }
}

/** 聊天目录过滤：`kind` 缺省按 chat 处理，显式非 chat / 未知 kind 不准入。 */
export function isChatModel(row: unknown): boolean {
  if (!isPlainObject(row)) return false;
  const kind = Object.prototype.hasOwnProperty.call(row, "kind")
    ? row.kind
    : "chat";
  return typeof kind === "string" && (kind === "chat" || kind === "text");
}

/** Magpie 不透明模型 ID 规则（非空、无首尾空白、≤2048 码点、无控制字符）。 */
export function isValidModelId(model: unknown): model is string {
  if (typeof model !== "string") return false;
  if (model.length === 0 || model !== model.trim()) return false;
  const points = [...model];
  if (points.length > MAX_MODEL_ID_LENGTH) return false;
  return !points.some((char) => char.charCodeAt(0) < 32);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item) out.push(item);
  }
  return out;
}

function reasoningLevels(row: Record<string, unknown>): string[] {
  const raw =
    row.supported_reasoning_levels !== undefined
      ? row.supported_reasoning_levels
      : row.reasoning_levels;
  if (!Array.isArray(raw)) return [];
  const levels: string[] = [];
  for (const item of raw) {
    const value = isPlainObject(item) ? item.effort : item;
    if (typeof value !== "string" || !value.trim()) continue;
    if (!levels.includes(value)) levels.push(value);
  }
  return levels;
}

function hasImageInput(modalities: unknown): boolean {
  if (Array.isArray(modalities)) return modalities.includes("image");
  if (isPlainObject(modalities)) {
    const input = modalities.input;
    return Array.isArray(input) && input.includes("image");
  }
  return false;
}

function projectPricing(value: unknown): LocalCliMagpiePricing | null {
  if (!isPlainObject(value)) return null;
  return {
    prompt: stringOrNull(value.prompt),
    completion: stringOrNull(value.completion),
    inputCacheRead: stringOrNull(value.input_cache_read),
    inputCacheWrite: stringOrNull(value.input_cache_write),
  };
}

/** 目录行投影（仅展示字段；不拆 ID、不按 native_endpoints 过滤）。 */
export function projectModelRow(
  row: Record<string, unknown>,
): LocalCliMagpieModel {
  const id = row.id as string;
  const levels = reasoningLevels(row);
  const tools =
    row.tool_call === true ||
    row.tools === true ||
    (Array.isArray(row.supported_parameters) &&
      row.supported_parameters.includes("tools"));
  const contextLength =
    numberOrNull(row.context_length) ??
    (numberOrNull(row.context_window) !== null &&
    (numberOrNull(row.context_window) as number) > 0
      ? numberOrNull(row.context_window)
      : null);
  const displayName =
    typeof row.display_name === "string" && row.display_name
      ? row.display_name
      : id;
  const vendor =
    typeof row.owned_by === "string" && row.owned_by ? row.owned_by : "magpie";
  return {
    id,
    displayName,
    vendor,
    contextLength:
      contextLength !== null && contextLength > 0 ? contextLength : null,
    maxOutputTokens: (() => {
      const value = numberOrNull(row.max_output_tokens);
      return value !== null && value > 0 ? value : null;
    })(),
    capabilities: {
      tools,
      reasoning: row.reasoning === true || levels.length > 0,
      vision: hasImageInput(row.modalities),
    },
    reasoningLevels: levels,
    nativeEndpoints: stringList(row.native_endpoints),
    pricing: projectPricing(row.pricing),
  };
}

export interface ResolvedMagpieModel {
  origin: string;
  row: LocalCliMagpieModel;
  status: LocalCliMagpieStatus;
}

/** 会话/助手/自动化依赖的目录端口（便于测试注入）。 */
export interface MagpieCatalogProvider {
  getCatalog(): Promise<LocalCliMagpieCatalog>;
  requireModel(model: string | null | undefined): Promise<ResolvedMagpieModel>;
}

export type MagpieFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface MagpieDiscoveryOptions {
  /** 测试可注入；默认 globalThis.fetch。 */
  fetch?: MagpieFetch;
  /** 可注入配置根目录；默认 XDG_CONFIG_HOME 或 ~/.config。 */
  configRoot?: string;
  /** 单调时钟（毫秒）；测试可注入。 */
  now?: () => number;
  requestTimeoutMs?: number;
  totalBudgetMs?: number;
  cacheOkMs?: number;
  cacheFailMs?: number;
}

interface CachedCatalog {
  rows: Record<string, unknown>[];
  origin: string | null;
  version: string | null;
  error: MagpieError | null;
  expiresAt: number;
}

export class MagpieDiscovery implements MagpieCatalogProvider {
  private readonly fetchImpl: MagpieFetch;
  private readonly configRoot: string | undefined;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly totalBudgetMs: number;
  private readonly cacheOkMs: number;
  private readonly cacheFailMs: number;
  private cache: CachedCatalog = {
    rows: [],
    origin: null,
    version: null,
    error: null,
    expiresAt: 0,
  };
  private inflight: Promise<void> | null = null;

  constructor(options: MagpieDiscoveryOptions = {}) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.configRoot = options.configRoot;
    this.now = options.now ?? (() => Date.now());
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? MAGPIE_REQUEST_TIMEOUT_MS;
    this.totalBudgetMs = options.totalBudgetMs ?? MAGPIE_TOTAL_BUDGET_MS;
    this.cacheOkMs = options.cacheOkMs ?? MAGPIE_CACHE_OK_MS;
    this.cacheFailMs = options.cacheFailMs ?? MAGPIE_CACHE_FAIL_MS;
  }

  /** 当前连接状态；连接失败不抛出，状态与文案按 magpie.py。 */
  async status(): Promise<LocalCliMagpieStatus> {
    return (await this.getCatalog()).status;
  }

  /** 目录快照：失败（连接/身份/空目录）时返回空列表与对应状态。 */
  async getCatalog(): Promise<LocalCliMagpieCatalog> {
    try {
      await this.ensureFresh();
      const rows = this.cache.rows;
      const models = rows
        .filter((row) => isChatModel(row))
        .map((row) => projectModelRow(row));
      const version = this.cache.version;
      if (models.length === 0) {
        return {
          status: {
            origin: this.cache.origin,
            state: "empty_catalog",
            version,
            message: MAGPIE_MESSAGES.empty_catalog,
          },
          models: [],
        };
      }
      return {
        status: {
          origin: this.cache.origin,
          state: "ready",
          version,
          message: MAGPIE_MESSAGES.ready,
        },
        models,
      };
    } catch (err) {
      const error =
        err instanceof MagpieError ? err : new MagpieError("unavailable");
      const state: LocalCliMagpieState = error.state ?? "incompatible";
      return {
        status: {
          origin: null,
          state,
          version: null,
          message: MAGPIE_MESSAGES[state],
        },
        models: [],
      };
    }
  }

  /** 清除缓存并重新发现（界面上的刷新按钮）。 */
  async refresh(): Promise<LocalCliMagpieCatalog> {
    this.cache = {
      rows: [],
      origin: null,
      version: null,
      error: null,
      expiresAt: 0,
    };
    return this.getCatalog();
  }

  /** 校验模型属于当前聊天目录；返回 origin 与投影行。 */
  async requireModel(
    model: string | null | undefined,
  ): Promise<ResolvedMagpieModel> {
    const catalog = await this.getCatalog();
    if (catalog.status.state !== "ready") {
      throw new MagpieError(catalog.status.state);
    }
    if (typeof model !== "string" || model === "") {
      throw new MagpieError("model_required");
    }
    if (!isValidModelId(model)) {
      throw new MagpieError("model_missing");
    }
    const row = catalog.models.find((entry) => entry.id === model);
    if (!row) throw new MagpieError("model_missing");
    const origin = catalog.status.origin;
    if (!origin) throw new MagpieError("unavailable");
    return { origin, row, status: catalog.status };
  }

  private async ensureFresh(): Promise<void> {
    if (this.now() < this.cache.expiresAt) {
      if (this.cache.error) throw this.cache.error;
      return;
    }
    if (!this.inflight) {
      this.inflight = this.refreshLocked().finally(() => {
        this.inflight = null;
      });
    }
    await this.inflight;
    if (this.cache.error) throw this.cache.error;
  }

  private async refreshLocked(): Promise<void> {
    this.cache.rows = [];
    this.cache.origin = null;
    this.cache.version = null;
    const deadline = this.now() + this.totalBudgetMs;
    let last: MagpieError = new MagpieError("unavailable");
    try {
      const ports = await discoverPorts(
        this.configRoot !== undefined ? { configRoot: this.configRoot } : {},
      );
      for (const port of ports.slice(0, 2)) {
        if (!Number.isInteger(port) || port < 1 || port > 65_535) {
          throw new MagpieError("incompatible");
        }
        let origin: string;
        try {
          origin = loopbackOrigin(`http://127.0.0.1:${port}`);
        } catch {
          throw new MagpieError("incompatible");
        }
        try {
          const identity = await this.fetchJson(origin, "/api/hello", deadline);
          if (identity.name !== "magpie") {
            throw new MagpieError("incompatible");
          }
          // 只请求默认聊天目录，不请求 kind=all。
          const data = await this.fetchJson(origin, "/v1/models", deadline);
          const rows = data.data;
          if (!Array.isArray(rows) || rows.length > MAX_CATALOG_ROWS) {
            throw new MagpieError("incompatible");
          }
          const ids = new Set<string>();
          for (const row of rows) {
            const id = isPlainObject(row) ? row.id : undefined;
            if (!isValidModelId(id) || ids.has(id)) {
              throw new MagpieError("incompatible");
            }
            ids.add(id);
          }
          this.cache.rows = rows as Record<string, unknown>[];
          this.cache.origin = origin;
          this.cache.version =
            typeof identity.version === "string" ? identity.version : null;
          this.cache.error = null;
          this.cache.expiresAt = this.now() + this.cacheOkMs;
          return;
        } catch (err) {
          last =
            err instanceof MagpieError ? err : new MagpieError("unavailable");
          // 认证拒绝绝不通过第二个端口绕过。
          if (last.code === "auth_required") break;
        }
      }
    } catch (err) {
      last = err instanceof MagpieError ? err : new MagpieError("unavailable");
    }
    this.cache.error = last;
    this.cache.expiresAt = this.now() + this.cacheFailMs;
  }

  private async fetchJson(
    origin: string,
    path: string,
    deadline: number,
  ): Promise<Record<string, unknown>> {
    const remaining = deadline - this.now();
    if (remaining <= 0) throw new MagpieError("unavailable");
    const timeout = Math.min(this.requestTimeoutMs, remaining);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(origin + path, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${MAGPIE_APPLICATION_KEY}`,
        },
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        await cancelBody(response);
        throw new MagpieError("auth_required");
      }
      if (response.status >= 500) {
        await cancelBody(response);
        throw new MagpieError("unavailable");
      }
      if (response.status >= 300 && response.status < 400) {
        // 拒绝重定向：不跟随也不读取目标。
        await cancelBody(response);
        throw new MagpieError("incompatible");
      }
      if (response.status !== 200) {
        await cancelBody(response);
        throw new MagpieError("incompatible");
      }
      const bytes = await readCappedBody(response);
      let data: unknown;
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        data = JSON.parse(text);
      } catch {
        throw new MagpieError("incompatible");
      }
      if (!isPlainObject(data)) throw new MagpieError("incompatible");
      return data;
    } catch (err) {
      if (err instanceof MagpieError) throw err;
      throw new MagpieError("unavailable");
    } finally {
      clearTimeout(timer);
    }
  }
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // 忽略取消失败：响应仍视为已拒绝。
  }
}

async function readCappedBody(response: Response): Promise<Uint8Array> {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > MAX_BODY_BYTES) {
      throw new MagpieError("incompatible");
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new MagpieError("incompatible");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已取消的流无法释放锁，忽略。
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 模型传参装饰：Claude 对 ≥1M 上下文的模型使用 `[1m]` 后缀；数据库保存原始 ID。 */
export function decorateModelForAgent(
  agent: LocalCliAgent,
  modelId: string,
  model: LocalCliMagpieModel | null | undefined,
): string {
  if (
    agent === "claude" &&
    model &&
    model.contextLength !== null &&
    model.contextLength >= 1_000_000
  ) {
    return `${modelId}[1m]`;
  }
  return modelId;
}
