// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  switchConversation: vi.fn(),
  notifyError: vi.fn(),
}));

vi.mock("@/hooks/useConversations", () => ({
  useCopyLatestTurnArchive: () => ({ mutate: mocks.mutate, isPending: false }),
}));
vi.mock("@/lib/chatPane", () => ({ useChatPaneId: () => "conv-1" }));
vi.mock("@/stores/conversation", () => ({
  useConversationStore: (
    sel: (s: { switchConversation: (id: string) => void }) => unknown,
  ) => sel({ switchConversation: mocks.switchConversation }),
}));
vi.mock("@/lib/toast", () => ({
  notifyError: (...args: unknown[]) => mocks.notifyError(...args),
}));

import { CopyArchivedTurnAction } from "../MessageActions";

afterEach(() => {
  cleanup();
  mocks.mutate.mockReset();
  mocks.switchConversation.mockReset();
  mocks.notifyError.mockReset();
});

describe("CopyArchivedTurnAction", () => {
  it("requests the latest archived turn as an independent conversation", () => {
    render(
      <MemoryRouter>
        <TooltipProvider>
          <CopyArchivedTurnAction />
        </TooltipProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制历史轮次" }));
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).toHaveBeenCalledWith(
      { id: "conv-1" },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });
});
