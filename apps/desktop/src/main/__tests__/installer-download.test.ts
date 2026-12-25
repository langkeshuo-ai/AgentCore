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
