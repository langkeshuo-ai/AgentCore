// @vitest-environment jsdom
import { continueTurn, runRegenerate } from "@/services/turns";
import { useConversationStore } from "@/stores/conversation";
import { useOrchestrationRecoveryStore } from "@/stores/orchestrationRecovery";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrchestrationRecoveryBar } from "../resume/OrchestrationRecoveryBar";

vi.mock("@/services/turns", () => ({
  runRegenerate: vi.fn(),
  continueTurn: vi.fn(),
}));

function renderBar(
  props: Partial<React.ComponentProps<typeof OrchestrationRecoveryBar>> = {},
) {
  return render(
    <OrchestrationRecoveryBar
      conversationId="conv-1"
      messageId="asst-1"
      userMessageId="u1"
      variant="error"
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.mocked(runRegenerate).mockReset().mockResolvedValue(undefined);
  vi.mocked(continueTurn).mockReset().mockResolvedValue(undefined);
  useConversationStore.setState({ currentConversationId: "conv-1", byId: {} });
  useOrchestrationRecoveryStore.setState({ byKey: {} });
});

afterEach(() => {
  cleanup();
});

describe("OrchestrationRecoveryBar", () => {
  it("renders retry + new-turn continue actions with failure copy", () => {
    renderBar();
    expect(screen.getByTestId("orchestration-recovery-bar")).toBeTruthy();
    expect(
      screen.getByText("编排失败，可重试本轮或新开一轮继续。"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /重试本轮/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /新开一轮继续/ })).toBeTruthy();
  });

  it("retry calls runRegenerate(userMessageId) and blocks duplicate clicks while busy", async () => {
    const retryGate: { resolve: (() => void) | null } = { resolve: null };
    vi.mocked(runRegenerate).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          retryGate.resolve = resolve;
        }),
    );
    renderBar();
    const retry = screen.getByTestId("orchestration-recovery-retry");
    fireEvent.click(retry);
    expect(runRegenerate).toHaveBeenCalledTimes(1);
    expect(runRegenerate).toHaveBeenCalledWith("u1");
    expect(retry.textContent).toContain("重试中…");
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    expect(
      (
        screen.getByTestId(
          "orchestration-recovery-continue",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(retry);
    expect(runRegenerate).toHaveBeenCalledTimes(1);

    retryGate.resolve?.();
    await waitFor(() => {
      expect(retry.textContent).toContain("重试本轮");
    });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
  });

  it("continue calls continueTurn(conversationId)", async () => {
    renderBar();
    fireEvent.click(screen.getByTestId("orchestration-recovery-continue"));
    await waitFor(() => {
      expect(continueTurn).toHaveBeenCalledWith("conv-1");
    });
  });

  it("shows the failure hint when the action raises a conversation error", async () => {
    vi.mocked(runRegenerate).mockImplementation(async () => {
      useConversationStore
        .getState()
        .setError("网络中断，请重试。", null, "conv-1", null);
    });
    renderBar();
    fireEvent.click(screen.getByTestId("orchestration-recovery-retry"));
    await waitFor(() => {
      expect(
        screen.getByTestId("orchestration-recovery-error").textContent,
      ).toBe("网络中断，请重试。");
    });
  });

  it("disables retry without a preceding user message but keeps continue", () => {
    renderBar({ userMessageId: null });
    expect(
      (screen.getByTestId("orchestration-recovery-retry") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          "orchestration-recovery-continue",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("gates both actions while Retry-After is counting down", () => {
    renderBar({ retryAfterSec: 30 });
    expect(
      screen.getByTestId("orchestration-recovery-wait").textContent,
    ).toContain("约 30 秒后可重试");
    expect(
      (screen.getByTestId("orchestration-recovery-retry") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          "orchestration-recovery-continue",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("refuses to start while the turn is still generating", async () => {
    useConversationStore.getState().setGenerating(true, "conv-1");
    renderBar();
    fireEvent.click(screen.getByTestId("orchestration-recovery-retry"));
    await waitFor(() => {
      expect(
        screen.getByTestId("orchestration-recovery-error").textContent,
      ).toBe("当前回合仍在生成中，请稍后再试");
    });
    expect(runRegenerate).not.toHaveBeenCalled();
  });
});
