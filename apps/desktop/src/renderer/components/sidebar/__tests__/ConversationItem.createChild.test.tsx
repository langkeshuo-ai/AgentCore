// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  getConversations,
  upsertConversationFront,
} from "@/hooks/useConversations";
import { queryClient } from "@/lib/queryClient";
import { api } from "@/services/api";
import { useConversationStore } from "@/stores/conversation";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/services/api", () => ({
  BASE_URL: "http://fixture.invalid",
  api: { post: vi.fn(), get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useConversations")>()),
  useArchiveConversation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteConversation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useRenameConversation: () => ({ mutate: vi.fn() }),
  useRestoreConversation: () => ({ mutate: vi.fn() }),
  useTogglePin: () => ({ mutate: vi.fn() }),
  useUnarchiveConversation: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useFolders", () => ({ useFolders: () => [] }));
vi.mock("@/stores/aiAttention", () => ({
  useConversationAwaitingAttention: () => false,
}));
vi.mock("@/stores/aiTurnActivity", () => ({
  conversationSidebarActivityStatus: () => null,
  useConversationCloudRunning: () => false,
  useConversationGraphLive: () => false,
}));
vi.mock("@/lib/railHotkeys", () => ({
  useRailHotkeyIndex: () => undefined,
  useRailHotkeyHintVisible: () => false,
}));

import { ConversationItem } from "../ConversationItem";

const parent = {
  id: "parent",
  title: "主会话",
  updatedAt: "2026-12-07T00:00:00Z",
  messageCount: 5,
  lastMessagePreview: "主会话历史",
};
const summary = {
  id: "child",
  title: "独立调研",
  updated_at: parent.updatedAt,
  message_count: 0,
  parent_conversation_id: "parent",
  side_chat_owner_id: null,
};
function PathProbe() {
  return <div data-testid="path">{useLocation().pathname}</div>;
}
function mount() {
  return render(
    <MemoryRouter initialEntries={["/conversations/parent"]}>
      <PathProbe />
      <TooltipProvider>
        <ConversationItem conversation={parent} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}
async function openCreate(menu: string) {
  if (menu === "context") fireEvent.contextMenu(screen.getByText("主会话"));
  else {
    const surface = screen.getByRole("button", {
      name: /主会话/,
    }).parentElement;
    if (!surface) throw new Error("Missing row");
    fireEvent.mouseEnter(surface);
    const more = screen.getByLabelText("更多操作");
    fireEvent.pointerDown(more);
    fireEvent.click(more);
  }
  fireEvent.click(await screen.findByRole("menuitem", { name: "新建子会话" }));
  const input = await screen.findByRole("textbox", { name: "会话名称" });
  fireEvent.change(input, { target: { value: "独立调研" } });
  return input;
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
  vi.clearAllMocks();
  queryClient.clear();
  useConversationStore.setState({ currentConversationId: "parent", byId: {} });
  upsertConversationFront(parent);
  vi.mocked(api.post).mockResolvedValue(summary);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  useConversationStore.setState({ currentConversationId: null, byId: {} });
});

describe("independent child creation", () => {
  it.each(["context", "more"])(
    "creates a named empty child from %s and opens that ID",
    async (menu) => {
      mount();
      await openCreate(menu);
      expect(api.post).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "创建" }));
      await waitFor(() =>
        expect(screen.getByTestId("path").textContent).toBe(
          "/conversations/child",
        ),
      );
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(api.post).toHaveBeenCalledWith("/v1/conversations", {
        title: "独立调研",
        parent_conversation_id: "parent",
        client_request_id: expect.any(String),
        delegate_mode: false,
      });
      expect(
        getConversations().find((row) => row.id === "child"),
      ).toMatchObject({
        parentConversationId: "parent",
        title: "独立调研",
        messageCount: 0,
      });
      expect(getConversations().find((row) => row.id === "parent")).toEqual(
        parent,
      );
      expect(useConversationStore.getState().currentConversationId).toBe(
        "child",
      );
      expect(api.get).not.toHaveBeenCalled();
    },
  );

  it("retries a lost receipt with the identical request ID and accepted title", async () => {
    vi.mocked(api.post)
      .mockRejectedValueOnce(new Error("lost receipt"))
      .mockResolvedValueOnce(summary);
    mount();
    const input = await openCreate("context");
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await screen.findByRole("alert");
    expect(input.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("path").textContent).toBe(
      "/conversations/parent",
    );
    fireEvent.click(screen.getByRole("button", { name: "重试创建" }));
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe(
        "/conversations/child",
      ),
    );
    expect(vi.mocked(api.post).mock.calls[1]).toEqual(
      vi.mocked(api.post).mock.calls[0],
    );
    expect(getConversations().filter((row) => row.id === "child")).toHaveLength(
      1,
    );
  });

  it("prevents repeated clicks while the create receipt is pending", async () => {
    let finish!: (value: typeof summary) => void;
    vi.mocked(api.post).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mount();
    await openCreate("more");
    const create = screen.getByRole("button", { name: "创建" });
    fireEvent.click(create);
    fireEvent.click(create);
    expect(api.post).toHaveBeenCalledTimes(1);
    finish(summary);
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe(
        "/conversations/child",
      ),
    );
  });
});
