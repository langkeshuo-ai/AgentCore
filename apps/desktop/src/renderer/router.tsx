import { HostedOnlyRoute } from "@/components/layout/HostedOnlyRoute";
import { RouteError } from "@/components/layout/RouteError";
import { NarrowBlockedPage } from "@/lib/narrowLayout";
import { APP_PATHS } from "@/pages/toolbox/manual/paths";
import { lazy } from "react";
import { Navigate, createHashRouter } from "react-router-dom";

const ConversationRoute = lazy(() =>
  import("@/components/chat/ConversationRoute").then((m) => ({
    default: m.ConversationRoute,
  })),
);
const AppShell = lazy(() =>
  import("@/components/layout/AppShell").then((m) => ({ default: m.AppShell })),
);
const ConversationsPage = lazy(() =>
  import("@/pages/ConversationsPage").then((m) => ({
    default: m.ConversationsPage,
  })),
);
const ConversationsPreviewPage = lazy(() =>
  import("@/pages/ConversationsPreviewPage").then((m) => ({
    default: m.ConversationsPreviewPage,
  })),
);
const FilesPage = lazy(() =>
  import("@/pages/FilesPage").then((m) => ({ default: m.FilesPage })),
);
const FilesPreviewPage = lazy(() =>
  import("@/pages/FilesPreviewPage").then((m) => ({
    default: m.FilesPreviewPage,
  })),
);
const FloatWindowPage = lazy(() =>
  import("@/pages/FloatWindowPage").then((m) => ({
    default: m.FloatWindowPage,
  })),
);
const MessagesPage = lazy(() =>
  import("@/pages/MessagesPage").then((m) => ({ default: m.MessagesPage })),
);
const MorePage = lazy(() =>
  import("@/pages/MorePage").then((m) => ({ default: m.MorePage })),
);
const OnboardingPreviewPage = lazy(() =>
  import("@/pages/OnboardingPreviewPage").then((m) => ({
    default: m.OnboardingPreviewPage,
  })),
);
const PreviewPage = lazy(() =>
  import("@/pages/PreviewPage").then((m) => ({ default: m.PreviewPage })),
);
const TurnDetailPage = lazy(() =>
  import("@/pages/TurnDetailPage").then((m) => ({
    default: m.TurnDetailPage,
  })),
);
const LegalSettingsPage = lazy(() =>
  import("@/pages/legal/LegalSettingsPage").then((m) => ({
    default: m.LegalSettingsPage,
  })),
);
const LocalCliAssistantsPage = lazy(() =>
  import("@/pages/local-cli/LocalCliAssistantsPage").then((m) => ({
    default: m.LocalCliAssistantsPage,
  })),
);
const LocalCliItemsPage = lazy(() =>
  import("@/pages/local-cli/LocalCliItemsPage").then((m) => ({
    default: m.LocalCliItemsPage,
  })),
);
const LocalCliPage = lazy(() =>
  import("@/pages/local-cli/LocalCliPage").then((m) => ({
    default: m.LocalCliPage,
  })),
);
const AboutSettings = lazy(() =>
  import("@/pages/more/AboutSettings").then((m) => ({
    default: m.AboutSettings,
  })),
);
const AccountSettings = lazy(() =>
  import("@/pages/more/AccountSettings").then((m) => ({
    default: m.AccountSettings,
  })),
);
const GeneralSettings = lazy(() =>
  import("@/pages/more/GeneralSettings").then((m) => ({
    default: m.GeneralSettings,
  })),
);
const GitCredentialSettings = lazy(() =>
  import("@/pages/more/GitCredentialSettings").then((m) => ({
    default: m.GitCredentialSettings,
  })),
);
const ImPrivacySettings = lazy(() =>
  import("@/pages/more/ImPrivacySettings").then((m) => ({
    default: m.ImPrivacySettings,
  })),
);
const ModelSettingsRoute = lazy(() =>
  import("@/pages/more/ModelSettings").then((m) => ({
    default: m.ModelSettingsRoute,
  })),
);
const ModelsSettings = lazy(() =>
  import("@/pages/more/ModelsSettings").then((m) => ({
    default: m.ModelsSettings,
  })),
);
const MoreIndexRedirect = lazy(() =>
  import("@/pages/more/MoreIndexRedirect").then((m) => ({
    default: m.MoreIndexRedirect,
  })),
);
const ProviderSettings = lazy(() =>
  import("@/pages/more/ProviderSettings").then((m) => ({
    default: m.ProviderSettings,
  })),
);
const RedirectToOfficialChat = lazy(() =>
  import("@/pages/more/RedirectToOfficialChat").then((m) => ({
    default: m.RedirectToOfficialChat,
  })),
);
const SearchConnectionSettings = lazy(() =>
  import("@/pages/more/SearchConnectionSettings").then((m) => ({
    default: m.SearchConnectionSettings,
  })),
);
const ShortcutsSettings = lazy(() =>
  import("@/pages/more/ShortcutsSettings").then((m) => ({
    default: m.ShortcutsSettings,
  })),
);
const SubscriptionSettings = lazy(() =>
  import("@/pages/more/SubscriptionSettings").then((m) => ({
    default: m.SubscriptionSettings,
  })),
);
const UsageSettings = lazy(() =>
  import("@/pages/more/UsageSettings").then((m) => ({
    default: m.UsageSettings,
  })),
);
const AssemblyShelfPage = lazy(() =>
  import("@/pages/toolbox/AssemblyShelf").then((m) => ({
    default: m.AssemblyShelfPage,
  })),
);
const FactoryGuidePage = lazy(() =>
  import("@/pages/toolbox/FactoryGuidePage").then((m) => ({
    default: m.FactoryGuidePage,
  })),
);
const ToolboxShell = lazy(() =>
  import("@/pages/toolbox/ToolboxShell").then((m) => ({
    default: m.ToolboxShell,
  })),
);
const AssemblySectionRedirect = lazy(() =>
  import("@/pages/toolbox/assemblyPages").then((m) => ({
    default: m.AssemblySectionRedirect,
  })),
);
const OfficialShelfRedirect = lazy(() =>
  import("@/pages/toolbox/assemblyPages").then((m) => ({
    default: m.OfficialShelfRedirect,
  })),
);
const ManualShell = lazy(() =>
  import("@/pages/toolbox/manual").then((m) => ({ default: m.ManualShell })),
);
const ManualIntro = lazy(() =>
  import("@/pages/toolbox/manual").then((m) => ({ default: m.ManualIntro })),
);
const ManualCollaboration = lazy(() =>
  import("@/pages/toolbox/manual").then((m) => ({
    default: m.ManualCollaboration,
  })),
);
const ManualMechanism = lazy(() =>
  import("@/pages/toolbox/manual").then((m) => ({
    default: m.ManualMechanism,
  })),
);
const ManualReference = lazy(() =>
  import("@/pages/toolbox/manual").then((m) => ({
    default: m.ManualReference,
  })),
);
const MarketPage = lazy(() =>
  import("@/pages/toolbox/market/MarketPage").then((m) => ({
    default: m.MarketPage,
  })),
);

