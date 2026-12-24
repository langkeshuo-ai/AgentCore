import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.mock("electron", () => ({
  net: {
    fetch: (...args: unknown[]) => h.fetch(...args),
  },
}));

async function loadDownloader() {
  return await import("../installer-download");
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "agentcore-installer-"));
}

describe("installer-download", () => {
  let dir = "";

  beforeEach(() => {
    h.fetch.mockReset();
    dir = tempDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  it("writes a complete body and reports progress", async () => {
    h.fetch.mockResolvedValue(
      new Response("abcdef", {
        status: 200,
        headers: { "content-length": "6" },
      }),
    );
    const { downloadHttpToFile } = await loadDownloader();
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
    h.fetch.mockResolvedValue(
      new Response("abc", {
        status: 200,
        headers: { "content-length": "10" },
      }),
    );
    const { downloadHttpToFile } = await loadDownloader();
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
    h.fetch.mockResolvedValue(
      new Response("<html>rate limited</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const { downloadHttpToFile } = await loadDownloader();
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
    h.fetch.mockResolvedValue(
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
    const { downloadHttpToFile } = await loadDownloader();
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
    h.fetch.mockResolvedValue(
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
    const { downloadHttpToFile } = await loadDownloader();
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
