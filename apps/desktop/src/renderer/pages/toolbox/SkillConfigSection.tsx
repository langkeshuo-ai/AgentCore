import {
  SwitchboardBulkRow,
  SwitchboardSectionHeader,
} from "@/components/tools/SwitchboardBulkRow";
import { useCapabilities } from "@/components/tools/useCapabilities";
import { ASSEMBLY_CARD_GRID_CLASS, CatalogTile } from "@/components/ui";
import { Switch } from "@/components/ui/Switch";
import { patchConversationCache } from "@/hooks/useConversations";
import { omittedFactoryAfterToggle } from "@/lib/factoryCatalog";
import { llmModelProfileKeys } from "@/lib/queryKeys";
import { notifyError } from "@/lib/toast";
import { APP_PATHS } from "@/pages/toolbox/manual/paths";
import { useEditingAssembly } from "@/pages/toolbox/useEditingAssembly";
import { setConversationModelProfile } from "@/services/conversations";
import {
  rememberAssemblySelection,
  updateLlmModelProfile,
} from "@/services/llmModelProfiles";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

/**
 * 工具箱「技能」区：官方技能开关 + 我的技能 / 市场入口。
 * 开关写能力方案的 `omitted_factory_skills`，与「交代」共用同一份数据。
 */
export function SkillConfigSection() {
  const queryClient = useQueryClient();
  const {
    profile,
    conversationId,
    pending: assemblyPending,
  } = useEditingAssembly();
  const { data, status, reload } = useCapabilities();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const locked = profile?.kind === "system";
  const omitted = profile?.omitted_factory_skills ?? [];
  const omittedSet = new Set(omitted);
  const skills = data?.skills ?? [];
  const offCount = skills.filter((skill) => omittedSet.has(skill.name)).length;

  const commit = async (next: string[]) => {
    if (!profile || locked || pending || assemblyPending) return;
    setPending(true);
    setError(null);
    try {
      const updated = await updateLlmModelProfile(profile.id, {
        omitted_factory_skills: next,
      });
      if (updated.id !== profile.id) {
        if (conversationId) {
          const saved = await setConversationModelProfile(
            conversationId,
            updated.id,
          );
          patchConversationCache(conversationId, {
            assemblyId: saved.assemblyId ?? updated.id,
          });
        } else {
          await rememberAssemblySelection(updated.id);
        }
      }
      await queryClient.invalidateQueries({
        queryKey: llmModelProfileKeys.list,
      });
    } catch (err) {
      setError("技能开关没保存上");
      notifyError(err, "技能开关没保存上");
    } finally {
      setPending(false);
    }
  };

  return (
    <div data-testid="skill-config-section">
      <SwitchboardSectionHeader heading="技能">
        <div className="flex items-center gap-2">
          {!locked && skills.length > 0 ? (
            <SwitchboardBulkRow
              offCount={offCount}
              total={skills.length}
              disabled={pending || assemblyPending}
              onOpen={() => void commit([])}
              onClose={() => void commit(skills.map((skill) => skill.name))}
            />
          ) : null}
          <Link
            to={`${APP_PATHS.toolbox.root}#prompts`}
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            管理我的技能
          </Link>
          <Link
            to={APP_PATHS.toolbox.market}
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            市场
          </Link>
        </div>
      </SwitchboardSectionHeader>

      {status === "loading" ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : status === "error" ? (
        <p className="text-xs text-muted-foreground" role="alert">
          技能列表加载失败{" "}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => reload()}
          >
            重试
          </button>
        </p>
      ) : skills.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有技能</p>
      ) : (
        <div className={ASSEMBLY_CARD_GRID_CLASS}>
          {skills.map((skill) => {
            const off = omittedSet.has(skill.name);
            const label = skill.summary.trim() || skill.name;
            return (
              <CatalogTile
                key={skill.name}
                density="compact"
                title={label}
                description={skill.blurb?.trim() ?? ""}
                dim={off}
                accessory={
                  <Switch
                    checked={!off}
                    disabled={locked || pending || assemblyPending}
                    label={label}
                    onCheckedChange={(on) =>
                      void commit(
                        omittedFactoryAfterToggle(omitted, skill.name, on),
                      )
                    }
                  />
                }
              />
            );
          })}
        </div>
      )}

      {error ? (
        <p role="alert" className="mt-2 text-xs text-muted-foreground">
          {error}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">
        官方技能开关与「交代」共用同一份能力方案；正在生成的这一轮不换，从后续回合生效。
      </p>
    </div>
  );
}