export const router = createHashRouter([
  // Desktop OS float window (UX §四 · 方案 C): sibling of AppShell so it skips
  // sidebar / main dock / app TitleBar. Hash: #/float?cid=…&tab=….
  {
    path: "/float",
    element: <FloatWindowPage />,
    errorElement: <RouteError />,
  },
  {
    path: "/",
    element: <AppShell />,
    // Catches both an unmatched path (404) and any error thrown while rendering a
    // child route, so the user lands on an app-styled page instead of React
    // Router's bare default. Errors bubble to this nearest boundary.
    errorElement: <RouteError />,
    children: [
      {
        element: <ConversationRoute />,
        children: [{ index: true }, { path: "conversations/:id" }],
      },
      {
        path: "conversations/:id/turn/:turnId",
        element: <TurnDetailPage />,
      },
      {
        path: "conversations",
        element: <ConversationsPage />,
      },
      { path: "files", element: <FilesPage /> },
      { path: "local-cli", element: <LocalCliPage /> },
      { path: "local-cli/items", element: <LocalCliItemsPage /> },
      { path: "local-cli/assistants", element: <LocalCliAssistantsPage /> },
      { path: "local-cli/:sessionId", element: <LocalCliPage /> },
      {
        path: "whiteboard",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "whiteboard/:boardId",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "messages",
        element: (
          <HostedOnlyRoute>
            <MessagesPage />
          </HostedOnlyRoute>
        ),
      },
      {
        path: "messages/:chatId",
        element: (
          <HostedOnlyRoute>
            <MessagesPage />
          </HostedOnlyRoute>
        ),
      },
      // Official product_notice in-app detail (官方号双模板 · 图文/长文).
      {
        path: "messages/:chatId/notices/:noticeId",
        element: (
          <HostedOnlyRoute>
            <MessagesPage />
          </HostedOnlyRoute>
        ),
      },
      {
        path: "toolbox",
        element: (
          <NarrowBlockedPage>
            <ToolboxShell />
          </NarrowBlockedPage>
        ),
        children: [
          { index: true, element: <AssemblyShelfPage /> },
          {
            path: "overview",
            element: <AssemblySectionRedirect tab="overview" />,
          },
          {
            path: "model",
            element: <AssemblySectionRedirect tab="overview" />,
          },
          { path: "tools", element: <AssemblySectionRedirect tab="tools" /> },
          {
            path: "envelope",
            element: <AssemblySectionRedirect tab="envelope" />,
          },
          { path: "official", element: <OfficialShelfRedirect /> },
          {
            path: "mine/skills",
            element: <AssemblySectionRedirect tab="prompts" />,
          },
          { path: "mcp", element: <AssemblySectionRedirect tab="plugs" /> },
          {
            path: "mine/tools",
            element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
          },
          {
            path: "mine/creation",
            element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
          },
          {
            path: "mine/automations",
            element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
          },
          {
            path: "mine/workflows",
            element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
          },
        ],
      },
      {
        path: "toolbox/market",
        element: (
          <NarrowBlockedPage>
            <MarketPage />
          </NarrowBlockedPage>
        ),
      },
      {
        path: "toolbox/guides",
        element: (
          <NarrowBlockedPage>
            <FactoryGuidePage />
          </NarrowBlockedPage>
        ),
      },
      {
        path: "toolbox/guidelines",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "toolbox/store",
        element: <Navigate to={APP_PATHS.toolbox.market} replace />,
      },
      {
        path: "toolbox/automations",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "toolbox/automations/inbox",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "toolbox/workflows",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "toolbox/workflows/:workflowId",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "toolbox/manual",
        element: (
          <NarrowBlockedPage>
            <ManualShell />
          </NarrowBlockedPage>
        ),
        children: [
          { index: true, element: <Navigate to="intro" replace /> },
          { path: "intro", element: <ManualIntro /> },
          { path: "collaboration", element: <ManualCollaboration /> },
          { path: "mechanism", element: <ManualMechanism /> },
          { path: "reference", element: <ManualReference /> },
        ],
      },
      // 旧书签 #/explore 收向提示词；市场在 #/toolbox/market。
      {
        path: "explore",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      // 旧工作流 / 自动化书签进提示词。
      {
        path: "more/automations",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      {
        path: "more/inbox",
        element: <Navigate to={APP_PATHS.toolbox.mine.skills} replace />,
      },
      // 产品公告 inbox 已迁 IM 官方号；旧书签 / 手册路径收向消息页。
      {
        path: "more/notices",
        element: (
          <HostedOnlyRoute>
            <RedirectToOfficialChat />
          </HostedOnlyRoute>
        ),
      },
      // Hidden dev route — not in the nav; reach it by typing #/preview. Replays
      // committed conformance vectors through the real dispatch to eyeball every AI
      // state offline (no backend / LLM). See preview/replay.ts.
      { path: "preview", element: <PreviewPage /> },
      // Preview 首启体验（草稿空态 + composer 生成中插话态）.
      { path: "preview/onboarding", element: <OnboardingPreviewPage /> },
      // Preview 全部对话管理页（时间线列表 · mock 数据离线自检）.
      { path: "preview/conversations", element: <ConversationsPreviewPage /> },
      // Preview 文件页 AgentCore 扁平条目轨（常驻用量 · 徽章 · description）.
      { path: "preview/files", element: <FilesPreviewPage /> },
      {
        path: "more",
        element: <MorePage />,
        children: [
          { index: true, element: <MoreIndexRedirect /> },
          {
            path: "model",
            element: <ModelSettingsRoute />,
            children: [
              { index: true, element: <AssemblyShelfPage /> },
              {
                path: "overview",
                element: <AssemblySectionRedirect tab="overview" />,
              },
              {
                path: "model",
                element: <AssemblySectionRedirect tab="overview" />,
              },
              {
                path: "tools",
                element: <AssemblySectionRedirect tab="tools" />,
              },
              {
                path: "envelope",
                element: <AssemblySectionRedirect tab="envelope" />,
              },
              {
                path: "prompts",
                element: <AssemblySectionRedirect tab="prompts" />,
              },
              {
                path: "plugs",
                element: <AssemblySectionRedirect tab="plugs" />,
              },
            ],
          },
          { path: "models", element: <ModelsSettings /> },
          { path: "providers", element: <ProviderSettings /> },
          { path: "search", element: <SearchConnectionSettings /> },
          {
            path: "git",
            element: (
              <NarrowBlockedPage>
                <GitCredentialSettings />
              </NarrowBlockedPage>
            ),
          },
          { path: "account", element: <AccountSettings /> },
          {
            path: "messages",
            element: (
              <HostedOnlyRoute>
                <ImPrivacySettings />
              </HostedOnlyRoute>
            ),
          },
          { path: "usage", element: <UsageSettings /> },
          {
            path: "general",
            element: (
              <NarrowBlockedPage>
                <GeneralSettings />
              </NarrowBlockedPage>
            ),
          },
          // 「外观」已改名「通用」并收编了原关于页的诊断类开关；旧路径仍是既有
          // 书签与外部深链的目标，故留重定向。
          {
            path: "appearance",
            element: (
              <NarrowBlockedPage>
                <Navigate to="/more/general" replace />
              </NarrowBlockedPage>
            ),
          },
          {
            path: "shortcuts",
            element: (
              <NarrowBlockedPage>
                <ShortcutsSettings />
              </NarrowBlockedPage>
            ),
          },
          // 「反馈」工单页已撤；旧书签收向关于（联系说明在该页）。不要
          // NarrowBlocked：窄屏也要落到关于，而不是设置列表。
          {
            path: "feedback",
            element: <Navigate to={APP_PATHS.more.about} replace />,
          },
          { path: "about", element: <AboutSettings /> },
          {
            path: "subscription",
            element: (
              <HostedOnlyRoute>
                <SubscriptionSettings />
              </HostedOnlyRoute>
            ),
          },
          {
            path: "sponsor",
            element: (
              <HostedOnlyRoute>
                <Navigate to="/more/subscription" replace />
              </HostedOnlyRoute>
            ),
          },
          { path: "legal/:docId", element: <LegalSettingsPage /> },
        ],
      },
    ],
  },
]);
