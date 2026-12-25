// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { notifyInfo } from "@/lib/toast";
import type { Conversation } from "@/stores/conversation";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// Full-suite CPU contention can push these jsdom tests past the 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const mocks = vi.hoisted(() => ({
  deleteAsync: vi.fn().mockResolvedValue(undefined),
  restore: vi.fn(),
  moveMutate: vi.fn(),
}));

vi.mock("@/hooks/useConversations", () => ({
  useArchiveConversation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteConversation: () => ({ mutateAsync: mocks.deleteAsync }),
  useRenameConversation: () => ({ mutate: vi.fn() }),
  useRestoreConversation: () => ({ mutate: mocks.restore }),
  useTogglePin: () => ({ mutate: vi.fn() }),
  useUnarchiveConversation: () => ({ mutate: vi.fn() }),
  useMoveConversation: () => ({ mutate: mocks.moveMutate, isPending: false }),
}));

vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => [
    {
      id: "f-target",
      name: "目标文件夹",
      mode: "cloud",
      localRootId: null,
      localSubpath: null,
      myRole: "owner",
    },
  ],
}));

vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
}));

vi.mock("@/stores/conversation", () => ({
  useConversationStore: (
    sel: (s: {
      currentConversationId: string | null;
      byId: Record<string, never>;
      switchConversation: () => void;
      dropConversationRuntime: () => void;
    }) => unknown,
  ) =>
    sel({
      currentConversationId: null,
      byId: {},
      switchConversation: vi.fn(),
      dropConversationRuntime: vi.fn(),
    }),
  useConversationGenerating: () => false,
}));

vi.mock("@/stores/aiAttention", () => ({
  useConversationAwaitingAttention: () => false,
}));

vi.mock("@/stores/aiTurnActivity", () => ({
  conversationSidebarActivityStatus: () => null,
  useConversationCloudRunning: () => false,
  useConversationGraphLive: () => false,
}));

vi.mock("@/stores/interactions", () => ({
  isAwaitingUserEntry: () => false,
  isColdResumeKind: () => false,
  useInteractionStore: (sel: (s: { byId: Map<string, never> }) => unknown) =>
    sel({ byId: new Map<string, never>() }),
}));

vi.mock("@/stores/pausedTurns", () => ({
  usePausedTurnStore: (sel: (s: { pending: never[] }) => unknown) =>
    sel({ pending: [] }),
}));

vi.mock("@/stores/share", () => ({
  useShareStore: { getState: () => ({ open: vi.fn() }) },
}));

import { ConversationManageRow } from "../ConversationManageRow";

const conv: Conversation = {
  id: "c1",
  title: "定价讨论",
  updatedAt: "2026-08-01T00:00:00Z",
  messageCount: 3,
  lastMessagePreview: "先看回收站。",
};

function renderRow() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <ConversationManageRow conversation={conv} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function rowGroup() {
  return screen.getByText("定价讨论").closest(".group") as HTMLElement;
}

function expectNoConfirmStep() {
  expect(screen.queryByText(/确认删除/)).toBeNull();
  expect(screen.queryByLabelText("取消")).toBeNull();
}

function clickUndo() {
  const opts = vi.mocked(notifyInfo).mock.calls[0]?.[1] as
    | { action?: { onClick?: () => void } }
    | undefined;
  opts?.action?.onClick?.();
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

beforeEach(() => {
  mocks.deleteAsync.mockReset();
  mocks.deleteAsync.mockResolvedValue(undefined);
  mocks.restore.mockReset();
  mocks.moveMutate.mockReset();
  vi.mocked(notifyInfo).mockReset();
});

afterEach(cleanup);

describe("ConversationManageRow delete", () => {
  it("soft-deletes from the more menu without a confirm step, and undo restores", async () => {
    renderRow();
    fireEvent.mouseEnter(rowGroup());
    const more = screen.getByLabelText("更多操作");
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    fireEvent.click(await screen.findByText("删除对话"));

    await waitFor(() => expect(mocks.deleteAsync).toHaveBeenCalledWith("c1"));
    expectNoConfirmStep();
    expect(notifyInfo).toHaveBeenCalledWith(
      "已删除对话",
      expect.objectContaining({
        description: "定价讨论",
        action: expect.objectContaining({ label: "撤销" }),
      }),
    );

    clickUndo();
    expect(mocks.restore).toHaveBeenCalledWith("c1");
  });

  it("soft-deletes from the context menu without a confirm step", async () => {
    renderRow();
    fireEvent.contextMenu(rowGroup());
    fireEvent.click(await screen.findByText("删除对话"));

    await waitFor(() => expect(mocks.deleteAsync).toHaveBeenCalledWith("c1"));
    expectNoConfirmStep();
  });

  it("offers 移到文件夹 in both menus and submits the picked folder", async () => {
    renderRow();
    fireEvent.contextMenu(rowGroup());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "移到文件夹…" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "目标文件夹" }));
    expect(mocks.moveMutate).toHaveBeenCalledTimes(1);
    expect(mocks.moveMutate.mock.calls[0][0]).toEqual({
      id: "c1",
      folderId: "f-target",
    });
    act(() => mocks.moveMutate.mock.calls[0][1].onSuccess());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.mouseEnter(rowGroup());
    const more = screen.getByLabelText("更多操作");
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "移到文件夹…" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});
