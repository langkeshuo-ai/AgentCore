import {
  type FontSize,
  ZOOM_DEFAULT,
  clampZoom,
  isFontSize,
  zoomStep,
} from "@/lib/appearance";
import { uiGet, uiSet } from "@/lib/uiStorage";
import { create } from "zustand";

const THEME_KEY = "theme";
const DEVELOPER_MODE_KEY = "developer-mode";
const FONT_SIZE_KEY = "font-size";
const ZOOM_KEY = "zoom";
const SEND_ON_ENTER_KEY = "send-on-enter";
const OS_NOTIFICATIONS_KEY = "os-notifications";
const INTERJECT_ENABLED_KEY = "interject-enabled";
const SIDEBAR_FLOAT_ENABLED_KEY = "sidebar-float-enabled";
const GITHUB_AUTO_REFRESH_KEY = "github-auto-refresh";
const PROMPT_ENHANCE_ENABLED_KEY = "prompt-enhance-enabled";
const PROMPT_ENHANCE_RULES_KEY = "prompt-enhance-rules";
const PROMPT_ENHANCE_REFERENCE_CONTEXT_KEY = "prompt-enhance-reference-context";
const MESSAGE_STREAM_OPTIMIZATION_KEY = "message-stream-optimization";
const PROMPT_ENHANCE_RULES_MAX = 4000;
const SIDEBAR_TAB_CLOSE_MODE_KEY = "sidebar-tab-close-mode";

/** 侧栏标签关闭方式：点 × 关闭（默认）或双击标签关闭。 */
export type SidebarTabCloseMode = "button" | "double-click";

export function normalizeSidebarTabCloseMode(
  value: unknown,
): SidebarTabCloseMode {
  return value === "double-click" ? "double-click" : "button";
}

export type Theme = "light" | "dark" | "system";

/** Validate a persisted theme; shared by initial load and cross-window sync. */
export function normalizeTheme(value: unknown): Theme {
  return value === "light" || value === "dark" || value === "system"
    ? value
    : "system";
}

/** Validate a persisted font size; shared by initial load and cross-window sync. */
export function normalizeFontSize(value: unknown): FontSize {
  return isFontSize(value) ? value : "md";
}

/** Clamp a persisted zoom; shared by initial load and cross-window sync. */
export function normalizeZoom(value: unknown): number {
  return clampZoom(typeof value === "number" ? value : ZOOM_DEFAULT);
}

// Theme is persisted so the choice survives a reload; it is *applied* to the DOM
// by lib/theme.ts (the store only holds the value). Falls back to 跟随系统.
function loadTheme(): Theme {
  return normalizeTheme(uiGet<unknown>(THEME_KEY));
}

function persistTheme(v: Theme): void {
  uiSet(THEME_KEY, v);
}

function loadDeveloperMode(): boolean {
  return uiGet<boolean>(DEVELOPER_MODE_KEY) === true;
}

function persistDeveloperMode(on: boolean): void {
  uiSet(DEVELOPER_MODE_KEY, on);
}

function loadFontSize(): FontSize {
  return normalizeFontSize(uiGet<unknown>(FONT_SIZE_KEY));
}

function persistFontSize(v: FontSize): void {
  uiSet(FONT_SIZE_KEY, v);
}

function loadZoom(): number {
  return normalizeZoom(uiGet<unknown>(ZOOM_KEY));
}

function persistZoom(v: number): void {
  uiSet(ZOOM_KEY, v);
}

function loadBool(key: string, fallback: boolean): boolean {
  const v = uiGet<boolean>(key);
  return typeof v === "boolean" ? v : fallback;
}

function loadPromptEnhanceRules(): string {
  const v = uiGet<unknown>(PROMPT_ENHANCE_RULES_KEY);
  return typeof v === "string" ? v.slice(0, PROMPT_ENHANCE_RULES_MAX) : "";
}

