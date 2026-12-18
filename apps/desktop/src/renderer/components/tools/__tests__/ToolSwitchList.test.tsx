// @vitest-environment jsdom
/**
 * 组装页节标题与全部打开 / 全部关闭同一行。输入区不传 showBulk。
 */

import { patchConversationCache } from "@/hooks/useConversations";
import { refreshAssembliesAfterWrite } from "@/lib/assemblyWrite";
import { notifyError } from "@/lib/toast";
import { api } from "@/services/api";
import { __resetToolSwitchStoresForTests } from "@/services/toolSwitches";
import { type AuthUser, useAuthStore } from "@/stores/auth";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", () => ({
  api: { get: vi.fn(), put: vi.fn() },
}));
vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
}));
vi.mock("@/hooks/useConversations", () => ({
  patchConversationCache: vi.fn(),
}));
vi.mock("@/lib/assemblyWrite", () => ({
  refreshAssembliesAfterWrite: vi.fn(async () => undefined),
}));

import { ToolSwitchList } from "../ToolSwitchList";

const get = vi.mocked(api.get);
const put = vi.mocked(api.put);

function account(id: string): AuthUser {
  return {
    id,
    username: id,
    displayName: id,
    email: null,
    emailVerifiedAt: null,
    role: "user",
    avatarUrl: null,
  };
}

function board(disabled: string[]) {
  const off = new Set(disabled);
  return {
    disabled,
    switches: [
      {
        id: "files",
        label: "改文件",
        summary: "写",
        doc_tool: "write",
        off: off.has("files"),
        note: null,
      },
      {
        id: "web",
        label: "上网",
        summary: "搜",
        doc_tool: "web_search",
        off: off.has("web"),
        note: null,
      },
    ],
  };
}

function withQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

