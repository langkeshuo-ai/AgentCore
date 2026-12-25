// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import type { FolderMeta } from "@/services/folders";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceGroupHeader } from "../WorkspaceGroupHeader";

const renameFolder = vi.hoisted(() => vi.fn());

vi.mock("@/components/folders/FolderMembersDialog", () => ({
  FolderMembersDialog: () => null,
}));
vi.mock("@/hooks/useConversations", () => ({
  useArchiveConversation: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/useFolders", () => ({
  useDeleteFolder: () => ({ mutate: vi.fn() }),
  usePermanentDeleteFolder: () => ({ mutate: vi.fn() }),
  useRestoreFolder: () => ({ mutate: vi.fn() }),
  useUpdateFolder: () => ({ mutate: renameFolder }),
  useFolderTrash: () => ({ data: undefined }),
  releaseFolderConversations: vi.fn(() => false),
}));
vi.mock("@/lib/newConversation", () => ({
  startNewConversation: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
}));
vi.mock("@/stores/conversation", () => ({
  useConversationStore: (
    sel: (s: {
      currentConversationId: null;
      dropConversationRuntime: () => void;
    }) => unknown,
  ) =>
    sel({
      currentConversationId: null,
      dropConversationRuntime: vi.fn(),
    }),
}));

const folder: FolderMeta = {
  id: "f1",
  name: "video-distillation-workbench-preview-20261216",
  mode: "local",
  localRootId: "root-1",
  localSubpath: null,
};

function renderHeader() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <WorkspaceGroupHeader
          folder={folder}
          convs={[]}
          expanded
          onToggleExpanded={() => {}}
        />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

async function openRename() {
  const trigger = screen.getByLabelText("文件夹操作");
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
  const item = await screen.findByRole("menuitem", { name: "重命名" });
  fireEvent.click(item);
  const input = (await screen.findByLabelText(
    "重命名文件夹",
  )) as HTMLInputElement;
  return input;
}

beforeEach(() => renameFolder.mockClear());
afterEach(cleanup);

describe("WorkspaceGroupHeader · project rename", () => {
  it("selects the existing raw name so typing replaces it", async () => {
    renderHeader();
    const input = await openRename();
    await waitFor(() => {
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(folder.name.length);
    });
  });

  it("renames a local project inline from the sidebar menu", async () => {
    renderHeader();
    const input = await openRename();
    expect(input.value).toBe(folder.name);
    fireEvent.change(input, { target: { value: "  视频蒸馏工作台  " } });
    fireEvent.blur(input);
    expect(renameFolder).toHaveBeenCalledWith(
      { id: "f1", patch: { name: "视频蒸馏工作台" } },
      { onError: expect.any(Function) },
    );
  });

  it("Escape cancels without renaming", async () => {
    renderHeader();
    const input = await openRename();
    fireEvent.change(input, { target: { value: "另一个名字" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByText(folder.name)).toBeTruthy();
    expect(renameFolder).not.toHaveBeenCalled();
  });

  it("does not submit a blank name", async () => {
    renderHeader();
    const input = await openRename();
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    expect(screen.getByText(folder.name)).toBeTruthy();
    expect(renameFolder).not.toHaveBeenCalled();
  });
});
