import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Full-suite CPU contention can push these download/hash tests past the 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const fetchMock = vi.fn();
vi.mock("electron", () => ({
  net: { fetch: (...a: unknown[]) => fetchMock(...a) },
}));

import { MIN_INSTALLER_BYTES, downloadHttpToFile } from "../installer-download";

function sha512(buf: Buffer): string {
  return createHash("sha512").update(buf).digest("hex");
}

// Streaming res body: chunks a payload like net.fetch does.
function bodyOf(buf: Buffer): {
  getReader: () => {
    read: () => Promise<{ done: boolean; value: Uint8Array | undefined }>;
  };
} {
  const chunks: Buffer[] = [];
  for (let i = 0; i < buf.length; i += 1000) {
    chunks.push(buf.subarray(i, i + 1000));
  }
  let i = 0;
  return {
    getReader: () => ({
      read: async () =>
        i < chunks.length
          ? { done: false, value: new Uint8Array(chunks[i++]) }
          : { done: true, value: undefined },
    }),
  };
}

describe("downloadHttpToFile sha512 verification", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ac-dl-test-"));
    fetchMock.mockReset();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function response(status: number, buf: Buffer) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => String(buf.length) },
      body: bodyOf(buf),
    };
  }

  it("keeps the file when the hash matches", async () => {
    const payload = Buffer.alloc(MIN_INSTALLER_BYTES + 10, 7);
    fetchMock.mockResolvedValueOnce(response(200, payload));
    const dest = join(dir, "AgentCore-1.0.0-win-x64.exe");
    const p = await downloadHttpToFile({
      url: "https://github.com/o/r/releases/download/v1.0.0/x.exe",
      destPath: dest,
      expectedSha512: sha512(payload),
    });
    expect(existsSync(dest)).toBe(true);
    expect(p.transferred).toBe(payload.length);
    expect(readFileSync(dest).equals(payload)).toBe(true);
  });

  it("deletes the file and throws when the hash differs", async () => {
    const payload = Buffer.alloc(MIN_INSTALLER_BYTES + 10, 7);
    fetchMock.mockResolvedValueOnce(response(200, payload));
    const dest = join(dir, "AgentCore-1.0.0-win-x64.exe");
    await expect(
      downloadHttpToFile({
        url: "https://github.com/o/r/releases/download/v1.0.0/x.exe",
        destPath: dest,
        expectedSha512: sha512(Buffer.alloc(32, 1)),
      }),
    ).rejects.toThrow(/校验失败/);
    expect(existsSync(dest)).toBe(false);
  });

  it("skips verification when no expected hash is provided", async () => {
    const payload = Buffer.alloc(MIN_INSTALLER_BYTES + 10, 7);
    fetchMock.mockResolvedValueOnce(response(200, payload));
    const dest = join(dir, "AgentCore-1.0.0-win-x64.exe");
    writeFileSync(dest, "");
    await downloadHttpToFile({
      url: "https://example.invalid/x",
      destPath: dest,
    });
    expect(existsSync(dest)).toBe(true);
  });
});

describe("installer-download", () => {
  let dir = "";

  beforeEach(() => {
    fetchMock.mockReset();
    dir = mkdtempSync(join(tmpdir(), "agentcore-installer-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes a complete body and reports progress", async () => {
    fetchMock.mockResolvedValue(
      new Response("abcdef", {
        status: 200,
        headers: { "content-length": "6" },
      }),
    );
    const dest = join(dir, "installer.exe");
    const progress: number[] = [];

    const result = await downloadHttpToFile({
      url: "https://example.invalid/installer.exe",
      destPath: dest,
      minBytes: 1,
      onProgress: (p) => progress.push(p.transferred),
    });

    expect(result).toEqual({ transferred: 6, total: 6 });
    expect(readFileSync(dest, "utf8")).toBe("abcdef");
    expect(progress).toEqual([6]);
  });

  it("rejects a truncated body when Content-Length does not match", async () => {
    fetchMock.mockResolvedValue(
      new Response("abc", {
        status: 200,
        headers: { "content-length": "10" },
      }),
    );
    const dest = join(dir, "installer.exe");

    await expect(
      downloadHttpToFile({
        url: "https://example.invalid/installer.exe",
        destPath: dest,
        minBytes: 1,
      }),
    ).rejects.toThrow(/不完整/);
    expect(existsSync(dest)).toBe(false);
  });

  it("rejects an HTML error page disguised as an installer", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html>rate limited</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const dest = join(dir, "installer.exe");

    await expect(
      downloadHttpToFile({
        url: "https://example.invalid/installer.exe",
        destPath: dest,
        minBytes: 1,
      }),
    ).rejects.toThrow(/网页/);
    expect(existsSync(dest)).toBe(false);
  });

  it("times out when the body stalls and removes the partial file", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
          },
        }),
        {
          status: 200,
          headers: { "content-length": "10" },
        },
      ),
    );
    const dest = join(dir, "installer.exe");

    await expect(
      downloadHttpToFile({
        url: "https://example.invalid/installer.exe",
        destPath: dest,
        minBytes: 1,
        idleTimeoutMs: 10,
      }),
    ).rejects.toThrow(/超时/);
    expect(existsSync(dest)).toBe(false);
  });

  it("rejects and removes the partial file when the stream errors mid-download", async () => {
    let pulls = 0;
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(new Uint8Array([1, 2, 3]));
            } else {
              controller.error(new Error("network reset"));
            }
          },
        }),
        {
          status: 200,
          headers: { "content-length": "10" },
        },
      ),
    );
    const dest = join(dir, "installer.exe");

    await expect(
      downloadHttpToFile({
        url: "https://example.invalid/installer.exe",
        destPath: dest,
        minBytes: 1,
      }),
    ).rejects.toThrow(/network reset/);
    expect(existsSync(dest)).toBe(false);
  });
});
