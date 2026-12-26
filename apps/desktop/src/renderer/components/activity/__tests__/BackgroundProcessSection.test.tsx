import { useBackgroundProcessStore } from "@/stores/backgroundProcesses";
import type { ProcessApi, ProcessListItem } from "@shared/process-contract";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @vitest-environment jsdom
import { BackgroundProcessSection } from "../BackgroundProcessSection";

function mockApi(processes: ProcessListItem[], output = "ready\n"): ProcessApi {
  return {
    list: async () => ({ processes }),
    read: async () => ({
      process_id: processes[0]?.process_id ?? "p1",
      status: processes[0]?.status ?? "running",
      output,
    }),
    stop: async () => ({
      process_id: processes[0]?.process_id ?? "p1",
      status: "exited",
      output,
    }),
    killConversation: async () => {},
    onEvent: () => () => {},
  };
}

beforeEach(() => {
  useBackgroundProcessStore.setState({
    byConversation: {},
    selectedId: null,
    subscribed: false,
  });
});

afterEach(() => {
  cleanup();
  window.processApi = undefined;
  useBackgroundProcessStore.setState({
    byConversation: {},
    selectedId: null,
    subscribed: false,
  });
});

describe("BackgroundProcessSection", () => {
  it("shows running processes with a status bar and expandable output", async () => {
    window.processApi = mockApi([
      {
        process_id: "p1",
        name: "dev server",
        command: "pnpm dev",
        status: "running",
        started_at: new Date().toISOString(),
      },
    ]);
    render(<BackgroundProcessSection conversationId="c1" />);
    expect(await screen.findByText("dev server")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /后台进程：运行中 1；共 1 项/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /dev server/ }));
    await waitFor(() => expect(screen.getByText("ready")).toBeTruthy());
    expect(screen.getByRole("button", { name: "停止进程" })).toBeTruthy();
  });

  it("counts exited failures separately in the background process summary", async () => {
    window.processApi = mockApi([
      {
        process_id: "p1",
        command: "pnpm dev",
        status: "exited",
        started_at: new Date().toISOString(),
        exit_code: 0,
      },
      {
        process_id: "p2",
        command: "pnpm test",
        status: "exited",
        started_at: new Date().toISOString(),
        exit_code: 2,
      },
    ]);
    render(<BackgroundProcessSection conversationId="c1" />);
    expect(await screen.findByText("pnpm test")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /后台进程：已退出 1，失败 1；共 2 项/ }),
    ).toBeTruthy();
  });

  it("marks exited processes without an exit code as neutral unknown", async () => {
    window.processApi = mockApi([
      {
        process_id: "p1",
        command: "pnpm dev",
        status: "exited",
        started_at: new Date().toISOString(),
        exit_code: null,
      },
    ]);
    render(<BackgroundProcessSection conversationId="c1" />);
    expect(await screen.findByText("pnpm dev")).toBeTruthy();
    expect(screen.getByText("已退出 · 无退出码")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /后台进程：无退出码 1；共 1 项/ }),
    ).toBeTruthy();
  });

  it("expanding a process reads output once (selectProcess loads it)", async () => {
    const read = vi.fn(async () => ({
      process_id: "p1",
      status: "running" as const,
      output: "ready\n",
    }));
    window.processApi = {
      ...mockApi([
        {
          process_id: "p1",
          name: "dev server",
          command: "pnpm dev",
          status: "running",
          started_at: new Date().toISOString(),
        },
      ]),
      read,
    };
    render(<BackgroundProcessSection conversationId="c1" />);
    expect(await screen.findByText("dev server")).toBeTruthy();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /dev server/ }));
    expect(read).toHaveBeenCalledTimes(2);
  });
});
