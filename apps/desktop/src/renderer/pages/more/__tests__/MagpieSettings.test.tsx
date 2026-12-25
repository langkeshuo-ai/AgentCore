// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useLlmProviders", () => ({
  useLlmProviders: vi.fn(),
  useMagpieStatus: vi.fn(),
}));
const deployment = vi.hoisted(() => ({ local: false }));
vi.mock("@/hooks/useLocalDeployment", () => ({
  useLocalDeployment: () => deployment.local,
}));
vi.mock("@/hooks/useModels", () => ({ useModels: vi.fn() }));
vi.mock("@/hooks/useLlmModelProfiles", () => ({
  useLlmModelProfiles: vi.fn(),
}));
vi.mock("@/services/models", async (original) => ({
  ...(await original<typeof import("@/services/models")>()),
  putPickerVisibility: vi.fn(),
}));
vi.mock("@/services/llmProviders", async (original) => ({
  ...(await original<typeof import("@/services/llmProviders")>()),
  createLlmProvider: vi.fn(),
  updateLlmProvider: vi.fn(),
  testLlmProvider: vi.fn(),
}));
import { TooltipProvider } from "@/components/ui/tooltip";
import { useLlmModelProfiles } from "@/hooks/useLlmModelProfiles";
import { useLlmProviders, useMagpieStatus } from "@/hooks/useLlmProviders";
import { useModels } from "@/hooks/useModels";
import { buildDefaultProviderGroups } from "@/lib/llmDefaults";
import {
  type MagpieStatus,
  createLlmProvider,
  testLlmProvider,
} from "@/services/llmProviders";
import { type ModelCatalog, putPickerVisibility } from "@/services/models";
import { ComposerModelShelf } from "../ComposerModelShelf";
import { ModelSettings } from "../ModelSettings";
import { ModelsSettings } from "../ModelsSettings";
import { ProfileModelSelect, canChooseFromGroups } from "../ProfileModelSelect";
import { ProviderSettings } from "../ProviderSettings";

