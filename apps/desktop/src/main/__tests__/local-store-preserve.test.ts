import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { TEST_ROOT } = vi.hoisted(() => {
  const tmp =
    globalThis.process.env.TMPDIR ??
    globalThis.process.env.TEMP ??
    globalThis.process.env.TMP ??
    "/tmp";
  return { TEST_ROOT: `${tmp}/local-store-preserve-${globalThis.process.pid}` };
});

vi.mock("electron", () => ({
  app: { getPath: () => TEST_ROOT },
  ipcMain: { handle: vi.fn() },
}));

import {
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  LOCAL_STORE_CHANNELS,
  type LocalStoreConversationPayload,
  type LocalStoreSnapshot,
} from "@shared/local-store-contract";
import { ipcMain } from "electron";
import {
  registerLocalStoreIpc,
  sweepOrphanLocalStoreFiles,
} from "../local-store";

type Handler = (event: unknown, arg?: unknown) => Promise<unknown>;

function handlerFor(channel: string): Handler {
  const calls = (ipcMain.handle as unknown as { mock: { calls: unknown[][] } })
    .mock.calls;
  const found = calls.find((c) => c[0] === channel);
  if (!found) throw new Error(`no handler registered for ${channel}`);
  return found[1] as Handler;
}

function payload(index: number): LocalStoreConversationPayload {
  return {
    conversation: {
      id: `conv-${index}`,
      title: `Conversation ${index}`,
      updatedAt: new Date(1_700_000_000_000 + index).toISOString(),
      messageCount: 1,
      lastMessagePreview: `message-${index}`,
      openedAt: index,
      byteSize: 0,
    },
    messages: [{ id: `m-${index}`, role: "user", content: `message-${index}` }],
    memoryUpdates: [],
    hasMoreBefore: false,
    hasMoreAfter: false,
  };
}

registerLocalStoreIpc();

describe("local-store preserves evicted and orphan payloads", () => {
  beforeEach(async () => {
    await rm(TEST_ROOT, { recursive: true, force: true });
  });

  afterAll(async () => {
    await rm(TEST_ROOT, { recursive: true, force: true });
  });

  it("quarantines an orphan conversation file instead of unlinking it", async () => {
    const put = handlerFor(LOCAL_STORE_CHANNELS.putOpenedConversation);
    await put(null, payload(1));
    const convDir = join(TEST_ROOT, "local-store", "conversations");
    await mkdir(convDir, { recursive: true });
    const orphan = join(convDir, "orphan.json");
    const content = '{"recoverable":true}';
    await writeFile(orphan, content, "utf-8");

    await sweepOrphanLocalStoreFiles();

    await expect(readFile(orphan, "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    const quarantine = join(TEST_ROOT, "local-store", "quarantine");
    const names = await readdir(quarantine);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^orphan\.\d+-\d+\.json$/);
    expect(await readFile(join(quarantine, names[0]), "utf-8")).toBe(content);
  });

  it("evicts the oldest conversation from the active index but keeps its payload", async () => {
    const put = handlerFor(LOCAL_STORE_CHANNELS.putOpenedConversation);
    for (let index = 0; index < 21; index += 1) {
      await put(null, payload(index));
    }
    const snapshot = (await handlerFor(LOCAL_STORE_CHANNELS.getSnapshot)(
      null,
    )) as LocalStoreSnapshot;
    expect(snapshot.conversations).toHaveLength(20);
    expect(snapshot.conversations.some((c) => c.id === "conv-0")).toBe(false);

    const quarantine = join(TEST_ROOT, "local-store", "quarantine");
    const names = await readdir(quarantine);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^conv-0\.\d+-\d+\.json$/);
    const preserved = JSON.parse(
      await readFile(join(quarantine, names[0]), "utf-8"),
    ) as { messages: Array<{ content: string }> };
    expect(preserved.messages[0].content).toBe("message-0");
  });
});
