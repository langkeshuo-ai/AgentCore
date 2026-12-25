// @vitest-environment jsdom
import { EvidenceBadge } from "@/components/chat/EvidenceBadge";
import { ComposerGitStatusChip } from "@/components/chat/message-input/ComposerGitStatusChip";
import { FileTabSurface } from "@/components/layout/FileTabSurface";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GitChangesSection } from "@/components/workspace/GitChangesSection";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import type { FileSource } from "@/lib/fileSource";
import { useConversationStore } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/workspace/WorkspaceModeControl", () => ({
  useWorkspaceModeState: () => ({
    effective: { isLocal: true, rootId: "owner-root" },
  }),
}));
vi.mock("@/hooks/useWorkspaces", () => ({
  useConversationWorkspace: () => ({ wsId: "folder:landed", subpath: "" }),
}));
vi.mock("@/hooks/useGitRepoStatus", () => ({
  useGitRepoStatus: () => ({
    status: { branch: "task-branch", ahead: 0, behind: 0, dirty: true },
  }),
}));
vi.mock("@/lib/capabilities", () => ({ hasLocalFiles: () => true }));
vi.mock("@/components/chat/message-input/ComposerPlusMenu", () => ({
  useComposerPlusHost: () => null,
  useComposerPlusClose: () => null,
}));
vi.mock("@/components/chat/EvidenceLedgerContext", () => ({
  useEvidenceLedgerMap: () =>
    new Map([["#r1", { id: "#r1", dossier_path: "dossier/source.txt" }]]),
}));
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/hooks/useConversationFileSource", () => ({
  useFileTabSourceState: () => ({
    pending: false,
    source: {
      id: "workspace:folder:landed",
      label: "landed",
      caps: { edit: false, watch: false, transfer: false, snapshots: false },
      listDir: async () => [],
      createFile: async () => {
        throw new Error("read-only test source");
      },
      mkdir: async () => {
        throw new Error("read-only test source");
      },
      move: async () => {
        throw new Error("read-only test source");
      },
      delete: async () => {
        throw new Error("read-only test source");
      },
      read: async () => ({
        kind: "dir",
        entries: [{ path: "pack/child.txt", name: "child.txt", isDir: false }],
      }),
    } satisfies FileSource,
  }),
}));

beforeEach(() => {
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useSidePanelStore.setState({
    open: true,
    tabs: [],
    activeTabId: "workspace",
    floats: [],
    changesOpen: false,
    changesConversationId: undefined,
    workspaceConversationId: undefined,
  });
});
afterEach(cleanup);

describe("scoped file and repository entry points", () => {
  it("opens Git changes for the chip's conversation rather than global focus", () => {
    render(<ComposerGitStatusChip conversationId="task-owner" />);
    fireEvent.click(screen.getByTestId("composer-git-status-chip"));
    expect(useSidePanelStore.getState().changesConversationId).toBe(
      "task-owner",
    );
  });

  it.each(["task-owner", null])(
    "keeps the evidence file owner %s, including explicit empty scope",
    (owner) => {
      render(
        <ChatPaneProvider id={owner}>
          <EvidenceBadge data-kind="verified">#r1</EvidenceBadge>
        </ChatPaneProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "打开约定文档文件" }));
      expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
        kind: "file",
        conversationId: owner,
      });
    },
  );

  it.each(["task-owner", null])(
    "keeps repository file owner %s for conflicts, staged and unstaged entries",
    (owner) => {
      render(
        <ChatPaneProvider id={owner}>
          <GitChangesSection
            rootId="owner-root"
            subpath="owner-repository"
            status={{
              present: true,
              branch: "task-branch",
              dirty: true,
              ahead: 0,
              behind: 0,
              conflicted: ["conflict.txt"],
              staged: [{ path: "staged.txt", code: "M " }],
              unstaged: [{ path: "unstaged.txt", code: " M" }],
            }}
            onRefresh={() => {}}
          />
        </ChatPaneProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: /未暂存/ }));
      for (const path of ["conflict.txt", "staged.txt", "unstaged.txt"]) {
        fireEvent.click(screen.getByRole("button", { name: path }));
        expect(useSidePanelStore.getState().tabs.at(-1)).toMatchObject({
          kind: "file",
          path,
          conversationId: owner,
        });
        expect(useConversationStore.getState().currentConversationId).toBe(
          "other",
        );
      }
    },
  );

  it("keeps the global file owner default when no pane scope exists", () => {
    render(
      <GitChangesSection
        rootId="global-root"
        status={{
          present: true,
          branch: "global-branch",
          dirty: true,
          ahead: 0,
          behind: 0,
          conflicted: ["global.txt"],
          staged: [],
          unstaged: [],
        }}
        onRefresh={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "global.txt" }));
    expect(useSidePanelStore.getState().tabs.at(-1)).toMatchObject({
      kind: "file",
      path: "global.txt",
      conversationId: "other",
    });
  });

  it("retains a file tab's landing workspace and conversation while opening a directory entry", async () => {
    render(
      <TooltipProvider>
        <ChatPaneProvider id="task-owner">
          <FileTabSurface
            tabId="parent"
            path="pack"
            name="pack"
            workspaceId="folder:landed"
            onClose={() => {}}
          />
        </ChatPaneProvider>
      </TooltipProvider>,
    );
    fireEvent.click(
      await screen.findByText("child.txt", {}, { timeout: 5_000 }),
    );
    expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
      kind: "file",
      path: "pack/child.txt",
      workspaceId: "folder:landed",
      conversationId: "task-owner",
    });
  });
});
