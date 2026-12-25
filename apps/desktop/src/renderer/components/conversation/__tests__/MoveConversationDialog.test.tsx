// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  notifyError: vi.fn(),
}));

vi.mock("@/hooks/useConversations", () => ({
  useMoveConversation: () => ({ mutate: mocks.mutate, isPending: false }),
}));

vi.mock("@/lib/toast", () => ({
  notifyError: mocks.notifyError,
  notifyInfo: vi.fn(),
}));

import { MoveConversationDialog } from "@/components/conversation/MoveConversationDialog";
import type { FolderMeta } from "@/services/folders";

const folder = (
  id: string,
  name: string,
  extra: Partial<FolderMeta> = {},
): FolderMeta => ({
  id,
  name,
  mode: "cloud",
  localRootId: null,
  localSubpath: null,
  myRole: "owner",
  ...extra,
});

const folders: FolderMeta[] = [
  folder("f-own", "项目甲"),
  folder("f-current", "当前项目"),
  folder("f-shared", "共享可编辑", { myRole: "editor", ownerUserId: "other" }),
  folder("f-readonly", "只读共享", { myRole: "viewer", ownerUserId: "other" }),
  folder("f-local", "本机项目", {
    mode: "local",
    localRootId: "root-1",
    localSubpath: "",
  }),
];

function mount(
  currentFolderId: string | null,
  onClose = vi.fn(),
  list = folders,
) {
  render(
    <MoveConversationDialog
      conversationId="c1"
      conversationTitle="已经开始的对话"
      currentFolderId={currentFolderId}
      folders={list}
      onClose={onClose}
    />,
  );
  return onClose;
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
  mocks.mutate.mockReset();
  mocks.notifyError.mockReset();
});

afterEach(cleanup);

describe("MoveConversationDialog", () => {
  it("lists only writable folders other than the current one, and explains the move boundary", () => {
    mount("f-current");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("已经开始的对话");
    expect(dialog.textContent).toContain("只移动对话");
    expect(dialog.textContent).toContain("工作区里的文件不会跟着移动");
    expect(screen.getByRole("button", { name: "项目甲" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "共享可编辑" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "本机项目" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "当前项目" })).toBeNull();
    expect(screen.queryByRole("button", { name: "只读共享" })).toBeNull();
    expect(screen.getByText("只读共享")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "移出文件夹，回到快速对话" }),
    ).toBeTruthy();
  });

  it("offers no detach action for a conversation already in quick chat", () => {
    mount(null);
    expect(
      screen.queryByRole("button", { name: "移出文件夹，回到快速对话" }),
    ).toBeNull();
  });

  it("moves to the clicked target, closes on success, and maps errors through notifyError", () => {
    const onClose = mount(null);
    fireEvent.click(screen.getByRole("button", { name: "共享可编辑" }));
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    const [vars, callbacks] = mocks.mutate.mock.calls[0];
    expect(vars).toEqual({ id: "c1", folderId: "f-shared" });
    callbacks.onSuccess();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "项目甲" }));
    const [, failedCallbacks] = mocks.mutate.mock.calls[1];
    const error = new Error("只有对话创建者可以移动对话");
    failedCallbacks.onError(error);
    expect(mocks.notifyError).toHaveBeenCalledWith(error, "移动失败");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("returns to quick chat with an explicit null folder", () => {
    mount("f-current");
    fireEvent.click(
      screen.getByRole("button", { name: "移出文件夹，回到快速对话" }),
    );
    expect(mocks.mutate.mock.calls[0][0]).toEqual({ id: "c1", folderId: null });
  });

  it("explains the empty state when no writable destination exists", () => {
    mount("f-current", vi.fn(), [folders[1], folders[3]]);
    expect(screen.getByText(/还没有可移入的文件夹/)).toBeTruthy();
    expect(screen.getByText("只读共享")).toBeTruthy();
  });
});
