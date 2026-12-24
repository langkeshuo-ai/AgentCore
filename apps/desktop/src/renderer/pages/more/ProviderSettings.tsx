import {
  MaskedKeyChip,
  ModelKeyForm,
  modelConfigApiErrorMessage,
} from "@/components/llm/ModelKeyForm";
import { ToolsCapabilityBadge } from "@/components/llm/ToolsCapabilityBadge";
import { SettingsAsync } from "@/components/settings";
import { Button, Card, ConfirmDialog, PageHeader } from "@/components/ui";
import { useLlmProviders, useMagpieStatus } from "@/hooks/useLlmProviders";
import { useLocalDeployment } from "@/hooks/useLocalDeployment";
import {
  llmModelProfileKeys,
  llmProviderKeys,
  modelKeys,
} from "@/lib/queryKeys";
import {
  type LlmProviderView,
  deleteLlmProvider,
  testLlmProvider,
} from "@/services/llmProviders";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Plus, XCircle } from "lucide-react";
import { useState } from "react";

/**
 * 服务商 (/more/providers) — BYOK 列表 / 表单 / 测连。
 * 页头只留标题；准入走空态，选模型在输入框。
 * 有卡片时页脚一句：加密保存 + 测连绿≠可聊天。
 */
const MAGPIE_STATE_LABELS = {
  ready: "连接正常",
  unavailable: "无法连接 Magpie",
  incompatible: "Magpie 版本不兼容",
  auth_required: "Magpie 需要授权",
  empty_catalog: "Magpie 暂无可用模型",
  policy_blocked: "网络策略已阻止推理",
  disabled: "Magpie 未启用",
};

export function ProviderSettings() {
  const status = useMagpieStatus();
  const local = useLocalDeployment() || status.data?.backend === "magpie";
  return (
    <div>
      <PageHeader title="服务商" />
      {local && status.data ? (
        <Card className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <h2 className="text-sm font-medium text-foreground">Magpie</h2>
          <output className="text-sm text-muted-foreground">
            {MAGPIE_STATE_LABELS[status.data.state]} · {status.data.model_count}{" "}
            个模型
          </output>
          {status.data.version ? (
            <span className="text-xs text-muted-foreground">
              版本 {status.data.version}
            </span>
          ) : null}
          <Button
            variant="neutral"
            size="sm"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            刷新状态
          </Button>
          {status.isError ? (
            <span role="alert" className="text-xs text-muted-foreground">
              {modelConfigApiErrorMessage(
                status.error,
                "连接状态刷新失败，请重试",
              )}
            </span>
          ) : null}
        </Card>
      ) : null}
      {local || status.data ? (
        <SupplierSettings local={local} />
      ) : (
        <SettingsAsync
          className="mt-6"
          loading={status.isLoading}
          error={
            status.isLoading
              ? undefined
              : modelConfigApiErrorMessage(
                  status.error,
                  "无法读取连接状态，请重试",
                )
          }
        />
      )}
    </div>
  );
}