interface UIState {
  searchOpen: boolean;
  /** Prefill for the next palette open; consumed on open. */
  searchInitialQuery: string;
  theme: Theme;
  /** Desktop developer mode. Off until the user turns it on in 设置 · 通用. */
  developerMode: boolean;
  /** Reading type scale. Applied by `lib/appearance.ts`. */
  fontSize: FontSize;
  /** Whole-chrome zoom factor (1 = 100%). Applied by `lib/appearance.ts`. */
  zoom: number;
  /** Enter 发送（默认）。false = Enter 换行，Ctrl/Cmd+Enter 发送。 */
  sendOnEnter: boolean;
  /** Desktop OS banners when the window is not in front. Default on. */
  osNotifications: boolean;
  /** 生成中再发优先插话（steer）；false = 排队（queue）。默认开。 */
  interjectEnabled: boolean;
  /** 侧栏标签允许弹出为浮窗；关闭后只能停靠。默认开。 */
  sidebarFloatEnabled: boolean;
  /** GitHub 账户/仓库页每 60 秒刷新一次；默认关闭，避免无谓启动 gh。 */
  githubAutoRefresh: boolean;
  /** 输入框显示提示词增强按钮；关闭后隐藏按钮。 */
  promptEnhanceEnabled: boolean;
  /** 每次提示词增强都追加到指令末尾的通用规则；空串使用内置规则。 */
  promptEnhanceRules: string;
  /** 提示词增强时参考当前会话最近消息；默认关闭，避免额外 token。 */
  promptEnhanceReferenceContext: boolean;
  /** 合并流式增量并按 60Hz 刷新；关闭后逐条刷新，便于对照排查。 */
  messageStreamOptimization: boolean;
  /** 侧栏标签关闭方式：点 × 关闭（默认）或双击标签关闭。 */
  sidebarTabCloseMode: SidebarTabCloseMode;

  openSearch: (initialQuery?: string) => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  setTheme: (theme: UIState["theme"]) => void;
  setDeveloperMode: (on: boolean) => void;
  setFontSize: (size: FontSize) => void;
  nudgeZoom: (direction: 1 | -1) => void;
  resetZoom: () => void;
  setSendOnEnter: (on: boolean) => void;
  setOsNotifications: (on: boolean) => void;
  setInterjectEnabled: (on: boolean) => void;
  setSidebarFloatEnabled: (on: boolean) => void;
  setGithubAutoRefresh: (on: boolean) => void;
  setPromptEnhanceEnabled: (on: boolean) => void;
  setPromptEnhanceRules: (rules: string) => void;
  setPromptEnhanceReferenceContext: (on: boolean) => void;
  setMessageStreamOptimization: (on: boolean) => void;
  setSidebarTabCloseMode: (mode: SidebarTabCloseMode) => void;
}

/** Full-screen turn detail view (`#/conversations/:id/turn/:turnId?view=`). */
export type TurnDetailView = "graph" | "debate";

