import {
  patchConversationCache,
  useConversations,
} from "@/hooks/useConversations";
import { useLlmModelProfiles } from "@/hooks/useLlmModelProfiles";
import { useComposerProfileDraftStore } from "@/lib/composerModelProfile";
import { llmModelProfileKeys } from "@/lib/queryKeys";
import { notifyError, notifySuccess, notifyWarning } from "@/lib/toast";
import { renameAssemblyRecord } from "@/pages/toolbox/assemblyRename";
import { setConversationModelProfile } from "@/services/conversations";
import {
  type LlmModelProfileView,
  createLlmModelProfile,
  rememberAssemblySelection,
  resolveDefaultProfile,
  updateLlmModelProfile,
} from "@/services/llmModelProfiles";
import { getAuthGeneration, useAuthStore } from "@/stores/auth";
import { useConversationStore } from "@/stores/conversation";
import type { Conversation } from "@/stores/conversation";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * The assembly this shelf edits.
 * A live conversation points at its assembly. With no conversation, the page
 * edits the account default: tool and envelope endpoints write that record,
 * not this device's last-used selection.
 */
export function useEditingAssembly() {
  const queryClient = useQueryClient();
  const conversationId = useConversationStore((s) => s.currentConversationId);
  const conversations = useConversations();
  const profilesQuery = useLlmModelProfiles();
  const [pending, setPending] = useState(false);
  const generation = useSyncExternalStore(
    useAuthStore.subscribe,
    getAuthGeneration,
  );
  const lifetime = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity keys expire pending operations
  useEffect(() => {
    lifetime.current += 1;
    setPending(false);
    return () => {
      lifetime.current += 1;
    };
  }, [conversationId, generation]);

  const conversation: Conversation | undefined = conversationId
    ? conversations.find((row) => row.id === conversationId)
    : undefined;
  const rows = profilesQuery.data?.data ?? [];
  const fallback = resolveDefaultProfile(profilesQuery.data);
  const pinned = conversation?.assemblyId
    ? rows.find((row) => row.id === conversation.assemblyId)
    : undefined;
  const profile = conversationId ? pinned : fallback;

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: llmModelProfileKeys.list });

  const run = async (
    fn: (current: () => boolean) => Promise<void>,
    fallback: string,
  ) => {
    if (pending) return;
    const request = lifetime.current;
    const current = () =>
      request === lifetime.current && generation === getAuthGeneration();
    setPending(true);
    try {
      await fn(current);
    } catch (err) {
      if (current()) notifyError(err, fallback);
    } finally {
      if (current()) setPending(false);
    }
  };

  const select = (id: string) =>
    run(async (current) => {
      if (conversationId) {
        const saved = await setConversationModelProfile(conversationId, id);
        if (!current()) return;
        patchConversationCache(conversationId, {
          assemblyId: saved.assemblyId ?? null,
        });
      }
      try {
        await rememberAssemblySelection(id, current);
      } catch (err) {
        if (!current()) return;
        if (!conversationId) throw err;
        notifyWarning("这场已切换；账号默认未更新");
        return;
      }
      if (!current()) return;
      if (!conversationId)
        useComposerProfileDraftStore.getState().setAssemblyId(id);
      await refresh();
    }, "能力没换成");

  const create = () =>
    run(async (current) => {
      const created = await createLlmModelProfile({
        name: "未命名",
        set_as_default: true,
        origin: "standard",
      });
      if (!current()) return;
      if (conversationId) {
        const saved = await setConversationModelProfile(
          conversationId,
          created.id,
        );
        if (!current()) return;
        patchConversationCache(conversationId, {
          assemblyId: saved.assemblyId ?? null,
        });
      } else {
        useComposerProfileDraftStore.getState().setAssemblyId(created.id);
      }
      try {
        await rememberAssemblySelection(created.id, current);
      } catch {
        if (current())
          notifyWarning("能力已新建；默认选择未同步，请重新打开工具箱");
        return;
      }
      if (!current()) return;
      await refresh();
    }, "新建失败");

  const rename = async (name: string): Promise<boolean> => {
    if (!profile || pending) return false;
    const trimmed = name.trim();
    if (!trimmed || trimmed === profile.name) return true;
    const request = lifetime.current;
    const current = () =>
      request === lifetime.current && generation === getAuthGeneration();
    setPending(true);
    try {
      const result = await renameAssemblyRecord({
        profileId: profile.id,
        kind: profile.kind,
        currentName: profile.name,
        nextName: trimmed,
        updateName: async (id, next) => {
          await updateLlmModelProfile(id, { name: next });
        },
      });
      if (!current()) return false;
      if (result.changed && result.id !== profile.id && conversationId) {
        const saved = await setConversationModelProfile(
          conversationId,
          result.id,
        );
        if (!current()) return false;
        patchConversationCache(conversationId, {
          assemblyId: saved.assemblyId ?? result.id,
        });
      }
      if (result.changed) {
        notifySuccess(`「${trimmed}」已改名`);
        await refresh();
      }
      return true;
    } catch (err) {
      if (current()) notifyError(err, "名字没改成");
      return false;
    } finally {
      if (current()) setPending(false);
    }
  };

  return {
    profile,
    profiles: rows,
    conversationId,
    conversation,
    pending,
    loading: profilesQuery.isLoading,
    select,
    create,
    rename,
  };
}

export type { LlmModelProfileView };
