import { DraftWorkspaceAssignPrompt } from "@/components/chat/DraftWorkspaceAssignPrompt";
import { MentionMenu } from "@/components/chat/MentionMenu";
import { ImageThumbStrip } from "@/components/files/ImageThumbStrip";
import { IconButton } from "@/components/ui";
import { useConversationFileSourceState } from "@/hooks/useConversationFileSource";
import { useConversations } from "@/hooks/useConversations";
import { useFolders } from "@/hooks/useFolders";
import { assemblyIsChatOnly } from "@/lib/assemblyLock";
import { hasLocalFiles, hasNativeMediaCapture } from "@/lib/capabilities";
import { useChatPaneId, useChatPaneSliceKey } from "@/lib/chatPane";
import {
  COMPOSER_CONTINUE_PLACEHOLDER,
  isContinuableAssistant,
} from "@/lib/composerContinueHint";
import {
  resolveOccupiedShortcutDelivery,
  useLiveCoordinatingTurn,
} from "@/lib/composerDelivery";
import { useComposerActiveProfile } from "@/lib/composerModelProfile";
import { isComposerSubmitKey, occupiedQueueHint } from "@/lib/composerSendKey";
import { connectivityEscalationSuffix } from "@/lib/errors";
import { pickAndGrantConversationFolder } from "@/lib/grantOrganizeFolder";
import {
  dropInlineIndex,
  insertInlineToken,
  migrateLegacyDraft,
  plainText,
} from "@/lib/inlineBody";
import { useNarrowLayoutState } from "@/lib/narrowLayout";
import { notifyError } from "@/lib/toast";
import {
  assistantHasTeamStrip,
  turnOutcomeForAssistant,
} from "@/lib/turnOutcome";
import { selectVisibleColdResumes } from "@/services/resume";
import { steerAllQueuedTurns } from "@/services/turns/cancelQueuedTurn";
import { warmLlmHttpOnComposerFocus } from "@/services/warmLlmHttp";
import { draftKeyFor, useComposerDraftStore } from "@/stores/composer";
import {
  clearFailureBannerDismiss,
  dismissFailureBanner,
  useFailureBannerDismissed,
} from "@/stores/composerFailureDismiss";
import {
  clearComposerSendError,
  useComposerSendError,
} from "@/stores/composerSendError";
import {
  assistantProjectionId,
  runtimeOf,
  useActiveError,
  useActiveErrorAction,
  useActiveGenerating,
  useActiveTurnPhase,
  useConversationStore,
} from "@/stores/conversation";
import { useExecutionStore } from "@/stores/execution";
import { useFoldersStore } from "@/stores/folders";
import {
  useInteractionStore,
  usePendingApprovals,
} from "@/stores/interactions";
import { usePausedTurnStore } from "@/stores/pausedTurns";
import { useQueuedTurns } from "@/stores/queuedTurns";
import { useServerHealthStore } from "@/stores/serverHealth";
import { useUIStore } from "@/stores/ui";
import {
  CornerDownLeft,
  Loader2,
  Plus,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import type { ChangeEvent, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssemblyPicker } from "./AssemblyPicker";
import {
  type AttachSourceHandle,
  AttachSourceInputs,
  AttachSourcePopover,
  AttachSourceRows,
} from "./AttachSourceInputs";
import {
  ComposerBodyEditor,
  type ComposerBodyHandle,
} from "./ComposerBodyEditor";
import { ComposerChangesChip } from "./ComposerChangesChip";
import { ComposerContextCompactedHint } from "./ComposerContextCompactedHint";
import { ComposerDelegateMode } from "./ComposerDelegateMode";
import { ComposerFailureBanner } from "./ComposerFailureBanner";
import { ComposerGitStatusChip } from "./ComposerGitStatusChip";
import {
  ComposerAddFolderRow,
  ComposerMoreAddRow,
  ComposerPlusMenu,
} from "./ComposerPlusMenu";
import { ComposerReceivedContextButton } from "./ComposerReceivedContextButton";
import { ComposerVisionHint } from "./ComposerVisionHint";
import { ComposerWorkspaceChip } from "./ComposerWorkspaceChip";
import { ModelPicker } from "./ModelPicker";
import { PermissionAxesBadge } from "./PermissionPresetBadge";
import { RecordingBar } from "./RecordingBar";
import { ComposerConnectionNotice } from "./ServerStatusIndicator";
import { VoiceButton } from "./VoiceButton";
import { forgetAttachmentUpload } from "./attachmentUploads";
import type {
  PendingAgentMention,
  PendingAttachment,
} from "./composerAttachments";
import { composerHasSendableDraft } from "./composerAttachments";
import {
  COMPOSER_FOLDER_READ_ONLY_HINT,
  isComposerFolderWriteBlocked,
} from "./composerFolderWrite";
import {
  COMPOSER_DEBATE_STEER_PLACEHOLDER,
  useLiveDebateSteer,
} from "./liveDebateSteer";
import { buildPromptEnhanceContext, enhancePromptDraft } from "./promptEnhance";
import { decideDraftFolderAssign } from "./resolveAttachmentFolder";
import { useComposerDrop } from "./useComposerDrop";
import { useComposerSend } from "./useComposerSend";
import type { AttachmentFolderHint } from "./useMentionMenu";
import { useMentionMenu } from "./useMentionMenu";
import { useVoiceInput } from "./useVoiceInput";

const EMPTY_ATTACHMENTS: PendingAttachment[] = [];
const EMPTY_AGENT_MENTIONS: PendingAgentMention[] = [];
/** Zustand getSnapshot must return a cached empty — a fresh `[]` loops React. */
const EMPTY_MESSAGES: { id: string; role: string }[] = [];

// 输入框自增高边界：card 空/单行草稿保底 ~2 行（text-sm 20px 行高 + pt-3/pb-1 = 56px）；
// bar 默认一行高（20px 行高 + py-2 = 36px）。上限 200px 后转内部滚动。
const MIN_COMPOSER_HEIGHT_CARD = 56;
const MIN_COMPOSER_HEIGHT_BAR = 36;
const MAX_COMPOSER_HEIGHT = 200;

/** bar 工具行：宽屏与输入同一行；窄屏单独一行（输入在上）。 */
const COMPOSER_BAR_ROW = "flex items-end gap-1 py-1";
const COMPOSER_BAR_CLUSTER = "flex shrink-0 items-center pb-0.5";
/** 窄屏下行：模型在更多和发送簇之间，空间不够先截名字。 */
const COMPOSER_BAR_MODEL = "flex min-w-0 max-w-64";

/** Align with backend `MessageCreate.content` max_length. */
const MESSAGE_CHAR_LIMIT = 32_000;

export type TurnComposerVariant = "card" | "bar";

/** 宽屏空输入的可见占位。窄屏不画这句（列太短），读屏名仍用它。 */
const DEFAULT_COMPOSER_PLACEHOLDER = "输入消息，@ 引用内容…";

/**
 * The ONE turn composer (统一 AI 输入框): the full-featured card — auto-growing
 * textarea, @ 引用（含本机附件）, drag-drop attachments, 停止生成,
 * 回填 channel — hosted by the chat view's
 * {@link import("../MessageInput").MessageInput}. Canvas is look-only; 下达指令
 * stays in chat. Hosts only pick chrome (placeholder).
 *
 * `variant="bar"` is the compact chrome used only by the chat bottom dock.
 * 宽屏同一行：更多|＋ · 编辑区 · 改动? · 模型 · 语音 · 发送。
 * 窄屏两行：上行输入，下行更多|＋ · 改动? · 模型 · 语音 · 发送。
 * 空草稿：工作区 / Git / 能力 / 权限挂在卡片上方常显；执行策略统一在更多，＋打开引用目录。
 * 有会话：世界行与＋收进「更多」（第一行添加引用目录）。`@` 在输入里打字引用。
 * 有可回滚改动时「改动」chip 留在更多旁边。
 * 窗口环贴在整块输入框外侧右边，不进卡片、不占输入列宽；与有发送的那一行同一行盒。
 * default `card` 同一套铬，编辑区约两行（居中草稿）。
 * 离线态靠 {@link ComposerConnectionNotice} 与发送硬禁，不再用安静连接绿点。
 *
 * Draft state (text + attachments) lives in {@link useComposerDraftStore} keyed by
 * conversation, NOT in component state — remounts (切对话回来、居中草稿 → 底栏、
 * 刷新 / 重启) keep the half-typed order, and 回填 (ask card / run-detail / debate)
 * lands in the draft even if the composer is briefly unmounted. The textarea stays typable
 * while a turn is generating (queue up the next order); only sending is gated, with
 * 停止 in the send slot.
 *
 * Draft-conversation-only concerns (workspace picker, attachment→folder hint) are
 * self-gated on `!conversationId`.
 */
export function TurnComposer({
  placeholder = DEFAULT_COMPOSER_PLACEHOLDER,
  variant = "card",
  attachedBelowApproval = false,
}: {
  placeholder?: string;
  /**
   * `card` = editor above toolbar (default; centered new-chat composer).
   * `bar` = compact dock: wide = one row; narrow = editor above toolbar.
   */
  variant?: TurnComposerVariant;
  /** Visually fuse with ApprovalPrompt stacked above (工具审批 A · Composer 一体). */
  attachedBelowApproval?: boolean;
}) {
  const isBar = variant === "bar";
  const { isNarrow } = useNarrowLayoutState();
  const shellRef = useRef<HTMLDivElement>(null);
  const [composerWidth, setComposerWidth] = useState<number | null>(null);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  // 旁聊/浮窗也可能很窄，不能只用整窗断点挤压横排编辑区。
  const compactInput =
    isNarrow ||
    (composerWidth !== null && composerWidth > 0 && composerWidth < 640);
  const stackBar = isBar && compactInput;
  const sendOnEnter = useUIStore((s) => s.sendOnEnter);
  const promptEnhanceEnabled = useUIStore((s) => s.promptEnhanceEnabled);
  const minComposerHeight = isBar
    ? MIN_COMPOSER_HEIGHT_BAR
    : MIN_COMPOSER_HEIGHT_CARD;
  const isGenerating = useActiveGenerating();
  const teamLive = useLiveCoordinatingTurn();
  const liveDebate = useLiveDebateSteer();
  const turnPhase = useActiveTurnPhase();
  const isStopping = turnPhase === "stopping";
  // 冻图会立刻关 isGenerating、execution 也不再算活队；停完之前输入框仍走停止，不露出发送。
  const deskOccupied = isGenerating || teamLive || isStopping;
  const conversationId = useChatPaneId();
  const activeAssembly = useComposerActiveProfile();
  const paneKey = useChatPaneSliceKey();
  const byId = useInteractionStore((s) => s.byId);
  const pausedPending = usePausedTurnStore((s) => s.pending);
  const recoveryState = usePausedTurnStore((s) =>
    conversationId
      ? (s.openRecovery?.[conversationId] ?? "unresolved")
      : "unresolved",
  );
  const hasVisibleColdResume = useConversationStore((s) => {
    // 流式性能：占用中不展示冷恢复提示（showPendingHint 已按 !deskOccupied 门控），
    // 而 selectVisibleColdResumes 会扫全部消息 journal 事件——流式每 delta 都跑太贵。
    if (!conversationId || deskOccupied) return false;
    return (
      selectVisibleColdResumes({
        conversationId,
        byId,
        pausedPending,
        messages: s.byId?.[paneKey]?.messages ?? EMPTY_MESSAGES,
        recoveryState,
      }).length > 0
    );
  });
  const pendingApprovals = usePendingApprovals(conversationId);
  const ceoArbitrating = useInteractionStore((s) =>
    conversationId
      ? Array.from(s.byId.values()).some(
          (entry) =>
            entry.conversationId === conversationId &&
            entry.kind === "escalation" &&
            entry.status === "pending" &&
            entry.payload.awaiting === "ceo",
        )
      : false,
  );
  const lastMessageRaw = useConversationStore((s) => {
    const rt = runtimeOf(s, paneKey);
    if (rt.isGenerating) return null;
    return rt.messages.at(-1) ?? null;
  });
  const lastMessage = deskOccupied ? null : lastMessageRaw;
  const showPendingHint =
    !!conversationId &&
    !deskOccupied &&
    (hasVisibleColdResume || pendingApprovals.length > 0);
  const lastSlot = useExecutionStore((s) => {
    if (!lastMessage || lastMessage.role !== "assistant") return undefined;
    return s.byId[assistantProjectionId(lastMessage)];
  });
  const sessionError = useActiveError();
  const lastOutcome =
    lastMessage?.role === "assistant"
      ? turnOutcomeForAssistant(lastMessage, lastSlot, {
          hasPendingDecision: showPendingHint,
          conversationError: sessionError,
          hasTeamStrip: assistantHasTeamStrip(lastMessage, lastSlot),
        })
      : null;
  const showComposerHint =
    !deskOccupied && Boolean(lastOutcome?.showComposerHint);
  const turnMessageId =
    lastMessage?.role === "assistant"
      ? assistantProjectionId(lastMessage)
      : null;
  const bannerDismissed = useFailureBannerDismissed(
    conversationId,
    turnMessageId,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: conversationId is the reset key — clear the banner dismiss when the chat changes.
  useEffect(() => {
    return () => clearFailureBannerDismiss();
  }, [conversationId]);
  const serverStatus = useServerHealthStore((s) => s.status);
  const serverUnhealthy = serverStatus === "offline";
  const draftKey = draftKeyFor(conversationId);
  const composerError = useComposerSendError(draftKey);
  const sessionAction = useActiveErrorAction();
  const turnBannerMessage = (() => {
    if (
      !showComposerHint ||
      !lastOutcome?.message ||
      bannerDismissed ||
      lastMessage?.role !== "assistant"
    ) {
      return null;
    }
    if (lastOutcome.kind !== "error") return lastOutcome.message;
    const suffix = connectivityEscalationSuffix(
      lastMessage.error?.code ?? lastOutcome.code ?? undefined,
      turnMessageId ?? lastMessage.id,
      {
        message: lastMessage.error?.message,
        upstreamStatus: lastMessage.error?.context?.upstream_status,
        emptyDiagnosis: lastMessage.error?.context?.empty_diagnosis,
        conversationId,
      },
    );
    return suffix ? `${lastOutcome.message}${suffix}` : lastOutcome.message;
  })();
  const suppressSession = Boolean(
    lastOutcome && !lastOutcome.showSessionBanner,
  );
  const turnAction =
    lastOutcome?.recovery.kind === "configure" &&
    lastOutcome.recovery.href &&
    lastOutcome.recovery.label
      ? {
          label: lastOutcome.recovery.label,
          href: lastOutcome.recovery.href,
        }
      : null;
  const failureNotice = composerError?.message
    ? {
        message: composerError.message,
        action: composerError.action,
        onDismiss: () => {
          clearComposerSendError(draftKey);
          useConversationStore.getState().clearError(paneKey);
        },
      }
    : showComposerHint && turnBannerMessage && turnMessageId
      ? {
          message: turnBannerMessage,
          action: turnAction,
          onDismiss: () => dismissFailureBanner(conversationId, turnMessageId),
        }
      : !suppressSession && sessionError
        ? {
            message: sessionError,
            action: sessionAction,
            onDismiss: () => {
              useConversationStore.getState().clearError(paneKey);
            },
          }
        : null;
  const value = useComposerDraftStore((s) => s.drafts[draftKey]?.value ?? "");
  const attachments = useComposerDraftStore(
    (s) => s.drafts[draftKey]?.attachments ?? EMPTY_ATTACHMENTS,
  );
  const { source: fileSource, pending: fileSourcePending } =
    useConversationFileSourceState(conversationId);
  const agentMentions = useComposerDraftStore(
    (s) => s.drafts[draftKey]?.agentMentions ?? EMPTY_AGENT_MENTIONS,
  );
  const setValue = useCallback(
    (action: SetStateAction<string>) =>
      useComposerDraftStore.getState().setValue(draftKey, action),
    [draftKey],
  );
  const setAttachments = useCallback(
    (action: SetStateAction<PendingAttachment[]>) =>
      useComposerDraftStore.getState().setAttachments(draftKey, action),
    [draftKey],
  );
  const setAgentMentions = useCallback(
    (action: SetStateAction<PendingAgentMention[]>) =>
      useComposerDraftStore.getState().setAgentMentions(draftKey, action),
    [draftKey],
  );
  const hasDraft = liveDebate
    ? Boolean(plainText(value).trim())
    : composerHasSendableDraft(value, attachments, agentMentions);
  const queuedTurns = useQueuedTurns(conversationId);
  const liveTurn = turnPhase === "preflight" || turnPhase === "streaming";
  const canSteerQueue = Boolean(
    conversationId &&
      !liveDebate &&
      !isStopping &&
      (liveTurn || teamLive) &&
      queuedTurns.length > 0,
  );
  const resolvedPlaceholder = useMemo(() => {
    if (liveDebate) return COMPOSER_DEBATE_STEER_PLACEHOLDER;
    if (!hasDraft && canSteerQueue) {
      return "Cmd/Ctrl+Enter 引导全部排队消息";
    }
    if (!deskOccupied && isContinuableAssistant(lastMessage)) {
      return COMPOSER_CONTINUE_PLACEHOLDER;
    }
    return placeholder;
  }, [
    liveDebate,
    deskOccupied,
    lastMessage,
    placeholder,
    hasDraft,
    canSteerQueue,
  ]);
  // 窄屏只藏默认占位。继续 / 辩论占位仍是当场提示，不跟这句一起删。
  const hideDefaultPlaceholder =
    compactInput && resolvedPlaceholder === DEFAULT_COMPOSER_PLACEHOLDER;
  // 提示词增强：保存增强前草稿，再点一次恢复；切会话时清掉快照。
  const [enhanceSnapshot, setEnhanceSnapshot] = useState<{
    before: string;
    after: string;
  } | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const enhanceVersion = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: draftKey is the reset key.
  useEffect(() => {
    enhanceVersion.current += 1;
    setEnhanceSnapshot(null);
    setEnhancing(false);
  }, [draftKey]);
  // Editing an enhanced draft makes the old undo snapshot obsolete.
  const enhanceActive =
    enhanceSnapshot !== null && value === enhanceSnapshot.after;
  const enhanceDisabled = enhancing || !plainText(value).trim();
  const togglePromptEnhance = useCallback(async () => {
    if (enhancing) return;
    if (enhanceActive && enhanceSnapshot) {
      setValue(enhanceSnapshot.before);
      setEnhanceSnapshot(null);
      return;
    }
    const draft =
      useComposerDraftStore.getState().drafts[draftKey]?.value ?? "";
    if (!plainText(draft).trim()) return;
    const ui = useUIStore.getState();
    if (!ui.promptEnhanceEnabled) return;
    const version = ++enhanceVersion.current;
    setEnhancing(true);
    try {
      const context =
        ui.promptEnhanceReferenceContext && conversationId
          ? buildPromptEnhanceContext(
              runtimeOf(useConversationStore.getState(), conversationId)
                .messages,
            )
          : "";
      const main = activeAssembly?.main;
      const next = await enhancePromptDraft(draft, {
        rules: ui.promptEnhanceRules,
        context,
        ...(conversationId ? { conversationId } : {}),
        ...(main
          ? {
              model: {
                origin: main.origin,
                provider_id: main.provider_id ?? null,
                model: main.model,
              },
            }
          : {}),
      });
      const current =
        useComposerDraftStore.getState().drafts[draftKey]?.value ?? "";
      // A late reply must not resurrect a sent draft or replace newer typing.
      if (enhanceVersion.current === version && next && current === draft) {
        setEnhanceSnapshot({ before: draft, after: next });
        setValue(next);
      }
    } catch (e) {
      if (enhanceVersion.current === version) notifyError(e, "提示词增强失败");
    } finally {
      if (enhanceVersion.current === version) setEnhancing(false);
    }
  }, [
    activeAssembly,
    conversationId,
    draftKey,
    enhancing,
    enhanceActive,
    enhanceSnapshot,
    setValue,
  ]);

  const bodyRef = useRef<ComposerBodyHandle | null>(null);
  const bodyHostRef = useRef<HTMLDivElement>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const folders = useFolders();
  const conversations = useConversations();
  const draftIntent = useFoldersStore((s) => s.draftWorkspaceIntent);
  const folderReadOnly = isComposerFolderWriteBlocked({
    conversationId,
    conversations,
    folders,
    draftIntent,
  });
  // CEO awaiting 不要求用户答仲裁卡，允许输入与发送；普通运行态仍由占用链路门控。
  const sendBlocked = serverUnhealthy || folderReadOnly;
  const sendBlockedTitle = serverUnhealthy
    ? "离线时无法发送"
    : folderReadOnly
      ? COMPOSER_FOLDER_READ_ONLY_HINT
      : undefined;
  const pendingFolderId =
    draftIntent.kind === "folder" ? draftIntent.folderId : null;
  const dismissedAssignRef = useRef<Set<string>>(new Set());
  const [assignHint, setAssignHint] = useState<AttachmentFolderHint | null>(
    null,
  );

  const handleAttachmentFolderHint = useCallback(
    (hint: AttachmentFolderHint) => {
      const store = useFoldersStore.getState();
      const decision = decideDraftFolderAssign(
        hint,
        store.draftWorkspaceIntent,
      );
      if (decision.action === "none") return;
      if (decision.action === "auto") {
        store.setDraftWorkspaceIntent({
          kind: "folder",
          folderId: decision.folderId,
        });
        return;
      }
      if (dismissedAssignRef.current.has(hint.folderId)) return;
      setAssignHint(hint);
    },
    [],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachSourceRef = useRef<AttachSourceHandle>(null);
  const nativeCapture = hasNativeMediaCapture();
  const onBrowserFilePick = useCallback(() => {
    if (hasNativeMediaCapture()) {
      attachSourceRef.current?.pickFiles();
      return;
    }
    fileInputRef.current?.click();
  }, []);

  const insertTokenAtCaret = useCallback(
    (kind: "A" | "M", index: number) => {
      setValue((prev) => {
        const caret =
          pendingCaretRef.current ?? bodyRef.current?.getCaret() ?? prev.length;
        const ins = insertInlineToken(prev, caret, kind, index);
        pendingCaretRef.current = ins.caret;
        return ins.value;
      });
      requestAnimationFrame(() => {
        const caret = pendingCaretRef.current;
        if (caret == null) return;
        bodyRef.current?.focus();
        bodyRef.current?.setCaret(caret);
        pendingCaretRef.current = null;
      });
    },
    [setValue],
  );

  const mention = useMentionMenu({
    conversationId,
    value,
    setValue,
    attachments,
    setAttachments,
    agentMentions,
    setAgentMentions,
    bodyRef,
    onAttachmentFolderHint: conversationId
      ? undefined
      : handleAttachmentFolderHint,
    onBrowserFilePick,
  });

  const onAttachmentInserted = useCallback(
    (index: number) => {
      insertTokenAtCaret("A", index);
    },
    [insertTokenAtCaret],
  );

  const drop = useComposerDrop(
    attachments,
    setAttachments,
    conversationId,
    onAttachmentInserted,
    conversationId ? undefined : handleAttachmentFolderHint,
  );

  const onBrowserFilesSelected = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      e.target.value = "";
      if (files.length === 0) return;
      mention.clearActiveMention();
      await drop.attachFiles(files);
    },
    [drop.attachFiles, mention.clearActiveMention],
  );

  const onNativeFilesPicked = useCallback(
    (files: File[]) => {
      mention.clearActiveMention();
      void drop.attachFiles(files);
    },
    [drop.attachFiles, mention.clearActiveMention],
  );

  const voice = useVoiceInput({
    onTranscript: useCallback(
      (text: string) => {
        setValue((prev) => {
          const caret =
            pendingCaretRef.current ??
            bodyRef.current?.getCaret() ??
            prev.length;
          pendingCaretRef.current = caret + text.length;
          return prev.slice(0, caret) + text + prev.slice(caret);
        });
        requestAnimationFrame(() => {
          const caret = pendingCaretRef.current;
          if (caret == null) return;
          bodyRef.current?.focus();
          bodyRef.current?.setCaret(caret);
          pendingCaretRef.current = null;
        });
      },
      [setValue],
    ),
  });

  const { handleSend, isSending } = useComposerSend({
    value,
    setValue,
    attachments,
    setAttachments,
    agentMentions,
    setAgentMentions,
    isGenerating: deskOccupied && !ceoArbitrating && !teamLive && !isStopping,
    backgroundMode: false,
    isLocal: false,
    closeMenu: mention.closeMenu,
  });

  const adjustHeight = useCallback(() => {
    const el = bodyHostRef.current?.querySelector<HTMLElement>(
      "[data-testid=composer-body]",
    );
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${Math.min(
      Math.max(el.scrollHeight, minComposerHeight),
      MAX_COMPOSER_HEIGHT,
    )}px`;
  }, [minComposerHeight]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const measure = () => setComposerWidth(shell.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: value and width remeasure wrapped text after input or pane resizing.
  useEffect(() => {
    adjustHeight();
  }, [value, composerWidth, adjustHeight]);

  // 回填 focus hint: the fill's text arrives through the store subscription; the token
  // only asks the mounted composer to refocus. Seeding the ref with the current token
  // makes a remount (view switch / navigation) ignore fills that happened before it.
  const fillToken = useComposerDraftStore((s) => s.fillToken);
  const seenFillRef = useRef(fillToken);
  useEffect(() => {
    if (fillToken === seenFillRef.current) return;
    seenFillRef.current = fillToken;
    requestAnimationFrame(() => bodyRef.current?.focus());
  }, [fillToken]);

  useEffect(() => {
    const current = useComposerDraftStore.getState().drafts[draftKey];
    if (!current) return;
    const migrated = migrateLegacyDraft(
      current.value,
      current.attachments.length,
      (current.agentMentions ?? []).length,
    );
    if (migrated !== current.value) {
      useComposerDraftStore.getState().setValue(draftKey, migrated);
    }
  }, [draftKey]);

  useEffect(() => {
    if (!conversationId) {
      dismissedAssignRef.current = new Set();
    }
    setAssignHint(null);
  }, [conversationId]);

  useEffect(() => {
    if (assignHint && pendingFolderId === assignHint.folderId) {
      setAssignHint(null);
    }
  }, [assignHint, pendingFolderId]);

  const currentFolderName = pendingFolderId
    ? (folders.find((f) => f.id === pendingFolderId)?.name ?? null)
    : null;

  const acceptAssignHint = useCallback(() => {
    if (!assignHint) return;
    useFoldersStore.getState().setDraftWorkspaceIntent({
      kind: "folder",
      folderId: assignHint.folderId,
    });
    setAssignHint(null);
  }, [assignHint]);

  const dismissAssignHint = useCallback(() => {
    if (!assignHint) return;
    dismissedAssignRef.current.add(assignHint.folderId);
    setAssignHint(null);
  }, [assignHint]);

  const handleBodyChange = useCallback(
    (next: string) => {
      setValue(next);
      if (!liveDebate) {
        mention.syncMention(next, bodyRef.current?.getCaret() ?? next.length);
      }
      if (drop.dropError) drop.clearDropError();
    },
    [drop, liveDebate, mention, setValue],
  );

  const handleCaret = useCallback(
    (caret: number) => {
      if (liveDebate) return;
      mention.syncMention(value, caret);
    },
    [liveDebate, mention, value],
  );

  const handleReconcile = useCallback(
    (nextAtts: PendingAttachment[], nextMents: PendingAgentMention[]) => {
      const removed = attachments.filter(
        (a) => !nextAtts.some((b) => b.id === a.id),
      );
      for (const a of removed) forgetAttachmentUpload(a.id);
      setAttachments(nextAtts);
      setAgentMentions(nextMents);
    },
    [attachments, setAttachments, setAgentMentions],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      const index = attachments.findIndex((a) => a.id === id);
      forgetAttachmentUpload(id);
      if (index >= 0) {
        setValue((prev) => dropInlineIndex(prev, "attachment", index));
      }
      setAttachments((prev) => prev.filter((a) => a.id !== id));
    },
    [attachments, setAttachments, setValue],
  );

  const removeAgentMention = useCallback(
    (id: string) => {
      const index = agentMentions.findIndex((a) => a.id === id);
      if (index >= 0) {
        setValue((prev) => dropInlineIndex(prev, "mention", index));
      }
      setAgentMentions((prev) => prev.filter((a) => a.id !== id));
    },
    [agentMentions, setAgentMentions, setValue],
  );

  const stopGeneration = useCallback(() => {
    useConversationStore.getState().stopGeneration(conversationId);
  }, [conversationId]);

  useEffect(() => {
    if (voice.isRecording) mention.closeMenu();
  }, [voice.isRecording, mention.closeMenu]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !(e.ctrlKey || e.metaKey) ||
        !e.shiftKey ||
        e.key.toLowerCase() !== "v"
      )
        return;
      if (!voice.isSupported) return;
      e.preventDefault();
      voice.toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [voice.isSupported, voice.toggle]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;

    if (voice.isRecording) {
      if (e.key === "Escape") {
        e.preventDefault();
        voice.cancel();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        voice.stop();
        return;
      }
    }

    if (!liveDebate && mention.menuMode && mention.handleMenuNavKey(e)) return;

    const submit = isComposerSubmitKey(e, sendOnEnter);
    if (submit === "mod") {
      e.preventDefault();
      // 辩论进行中一律 continue。
      // 生成中：队还在或工具步还在执行才 steer；散文与 Enter 相同，排队。
      // 空闲与 Enter 同路径（默认 steer），勿伪装传 queue。
      if (sendBlocked) return;
      if (liveDebate) {
        void handleSend();
      } else if (!hasDraft && canSteerQueue && conversationId && !isSending) {
        // 空草稿 Ctrl/Cmd+Enter：按 FIFO 把排队项逐条引导进当前回合（DSH 同款手势）。
        void steerAllQueuedTurns(conversationId);
      } else if (deskOccupied) {
        void handleSend({
          delivery: resolveOccupiedShortcutDelivery(conversationId),
        });
      } else {
        void handleSend();
      }
      return;
    }

    if (submit === "bare") {
      e.preventDefault();
      // 离线 / 只读协作桌硬禁用（与发送按钮一致；handleSend 仍有兜底）。
      if (sendBlocked) return;
      // 辩论进行中 continue。其余不传 delivery：空闲默认 steer；生成中默认 queue。
      void handleSend();
    }
  };

  const menuOpen = mention.menuMode !== null;

  // 空草稿：卡片上方工作区 · Git? · 权限 · 能力 · 优先委派；卡片内＋打开引用目录。
  // 有会话：世界行与＋收进「更多」。否决 Composer 并排「本地引擎/云端过桥」切换器。
  // 输入性能：这些芯片/菜单元素按稳定依赖 useMemo 复用同一 React element，
  // 每次按键只重渲染编辑区与发送簇，不连带重渲染各选择器/状态芯片。
  const chatOnly = assemblyIsChatOnly(activeAssembly);
  const compactWorld = Boolean(conversationId);
  const workspaceChip = useMemo(
    () => <ComposerWorkspaceChip conversationId={conversationId} />,
    [conversationId],
  );
  const gitChip = useMemo(
    () => <ComposerGitStatusChip conversationId={conversationId} />,
    [conversationId],
  );
  const changesChip = useMemo(
    () => <ComposerChangesChip conversationId={conversationId} />,
    [conversationId],
  );
  const modelChip = useMemo(
    () => <ModelPicker disabled={deskOccupied} />,
    [deskOccupied],
  );
  const delegateAvailable =
    Boolean(activeAssembly) &&
    !activeAssembly?.disabled_tools?.includes("delegate");
  const delegateChip = useMemo(
    () => (
      <ComposerDelegateMode
        disabled={deskOccupied}
        chatOnly={chatOnly}
        delegateAvailable={delegateAvailable}
      />
    ),
    [deskOccupied, chatOnly, delegateAvailable],
  );
  const assemblyChip = useMemo(
    () => <AssemblyPicker disabled={deskOccupied} />,
    [deskOccupied],
  );
  const permissionChip = useMemo(
    () => <PermissionAxesBadge disabled={deskOccupied} />,
    [deskOccupied],
  );
  const attachButton = useMemo(
    () =>
      liveDebate ? null : nativeCapture ? (
        <AttachSourcePopover
          trigger={
            <IconButton
              size="md"
              aria-label="添加"
              title="添加"
              data-testid="composer-plus"
            >
              <Plus size={16} />
            </IconButton>
          }
          onCamera={() => attachSourceRef.current?.pickCamera()}
          onGallery={() => attachSourceRef.current?.pickGallery()}
          onFiles={() => attachSourceRef.current?.pickFiles()}
          onCite={mention.openBrowse}
        />
      ) : (
        <ComposerPlusButton onBrowse={mention.openBrowse} />
      ),
    [liveDebate, nativeCapture, mention.openBrowse],
  );
  const addFolder = useCallback(async () => {
    if (!conversationId) return;
    const result = await pickAndGrantConversationFolder(conversationId);
    if (!result.ok && result.reason !== "cancelled") {
      if (result.reason === "unavailable") return;
      notifyError(new Error(result.message), "添加文件夹失败");
    }
  }, [conversationId]);
  const moreMenu = useMemo(
    () => (
      <ComposerPlusMenu>
        {compactWorld ? (
          <>
            {liveDebate ? null : nativeCapture ? (
              <AttachSourceRows
                onCamera={() => attachSourceRef.current?.pickCamera()}
                onGallery={() => attachSourceRef.current?.pickGallery()}
                onFiles={() => attachSourceRef.current?.pickFiles()}
                onCite={mention.openBrowse}
              />
            ) : (
              <ComposerMoreAddRow onBrowse={mention.openBrowse} />
            )}
            {liveDebate || !hasLocalFiles() ? null : (
              <ComposerAddFolderRow onAddFolder={() => void addFolder()} />
            )}
            {workspaceChip}
            {gitChip}
            {permissionChip}
            {assemblyChip}
          </>
        ) : null}
        {delegateChip}
      </ComposerPlusMenu>
    ),
    [
      compactWorld,
      liveDebate,
      nativeCapture,
      mention.openBrowse,
      addFolder,
      workspaceChip,
      gitChip,
      permissionChip,
      assemblyChip,
      delegateChip,
    ],
  );
  // 统筹（优先委派）只在新建会话时显示在输入框；已有会话里它在「更多」菜单中。
  const strategyStatus = useMemo(
    () =>
      conversationId ? null : (
        <ComposerDelegateMode
          statusOnly
          chatOnly={chatOnly}
          delegateAvailable={delegateAvailable}
        />
      ),
    [conversationId, chatOnly, delegateAvailable],
  );

  // 生成中：单主图标。有草稿显示回车（发送 / 排队），无草稿显示转圈圆（停止）。
  // 不再并排两枚图标。Ctrl/Cmd+Enter 只在队还在或工具步还在执行时送进当前回合。
  // 辩论进行中：发送=continue；隐藏排队；收场靠裁判收敛，不在此露出结论。
  // 离线 / 只读协作桌硬禁用发送（按钮 disabled + title；键盘走 handleKeyDown）。
  // 辩论进行中主框是「对这场说话」：发送只看正文。添加行 / @ 入口已藏，mention 芯片不得单独点亮发送。
  const sendReady = !sendBlocked && (hasDraft || isSending);
  const midFlightHint = occupiedQueueHint(sendOnEnter);
  const stopLabel = isStopping ? "停止中…" : "停止生成";
  const stopButton = (
    <IconButton
      size="md"
      tone="inverse"
      onClick={stopGeneration}
      aria-label={stopLabel}
      title={stopLabel}
      aria-busy={isStopping || undefined}
      className={isStopping ? "touch-target opacity-75" : "touch-target"}
    >
      <Loader2 size={16} className="animate-spin" aria-hidden />
    </IconButton>
  );
  const sendButton = (readyTitle?: string) => (
    <div className="relative">
      <IconButton
        size="md"
        tone={sendReady ? "inverse" : "muted"}
        onClick={() => void handleSend()}
        onContextMenu={(event) => {
          event.preventDefault();
          if (hasDraft && !sendBlocked && !isSending && !liveDebate) {
            setDeliveryMenuOpen(true);
          }
        }}
        disabled={!hasDraft || sendBlocked || isSending}
        aria-label="发送"
        aria-haspopup="menu"
        aria-expanded={deliveryMenuOpen || undefined}
        aria-busy={isSending || undefined}
        data-sending={isSending ? "true" : undefined}
        className="touch-target"
        title={
          sendBlocked ? sendBlockedTitle : isSending ? "发送中…" : readyTitle
        }
      >
        {isSending ? (
          <Loader2 size={16} className="animate-spin" aria-hidden />
        ) : (
          <CornerDownLeft size={16} aria-hidden />
        )}
      </IconButton>
      {deliveryMenuOpen && (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭发送方式菜单"
            className="fixed inset-0 z-20 cursor-default"
            onClick={() => setDeliveryMenuOpen(false)}
          />
          <div
            role="menu"
            aria-label="发送方式"
            className="absolute right-0 bottom-full z-30 mb-2 min-w-28 rounded-lg border border-border bg-popover p-1 shadow-lg"
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
              onClick={() => {
                setDeliveryMenuOpen(false);
                void handleSend();
              }}
            >
              发送
            </button>
            {deskOccupied ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => {
                    setDeliveryMenuOpen(false);
                    void handleSend({ delivery: "steer" });
                  }}
                >
                  插话
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => {
                    setDeliveryMenuOpen(false);
                    void handleSend({ delivery: "queue" });
                  }}
                >
                  排队
                </button>
              </>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
  const primarySendButton = sendButton();
  const enhanceLabel = enhanceActive ? "撤销提示词增强" : "增强提示词";
  const enhanceButton = promptEnhanceEnabled ? (
    <IconButton
      size="md"
      onClick={() => void togglePromptEnhance()}
      disabled={enhanceDisabled}
      aria-label={enhanceLabel}
      aria-busy={enhancing || undefined}
      title={enhanceActive ? "恢复增强前的草稿" : "用 AI 增强当前提示词"}
      data-testid="composer-enhance"
      className={enhanceActive ? "touch-target text-primary" : "touch-target"}
    >
      {enhancing ? (
        <Loader2 size={16} className="animate-spin" aria-hidden />
      ) : enhanceActive ? (
        <Undo2 size={16} aria-hidden />
      ) : (
        <Sparkles size={16} aria-hidden />
      )}
    </IconButton>
  ) : null;
  // 占用中只留一枚主图标：有草稿=回车（发送 / 排队），无草稿=转圈圆（停止）。
  const sendControls = deskOccupied
    ? hasDraft
      ? sendButton(midFlightHint)
      : stopButton
    : primarySendButton;
  const voiceControl = voice.isSupported ? (
    <VoiceButton state={voice.state} onClick={voice.toggle} />
  ) : null;

  const editorBlock = (
    <div ref={bodyHostRef} className="relative min-w-0 flex-1">
      {voice.isRecording && voice.interimText && (
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-0 overflow-hidden text-sm whitespace-pre-wrap break-words ${
            isBar ? "px-2 py-2" : "px-4 pt-3 pb-1"
          }`}
        >
          <span className="invisible">{plainText(value)}</span>
          <span className="text-foreground/40">{voice.interimText}</span>
        </div>
      )}
      <ComposerBodyEditor
        ref={bodyRef}
        value={value}
        attachments={attachments}
        agentMentions={agentMentions}
        placeholder={hideDefaultPlaceholder ? undefined : resolvedPlaceholder}
        label={hideDefaultPlaceholder ? resolvedPlaceholder : undefined}
        className={isBar ? "px-2 py-2" : "px-4 pt-3 pb-1"}
        maxLength={MESSAGE_CHAR_LIMIT}
        onChange={handleBodyChange}
        onReconcile={handleReconcile}
        onRemoveAttachment={removeAttachment}
        onRemoveAgent={removeAgentMention}
        onCaret={handleCaret}
        onKeyDown={handleKeyDown}
        onPaste={drop.handlePaste}
        onFocus={() => {
          void warmLlmHttpOnComposerFocus(conversationId);
        }}
      />
    </div>
  );

  const composerHints = useMemo(
    () => (
      <>
        <ComposerConnectionNotice />
        <ComposerVisionHint />
        <ComposerContextCompactedHint />
      </>
    ),
    [],
  );
  const imageThumbStrip = useMemo(
    () => (
      <ImageThumbStrip
        attachments={attachments}
        source={fileSource}
        sourcePending={fileSourcePending}
        onRemove={removeAttachment}
        className={isBar ? "px-2 pt-2" : "px-4 pt-3"}
      />
    ),
    [attachments, fileSource, fileSourcePending, removeAttachment, isBar],
  );
  // 上下文胶囊进度条：输入框正下方一条实时变化的条形进度条，不占输入列、不挪输入框。
  const endcap = useMemo(
    () => (
      <div
        data-composer-endcap={isBar ? "bar" : "card"}
        className="mt-1.5 px-1"
      >
        <ComposerReceivedContextButton />
      </div>
    ),
    [isBar],
  );

  return (
    <div ref={shellRef} data-composer-shell="" className="relative w-full">
      <div className="flex min-w-0 w-full flex-col">
        {failureNotice && (
          <ComposerFailureBanner
            message={failureNotice.message}
            action={failureNotice.action}
            onDismiss={failureNotice.onDismiss}
          />
        )}
        {compactWorld ? null : (
          <div
            data-composer-world=""
            className="flex min-w-0 flex-wrap items-center gap-1 px-1 pb-1.5"
          >
            <div className="composer-fill-chip min-w-0">{workspaceChip}</div>
            <div className="composer-fill-git">{gitChip}</div>
            {permissionChip}
            {assemblyChip}
          </div>
        )}
        <div
          className={`relative min-w-0 w-full border bg-card shadow-sm transition-colors ${
            attachedBelowApproval
              ? "rounded-b-xl rounded-t-none border-t-0"
              : "rounded-xl"
          } ${
            drop.dragOver
              ? "border-primary ring-2 ring-primary/40"
              : "border-border"
          }`}
          onDragOver={drop.handleDragOver}
          onDragLeave={drop.handleDragLeave}
          onDrop={drop.handleDrop}
          data-composer-variant={variant}
          data-composer-stacked={stackBar ? "" : undefined}
          data-composer-attached-approval={
            attachedBelowApproval ? "true" : undefined
          }
        >
          {nativeCapture ? (
            <AttachSourceInputs
              ref={attachSourceRef}
              onPicked={onNativeFilesPicked}
            />
          ) : (
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              multiple
              tabIndex={-1}
              aria-hidden
              onChange={(e) => void onBrowserFilesSelected(e)}
            />
          )}
          {drop.dragOver && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-card/80 text-sm font-medium text-primary">
              拖放文件以添加为附件
            </div>
          )}
          {drop.dropError && (
            <output
              aria-live="polite"
              className="flex items-start gap-2 px-3 pt-2 text-xs text-muted-foreground"
            >
              <span className="min-w-0 flex-1">{drop.dropError}</span>
              <button
                type="button"
                className="shrink-0 rounded-lg p-0.5 text-muted-foreground hover:bg-transparent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="关闭提示"
                onClick={drop.clearDropError}
              >
                <X size={12} />
              </button>
            </output>
          )}
          {menuOpen && !liveDebate && (
            <MentionMenu
              placement={isBar ? "above" : "below"}
              sections={mention.sections}
              flatItems={mention.flatItems}
              activeIndex={mention.activeIndex}
              loading={mention.indexLoading}
              error={mention.menuError}
              query={mention.query}
              showSearch={mention.menuMode === "browse"}
              noFileSources={
                mention.indexLoadedRef.current && mention.sourceCount === 0
              }
              showCategoryLevel={mention.showCategoryLevel}
              categories={mention.categories}
              canGoBack={mention.canGoBack}
              focusedSectionLabel={mention.focusedSectionLabel}
              onQueryChange={mention.setQuery}
              onKeyDown={(e) => {
                mention.handleMenuNavKey(e);
              }}
              onSelect={(item) => mention.selectItem(item)}
              onHover={mention.setActiveIndex}
              onDrill={mention.drillCategory}
              onAttach={() => void mention.pickLocalFile()}
              onBack={mention.goBack}
              onAddRoot={mention.handleAddRoot}
              searchInputRef={mention.searchInputRef}
            />
          )}

          {!conversationId && assignHint && (
            <DraftWorkspaceAssignPrompt
              attachmentFolderName={assignHint.folderName}
              currentFolderName={currentFolderName}
              onAssign={acceptAssignHint}
              onKeep={dismissAssignHint}
            />
          )}

          {/* 失败横幅亮着时，连接 / 看图 / 压缩让位。 */}
          {!failureNotice && composerHints}

          {voice.isRecording && (
            <RecordingBar duration={voice.duration} onCancel={voice.cancel} />
          )}

          {imageThumbStrip}

          {isBar ? (
            stackBar ? (
              <>
                {editorBlock}
                <div
                  className={`${COMPOSER_BAR_ROW} px-2`}
                  data-composer-actions=""
                >
                  <div className={COMPOSER_BAR_CLUSTER}>
                    {moreMenu}
                    {compactWorld ? null : attachButton}
                    {strategyStatus}
                    {changesChip}
                  </div>
                  <div className={COMPOSER_BAR_MODEL}>{modelChip}</div>
                  <div
                    className={`${COMPOSER_BAR_CLUSTER} ml-auto gap-1`}
                    data-composer-send-cluster=""
                  >
                    {enhanceButton}
                    {voiceControl}
                    {sendControls}
                  </div>
                </div>
              </>
            ) : (
              <div
                className={`${COMPOSER_BAR_ROW} px-2`}
                data-composer-actions=""
              >
                <div className={COMPOSER_BAR_CLUSTER}>
                  {moreMenu}
                  {compactWorld ? null : attachButton}
                  {strategyStatus}
                  {changesChip}
                </div>
                {editorBlock}
                <div
                  className={`${COMPOSER_BAR_CLUSTER} ml-auto gap-1`}
                  data-composer-send-cluster=""
                >
                  {modelChip}
                  {enhanceButton}
                  {voiceControl}
                  {sendControls}
                </div>
              </div>
            )
          ) : (
            <>
              {editorBlock}
              <div
                className="flex items-center justify-between px-4 pb-3"
                data-composer-actions=""
              >
                <div className="flex items-center gap-1">
                  {moreMenu}
                  {compactWorld ? null : attachButton}
                  {strategyStatus}
                  {changesChip}
                </div>
                <div
                  className="flex items-center gap-1"
                  data-composer-send-cluster=""
                >
                  {modelChip}
                  {enhanceButton}
                  {voiceControl}
                  {sendControls}
                </div>
              </div>
            </>
          )}
        </div>
        {endcap}
      </div>
    </div>
  );
}

/** 空草稿＋：打开引用目录（附件 / 文件 / 文件夹 / 对话 / 提示词 / 团队）。不往正文插 @。 */
function ComposerPlusButton({ onBrowse }: { onBrowse: () => void }) {
  return (
    <IconButton
      size="md"
      onClick={onBrowse}
      aria-label="添加"
      title="添加文件、文件夹或引用"
      data-testid="composer-plus"
    >
      <Plus size={16} />
    </IconButton>
  );
}
