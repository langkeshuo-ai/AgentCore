/**
 * 把安装包拉到本机文件（Electron `net.fetch`，走系统代理）。
 * 不经过 electron-updater / 不经过浏览器下载栏。
 *
 * 失败必须显式：超时、HTML 错误页、Content-Length 不匹配、过小文件都拒绝，
 * 并在失败时删除半成品，避免把坏安装包交给用户。
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import type { WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { net } from "electron";
import {
  type LatestDesktopJson,
  parseLatestDesktopJson,
} from "./installer-feed";

/** 拒绝 GitHub/CDN 返回的 HTML 错误页冒充安装包。 */
export const MIN_INSTALLER_BYTES = 1_048_576;
/** 建立连接/拿到响应头的上限。 */
const REQUEST_TIMEOUT_MS = 15_000;
/** 流式下载两次收到数据之间的上限。 */
const IDLE_TIMEOUT_MS = 30_000;

export type InstallerProgress = {
  transferred: number;
  total: number;
};

function headerTotalBytes(res: Response): number {
  const raw = res.headers.get("content-length");
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isHtmlResponse(res: Response): boolean {
  const contentType = res.headers.get("content-type") ?? "";
  return contentType.toLowerCase().includes("text/html");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await net.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function waitForDrain(file: WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const onDrain = () => {
      file.off("error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      file.off("drain", onDrain);
      reject(err);
    };
    file.once("drain", onDrain);
    file.once("error", onError);
  });
}

function waitForClose(file: WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    file.end((err?: Error | null) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function readChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("下载超时：长时间没有收到数据")),
          timeoutMs,
        );
      }),
    ]);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function writeFetchBodyToFile(
  body: ReadableStream<Uint8Array> | null,
  destPath: string,
  onProgress: (transferred: number) => void,
  idleTimeoutMs: number,
  hasher?: import("node:crypto").Hash,
): Promise<number> {
  if (!body) throw new Error("下载失败：空响应");
  const file = createWriteStream(destPath);
  let transferred = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await readChunkWithTimeout(reader, idleTimeoutMs);
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const chunk = Buffer.from(value);
      hasher?.update(chunk);
      const ok = file.write(chunk);
      transferred += chunk.byteLength;
      onProgress(transferred);
      if (!ok) await waitForDrain(file);
    }
    await waitForClose(file);
  } catch (err) {
    file.destroy();
    if (!file.closed) {
      await new Promise<void>((resolve) => {
        file.once("close", () => resolve());
      });
    }
    await unlink(destPath).catch(() => undefined);
    throw err;
  }
  return transferred;
}

export async function downloadHttpToFile(opts: {
  url: string;
  destPath: string;
  minBytes?: number;
  /** latest.json 的 winSha512/macSha512；提供时下载流式哈希比对，不符删文件并抛错。 */
  expectedSha512?: string;
  onProgress?: (p: InstallerProgress) => void;
  /** @internal tests only */
  requestTimeoutMs?: number;
  /** @internal tests only */
  idleTimeoutMs?: number;
}): Promise<InstallerProgress> {
  const minBytes = opts.minBytes ?? MIN_INSTALLER_BYTES;
  const res = await fetchWithTimeout(
    opts.url,
    {
      redirect: "follow",
      headers: { "user-agent": "AgentCore-desktop-updater" },
    },
    opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
  );
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`下载失败 HTTP ${res.status}`);
  }
  if (isHtmlResponse(res)) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error("下载失败：返回了网页而不是安装包");
  }

  const totalHint = headerTotalBytes(res);
  const verify = opts.expectedSha512 ? createHash("sha512") : undefined;
  const encoded = res.headers.get("content-encoding");
  const lengthCheckable = !encoded || encoded === "identity";
  const transferred = await writeFetchBodyToFile(
    res.body,
    opts.destPath,
    (n) => {
      opts.onProgress?.({ transferred: n, total: totalHint || n });
    },
    opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
    verify,
  );
  if (lengthCheckable && totalHint > 0 && transferred !== totalHint) {
    await unlink(opts.destPath).catch(() => undefined);
    throw new Error(
      `下载失败：安装包不完整（收到 ${transferred}/${totalHint} 字节）`,
    );
  }
  if (verify) {
    const actual = verify.digest("hex").toLowerCase();
    const expected = String(opts.expectedSha512).trim().toLowerCase();
    if (actual !== expected) {
      await unlink(opts.destPath).catch(() => undefined);
      throw new Error(
        "安装包校验失败：下载内容与发布清单不符，请重试或前往下载页",
      );
    }
  }
  if (transferred < minBytes) {
    await unlink(opts.destPath).catch(() => undefined);
    throw new Error("下载失败：安装包不完整，请稍后重试或前往下载页");
  }
  return { transferred, total: totalHint || transferred };
}

export async function fetchLatestDesktopJson(
  url: string,
): Promise<LatestDesktopJson | null> {
  try {
    const res = await fetchWithTimeout(
      url,
      { headers: { "user-agent": "AgentCore-desktop-updater" } },
      REQUEST_TIMEOUT_MS,
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    return parseLatestDesktopJson(await res.json());
  } catch {
    return null;
  }
}
