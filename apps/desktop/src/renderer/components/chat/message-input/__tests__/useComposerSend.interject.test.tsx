// @vitest-environment jsdom
/**
 * 生成中再发：interjectEnabled 决定默认 steer（插话）还是 queue（排队）；
 * 旁聊 pane 的发送必须钉在 pane id，而不是页面焦点会话。
 */
import { ChatPaneProvider } from "@/lib/chatPane";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const occupancy = vi.hoisted(() => vi.fn(async () => ({ occupied: false })));

vi.mock("@/hooks/useConversations", () => ({
  patchConversationCache: vi.fn(),
  upsertConversationFront: vi.fn(),
  applyDeletedConversationLocally: vi.fn(),
  getConversations: () => [],
}));
vi.mock("@/hooks/useFolders", () => ({
  getFolders: () => [],
  useFolders: () => [],
}));
vi.mock("@/lib/composerPendingHint", () => ({
  confirmSendDespitePendingIfNeeded: () => true,
}));
vi.mock("@/lib/offlineMode", () => ({ isReadOnlyOffline: () => false }));
vi.mock("@/lib/toast", () => ({ notifyError: vi.fn() }));
vi.mock("@/services/api", () => ({ api: { post: vi.fn() } }));
vi.mock("@/services/conversations", () => ({
  provisionalConversationTitle: (s: string) => s.slice(0, 8),
  requestAutoTitle: vi.fn(),
  deleteConversation: vi.fn(),
}));
vi.mock("@/services/messages", () => ({ loadLatestWindow: vi.fn() }));
vi.mock("@/services/models", () => ({ getLastUsedProfileId: () => null }));
vi.mock("@/services/permissionAxes", () => ({
  resolveDefaultPermissionAxes: vi.fn(),
  setComposerDraftAxes: vi.fn(),
}));
vi.mock("@/services/sidecarRouting", () => ({
  resolveSidecarRoot: vi.fn(async () => null),
  getLastSidecarTarget: vi.fn(() => null),
}));
vi.mock("@/services/turns", () => ({ sendTurn: vi.fn(async () => undefined) }));
vi.mock("@/services/turns/midFlight", () => ({
  sendMidFlightMessage: vi.fn(),
}));
vi.mock("@/services/turns/occupancy", () => ({
  querySidecarOccupancy: occupancy,
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../settleAttachments", () => ({
  settleAttachments: vi.fn(async () => ({ ok: true, outgoing: [] })),
}));

import { sendTurn } from "@/services/turns";
import { sendMidFlightMessage } from "@/services/turns/midFlight";
import { __resetComposerSendLatchesForTests } from "@/stores/composerSend";
import { useConversationStore } from "@/stores/conversation";
import { EMPTY_RUNTIME } from "@/stores/conversation/runtime";
import { useExecutionStore } from "@/stores/execution";
import { useUIStore } from "@/stores/ui";
import type {
  PendingAgentMention,
  PendingAttachment,
} from "../composerAttachments";
import { useComposerSend } from "../useComposerSend";

const turn = vi.mocked(sendTurn);
const midFlight = vi.mocked(sendMidFlightMessage);
const CID = "c-interject";

function useSendHarness({
  isGenerating = false,
  isLocal = false,
  initialValue = "再加一句",
}: {
  isGenerating?: boolean;
  isLocal?: boolean;
  initialValue?: string;
} = {}) {
  const [value, setValue] = useState(initialValue);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [agentMentions, setAgentMentions] = useState<PendingAgentMention[]>([]);
  return {
    ...useComposerSend({
      value,
      setValue,
      attachments,
      setAttachments,
      agentMentions,
      setAgentMentions,
      isGenerating,
      backgroundMode: false,
      isLocal,
      closeMenu: () => {},
    }),
    value,
    setValue,
  };
}

function seedConv(id = CID) {
  useConversationStore.setState({
    currentConversationId: id,
    byId: {
      [id]: {
        ...EMPTY_RUNTIME,
        isGenerating: false,
        turnPhase: "failed",
      },
    },
  });
}

beforeEach(() => {
  occupancy.mockReset();
  occupancy.mockResolvedValue({ occupied: false });
  turn.mockReset();
  turn.mockResolvedValue(undefined as never);
  midFlight.mockReset();
  midFlight.mockResolvedValue({ kind: "received", interjectionId: "ij-1" });
  __resetComposerSendLatchesForTests();
  useUIStore.setState({ interjectEnabled: true });
  useConversationStore.setState({
    currentConversationId: null,
    byId: {},
  } as never);
  useExecutionStore.setState({ byId: {} });
});

describe("useComposerSend 生成中再发（interjectEnabled）", () => {
  it("默认优先插话：in-flight 走 steer", async () => {
    seedConv();
    const { result } = renderHook(() => useSendHarness({ isGenerating: true }));
    await act(async () => {
      await result.current.handleSend();
    });
    expect(midFlight).toHaveBeenCalledTimes(1);
    expect(midFlight.mock.calls[0]?.[3]).toBe("steer");
    expect(turn).not.toHaveBeenCalled();
  });

  it("关闭优先插话：in-flight 走 queue", async () => {
    useUIStore.setState({ interjectEnabled: false });
    seedConv();
    const { result } = renderHook(() => useSendHarness({ isGenerating: true }));
    await act(async () => {
      await result.current.handleSend();
    });
    expect(midFlight).toHaveBeenCalledTimes(1);
    expect(midFlight.mock.calls[0]?.[3]).toBe("queue");
  });

  it("旁聊 pane 发送钉在 side id，不落到页面焦点 owner", async () => {
    seedConv("owner");
    useConversationStore.setState({
      currentConversationId: "owner",
      byId: {
        owner: { ...EMPTY_RUNTIME },
        side: { ...EMPTY_RUNTIME },
      },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ChatPaneProvider id="side">{children}</ChatPaneProvider>
    );
    const { result } = renderHook(() => useSendHarness(), { wrapper });
    await act(async () => {
      await result.current.handleSend();
    });
    expect(turn).toHaveBeenCalledTimes(1);
    expect(turn.mock.calls[0]?.[0]).toMatchObject({ conversationId: "side" });
    expect(useConversationStore.getState().currentConversationId).toBe("owner");
  });

  it("受理后清空已发送的草稿", async () => {
    seedConv();
    const { result } = renderHook(() => useSendHarness({ isGenerating: true }));
    await act(async () => {
      await result.current.handleSend();
    });
    expect(result.current.value).toBe("");
  });

  it("受理期间继续输入时保留下一句，不把新草稿一起清空", async () => {
    seedConv();
    let acknowledge!: (result: {
      kind: "received";
      interjectionId: string;
    }) => void;
    midFlight.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    const { result } = renderHook(() => useSendHarness({ isGenerating: true }));
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.handleSend();
    });
    await waitFor(() => expect(midFlight).toHaveBeenCalledTimes(1));
    act(() => result.current.setValue("下一句，还没发"));
    await act(async () => {
      acknowledge({ kind: "received", interjectionId: "ij-2" });
      await sending;
    });
    expect(result.current.value).toBe("下一句，还没发");
  });
});