const id = "route/team/vendor/Model:Exact";
const ref = `@magpie/${id}`;
const catalog: ModelCatalog = {
  current: { id, ref, origin: "magpie", provider_id: null },
  byok_configured: false,
  hidden_refs: [],
  enabled_refs: [],
  models: [
    {
      id,
      ref,
      origin: "magpie",
      provider_id: null,
      vendor: "Magpie",
      display_name: "Live model",
      custom: false,
      available: true,
      capabilities: ["tools"],
    },
  ],
};
const status: MagpieStatus = {
  backend: "magpie",
  state: "ready",
  version: "1.0",
  model_count: 1,
  network_policy: "magpie_managed",
  message: "Magpie 已连接",
};
function mockStatus(patch: Partial<MagpieStatus> = {}) {
  vi.mocked(useMagpieStatus).mockReturnValue({
    data: { ...status, ...patch },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useMagpieStatus>);
}
function mockCatalog(data: ModelCatalog | undefined, extra = {}) {
  vi.mocked(useModels).mockReturnValue({
    data,
    isLoading: false,
    isError: false,
    ...extra,
  } as unknown as ReturnType<typeof useModels>);
}
function show(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <TooltipProvider>{node}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  mockStatus();
  mockCatalog(catalog);
  vi.mocked(useLlmProviders).mockReturnValue({
    data: { providers: [], platform_available: false, billing_mode: "byok" },
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useLlmProviders>);
  vi.mocked(useLlmModelProfiles).mockReturnValue({
    data: { data: [], default_assembly_id: null },
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useLlmModelProfiles>);
  vi.mocked(putPickerVisibility).mockImplementation(async (body) => body);
});
afterEach(cleanup);

describe("Magpie settings and selection", () => {
  it.each<MagpieStatus["state"]>([
    "ready",
    "unavailable",
    "incompatible",
    "auth_required",
    "empty_catalog",
    "policy_blocked",
    "disabled",
  ])("keeps direct supplier setup available with Magpie %s", (state) => {
    mockStatus({ state, model_count: state === "ready" ? 1 : 0 });
    show(<ProviderSettings />);
    expect(screen.getByRole("heading", { name: "Magpie" })).toBeTruthy();
    expect(screen.getByText(/版本 1.0/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新状态" })).toBeTruthy();
    expect(screen.queryByText(/本地部署不等于完全离线/)).toBeNull();
    expect(screen.queryByText(/请在 Magpie 中管理服务商/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "添加服务商" }));
    expect(screen.getByLabelText("Base URL")).toBeTruthy();
    expect(screen.getByLabelText("API Key")).toBeTruthy();
    expect(screen.queryByText(/须为云端可访问的公网地址/)).toBeNull();
  });

  it("saves a local supplier without automatically running a paid probe", async () => {
    vi.mocked(createLlmProvider).mockResolvedValue({
      id: "p-local",
      label: "Test",
      vendor_id: "deepseek",
      base_url: "http://127.0.0.1:8000/v1",
      status: "unchecked",
      masked_key: "••••fake",
    });
    show(<ProviderSettings />);
    fireEvent.click(screen.getByRole("button", { name: "添加服务商" }));
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "fake-test-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() => expect(createLlmProvider).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByLabelText("API Key")).toBeNull());
    expect(testLlmProvider).not.toHaveBeenCalled();
  });

  it.each(["loading", "error"])(
    "does not infer hosted mode from a %s status request",
    (kind) => {
      vi.mocked(useMagpieStatus).mockReturnValue({
        data: undefined,
        isLoading: kind === "loading",
        isError: kind === "error",
        error: new Error("offline"),
      } as unknown as ReturnType<typeof useMagpieStatus>);
      show(<ProviderSettings />);
      expect(screen.queryByRole("button", { name: "添加服务商" })).toBeNull();
      expect(useLlmProviders).not.toHaveBeenCalled();
    },
  );

  it("keeps direct setup usable before Magpie status is available in a local build", () => {
    deployment.local = true;
    vi.mocked(useMagpieStatus).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("offline"),
    } as unknown as ReturnType<typeof useMagpieStatus>);
    try {
      show(<ProviderSettings />);
      fireEvent.click(screen.getByRole("button", { name: "添加服务商" }));
      expect(screen.getByLabelText("API Key")).toBeTruthy();
    } finally {
      deployment.local = false;
    }
  });

  it("keeps owned BYOK channels in the local model list", () => {
    vi.mocked(useLlmProviders).mockReturnValue({
      data: {
        providers: [
          {
            id: "p-own",
            label: "My local supplier",
            vendor_id: "custom",
            base_url: "http://127.0.0.1:8000/v1",
            status: "unchecked",
            masked_key: "••fake",
          },
        ],
        platform_available: false,
        billing_mode: "byok",
      },
      isLoading: false,
      isError: false,
    } as unknown as ReturnType<typeof useLlmProviders>);
    show(<ModelsSettings />);
    expect(screen.getByText("My local supplier")).toBeTruthy();
    expect(screen.getByRole("button", { name: "使用其他模型" })).toBeTruthy();
  });

  it("supports model profiles without a BYOK provider", () => {
    show(<ModelSettings />);
    expect(screen.queryByRole("button", { name: "接入服务商" })).toBeNull();
    expect(screen.getByRole("button", { name: /新建/ })).toBeTruthy();
  });

  it.each(["loading", "error", "empty"])(
    "separates catalog %s from supplier configuration",
    (kind) => {
      mockCatalog(kind === "empty" ? { ...catalog, models: [] } : undefined, {
        isLoading: kind === "loading",
        isError: kind === "error",
      });
      if (kind === "empty")
        mockStatus({
          state: "empty_catalog",
          model_count: 0,
          message: "Magpie 暂无可用模型",
        });
      show(<ModelSettings />);
      expect(screen.queryByRole("button", { name: "接入服务商" })).toBeNull();
      if (kind === "error")
        expect(screen.getByText("模型目录加载失败，请重试")).toBeTruthy();
      if (kind === "empty")
        expect(screen.getByRole("status").textContent).toContain(
          "Magpie 暂无可用模型",
        );
      if (kind === "loading")
        expect(screen.queryByRole("button", { name: /新建/ })).toBeNull();
    },
  );

  it("shows catalog models by default and toggles hidden_refs rather than enabled_refs", async () => {
    show(<ModelsSettings />);
    expect(screen.queryByRole("button", { name: "使用其他模型" })).toBeNull();
    expect(screen.queryByRole("button", { name: /改名/ })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "隐藏 Live model" }));
    await waitFor(() =>
      expect(putPickerVisibility).toHaveBeenCalledWith({
        refs: [ref],
        enabled_refs: [],
      }),
    );
  });

  it("selects the complete Magpie identity in a profile slot", () => {
    const change = vi.fn();
    show(
      <ProfileModelSelect
        groups={buildDefaultProviderGroups([], catalog)}
        value=""
        onChange={change}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
    fireEvent.click(screen.getByRole("option", { name: /Live model/ }));
    expect(change).toHaveBeenCalledWith(ref);
  });

  it("retains a missing saved selection without offering manual entry or silently replacing it", () => {
    const change = vi.fn();
    const missing = { origin: "magpie", provider_id: null, model: id } as const;
    const groups = buildDefaultProviderGroups(
      [],
      { ...catalog, models: [] },
      missing,
    );
    expect(canChooseFromGroups(groups)).toBe(false);
    show(<ProfileModelSelect groups={groups} value={ref} onChange={change} />);
    expect(screen.getByRole("button", { name: new RegExp(id) })).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "自定义 model id" }),
    ).toBeNull();
    expect(screen.getByText(/原模型已不在 Magpie 目录中/)).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
  });

  it("emits a null provider_id when the composer picks a Magpie row", () => {
    const pick = vi.fn();
    show(
      <ComposerModelShelf
        layout="stack"
        groups={buildDefaultProviderGroups([], catalog)}
        main={null}
        catalogModels={catalog.models}
        effort={null}
        budget={null}
        onPickMain={pick}
        onTune={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("option", { name: /Live model/ }));
    expect(pick).toHaveBeenCalledWith({
      origin: "magpie",
      provider_id: null,
      model: id,
    });
  });
});
