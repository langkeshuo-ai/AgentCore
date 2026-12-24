// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { FileBrowser } from "@/components/workspace/FileBrowser";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import type { FileSource } from "@/lib/fileSource";
import { useConversationStore } from "@/stores/conversation";
import { useSidePanelStore } from "@/stores/sidePanel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/files/FileTree", () => ({
  FileTree: ({
    onOpenFile,
  }: { onOpenFile: (path: string, name: string) => void }) => (
    <button type="button" onClick={() => onOpenFile("notes.md", "notes.md")}>
      open owner file
    </button>
  ),
}));

afterEach(cleanup);
it("opens a directory selection using the directory's Pane, not chat focus", () => {
  useConversationStore.setState({ currentConversationId: "other" });
  useSidePanelStore.setState({ tabs: [] });
  render(
    <TooltipProvider>
      <ChatPaneProvider id="task-owner">
        <FileBrowser
          source={{ id: "local:owner-root", caps: {} } as FileSource}
        />
      </ChatPaneProvider>
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "open owner file" }));
  expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
    conversationId: "task-owner",
    path: "notes.md",
  });
});
