import {
  SettingRow,
  SettingsSection,
  SettingsStack,
} from "@/components/settings";
import {
  IconButton,
  PageHeader,
  SegmentedControl,
  Textarea,
} from "@/components/ui";
import { Switch } from "@/components/ui/Switch";
import { useLlmModelProfiles } from "@/hooks/useLlmModelProfiles";
import {
  FONT_SIZE_ITEMS,
  ZOOM_MAX,
  ZOOM_MIN,
  formatZoomPercent,
} from "@/lib/appearance";
import { hasLocalEngine } from "@/lib/capabilities";
import { useComposerProfileDraftStore } from "@/lib/composerModelProfile";
import { llmModelProfileKeys } from "@/lib/queryKeys";
import { type Theme, resolveDark } from "@/lib/theme";
import { notifyError } from "@/lib/toast";
import { useNarrowLayout } from "@/lib/useNarrowLayout";
import {
  rememberAssemblySelection,
  resolveDefaultProfile,
} from "@/services/llmModelProfiles";
import {
  BOUNDARY_LABELS,
  BOUNDARY_ORDER,
  DEFAULT_PERMISSION_AXES,
  type WorkspaceBoundaryId,
  confirmComputerIfNeeded,
  rememberBoundarySelection,
  resolveDefaultPermissionAxes,
} from "@/services/permissionAxes";
import { type SidebarTabCloseMode, useUIStore } from "@/stores/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Minus, Monitor, Moon, Plus, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

type GeneralTab = "general" | "appearance" | "send" | "enhance";

const TAB_ITEMS: readonly { value: GeneralTab; label: string }[] = [
  { value: "general", label: "通用" },
  { value: "appearance", label: "外观" },
  { value: "send", label: "发送" },
  { value: "enhance", label: "增强" },
];

const SEND_MODE_ITEMS = [
  { value: "enter", label: "Enter 发送" },
  { value: "newline", label: "Enter 换行" },
] as const;

const STEER_SEND_ITEMS = [
  { value: "steer", label: "引导发送" },
  { value: "queue", label: "排队发送" },
] as const;

const SIDEBAR_TAB_CLOSE_ITEMS: readonly {
  value: SidebarTabCloseMode;
  label: string;
}[] = [
  { value: "button", label: "点击 × 关闭" },
  { value: "double-click", label: "双击关闭" },
];

const THEME_ITEMS: readonly {
  value: Theme;
  label: string;
  icon: ReactNode;
  iconOnly: true;
}[] = [
  {
    value: "system",
    label: "跟随系统",
    icon: <Monitor size={14} strokeWidth={2} />,
    iconOnly: true,
  },
  {
    value: "light",
    label: "浅色",
    icon: <Sun size={14} strokeWidth={2} />,
    iconOnly: true,
  },
  {
    value: "dark",
    label: "深色",
    icon: <Moon size={14} strokeWidth={2} />,
    iconOnly: true,
  },
];

function effectiveBoundary(boundary: WorkspaceBoundaryId): WorkspaceBoundaryId {
  return boundary === "computer" && !hasLocalEngine() ? "folder" : boundary;
}

/**
 * 通用设置（/more/general）— 标题右侧即分类胶囊：通用 / 外观 / 发送 / 增强。
 * 主题、缩放和字号同属外观；新会话的默认权限、默认能力在通用设置内；发送方式与引导发送在发送页。
 *
 * 每个选项行左侧是设置名，右侧是原生尺寸的胶囊；窄屏自动换行，不靠整宽控件撑高度。
 * 主题写入 `useUIStore.theme`（本机 uiStorage），由 `lib/theme.ts` 收口。
 * 字号与整窗缩放同店、由 `lib/appearance.ts` 收口（字号只乘四级 token；缩放整窗）。
 * 默认权限与默认能力各自只写自己的真实链路，不再另设会同时覆盖两项的「模式」预设。
 *
 * 旧路径 `/more/appearance` 在 router 里重定向到这里。
 */
