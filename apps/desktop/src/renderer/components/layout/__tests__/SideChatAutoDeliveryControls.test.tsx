import { api } from "@/services/api";
import { useAuthStore } from "@/stores/auth";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
// @vitest-environment jsdom
/** Linked-chat controls only; all requests mocked, no product/runtime mutation. */
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SideChatAutoDeliveryControls } from "../SideChatAutoDeliveryControls";

vi.mock("@/services/api", () => ({ api: { get: vi.fn(), patch: vi.fn() } }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
  }: {
    children: ReactNode;
    onSelect?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
}));
const enabled = {
  enabled: true,
  direction: "both",
  error: null,
  latest_status: null,
  latest_detail: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({
    status: "authenticated",
    sessionVerified: true,
    user: { id: "a" } as never,
  });
  vi.mocked(api.get).mockResolvedValue(enabled);
  vi.mocked(api.patch).mockResolvedValue({});
});
afterEach(cleanup);

it("shows enabled state and pauses with the existing authenticated PATCH boundary", async () => {
  vi.mocked(api.get)
    .mockResolvedValueOnce(enabled)
    .mockResolvedValue({ ...enabled, enabled: false });
  render(<SideChatAutoDeliveryControls accountId="a" conversationId="side" />);
  fireEvent.click(await screen.findByText("自动传递：已开启 · 暂停"));
  await waitFor(() =>
    expect(api.patch).toHaveBeenCalledWith("/v1/conversations/side", {
      side_chat_auto_delivery: { enabled: false, direction: "both" },
    }),
  );
  expect(await screen.findByText("自动传递：已暂停 · 开启")).toBeTruthy();
});

it("changes direction without enabling a paused link", async () => {
  vi.mocked(api.get).mockResolvedValue({ ...enabled, enabled: false });
  render(<SideChatAutoDeliveryControls accountId="a" conversationId="side" />);
  fireEvent.click(await screen.findByText("传递方向：双向"));
  await waitFor(() =>
    expect(api.patch).toHaveBeenCalledWith("/v1/conversations/side", {
      side_chat_auto_delivery: { enabled: false, direction: "main-to-side" },
    }),
  );
});

it("exposes status failures rather than pretending the link is enabled", async () => {
  vi.mocked(api.get).mockRejectedValue(new Error("offline"));
  render(<SideChatAutoDeliveryControls accountId="a" conversationId="side" />);
  expect(await screen.findByText("无法读取自动传递状态")).toBeTruthy();
  expect(screen.queryByText("自动传递：已开启 · 暂停")).toBeNull();
  expect(api.patch).not.toHaveBeenCalled();
});

it("ignores late account-A status after switching the authenticated account", async () => {
  let resolve: (value: typeof enabled) => void = () => {};
  vi.mocked(api.get).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(<SideChatAutoDeliveryControls accountId="a" conversationId="side" />);
  await act(async () => {
    useAuthStore.setState({ user: { id: "b" } as never });
    resolve(enabled);
  });
  expect(screen.queryByText("自动传递：已开启 · 暂停")).toBeNull();
  expect(api.patch).not.toHaveBeenCalled();
});
