import {
  SettingRow,
  SettingsSection,
  SettingsStack,
} from "@/components/settings";
import { IconButton, PageHeader, SegmentedControl } from "@/components/ui";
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
import { cn } from "@/lib/utils";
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
import { useUIStore } from "@/stores/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type LucideIcon, Minus, Monitor, Moon, Plus, Sun } from "lucide-react";
import { useEffect, useState } from "react";

interface ThemeOption {
  value: Theme;
  label: string;
  description: string;
  icon: LucideIcon;
}

type GeneralTab = "general" | "appearance" | "send" | "font";
type ModeId = "chat" | "standard" | "full";

const TAB_ITEMS: readonly { value: GeneralTab; label: string }[] = [
  { value: "general", label: "通用设置" },
  { value: "appearance", label: "外观" },
  { value: "send", label: "发送" },
  { value: "font", label: "字号" },
];

const MODE_ITEMS: readonly { value: ModeId; label: string }[] = [
  { value: "chat", label: "极简" },
  { value: "standard", label: "标准" },
  { value: "full", label: "完整" },
];

/** One mode sets both the new-session boundary and the capability recipe. */
const MODE_PRESETS: Record<
  ModeId,
  { recipe: "chat" | "standard" | "full"; boundary: WorkspaceBoundaryId }
> = {
  chat: { recipe: "chat", boundary: "read" },
  standard: { recipe: "standard", boundary: DEFAULT_PERMISSION_AXES.boundary },
  full: { recipe: "full", boundary: "full" },
};

const SEND_MODE_ITEMS = [
  { value: "enter", label: "Enter 发送" },
  { value: "newline", label: "Enter 换行" },
] as const;

const THEME_OPTIONS: ThemeOption[] = [
  {
    value: "light",
    label: "浅色",
    description: "始终使用浅色界面。",
    icon: Sun,
  },
  {
    value: "dark",
    label: "深色",
    description: "始终使用深色界面。",
    icon: Moon,
  },
  {
    value: "system",
    label: "跟随系统",
    description: "随操作系统的外观自动切换。",
    icon: Monitor,
  },
];

function effectiveBoundary(boundary: WorkspaceBoundaryId): WorkspaceBoundaryId {
  return boundary === "computer" && !hasLocalEngine() ? "folder" : boundary;
}

/**
 * 通用设置（/more/general）— 胶囊切换 通用设置 / 外观 / 发送 / 字号。
 *
 * 主题写入 `useUIStore.theme`（本机 uiStorage），由 `lib/theme.ts` 收口。
 * 字号与整窗缩放同店、由 `lib/appearance.ts` 收口（字号只乘四级 token；缩放整窗）。
 * 模式复用 permissionAxes 的 last-used/账号回落与装配默认（`rememberAssemblySelection`）。
 * 窄屏藏「外观」与通知/开发者模式，保留通用设置、发送、字号。
 *
 * 旧路径 `/more/appearance` 在 router 里重定向到这里。
 */
