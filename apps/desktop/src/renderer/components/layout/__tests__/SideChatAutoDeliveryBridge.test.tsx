import { api } from "@/services/api";
import { loadLatestWindow } from "@/services/messages";
import { useAuthStore } from "@/stores/auth";
// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SideChatAutoDeliveryBridge } from "../SideChatAutoDeliveryBridge";

const runtime = vi.hoisted(() => ({
  isGenerating: false,
  messages: [] as { id: string }[],
}));
vi.mock("@/services/api", () => ({ api: { get: vi.fn() } }));
vi.mock("@/services/messages", () => ({ loadLatestWindow: vi.fn() }));
vi.mock("@/services/turns/streamOwnership", () => ({
  hasLocalConversationStream: () => false,
}));
vi.mock("@/stores/conversation", () => ({ getRuntime: () => runtime }));
beforeEach(() => {
  vi.clearAllMocks();
  runtime.isGenerating = false;
  runtime.messages = [];
  useAuthStore.setState({
    status: "authenticated",
    sessionVerified: true,
    user: { id: "a" } as never,
  });
  vi.mocked(api.get).mockResolvedValue({
    revision: "receipt",
    user_message_id: "material",
  });
  vi.mocked(loadLatestWindow).mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("refreshes only the two visible targets and never sends a product message", async () => {
  render(
    <SideChatAutoDeliveryBridge
      accountId="a"
      ownerId="owner"
      activeSideId="side"
    />,
  );
  await waitFor(() => expect(loadLatestWindow).toHaveBeenCalledTimes(2));
  expect(vi.mocked(loadLatestWindow).mock.calls.map((row) => row[0])).toEqual([
    "owner",
    "side",
  ]);
  expect(api.get).toHaveBeenCalledTimes(2);
});

it("does not overwrite an active generation and retries the revision once idle", async () => {
  vi.useFakeTimers();
  runtime.isGenerating = true;
  render(
    <SideChatAutoDeliveryBridge
      accountId="a"
      ownerId="owner"
      activeSideId={null}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(loadLatestWindow).not.toHaveBeenCalled();
  runtime.isGenerating = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(loadLatestWindow).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(loadLatestWindow).toHaveBeenCalledTimes(1);
});

it("ignores a late revision after account change", async () => {
  let done: (value: unknown) => void = () => {};
  vi.mocked(api.get).mockReturnValue(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  render(
    <SideChatAutoDeliveryBridge
      accountId="a"
      ownerId="owner"
      activeSideId="side"
    />,
  );
  await act(async () => {
    useAuthStore.setState({ user: { id: "b" } as never });
    done({ revision: "receipt", user_message_id: "material" });
  });
  expect(loadLatestWindow).not.toHaveBeenCalled();
  expect(api.get).toHaveBeenCalledTimes(1);
});
