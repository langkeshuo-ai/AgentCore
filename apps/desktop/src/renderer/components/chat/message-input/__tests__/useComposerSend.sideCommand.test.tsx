// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { type SetStateAction, useCallback } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { navigate, createSideChatForCurrentConversation } = vi.hoisted(() => ({
  navigate: vi.fn(),
  createSideChatForCurrentConversation: vi.fn(),
}));

vi.mock("@/hooks/useConversations", () => ({
  patchConversationCache: vi.fn(),
  upsertConversationFront: vi.fn(),
  applyDeletedConversationLocally: vi.fn(),
  getConversations: () => [],
}));
vi.mock("@/lib/chatPane", () => ({ useChatPaneId: () => "conv-existing" }));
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
  resolveDefaultPermissionAxes: vi.fn(async () => ({ boundary: "folder" })),
  setComposerDraftAxes: vi.fn(),
}));
vi.mock("@/services/defaultWorkspace", () => ({
  ensureDefaultContainerRoot: vi.fn(async () => "root-default"),
}));
vi.mock("@/services/sideChats", () => ({
  createSideChatForCurrentConversation,
}));
vi.mock("@/services/sidecarRouting", () => ({
  getLastSidecarTarget: vi.fn(() => null),
  resolveSidecarRoot: vi.fn(async () => null),
}));
vi.mock("@/services/turns", () => ({ sendTurn: vi.fn(async () => undefined) }));
vi.mock("@/services/turns/midFlight", () => ({
  sendMidFlightMessage: vi.fn(),
}));
vi.mock("@/services/turns/occupancy", () => ({
  querySidecarOccupancy: vi.fn(async () => ({ occupied: false })),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
vi.mock("../settleAttachments", () => ({
  settleAttachments: vi.fn(async () => ({ ok: true, outgoing: [] })),
}));

import { __resetComposerDelegateModeForTests } from "@/lib/composerDelegateMode";
import { __resetDraftRequestIdsForTests } from "@/lib/draftRequestId";
import { notifyError } from "@/lib/toast";
import { setComposerDraftDisabledTools } from "@/services/toolSwitches";
import { draftKeyFor, useComposerDraftStore } from "@/stores/composer";
import { __resetComposerSendLatchesForTests } from "@/stores/composerSend";
import { useComposerSendErrorStore } from "@/stores/composerSendError";
import { useConversationStore } from "@/stores/conversation";
import { useFoldersStore } from "@/stores/folders";
import { __clearAttachmentUploadsForTests } from "../attachmentUploads";
import type {
  PendingAgentMention,
  PendingAttachment,
} from "../composerAttachments";
import { useComposerSend } from "../useComposerSend";

const EXISTING = "conv-existing";
const SIDE = "side-1";

function useSendHarness() {
  const conversationId = useConversationStore((s) => s.currentConversationId);
  const key = draftKeyFor(conversationId);
  const draft = useComposerDraftStore((s) => s.drafts[key]);
  const setValue = useCallback(
    (a: SetStateAction<string>) =>
      useComposerDraftStore.getState().setValue(key, a),
    [key],
  );
  const setAttachments = useCallback(
    (a: SetStateAction<PendingAttachment[]>) =>
      useComposerDraftStore.getState().setAttachments(key, a),
    [key],
  );
  const setAgentMentions = useCallback(
    (a: SetStateAction<PendingAgentMention[]>) =>
      useComposerDraftStore.getState().setAgentMentions(key, a),
    [key],
  );
  const send = useComposerSend({
    value: draft?.value ?? "",
    setValue,
    attachments: draft?.attachments ?? [],
    setAttachments,
    agentMentions: draft?.agentMentions ?? [],
    setAgentMentions,
    isGenerating: false,
    backgroundMode: false,
    isLocal: false,
    closeMenu: () => {},
  });
  return { send };
}

beforeEach(() => {
  navigate.mockReset();
  createSideChatForCurrentConversation.mockReset();
  createSideChatForCurrentConversation.mockResolvedValue({ id: SIDE });
  vi.mocked(notifyError).mockReset();
  __resetComposerSendLatchesForTests();
  __resetDraftRequestIdsForTests();
  __clearAttachmentUploadsForTests();
  useConversationStore.setState({
    currentConversationId: EXISTING,
    byId: {},
  } as never);
  useComposerDraftStore.setState({
    drafts: {},
    fillToken: 0,
    dockFlipToken: 0,
  });
  useComposerSendErrorStore.setState({ byKey: {} });
  useFoldersStore.setState({
    draftWorkspaceIntent: { kind: "quick_cloud" },
  });
  setComposerDraftDisabledTools(null);
  __resetComposerDelegateModeForTests();
});

describe("useComposerSend /side", () => {
  it("opens a side chat and prefills its composer with the remaining text", async () => {
    useComposerDraftStore
      .getState()
      .setValue(draftKeyFor(EXISTING), "/side 帮我查一下");
    const { result } = renderHook(() => useSendHarness());

    await act(async () => {
      await result.current.send.handleSend();
    });

    expect(createSideChatForCurrentConversation).toHaveBeenCalledWith(EXISTING);
    expect(
      useComposerDraftStore.getState().drafts[draftKeyFor(SIDE)]?.value,
    ).toBe("帮我查一下");
    expect(
      useComposerDraftStore.getState().drafts[draftKeyFor(EXISTING)]?.value ??
        "",
    ).toBe("");
  });

  it("rejects /side with attachments without creating a side chat", async () => {
    const key = draftKeyFor(EXISTING);
    useComposerDraftStore.getState().setValue(key, "/side 帮我查一下");
    useComposerDraftStore.getState().setAttachments(key, [
      {
        id: "att-1",
        key: "dropped:shot.png:1",
        name: "shot.png",
        path: "shot.png",
        text: "",
        truncated: false,
        kind: "file",
        binary: true,
      },
    ]);
    const { result } = renderHook(() => useSendHarness());

    await act(async () => {
      await result.current.send.handleSend();
    });

    expect(createSideChatForCurrentConversation).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith("使用 /side 时不能带附件或点名");
  });
});