/** Build the hash-route path for a turn's full-screen detail page. */
export function turnDetailPath(
  conversationId: string,
  turnId: string,
  view?: TurnDetailView,
): string {
  const path = `/conversations/${conversationId}/turn/${turnId}`;
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export const useUIStore = create<UIState>((set, get) => ({
  searchOpen: false,
  searchInitialQuery: "",
  theme: loadTheme(),
  developerMode: loadDeveloperMode(),
  fontSize: loadFontSize(),
  zoom: loadZoom(),
  sendOnEnter: loadBool(SEND_ON_ENTER_KEY, true),
  osNotifications: loadBool(OS_NOTIFICATIONS_KEY, true),
  interjectEnabled: loadBool(INTERJECT_ENABLED_KEY, true),
  sidebarFloatEnabled: loadBool(SIDEBAR_FLOAT_ENABLED_KEY, true),
  githubAutoRefresh: loadBool(GITHUB_AUTO_REFRESH_KEY, false),
  promptEnhanceEnabled: loadBool(PROMPT_ENHANCE_ENABLED_KEY, true),
  promptEnhanceRules: loadPromptEnhanceRules(),
  promptEnhanceReferenceContext: loadBool(
    PROMPT_ENHANCE_REFERENCE_CONTEXT_KEY,
    false,
  ),
  messageStreamOptimization: loadBool(MESSAGE_STREAM_OPTIMIZATION_KEY, true),
  sidebarTabCloseMode: normalizeSidebarTabCloseMode(
    uiGet<unknown>(SIDEBAR_TAB_CLOSE_MODE_KEY),
  ),

  // Default "" is required: Sidebar SearchTrigger calls openSearch() with no args.
  // Without it, searchInitialQuery becomes undefined and CommandPalette crashes
  // on query.trim() (regressed in 1ee81cee when the default was dropped).
  openSearch: (initialQuery) =>
    set({
      searchOpen: true,
      searchInitialQuery: initialQuery ?? "",
    }),
  closeSearch: () =>
    set({
      searchOpen: false,
      searchInitialQuery: "",
    }),
  toggleSearch: () => set((s) => ({ searchOpen: !s.searchOpen })),
  setTheme: (theme) => {
    persistTheme(theme);
    set({ theme });
  },
  setDeveloperMode: (on) => {
    persistDeveloperMode(on);
    set({ developerMode: on });
  },
  setFontSize: (fontSize) => {
    persistFontSize(fontSize);
    set({ fontSize });
  },
  nudgeZoom: (direction) => {
    const zoom = zoomStep(get().zoom, direction);
    persistZoom(zoom);
    set({ zoom });
  },
  resetZoom: () => {
    persistZoom(ZOOM_DEFAULT);
    set({ zoom: ZOOM_DEFAULT });
  },
  setSendOnEnter: (sendOnEnter) => {
    uiSet(SEND_ON_ENTER_KEY, sendOnEnter);
    set({ sendOnEnter });
  },
  setOsNotifications: (osNotifications) => {
    uiSet(OS_NOTIFICATIONS_KEY, osNotifications);
    set({ osNotifications });
  },
  setInterjectEnabled: (interjectEnabled) => {
    uiSet(INTERJECT_ENABLED_KEY, interjectEnabled);
    set({ interjectEnabled });
  },
  setSidebarFloatEnabled: (sidebarFloatEnabled) => {
    uiSet(SIDEBAR_FLOAT_ENABLED_KEY, sidebarFloatEnabled);
    set({ sidebarFloatEnabled });
  },
  setGithubAutoRefresh: (githubAutoRefresh) => {
    uiSet(GITHUB_AUTO_REFRESH_KEY, githubAutoRefresh);
    set({ githubAutoRefresh });
  },
  setPromptEnhanceEnabled: (promptEnhanceEnabled) => {
    uiSet(PROMPT_ENHANCE_ENABLED_KEY, promptEnhanceEnabled);
    set({ promptEnhanceEnabled });
  },
  setPromptEnhanceRules: (rules) => {
    const promptEnhanceRules = rules.slice(0, PROMPT_ENHANCE_RULES_MAX);
    uiSet(PROMPT_ENHANCE_RULES_KEY, promptEnhanceRules);
    set({ promptEnhanceRules });
  },
  setPromptEnhanceReferenceContext: (promptEnhanceReferenceContext) => {
    uiSet(PROMPT_ENHANCE_REFERENCE_CONTEXT_KEY, promptEnhanceReferenceContext);
    set({ promptEnhanceReferenceContext });
  },
  setMessageStreamOptimization: (messageStreamOptimization) => {
    uiSet(MESSAGE_STREAM_OPTIMIZATION_KEY, messageStreamOptimization);
    set({ messageStreamOptimization });
  },
  setSidebarTabCloseMode: (sidebarTabCloseMode) => {
    uiSet(SIDEBAR_TAB_CLOSE_MODE_KEY, sidebarTabCloseMode);
    set({ sidebarTabCloseMode });
  },
}));
