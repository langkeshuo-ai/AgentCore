// @vitest-environment jsdom
/**
 * 输入区「优先委派」：没这场写草稿；有这场 PATCH 这场。
 */

import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatPaneProvider } from "@/lib/chatPane";
import {
  __resetComposerDelegateModeForTests,
  clearComposerDraftDelegateMode,
  getComposerDraftDelegateMode,
  setComposerDraftDelegateMode,
} from "@/lib/composerDelegateMode";
import { notifyError } from "@/lib/toast";
import { useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const patch = vi.hoisted(() => vi.fn());
const setMode = vi.hoisted(() => vi.fn());
const conversations = vi.hoisted(() => ({
  rows: [] as { id: string; delegateMode?: boolean }[],
}));

vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => conversations.rows,
  patchConversationCache: (...args: unknown[]) => patch(...args),
}));
vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
}));
vi.mock("@/services/conversations", () => ({
  setConversationDelegateMode: (...args: unknown[]) => setMode(...args),
}));

import { ComposerDelegateMode } from "../ComposerDelegateMode";

function renderChip() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <ComposerDelegateMode />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  conversations.rows = [];
  patch.mockReset();
  patch.mockImplementation((id: string, next: { delegateMode?: boolean }) => {
    conversations.rows = conversations.rows.map((row) =>
      row.id === id ? { ...row, ...next } : row,
    );
  });
  setMode.mockReset();
  setMode.mockResolvedValue({ id: "c1", delegateMode: true });
  __resetComposerDelegateModeForTests();
  useConversationStore.setState({ currentConversationId: null });
  useAuthStore.setState({ status: "loading", user: null });
  vi.mocked(notifyError).mockClear();
});

afterEach(cleanup);

