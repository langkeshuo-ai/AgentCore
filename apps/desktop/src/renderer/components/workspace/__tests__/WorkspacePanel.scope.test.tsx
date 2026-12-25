// @vitest-environment jsdom
import { WorkspaceMode } from "@/components/workspace/WorkspacePanel";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { useConversationStore } from "@/stores/conversation";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/hooks/useConversationFileSource", () => ({
  useConversationFileSource: (id: string) => ({
    id: `workspace:${id}`,
    caps: {},
  }),
}));
vi.mock("@/hooks/useWorkspaces", () => ({
  useConversationWorkspace: () => null,
}));
vi.mock("@/hooks/useExternalGrants", () => ({
  useExternalGrants: () => ({ data: [] }),
}));
vi.mock("@/lib/capabilities", () => ({ hasLocalFiles: () => true }));
vi.mock("@/components/workspace/FilesSection", () => ({
  FilesSection: ({ source }: { source: { id: string } }) => (
    <div>files:{source.id}</div>
  ),
}));
vi.mock("@/components/workspace/ExternalMountsSection", () => ({
  ExternalMountsSection: ({ conversationId }: { conversationId: string }) => (
    <div>mounts:{conversationId}</div>
  ),
}));
vi.mock("@/components/workspace/WorkspaceModeBar", () => ({
  WorkspaceModeBar: () => null,
}));
vi.mock("@/components/workspace/WorkspaceClientTools", () => ({
  WorkspaceClientTools: () => null,
}));
vi.mock("@/components/workspace/TrashSection", () => ({
  LocalTrashSection: () => null,
  TrashSection: () => null,
}));

afterEach(cleanup);
it("lists the scoped owner's directory and external grants instead of the focused chat", () => {
  useConversationStore.setState({ currentConversationId: "other-chat" });
  render(
    <ChatPaneProvider id="task-owner">
      <WorkspaceMode />
    </ChatPaneProvider>,
  );
  expect(screen.getByText("files:workspace:task-owner")).toBeTruthy();
  expect(screen.getByText("mounts:task-owner")).toBeTruthy();
  expect(screen.queryByText("files:workspace:other-chat")).toBeNull();
});
