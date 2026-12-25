// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { queryClient } from "@/lib/queryClient";
import { workspaceKeys } from "@/lib/queryKeys";
import { useConversationStore } from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import { useSidePanelStore } from "@/stores/sidePanel";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityEnvironment } from "../ActivityEnvironment";

const originalFs = Object.getOwnPropertyDescriptor(window, "fsApi");
function show(owner: string | null = "owner") {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ChatPaneProvider id={owner}>
          <ActivityEnvironment />
        </ChatPaneProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
function workspace(location: "local" | "cloud") {
  queryClient.setQueryData(workspaceKeys.list, [
    {
      wsId: "conv:owner",
      name: "隔离项目",
      location,
      rootId: location === "local" ? "root-owner" : null,
      subpath: location === "local" ? "task" : "",
      hasFiles: true,
    },
  ]);
}
beforeEach(() => {
  queryClient.clear();
  queryClient.setQueryData(workspaceKeys.list, []);
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useExecutionStore.setState({ byId: {} });
  useSidePanelStore.setState({ activitySection: "activity" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  if (originalFs) Object.defineProperty(window, "fsApi", originalFs);
  else Reflect.deleteProperty(window, "fsApi");
});

describe("activity environment facts", () => {
  it("marks a missing bound root unavailable instead of displaying its old path as usable", async () => {
    workspace("local");
    Object.defineProperty(window, "fsApi", {
      configurable: true,
      value: {
        listRoots: vi.fn(async () => [
          {
            id: "root-owner",
            name: "旧目录",
            absPath: "C:/fixture/missing",
            missing: true,
          },
        ]),
      },
    });
    show();
    expect(await screen.findByText(/绑定目录不可用/)).toBeTruthy();
    expect(screen.queryByText(/C:\/fixture\/missing/)).toBeNull();
  });

  it("calls a managed binding application-managed without claiming an observed execution path", () => {
    workspace("cloud");
    show();
    expect(screen.getByText("隔离项目")).toBeTruthy();
    expect(screen.getByText(/应用管理工作区/)).toBeTruthy();
    expect(screen.queryByText(/绑定位置不代表实际执行位置/)).toBeNull();
    expect(screen.queryByText(/执行目录未回传/)).toBeNull();
    expect(screen.queryByText(/云端/)).toBeNull();
  });

  it("keeps an explicit empty pane free of another conversation's project", () => {
    workspace("local");
    show(null);
    expect(screen.queryByText("隔离项目")).toBeNull();
    expect(screen.getByText(/未绑定会话/)).toBeTruthy();
  });
});
