import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { openProfile, localEnvText, atomicPrivateWrite, localChildEnvironment, saveProfile, type SecretStorage } from "../local-runtime/profile";
import { assertPortFree, pipeRuntimeLog } from "../local-runtime/owner";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { LOCAL_API_BASE, usesRendererDevServer } from "../local-runtime/constants";
import { localRuntimeBuild, resolveApiBaseUrl } from "../../../scripts/resolve-api-base-url";

// Unit-test codec only; production requires Electron's OS-backed safeStorage.
const storage: SecretStorage = { isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s), decryptString: (s) => s.toString() };
const roots: string[] = [];
const root = () => { const r = mkdtempSync(join(tmpdir(), "agentcore-runtime-unit-")); roots.push(r); return r; };
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

describe("local runtime profile", () => {
  it("serves compiled renderer assets unless a real dev server URL is active", () => {
    expect(usesRendererDevServer(true, undefined)).toBe(false);
    expect(usesRendererDevServer(true, "")).toBe(false);
    expect(usesRendererDevServer(true, "http://localhost:5173")).toBe(true);
    expect(usesRendererDevServer(false, "http://localhost:5173")).toBe(false);
  });
  it("redacts split secrets and preserves split UTF-8 in each child stream", async () => {
    const secret = "synthetic-secret-" + "a".repeat(48);
    const input = new PassThrough();
    const other = new PassThrough();
    const output: string[] = [];
    const log = pipeRuntimeLog(input, [secret], (line) => output.push(line));
    const otherLog = pipeRuntimeLog(other, [secret], (line) => output.push(line));
    const closed = Promise.all([once(log, "close"), once(otherLog, "close")]);
    for (const byte of Buffer.from(`开始 ${secret} 结束\n${secret}`)) input.write(Buffer.from([byte]));
    other.end(`stderr ${secret}\n`);
    input.end();
    await closed;
    expect(output).toContain("开始 [redacted] 结束\n");
    expect(output).toContain("[redacted]\n");
    expect(output).toContain("stderr [redacted]\n");
    expect(output.join("")).not.toContain(secret);
    expect(output.join("")).not.toContain("�");
  });
  it("pins all local build URLs despite stale hosted env", () => {
    const old = process.env.VITE_API_URL;
    process.env.VITE_API_URL = "https://hosted.invalid";
    try {
      expect(localRuntimeBuild("desktop-local")).toBe(true);
      expect(resolveApiBaseUrl("desktop-local", "serve", root())).toBe(LOCAL_API_BASE);
      expect(resolveApiBaseUrl("desktop-local", "build", root())).toBe(LOCAL_API_BASE);
      expect(localRuntimeBuild("production")).toBe(false);
    } finally { if (old === undefined) delete process.env.VITE_API_URL; else process.env.VITE_API_URL = old; }
  });
  it("requires OS credential encryption", () => {
    expect(() => openProfile(root(), { ...storage, isEncryptionAvailable: () => false })).toThrow(/encryption/);
  });
  it("generates independent random credentials, persists without reseeding", () => {
    const path = root();
    const first = openProfile(path, storage);
    expect(first.fresh).toBe(true);
    expect(first.profile.password).not.toBe(first.profile.postgresPassword);
    expect(first.profile.jwtSecret).not.toBe(first.profile.password);
    atomicPrivateWrite(join(path, "local.env"), localEnvText(path, first.profile));
    mkdirSync(join(path, "postgres")); writeFileSync(join(path, "postgres", "PG_VERSION"), "18");
    const again = openProfile(path, storage);
    expect(again.fresh).toBe(false); expect(again.profile).toEqual(first.profile);
  });
  it("does not regenerate missing identity or partial profile", () => {
    const path = root(); const { profile } = openProfile(path, storage);
    expect(() => openProfile(path, storage)).toThrow(/Incomplete/);
    atomicPrivateWrite(join(path, "local.env"), localEnvText(path, profile));
    mkdirSync(join(path, "postgres")); writeFileSync(join(path, "postgres", "PG_VERSION"), "18");
    profile.established = true; saveProfile(path, profile, storage);
    expect(() => openProfile(path, storage)).toThrow(/Incomplete/);
  });
  it("preserves a corrupt encrypted profile", () => {
    const path = root(); writeFileSync(join(path, "profile.enc"), "broken");
    expect(() => openProfile(path, storage)).toThrow(/decrypt/);
    expect(readFileSync(join(path, "profile.enc"), "utf8")).toBe("broken");
  });
  it("never inherits backend/provider secrets or arbitrary Python paths", () => {
    process.env.OPENAI_API_KEY = "unit-not-a-secret";
    const env = localChildEnvironment(root());
    expect(env.OPENAI_API_KEY).toBeUndefined(); expect(env.DATABASE_URL).toBeUndefined();
    expect(env.JWT_SECRET_KEY).toBeUndefined(); expect(env.PYTHONPATH).toBeUndefined();
    expect(env.AGENTCORE_ENV).toBe("local");
    delete process.env.OPENAI_API_KEY;
  });
  it("refuses collisions without stopping their listener", async () => {
    const server = createServer(); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const address = server.address(); if (!address || typeof address === "string") throw new Error("No address");
      await expect(assertPortFree(address.port)).rejects.toThrow(/occupied/);
      expect(server.listening).toBe(true);
    } finally { await new Promise<void>((r) => server.close(() => r())); }
  });
});