function SupplierSettings({ local }: { local: boolean }) {
  const { data: response, isLoading, isError, error } = useLlmProviders();
  const queryClient = useQueryClient();

  const [form, setForm] = useState<
    { mode: "add" } | { mode: "edit"; provider: LlmProviderView } | null
  >(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMessage, setTestMessage] = useState<Record<string, string | null>>(
    {},
  );
  const [cardError, setCardError] = useState<Record<string, string | null>>({});
  const [pendingDelete, setPendingDelete] = useState<LlmProviderView | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: llmProviderKeys.list });
    void queryClient.invalidateQueries({ queryKey: modelKeys.catalog });
    void queryClient.invalidateQueries({ queryKey: llmModelProfileKeys.list });
  };

  const runTest = async (providerId: string) => {
    setTestingId(providerId);
    setCardError((s) => ({ ...s, [providerId]: null }));
    try {
      const view = await testLlmProvider(providerId);
      setTestMessage((s) => ({ ...s, [providerId]: view.message ?? null }));
    } catch (e) {
      setCardError((s) => ({
        ...s,
        [providerId]: modelConfigApiErrorMessage(e, "测试失败，请重试"),
      }));
    } finally {
      setTestingId(null);
      refresh();
    }
  };

  const onSavedProvider = (view: LlmProviderView) => {
    setForm(null);
    refresh();
    if (!local) void runTest(view.id);
  };

  const deleteConsequence = (): string => {
    if (local)
      return "使用此服务商的能力将无法调用，需手动改选模型；不会自动切换到 Magpie 或其他服务商。";
    const remaining = (response?.providers.length ?? 1) - 1;
    return remaining > 0 || response?.platform_available
      ? "已有能力用着这个服务商，会改指到还在的服务商或平台额度，不会中断对话。"
      : "这是唯一的服务商，删除后将无法发起对话，直到重新接入。";
  };

  const removeProvider = async (provider: LlmProviderView) => {
    setDeleting(true);
    setCardError((s) => ({ ...s, [provider.id]: null }));
    try {
      await deleteLlmProvider(provider.id);
      if (form?.mode === "edit" && form.provider.id === provider.id) {
        setForm(null);
      }
      refresh();
    } catch (e) {
      setCardError((s) => ({
        ...s,
        [provider.id]: modelConfigApiErrorMessage(e, "删除失败，请重试"),
      }));
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  const providers = response?.providers ?? [];

  return (
    <div>
      {isLoading || isError || !response ? (
        <SettingsAsync
          className="mt-6"
          loading={isLoading}
          error={
            isLoading
              ? undefined
              : modelConfigApiErrorMessage(error, "加载失败，请重试")
          }
        />
      ) : (
        <div className="mt-6 space-y-4">
          {providers.map((provider) =>
            form?.mode === "edit" && form.provider.id === provider.id ? (
              <ModelKeyForm
                key={provider.id}
                providerId={provider.id}
                initialLabel={provider.label}
                initialBaseUrl={provider.base_url}
                initialVendorId={provider.vendor_id}
                initialMaskedKey={provider.masked_key}
                hideTestHint
                onSaved={onSavedProvider}
                onCancel={() => setForm(null)}
              />
            ) : (
              <ProviderCard
                key={provider.id}
                provider={provider}
                testing={testingId === provider.id}
                testMessage={testMessage[provider.id]}
                actionError={cardError[provider.id]}
                onTest={() => void runTest(provider.id)}
                onEdit={() => setForm({ mode: "edit", provider })}
                onDelete={() => setPendingDelete(provider)}
              />
            ),
          )}

          {providers.length === 0 && form?.mode !== "add" && (
            <EmptyProviders onAdd={() => setForm({ mode: "add" })} />
          )}

          {form?.mode === "add" ? (
            <ModelKeyForm
              hideTestHint
              onSaved={onSavedProvider}
              onCancel={() => setForm(null)}
            />
          ) : form === null && providers.length > 0 ? (
            <Button
              variant="neutral"
              size="md"
              icon={<Plus size={14} />}
              onClick={() => setForm({ mode: "add" })}
            >
              添加服务商
            </Button>
          ) : null}

          {providers.length > 0 && !local ? (
            <p className="text-xs text-muted-foreground">
              Key 已加密保存。测连绿≠可聊天；日常选模型在输入框。
            </p>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
        tone="danger"
        title={
          pendingDelete
            ? `删除服务商「${providerName(pendingDelete)}」？`
            : "删除服务商？"
        }
        description={deleteConsequence()}
        confirmLabel="删除"
        busy={deleting}
        onConfirm={() => {
          if (pendingDelete) void removeProvider(pendingDelete);
        }}
      />
    </div>
  );
}

function providerName(provider: LlmProviderView): string {
  return provider.label?.trim() || hostFromBaseUrl(provider.base_url);
}

function hostFromBaseUrl(url: string | null | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed;
  }
}

/** Host + path so `omyai.vip` vs `omyai.vip/v1` is visible. */
function endpointFromBaseUrl(url: string | null | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return path && path !== "/" ? `${parsed.host}${path}` : parsed.host;
  } catch {
    return trimmed;
  }
}

function StatusBadge({
  status,
  message,
  testing,
}: {
  status: string;
  message?: string | null;
  testing?: boolean;
}) {
  if (testing) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 size={14} className="animate-spin" />
        测试中…
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-success">
        <CheckCircle2 size={14} />
        连接正常
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <XCircle size={14} />
        {message ?? "连接失败"}
      </span>
    );
  }
  return <span className="text-xs text-muted-foreground">未测试</span>;
}

function ProviderCard({
  provider,
  testing,
  testMessage,
  actionError,
  onTest,
  onEdit,
  onDelete,
}: {
  provider: LlmProviderView;
  testing: boolean;
  testMessage?: string | null;
  actionError?: string | null;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const endpoint = endpointFromBaseUrl(provider.base_url);
  const busy = testing;

  return (
    <Card className="px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-medium text-foreground">
              {providerName(provider)}
            </p>
            <StatusBadge
              status={provider.status}
              message={testMessage}
              testing={testing}
            />
            <ToolsCapabilityBadge supportsTools={provider.supports_tools} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {endpoint ? (
              <p className="truncate font-mono text-xs text-muted-foreground">
                {endpoint}
              </p>
            ) : null}
            {provider.masked_key ? (
              <MaskedKeyChip
                value={provider.masked_key}
                className="px-2 py-0.5 text-xs"
              />
            ) : (
              <span className="text-xs text-muted-foreground">已配置</span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="neutral"
            size="sm"
            disabled={busy}
            icon={
              testing ? (
                <Loader2 size={14} className="animate-spin" />
              ) : undefined
            }
            onClick={onTest}
          >
            测试
          </Button>
          <Button variant="neutral" size="sm" disabled={busy} onClick={onEdit}>
            编辑
          </Button>
          <Button variant="danger" size="sm" disabled={busy} onClick={onDelete}>
            删除
          </Button>
        </div>
      </div>
      {actionError && (
        <p className="mt-2 text-xs text-muted-foreground">{actionError}</p>
      )}
    </Card>
  );
}

function EmptyProviders({ onAdd }: { onAdd: () => void }) {
  return (
    <SettingsAsync
      variant="card"
      empty
      emptyLabel="还没有接入服务商。"
      emptyAction={
        <Button size="md" icon={<Plus size={14} />} onClick={onAdd}>
          添加服务商
        </Button>
      }
    />
  );
}