function renderList(
  props: Partial<ComponentProps<typeof ToolSwitchList>> = {},
) {
  return render(
    withQuery(
      <MemoryRouter>
        <ToolSwitchList scope="draft" showBulk {...props} />
      </MemoryRouter>,
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetToolSwitchStoresForTests();
  useAuthStore.getState().setAuthenticated(account("A"));
  vi.mocked(refreshAssembliesAfterWrite).mockResolvedValue(undefined);
  get.mockReset();
  put.mockReset();
  get.mockResolvedValue(board([]));
  put.mockImplementation(async (_url: string, body: unknown) =>
    board((body as { disabled: string[] }).disabled),
  );
});

afterEach(cleanup);

describe("ToolSwitchList scope", () => {
  it.each([
    {
      scope: "draft" as const,
      caption:
        "还没有这场。改的是账号默认能力方案；所有引用这份方案的会话都会受影响。正在生成的这一轮不换；从后续回合生效。",
    },
    {
      scope: "conversation" as const,
      conversationId: "c1",
      conversationTitle: " 写稿 ",
      caption:
        "改的是「写稿」引用的能力方案；所有引用这份方案的会话都会受影响。正在生成的这一轮不换；从后续回合生效。",
    },
  ])(
    "explains the edited assembly for $scope",
    async ({ caption, ...props }) => {
      renderList(props);
      expect(await screen.findByText(caption)).toBeTruthy();
    },
  );
});

describe("ToolSwitchList account lifetime", () => {
  it.each(["draft", "conversation"] as const)(
    "ignores a late load after account changes for %s",
    async (scope) => {
      let load!: (value: ReturnType<typeof board>) => void;
      get.mockReturnValueOnce(
        new Promise((resolve) => {
          load = resolve;
        }),
      );
      renderList({
        scope,
        conversationId: scope === "conversation" ? "c1" : undefined,
      });
      await act(async () => {
        useAuthStore.getState().setAuthenticated(account("B"));
      });
      await screen.findByRole("switch", { name: "改文件" });
      vi.mocked(patchConversationCache).mockClear();
      await act(async () => {
        load(board(["files"]));
      });
      expect(
        screen
          .getByRole("switch", { name: "改文件" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(patchConversationCache).not.toHaveBeenCalled();
    },
  );

  it.each(["draft", "conversation"] as const)(
    "ignores a rejected save after unmount for %s",
    async (scope) => {
      let reject!: (error: Error) => void;
      put.mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail;
        }),
      );
      const view = renderList({
        scope,
        conversationId: scope === "conversation" ? "c1" : undefined,
      });
      fireEvent.click(await screen.findByRole("switch", { name: "改文件" }));
      view.unmount();
      await act(async () => {
        reject(new Error("old request"));
      });
      expect(notifyError).not.toHaveBeenCalled();
      expect(refreshAssembliesAfterWrite).not.toHaveBeenCalled();
    },
  );

  it.each(["draft", "conversation"] as const)(
    "ignores a late save after A-B-A for %s",
    async (scope) => {
      let save!: (value: ReturnType<typeof board>) => void;
      put.mockReturnValueOnce(
        new Promise((resolve) => {
          save = resolve;
        }),
      );
      renderList({
        scope,
        conversationId: scope === "conversation" ? "c1" : undefined,
      });
      fireEvent.click(await screen.findByRole("switch", { name: "改文件" }));
      await act(async () => {
        useAuthStore.getState().setAuthenticated(account("B"));
        useAuthStore.getState().setAuthenticated(account("A"));
      });
      await screen.findByRole("switch", { name: "改文件" });
      vi.mocked(patchConversationCache).mockClear();
      await act(async () => {
        save(board(["files"]));
      });
      expect(
        screen
          .getByRole("switch", { name: "改文件" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(patchConversationCache).not.toHaveBeenCalled();
      expect(refreshAssembliesAfterWrite).not.toHaveBeenCalled();
      expect(notifyError).not.toHaveBeenCalled();
      expect(screen.queryByText("已保存；从后续回合生效")).toBeNull();
    },
  );
});

describe("ToolSwitchList bulk", () => {
  it("keeps a successful write when refreshing assemblies fails", async () => {
    vi.mocked(refreshAssembliesAfterWrite).mockRejectedValueOnce(
      new Error("refresh offline"),
    );
    renderList();
    fireEvent.click(await screen.findByRole("switch", { name: "改文件" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "已保存；列表刷新失败，请重新打开工具箱",
    );
    expect(
      screen
        .getByRole("switch", { name: "改文件" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.queryByText("保存失败，已恢复原设置")).toBeNull();
  });

  it("reports pending, saved, and rolled-back failure truthfully", async () => {
    let save!: (value: ReturnType<typeof board>) => void;
    put.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          save = resolve;
        }),
    );
    renderList();
    fireEvent.click(await screen.findByRole("switch", { name: "改文件" }));
    expect(screen.getByRole("status").textContent).toContain("保存中");
    save(board(["files"]));
    expect(await screen.findByText("已保存；从后续回合生效")).toBeTruthy();
    put.mockRejectedValueOnce(new Error("save denied"));
    fireEvent.click(screen.getByRole("switch", { name: "改文件" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "保存失败，已恢复原设置",
    );
    expect(
      screen
        .getByRole("switch", { name: "改文件" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("都开时全部关闭写入当前这几把", async () => {
    renderList();
    expect(
      await screen.findByRole("button", { name: "全部关闭" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "全部打开" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部关闭" }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith("/v1/users/me/tool-switches", {
        disabled: ["files", "web"],
      });
    });
    expect(screen.getByRole("button", { name: "全部打开" })).toBeTruthy();
  });

  it("官方完整锁定时不拨、不出现全部开关", async () => {
    renderList({ locked: true, heading: "工具" });
    expect(await screen.findByRole("switch", { name: "改文件" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "全部关闭" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部打开" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "改文件" }));
    expect(put).not.toHaveBeenCalled();
  });

  it("节标题与全部打开同一行", async () => {
    get.mockResolvedValue(board(["files", "web"]));
    renderList({ heading: "工具" });
    const open = await screen.findByRole("button", { name: "全部打开" });
    const title = screen.getByRole("heading", { name: "工具" });
    expect(title.parentElement).toBe(open.parentElement?.parentElement);
  });

  it("都关后全部打开清空拒绝表", async () => {
    get.mockResolvedValue(board(["files", "web"]));
    renderList({ scope: "conversation", conversationId: "c1" });
    expect(
      await screen.findByRole("button", { name: "全部打开" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "全部关闭" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部打开" }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith("/v1/conversations/c1/tool-switches", {
        disabled: [],
      });
    });
  });

  it("这场只看时全部打开仍不让改文件上台", async () => {
    get.mockResolvedValue(board(["web"]));
    renderList({
      scope: "conversation",
      conversationId: "c1",
      readOnlyBoundary: true,
    });
    expect(await screen.findByText("这场只看，不会上台")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "全部打开" }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith("/v1/conversations/c1/tool-switches", {
        disabled: [],
      });
    });
    expect(screen.getByText("这场只看，不会上台")).toBeTruthy();
  });
});

function LocationProbe() {
  const loc = useLocation();
  return (
    <div data-testid="loc">{`${loc.pathname}${loc.search}${loc.hash}`}</div>
  );
}

describe("ToolSwitchList shelf", () => {
  it("一排开关卡，点卡留在本页", async () => {
    get.mockResolvedValue({
      disabled: [],
      switches: [
        {
          id: "files",
          label: "改文件",
          summary: "写",
          doc_tool: "write",
          off: false,
          note: null,
          tools: ["write", "edit"],
        },
      ],
    });
    render(
      withQuery(
        <MemoryRouter initialEntries={["/toolbox"]}>
          <Routes>
            <Route
              path="/toolbox"
              element={
                <>
                  <ToolSwitchList scope="draft" layout="shelf" />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
    expect(await screen.findByRole("heading", { name: "改文件" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "写工作区文件" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "改工作区文件里的一段" }),
    ).toBeNull();
    expect(screen.queryByRole("heading", { name: "其余" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "改文件" }));
    expect(screen.getByTestId("loc").textContent).toBe(
      "/toolbox?tool=write#tools",
    );
  });
});