export function GeneralSettings() {
  const isNarrow = useNarrowLayout();
  // Match AppShell: these runtimes force light and 100%, regardless of stored preferences.
  const appearanceRestricted = isNarrow || window.__NATIVE__ === true;
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<GeneralTab>("general");
  const [boundary, setBoundary] = useState<WorkspaceBoundaryId>(
    DEFAULT_PERMISSION_AXES.boundary,
  );
  const [choicePending, setChoicePending] = useState(false);
  const { data: profileList } = useLlmModelProfiles();
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const fontSize = useUIStore((s) => s.fontSize);
  const setFontSize = useUIStore((s) => s.setFontSize);
  const zoom = useUIStore((s) => s.zoom);
  const nudgeZoom = useUIStore((s) => s.nudgeZoom);
  const resetZoom = useUIStore((s) => s.resetZoom);
  const sendOnEnter = useUIStore((s) => s.sendOnEnter);
  const setSendOnEnter = useUIStore((s) => s.setSendOnEnter);
  const osNotifications = useUIStore((s) => s.osNotifications);
  const setOsNotifications = useUIStore((s) => s.setOsNotifications);
  const developerMode = useUIStore((s) => s.developerMode);
  const setDeveloperMode = useUIStore((s) => s.setDeveloperMode);
  const interjectEnabled = useUIStore((s) => s.interjectEnabled);
  const setInterjectEnabled = useUIStore((s) => s.setInterjectEnabled);
  const sidebarFloatEnabled = useUIStore((s) => s.sidebarFloatEnabled);
  const setSidebarFloatEnabled = useUIStore((s) => s.setSidebarFloatEnabled);
  const sidebarTabCloseMode = useUIStore((s) => s.sidebarTabCloseMode);
  const setSidebarTabCloseMode = useUIStore((s) => s.setSidebarTabCloseMode);
  const promptEnhanceEnabled = useUIStore((s) => s.promptEnhanceEnabled);
  const setPromptEnhanceEnabled = useUIStore((s) => s.setPromptEnhanceEnabled);
  const promptEnhanceRules = useUIStore((s) => s.promptEnhanceRules);
  const setPromptEnhanceRules = useUIStore((s) => s.setPromptEnhanceRules);
  const promptEnhanceReferenceContext = useUIStore(
    (s) => s.promptEnhanceReferenceContext,
  );
  const setPromptEnhanceReferenceContext = useUIStore(
    (s) => s.setPromptEnhanceReferenceContext,
  );
  const messageStreamOptimization = useUIStore(
    (s) => s.messageStreamOptimization,
  );
  const setMessageStreamOptimization = useUIStore(
    (s) => s.setMessageStreamOptimization,
  );

  useEffect(() => {
    let alive = true;
    void resolveDefaultPermissionAxes().then((axes) => {
      if (alive) setBoundary(effectiveBoundary(axes.boundary));
    });
    return () => {
      alive = false;
    };
  }, []);

  const rows = profileList?.data ?? [];
  const defaultProfile = resolveDefaultProfile(profileList);
  const abilityItems = rows.map((row) => ({
    value: row.id,
    label: row.name,
  }));

  const boundaryOptions = BOUNDARY_ORDER.filter(
    (id) => id !== "computer" || hasLocalEngine() || boundary === "computer",
  );

  const applyBoundary = (next: WorkspaceBoundaryId) => {
    if (next === boundary) return;
    if (!confirmComputerIfNeeded({ boundary }, { boundary: next })) return;
    rememberBoundarySelection(next);
    setBoundary(effectiveBoundary(next));
  };

  const applyAssembly = async (id: string) => {
    const target = rows.find((row) => row.id === id);
    if (!target) throw new Error("能力方案尚未就绪");
    // The remote write is the fallible half: update local last-used only after it succeeds.
    await rememberAssemblySelection(target.id);
    useComposerProfileDraftStore.getState().setAssemblyId(target.id);
    await queryClient.invalidateQueries({ queryKey: llmModelProfileKeys.list });
  };

  const applyAbility = async (profileId: string) => {
    if (choicePending || profileId === defaultProfile?.id) return;
    setChoicePending(true);
    try {
      await applyAssembly(profileId);
    } catch (err) {
      notifyError(err, "切换能力失败");
    } finally {
      setChoicePending(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="通用"
        action={
          <SegmentedControl
            aria-label="设置分类"
            size="sm"
            value={tab}
            onChange={setTab}
            items={TAB_ITEMS}
            fit
          />
        }
      />

      <SettingsStack className="mt-6 space-y-6">
        {tab === "general" && (
          <>
            <SettingsSection title="新会话">
              <div className="divide-y divide-border">
                <CompactChoice
                  label="默认权限"
                  description={BOUNDARY_LABELS[boundary].description}
                >
                  <SegmentedControl
                    aria-label="新会话默认权限"
                    size="sm"
                    value={boundary}
                    onChange={(value) =>
                      applyBoundary(value as WorkspaceBoundaryId)
                    }
                    items={boundaryOptions.map((id) => ({
                      value: id,
                      label: BOUNDARY_LABELS[id].short,
                    }))}
                    fit
                  />
                </CompactChoice>
                <CompactChoice
                  label="能力"
                  description="新会话默认使用的工具与技能。"
                >
                  {abilityItems.length > 0 ? (
                    <SegmentedControl
                      aria-label="新会话默认能力"
                      size="sm"
                      value={defaultProfile?.id ?? ""}
                      onChange={(value) => void applyAbility(value)}
                      items={abilityItems}
                      fit
                    />
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      暂无可选能力
                    </span>
                  )}
                </CompactChoice>
              </div>
            </SettingsSection>

            <SettingsSection title="界面">
              <SettingRow
                surface="bare"
                className="py-1"
                label="侧栏标签弹为浮窗"
                description="关闭后，标签只能停靠在侧栏。"
                control={
                  <Switch
                    checked={sidebarFloatEnabled}
                    label="侧栏标签弹为浮窗"
                    onCheckedChange={setSidebarFloatEnabled}
                  />
                }
              />
              <CompactChoice
                label="关闭侧栏标签"
                description="点击标签上的 × 关闭，或双击标签关闭。"
              >
                <SegmentedControl
                  aria-label="关闭侧栏标签"
                  size="sm"
                  value={sidebarTabCloseMode}
                  onChange={(value) =>
                    setSidebarTabCloseMode(value as SidebarTabCloseMode)
                  }
                  items={SIDEBAR_TAB_CLOSE_ITEMS}
                  fit
                />
              </CompactChoice>
            </SettingsSection>

            {!isNarrow && (
              <SettingsSection title="通知">
                <SettingRow
                  surface="bare"
                  className="py-1"
                  label="系统通知"
                  description="只停系统横幅，应用内提示保留。"
                  control={
                    <Switch
                      checked={osNotifications}
                      label="系统通知"
                      onCheckedChange={setOsNotifications}
                    />
                  }
                />
              </SettingsSection>
            )}

            {!isNarrow && (
              <SettingsSection title="开发者模式">
                <SettingRow
                  surface="bare"
                  className="py-1"
                  label="查看这一回合"
                  description="允许在回复底栏查看本回合记录。"
                  control={
                    <Switch
                      checked={developerMode}
                      label="开发者模式"
                      onCheckedChange={setDeveloperMode}
                    />
                  }
                />
              </SettingsSection>
            )}
          </>
        )}

        {tab === "appearance" && (
          <div className="divide-y divide-border">
            {appearanceRestricted ? (
              <p
                role="note"
                className="py-3 text-sm leading-relaxed text-muted-foreground first:pt-0 last:pb-0"
              >
                当前窄屏或移动端固定使用浅色界面与 100%
                缩放，字号仍可调整。已保存的主题与缩放会在宽屏桌面端恢复。
              </p>
            ) : (
              <CompactChoice
                label="主题"
                description={
                  theme === "system"
                    ? `跟随系统 · 当前为${resolveDark("system") ? "深色" : "浅色"}`
                    : undefined
                }
              >
                <SegmentedControl
                  aria-label="主题"
                  size="sm"
                  value={theme}
                  onChange={setTheme}
                  items={THEME_ITEMS}
                  fit
                />
              </CompactChoice>
            )}
            <CompactChoice label="字号">
              <SegmentedControl
                aria-label="字号"
                size="sm"
                value={fontSize}
                onChange={setFontSize}
                items={FONT_SIZE_ITEMS}
                fit
              />
            </CompactChoice>
            {!appearanceRestricted && (
              <SettingRow
                surface="bare"
                className="py-3 first:pt-0 last:pb-0"
                label="界面缩放"
                control={
                  <div className="flex items-center gap-1">
                    <IconButton
                      size="sm"
                      aria-label="缩小界面"
                      disabled={zoom <= ZOOM_MIN}
                      onClick={() => nudgeZoom(-1)}
                    >
                      <Minus size={16} />
                    </IconButton>
                    <button
                      type="button"
                      className="min-w-12 rounded-lg px-1 text-center text-sm tabular-nums text-foreground hover:bg-accent disabled:hover:bg-transparent"
                      aria-label="恢复默认缩放"
                      disabled={zoom === 1}
                      onClick={resetZoom}
                    >
                      {formatZoomPercent(zoom)}
                    </button>
                    <IconButton
                      size="sm"
                      aria-label="放大界面"
                      disabled={zoom >= ZOOM_MAX}
                      onClick={() => nudgeZoom(1)}
                    >
                      <Plus size={16} />
                    </IconButton>
                  </div>
                }
              />
            )}
          </div>
        )}

        {tab === "send" && (
          <div className="divide-y divide-border">
            <CompactChoice label="发送方式">
              <SegmentedControl
                aria-label="发送方式"
                size="sm"
                value={sendOnEnter ? "enter" : "newline"}
                onChange={(v) => setSendOnEnter(v === "enter")}
                items={SEND_MODE_ITEMS}
                fit
              />
            </CompactChoice>
            <CompactChoice
              label="引导发送"
              description="生成中发送优先引导进当前回合；否则排队。"
            >
              <SegmentedControl
                aria-label="引导发送"
                size="sm"
                value={interjectEnabled ? "steer" : "queue"}
                onChange={(v) => setInterjectEnabled(v === "steer")}
                items={STEER_SEND_ITEMS}
                fit
              />
            </CompactChoice>
          </div>
        )}

        {tab === "enhance" && (
          <>
            <SettingsSection title="提示词增强">
              <div className="divide-y divide-border">
                <SettingRow
                  surface="bare"
                  className="py-3 first:pt-0 last:pb-0"
                  label="启用提示词增强"
                  description="在输入框显示增强按钮；关闭后隐藏按钮。"
                  control={
                    <Switch
                      checked={promptEnhanceEnabled}
                      label="启用提示词增强"
                      onCheckedChange={setPromptEnhanceEnabled}
                    />
                  }
                />
                <SettingRow
                  surface="bare"
                  className="py-3 first:pt-0 last:pb-0"
                  label="参考之前的对话"
                  description="增强时把最近对话作为只读上下文，更准但会多耗 token。"
                  control={
                    <Switch
                      checked={promptEnhanceReferenceContext}
                      label="参考之前的对话"
                      onCheckedChange={setPromptEnhanceReferenceContext}
                    />
                  }
                />
                <div className="space-y-2 py-3 first:pt-0 last:pb-0">
                  <label
                    htmlFor="prompt-enhance-rules"
                    className="block text-sm text-foreground"
                  >
                    通用规则
                  </label>
                  <p className="text-xs text-muted-foreground">
                    每次增强都会追加到指令末尾；留空使用内置规则。例如：回答使用中文；代码改动先给最小方案；不要编造未提供的
                    API。
                  </p>
                  <Textarea
                    id="prompt-enhance-rules"
                    aria-label="提示词增强通用规则"
                    value={promptEnhanceRules}
                    onChange={(event) =>
                      setPromptEnhanceRules(event.target.value)
                    }
                    maxLength={4000}
                    rows={6}
                    placeholder="写下你希望每次提示词增强都遵守的通用规则…"
                  />
                  <p className="text-right text-xs text-muted-foreground tabular-nums">
                    {promptEnhanceRules.length}/4000
                  </p>
                </div>
              </div>
            </SettingsSection>

            <SettingsSection title="消息流">
              <SettingRow
                surface="bare"
                className="py-1"
                label="消息流优化"
                description="合并流式增量并按 60Hz 刷新，降低长输出的渲染压力；关闭后逐条刷新，便于对照排查。"
                control={
                  <Switch
                    checked={messageStreamOptimization}
                    label="消息流优化"
                    onCheckedChange={setMessageStreamOptimization}
                  />
                }
              />
            </SettingsSection>
          </>
        )}
      </SettingsStack>
    </div>
  );
}

/** Setting name on the left, an intrinsic-width capsule on the right. */
function CompactChoice({
  label,
  description,
  children,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-setting-choice=""
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
    >
      <div className="min-w-0">
        <span className="block text-sm text-foreground">{label}</span>
        {description ? (
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="ml-auto min-w-0 max-w-full">{children}</div>
    </div>
  );
}
