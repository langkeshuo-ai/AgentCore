// @vitest-environment jsdom
import { createSideChatForCurrentConversation } from "@/services/sideChats";
import { restoreComposerDraft } from "@/stores/composer";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SelectionSideChatAction,
  quoteSelection,
} from "../SelectionSideChatAction";

vi.mock("@/lib/chatPane", () => ({ useChatPaneId: () => "c1" }));
vi.mock("@/hooks/useConversations", () => ({ useConversations: () => [] }));
vi.mock("@/lib/toast", () => ({ notifyError: vi.fn() }));
vi.mock("@/stores/composer", () => ({ restoreComposerDraft: vi.fn() }));
vi.mock("@/services/sideChats", () => ({
  createSideChatForCurrentConversation: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("SelectionSideChatAction", () => {
  it("quotes every selected line", () => {
    expect(quoteSelection("第一行\n第二行")).toBe("> 第一行\n> 第二行\n\n");
  });

  it("opens a side chat with the selected text quoted", async () => {
    vi.mocked(createSideChatForCurrentConversation).mockResolvedValue({
      id: "side-1",
    } as never);
    const removeAllRanges = vi.fn();
    const containerRef = createRef<HTMLDivElement>();
    render(
      <div ref={containerRef}>
        <span data-message-id="m1">hello world</span>
        <SelectionSideChatAction containerRef={containerRef} />
      </div>,
    );
    const message = containerRef.current?.querySelector("[data-message-id]");
    if (!message) throw new Error("missing message fixture");
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "hello world",
      getRangeAt: () => ({
        commonAncestorContainer: message,
        getBoundingClientRect: () => ({
          top: 100,
          left: 50,
          width: 100,
          height: 20,
        }),
      }),
      removeAllRanges,
    } as unknown as Selection);

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    fireEvent.click(screen.getByRole("button", { name: "在旁聊中提问" }));

    await waitFor(() =>
      expect(restoreComposerDraft).toHaveBeenCalledWith("side-1", {
        value: "> hello world\n\n",
        attachments: [],
        agentMentions: [],
      }),
    );
    expect(createSideChatForCurrentConversation).toHaveBeenCalledTimes(1);
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
  });
});