describe("ComposerDelegateMode", () => {
  it("ignores late failure after account identity changes", async () => {
    let reject!: (error: Error) => void;
    setMode.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    conversations.rows = [{ id: "c1", delegateMode: false }];
    useConversationStore.setState({ currentConversationId: "c1" });
    renderChip();
    fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
    patch.mockClear();
    vi.mocked(notifyError).mockClear();
    await act(async () => {
      useAuthStore.setState({ status: "unauthenticated", user: null });
      reject(new Error("old account request"));
    });
    expect(patch).not.toHaveBeenCalled();
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("still rolls back a failed save after the same account profile refreshes", async () => {
    const user = {
      id: "A",
      username: "a",
      displayName: "A",
      email: null,
      emailVerifiedAt: null,
      role: "user",
      avatarUrl: null,
    };
    useAuthStore.getState().setAuthenticated(user);
    let reject!: (error: Error) => void;
    setMode.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    conversations.rows = [{ id: "c1", delegateMode: false }];
    useConversationStore.setState({ currentConversationId: "c1" });
    renderChip();
    fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
    await act(async () => {
      useAuthStore
        .getState()
        .setAuthenticated({ ...user, displayName: "Updated" });
      reject(new Error("save denied"));
    });
    expect(patch).toHaveBeenLastCalledWith("c1", { delegateMode: false });
    expect(notifyError).toHaveBeenCalledWith(
      expect.any(Error),
      "切换优先委派失败",
    );
  });

  it("没这场时拨开关只写草稿", () => {
    renderChip();
    const btn = screen.getByRole("switch", { name: "优先委派" });
    expect(btn.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(btn);
    expect(getComposerDraftDelegateMode()).toBe(true);
    expect(
      screen
        .getByRole("switch", { name: "优先委派" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(setMode).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });

  it("极简时灰掉且点不动", () => {
    render(
      <MemoryRouter>
        <TooltipProvider>
          <ComposerDelegateMode chatOnly />
        </TooltipProvider>
      </MemoryRouter>,
    );
    const btn = screen.getByRole("switch", { name: "优先委派" });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    expect(btn.getAttribute("aria-checked")).toBe("false");
    expect(btn.textContent).not.toContain("关");
    fireEvent.click(btn);
    expect(getComposerDraftDelegateMode()).toBe(false);
    expect(setMode).not.toHaveBeenCalled();
  });

  it("能力方案未允许委派时禁用，但保留已保存偏好", () => {
    setComposerDraftDelegateMode(true);
    render(
      <MemoryRouter>
        <TooltipProvider>
          <ComposerDelegateMode delegateAvailable={false} />
        </TooltipProvider>
      </MemoryRouter>,
    );
    const btn = screen.getByRole("switch", { name: "优先委派" });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    expect(btn.getAttribute("aria-checked")).toBe("false");
    expect(getComposerDraftDelegateMode()).toBe(true);
    expect(btn.getAttribute("title")).toContain("已保存");
  });

  it("关着写出「· 关」，不铺底", () => {
    renderChip();
    const btn = screen.getByRole("switch", { name: "优先委派" });
    expect(btn.getAttribute("aria-checked")).toBe("false");
    const tokens = btn.className.split(/\s+/);
    expect(tokens).not.toContain("bg-muted");
    expect(tokens).not.toContain("bg-accent");
    expect(btn.textContent).toContain("· 关");
  });

  it("开着时用小点标记，不铺底", () => {
    setComposerDraftDelegateMode(true);
    renderChip();
    const btn = screen.getByRole("switch", { name: "优先委派" });
    expect(btn.getAttribute("aria-checked")).toBe("true");
    const tokens = btn.className.split(/\s+/);
    expect(tokens).not.toContain("bg-muted");
    expect(tokens).not.toContain("bg-accent");
    expect(btn.textContent).not.toContain("关");
    const dot = btn.querySelector("span.rounded-full");
    expect(dot).not.toBeNull();
    expect(dot?.className.split(/\s+/)).toContain("bg-success");
  });

  it("已有这场时拨开关写这场", async () => {
    conversations.rows = [{ id: "c1", delegateMode: false }];
    useConversationStore.setState({ currentConversationId: "c1" });
    renderChip();
    fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
    expect(patch).toHaveBeenCalledWith("c1", { delegateMode: true });
    await waitFor(() => {
      expect(setMode).toHaveBeenCalledWith("c1", true);
    });
    expect(
      screen
        .getByRole("switch", { name: "优先委派" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("这场拨开后，空草稿跟上次", async () => {
    conversations.rows = [{ id: "c1", delegateMode: false }];
    useConversationStore.setState({ currentConversationId: "c1" });
    renderChip();
    fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
    await waitFor(() => {
      expect(setMode).toHaveBeenCalledWith("c1", true);
    });
    act(() => {
      useConversationStore.setState({ currentConversationId: null });
    });
    expect(getComposerDraftDelegateMode()).toBe(true);
    expect(
      screen
        .getByRole("switch", { name: "优先委派" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it.each(["side", "child"])(
    "writes only the %s pane, never main focus",
    async (id) => {
      conversations.rows = [
        { id: "main", delegateMode: false },
        { id, delegateMode: false },
      ];
      useConversationStore.setState({ currentConversationId: "main" });
      render(
        <MemoryRouter>
          <TooltipProvider>
            <ChatPaneProvider id={id}>
              <ComposerDelegateMode />
            </ChatPaneProvider>
          </TooltipProvider>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
      await waitFor(() => expect(setMode).toHaveBeenCalledWith(id, true));
      expect(patch).not.toHaveBeenCalledWith("main", expect.anything());
    },
  );

  it("rolls back failed save and reports the error", async () => {
    conversations.rows = [{ id: "c1", delegateMode: false }];
    useConversationStore.setState({ currentConversationId: "c1" });
    setMode.mockRejectedValueOnce(new Error("denied"));
    renderChip();
    fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(patch).toHaveBeenLastCalledWith("c1", { delegateMode: false });
    expect(getComposerDraftDelegateMode()).toBe(false);
  });

  it.each([false, true])(
    "unavailable capability preserves stored preference=%s then restores it",
    (preference) => {
      setComposerDraftDelegateMode(preference);
      const view = render(
        <MemoryRouter>
          <TooltipProvider>
            <ComposerDelegateMode delegateAvailable={false} />
          </TooltipProvider>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("switch", { name: "优先委派" }));
      expect(getComposerDraftDelegateMode()).toBe(preference);
      view.rerender(
        <MemoryRouter>
          <TooltipProvider>
            <ComposerDelegateMode delegateAvailable />
          </TooltipProvider>
        </MemoryRouter>,
      );
      expect(
        screen
          .getByRole("switch", { name: "优先委派" })
          .getAttribute("aria-checked"),
      ).toBe(String(preference));
    },
  );

  it("刷新空草稿仍跟上次选用", () => {
    setComposerDraftDelegateMode(true);
    clearComposerDraftDelegateMode();
    renderChip();
    expect(
      screen
        .getByRole("switch", { name: "优先委派" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});