export function GeneralSettings() {
  const isNarrow = useNarrowLayout();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<GeneralTab>("general");
  const [boundary, setBoundary] = useState<WorkspaceBoundaryId>(
    DEFAULT_PERMISSION_AXES.boundary,
  );
  const [modePending, setModePending] = useState(false);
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
  const activeMode =
    (Object.keys(MODE_PRESETS) as ModeId[]).find(
      (id) =>
        effectiveBoundary(MODE_PRESETS[id].boundary) === boundary &&
        defaultProfile?.recipe === MODE_PRESETS[id].recipe,
    ) ?? null;

  const boundaryOptions = BOUNDARY_ORDER.filter(
    (id) => id !== "computer" || hasLocalEngine() || boundary === "computer",
  );

  const applyBoundary = (next: WorkspaceBoundaryId) => {
    if (next === boundary) return;
    if (!confirmComputerIfNeeded({ boundary }, { boundary: next })) return;
    rememberBoundarySelection(next);
    setBoundary(effectiveBoundary(next));
  };

  const applyMode = async (mode: ModeId) => {
    if (modePending) return;
    const preset = MODE_PRESETS[mode];
    const current = await resolveDefaultPermissionAxes();
    if (!confirmComputerIfNeeded(current, { boundary: preset.boundary })) {
      return;
    }
    setModePending(true);
    try {
      rememberBoundarySelection(preset.boundary);
      setBoundary(effectiveBoundary(preset.boundary));
      const target = rows.find(
        (row) => row.kind === "system" && row.recipe === preset.recipe,
      );
      if (target) {
        await rememberAssemblySelection(target.id);
        useComposerProfileDraftStore.getState().setAssemblyId(target.id);
        await queryClient.invalidateQueries({
          queryKey: llmModelProfileKeys.list,
        });
      }
    } catch (err) {
      notifyError(err, "切换模式失败");
    } finally {
      setModePending(false);
    }
  };

  const activeTab: GeneralTab =
    isNarrow && tab === "appearance" ? "general" : tab;
  const tabItems = isNarrow
    ? TAB_ITEMS.filter((item) => item.value !== "appearance")
    : TAB_ITEMS;

  return (
    <div>
      <PageHeader title="通用" />

      <div className="mt-4">
        <SegmentedControl
          aria-label="设置分类"
          value={activeTab}
          onChange={setTab}
          items={tabItems}
          fit
        />
      </div>

      <SettingsStack className="mt-4">
        {activeTab === "general" && (
          <>
            <SettingsSection
              title="模式"
              description="统一设置新会话的默认权限和能力。"
            >
              <SegmentedControl
                aria-label="模式"
                value={activeMode ?? ""}
                onChange={(value) => void applyMode(value as ModeId)}
                items={MODE_ITEMS}
                fit
              />
              <p className="mt-2 text-xs text-muted-foreground">
                {activeMode
                  ? `新会话默认「${BOUNDARY_LABELS[MODE_PRESETS[activeMode].boundary].short}」权限，能力用「${MODE_ITEMS.find((item) => item.value === activeMode)?.label ?? ""}」。`
                  : "当前为自定义组合；选择一档会同时更新新会话的默认权限和能力。"}
              </p>
            </SettingsSection>

            <SettingsSection title="新会话">
              <div className="space-y-3">
                <div>
                  <p className="mb-2 text-sm font-medium text-foreground">
                    默认权限
                  </p>
                  <SegmentedControl
                    aria-label="新会话默认权限"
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
                  <p className="mt-2 text-xs text-muted-foreground">
                    {BOUNDARY_LABELS[boundary].description}
                  </p>
                </div>
                <SettingRow
                  label="插话"
                  description="生成中再发时优先插话；关了改为排队。"
                  control={
                    <Switch
                      checked={interjectEnabled}
                      label="插话"
                      onCheckedChange={setInterjectEnabled}
                    />
                  }
                />
              </div>
            </SettingsSection>

            {!isNarrow && (
              <SettingsSection title="通知">
                <SettingRow
                  label="系统通知"
                  description="关了只停系统横幅，侧栏灯和应用内提示还在。"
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
                  label="查看这一回合"
                  description="打开后，回复底栏可以打开这一回合的记录。"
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

        {activeTab === "appearance" && (
          <SettingsSection title="外观" contentClassName="space-y-3">
            <div className="space-y-2">
              {THEME_OPTIONS.map((option) => (
                <ThemeRow
                  key={option.value}
                  option={option}
                  selected={theme === option.value}
                  onSelect={() => setTheme(option.value)}
                />
              ))}
            </div>

            <SettingRow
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
          </SettingsSection>
        )}

        {activeTab === "send" && (
          <SettingsSection title="发送">
            <SegmentedControl
              aria-label="发送方式"
              value={sendOnEnter ? "enter" : "newline"}
              onChange={(v) => setSendOnEnter(v === "enter")}
              items={SEND_MODE_ITEMS}
              fit
            />
          </SettingsSection>
        )}

        {activeTab === "font" && (
          <SettingsSection title="字号">
            <SegmentedControl
              aria-label="字号"
              value={fontSize}
              onChange={setFontSize}
              items={FONT_SIZE_ITEMS}
              fit
            />
          </SettingsSection>
        )}
      </SettingsStack>
    </div>
  );
}

/** One selectable theme row: icon badge + label/description. The 跟随系统 row
 * also shows what it currently resolves to. */
function ThemeRow({
  option,
  selected,
  onSelect,
}: {
  option: ThemeOption;
  selected: boolean;
  onSelect: () => void;
}) {
  const Icon = option.icon;
  const resolvedHint =
    option.value === "system"
      ? ` · 当前解析为「${resolveDark("system") ? "深色" : "浅色"}」`
      : "";

  return (
    <SettingRow
      variant="select"
      selected={selected}
      onClick={onSelect}
      label={option.label}
      description={`${option.description}${resolvedHint}`}
      leading={
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg",
            selected
              ? "bg-primary/10 text-primary"
              : "bg-muted text-muted-foreground",
          )}
        >
          <Icon size={16} />
        </span>
      }
    />
  );
}
