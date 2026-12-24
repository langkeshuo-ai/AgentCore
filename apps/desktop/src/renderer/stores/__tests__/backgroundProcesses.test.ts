import type { ProcessApi, ProcessListItem } from "@shared/process-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BackgroundProcessView,
  useBackgroundProcessStore,
} from "../backgroundProcesses";

const store = () => useBackgroundProcessStore.getState();

function processApi(overrides: Partial<ProcessApi> = {}): ProcessApi {
  return {
    list: async () => ({ processes: [] }),
    read: async () => ({ process_id: "p1", status: "running", output: "" }),
    stop: async () => ({ process_id: "p1", status: "exited", output: "" }),
    killConversation: async () => {},
    onEvent: () => () => {},
    ...overrides,
  };
}

const proc = (
  over: Partial<BackgroundProcessView> = {},
): BackgroundProcessView => ({
  process_id: "p1",
  conversation_id: "c1",
  command: "pnpm dev",
  status: "running",
  started_at: new Date().toISOString(),
  output: "",
  ...over,
});

beforeEach(() => {
  useBackgroundProcessStore.setState({
    byConversation: {},
    selectedId: null,
    subscribed: true, // skip real IPC subscribe in unit tests
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("showTabFor / processesFor", () => {
  it("hides tab when conversation has no processes", () => {
    expect(store().showTabFor("c1")).toBe(false);
    expect(store().showTabFor(null)).toBe(false);
  });

  it("returns a stable empty array when conversation is absent", () => {
    const a = store().processesFor("missing");
    const b = store().processesFor("missing");
    const c = store().processesFor(null);
    expect(a).toEqual([]);
    expect(a).toBe(b);
    expect(a).toBe(c);
  });

  it("shows tab once a process is recorded (including exited)", () => {
    store().applyEvent({
      type: "started",
      process_id: "p1",
      conversation_id: "c1",
      item: {
        process_id: "p1",
        command: "pnpm dev",
        status: "running",
        started_at: new Date().toISOString(),
      },
    });
    expect(store().showTabFor("c1")).toBe(true);
    store().applyEvent({
      type: "exited",
      process_id: "p1",
      conversation_id: "c1",
      exit_code: 0,
    });
    expect(store().showTabFor("c1")).toBe(true);
    expect(store().processesFor("c1")[0]?.status).toBe("exited");
  });
});

describe("applyEvent output", () => {
  it("appends stripped chunks to the matching process", () => {
    useBackgroundProcessStore.setState({
      byConversation: { c1: [proc()] },
      selectedId: "p1",
      subscribed: true,
    });
    store().applyEvent({
      type: "output",
      process_id: "p1",
      conversation_id: "c1",
      chunk: "\u001b[32mready\u001b[0m\n",
    });
    expect(store().processesFor("c1")[0]?.output).toBe("ready\n");
  });
});

describe("hydrateConversation in-flight dedup", () => {
  it("reuses one list/read for concurrent hydrates of the same conversation", async () => {
    let resolveList!: (value: { processes: ProcessListItem[] }) => void;
    const list = vi.fn(
      () =>
        new Promise<{ processes: ProcessListItem[] }>((resolve) => {
          resolveList = resolve;
        }),
    );
    const read = vi.fn(async () => ({
      process_id: "p1",
      status: "running" as const,
      output: "ready\n",
    }));
    vi.stubGlobal("window", { processApi: processApi({ list, read }) });

    const h1 = store().hydrateConversation("c1");
    const h2 = store().hydrateConversation("c1");
    expect(h2).toBe(h1);
    expect(list).toHaveBeenCalledTimes(1);

    resolveList({
      processes: [
        {
          process_id: "p1",
          command: "pnpm dev",
          status: "running",
          started_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    await Promise.all([h1, h2]);

    expect(list).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(store().processesFor("c1")).toHaveLength(1);
    expect(store().selectedId).toBe("p1");
  });

  it("keeps in-flight entries isolated per conversation", async () => {
    const resolvers: Array<(value: { processes: ProcessListItem[] }) => void> =
      [];
    const list = vi.fn(
      () =>
        new Promise<{ processes: ProcessListItem[] }>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal("window", { processApi: processApi({ list }) });

    const h1 = store().hydrateConversation("c1");
    const h2 = store().hydrateConversation("c2");
    expect(list).toHaveBeenCalledTimes(2);

    resolvers[0]?.({ processes: [] });
    resolvers[1]?.({ processes: [] });
    await Promise.all([h1, h2]);
    expect(store().byConversation.c1).toEqual([]);
    expect(store().byConversation.c2).toEqual([]);
  });

  it("clears the in-flight entry on failure so a retry can list again", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("ipc down"))
      .mockResolvedValueOnce({ processes: [] });
    vi.stubGlobal("window", { processApi: processApi({ list }) });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await store().hydrateConversation("c1");
    expect(list).toHaveBeenCalledTimes(1);

    await store().hydrateConversation("c1");
    expect(list).toHaveBeenCalledTimes(2);
    expect(store().processesFor("c1")).toEqual([]);
    errorSpy.mockRestore();
  });

  it("re-lists after the previous hydrate settles", async () => {
    const list = vi.fn(async () => ({ processes: [] }));
    vi.stubGlobal("window", { processApi: processApi({ list }) });

    await store().hydrateConversation("c1");
    await store().hydrateConversation("c1");
    expect(list).toHaveBeenCalledTimes(2);
  });
});
