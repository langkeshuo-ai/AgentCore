import { Badge, Button, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  type LocalCliAgent,
  type LocalCliApi,
  type LocalCliMagpieCatalog,
  type LocalCliMagpieModel,
  type LocalCliMagpieState,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
  effortOptionsFor,
} from "@shared/local-cli-contract";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type CatalogApi = Pick<LocalCliApi, "listModels" | "refreshMagpie">;

export interface MagpieCatalogController {
  catalog: LocalCliMagpieCatalog | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/** 三处本地 CLI 界面共用：只读拉取 Magpie 连接状态与聊天模型目录。 */
export function useMagpieCatalog(
  api: CatalogApi | undefined,
): MagpieCatalogController {
  const [catalog, setCatalog] = useState<LocalCliMagpieCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) {
      setLoading(false);
      setError("本地 CLI 模型目录仅在桌面端可用。");
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api
      .listModels()
      .then((next) => {
        if (cancelled) return;
        setCatalog(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error && err.message
            ? err.message
            : "读取 Magpie 模型目录失败",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const refresh = useCallback(async () => {
    if (!api) {
      setError("本地 CLI 模型目录仅在桌面端可用。");
      return;
    }
    setRefreshing(true);
    try {
      setCatalog(await api.refreshMagpie());
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "刷新 Magpie 模型目录失败",
      );
    } finally {
      setRefreshing(false);
    }
  }, [api]);

  return { catalog, loading, refreshing, error, refresh };
}

/** 连接可用且目录非空才允许提交模型选择。 */
export function isCatalogReady(catalog: LocalCliMagpieCatalog | null): boolean {
  return (
    catalog !== null &&
    catalog.status.state === "ready" &&
    catalog.models.length > 0
  );
}

export function findCatalogModel(
  models: readonly LocalCliMagpieModel[],
  id: string,
): LocalCliMagpieModel | null {
  return models.find((row) => row.id === id) ?? null;
}

export function isStaleModel(
  models: readonly LocalCliMagpieModel[],
  id: string,
): boolean {
  return id.trim().length > 0 && findCatalogModel(models, id) === null;
}

/**
 * 提交前校验：目录不可用 / 未选 / 旧选择已不在目录时返回明确中文提示，
 * 都通过时返回 null。与会话管理器的错误文案一致。
 */
export function magpieSelectionError(
  catalog: LocalCliMagpieCatalog | null,
  model: string,
): string | null {
  if (catalog === null || !isCatalogReady(catalog)) {
    return catalog?.status.message ?? MAGPIE_MESSAGES.unavailable;
  }
  if (!model.trim()) return MAGPIE_MODEL_MESSAGES.required;
  if (!findCatalogModel(catalog.models, model)) {
    return MAGPIE_MODEL_MESSAGES.missing;
  }
  return null;
}

const STATE_LABELS: Record<LocalCliMagpieState, string> = {
  ready: "已连接",
  unavailable: "未连接",
  incompatible: "不兼容",
  auth_required: "需要授权",
  empty_catalog: "目录为空",
};

export function magpieStateLabel(state: LocalCliMagpieState): string {
  return STATE_LABELS[state];
}

export function magpieStateTone(
  state: LocalCliMagpieState,
): "success" | "destructive" | "muted" {
  if (state === "ready") return "success";
  if (state === "incompatible" || state === "auth_required")
    return "destructive";
  return "muted";
}

export function formatContextLength(length: number | null): string {
  if (length === null || !Number.isFinite(length) || length <= 0) {
    return "上下文未知";
  }
  if (length >= 1_000_000) {
    return `${Number((length / 1_000_000).toFixed(1))}M 上下文`;
  }
  if (length >= 1_000) return `${Math.round(length / 1_000)}K 上下文`;
  return `${length} 上下文`;
}

export function magpieModelPriceLabel(model: LocalCliMagpieModel): string {
  if (model.pricing === null) return "免费";
  const parts: string[] = [];
  if (model.pricing.prompt) parts.push(`输入 ${model.pricing.prompt}`);
  if (model.pricing.completion) parts.push(`输出 ${model.pricing.completion}`);
  return parts.length > 0 ? `付费（${parts.join(" / ")}）` : "付费";
}

/** 目录下拉项的展示文案：显示名 + vendor + 上下文 + 价格标签。 */
export function magpieModelOptionLabel(model: LocalCliMagpieModel): string {
  return [
    model.displayName || model.id,
    model.vendor,
    formatContextLength(model.contextLength),
    magpieModelPriceLabel(model),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 所选模型在指定 CLI 上可用的推理档位（来自目录，不写死）。 */
export function magpieEffortOptions(
  agent: LocalCliAgent,
  models: readonly LocalCliMagpieModel[],
  modelId: string,
): string[] {
  return effortOptionsFor(agent, findCatalogModel(models, modelId));
}

export function MagpieStatusCard({
  controller,
}: {
  controller: MagpieCatalogController;
}) {
  const { catalog, loading, refreshing, error, refresh } = controller;
  const status = catalog?.status ?? null;
  return (
    <div
      data-testid="magpie-status-card"
      data-state={status?.state ?? (loading ? "loading" : "unknown")}
      className="space-y-1.5 rounded-lg border border-border bg-card/60 p-2 text-xs"
    >
      <div className="flex items-center gap-1.5">
        <span className="font-medium">Magpie 连接</span>
        {status ? (
          <Badge tone={magpieStateTone(status.state)}>
            {magpieStateLabel(status.state)}
          </Badge>
        ) : (
          <Badge tone="muted">{loading ? "检测中…" : "未检测"}</Badge>
        )}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          data-testid="magpie-refresh"
          disabled={refreshing || loading}
          icon={<RefreshCw size={12} />}
          onClick={() => void refresh()}
        >
          {refreshing ? "刷新中…" : "刷新"}
        </Button>
      </div>
      {status ? (
        <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-muted-foreground">
          <span data-testid="magpie-version">
            版本 {status.version ?? "未知"}
          </span>
          <span data-testid="magpie-model-count">
            模型 {catalog?.models.length ?? 0} 个
          </span>
          {status.origin ? (
            <span data-testid="magpie-origin">{status.origin}</span>
          ) : null}
        </div>
      ) : null}
      {status ? (
        <p
          data-testid="magpie-status-message"
          className={cn(
            "text-muted-foreground",
            status.state !== "ready" && "text-destructive",
          )}
        >
          {status.message}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          data-testid="magpie-status-error"
          className="text-destructive"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface MagpieModelSelectProps {
  models: readonly LocalCliMagpieModel[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  testId?: string;
  disabled?: boolean;
  placeholder?: string;
}

/** 模型下拉：只列 Magpie 当前目录；旧选择不在目录时保留并标出，不自动替换。 */
export function MagpieModelSelect({
  models,
  value,
  onChange,
  ariaLabel,
  testId,
  disabled,
  placeholder = "请选择 Magpie 模型",
}: MagpieModelSelectProps) {
  const stale = isStaleModel(models, value);
  return (
    <Select
      aria-label={ariaLabel}
      data-testid={testId}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{placeholder}</option>
      {stale ? <option value={value}>{value}（不在当前目录）</option> : null}
      {models.map((model) => (
        <option key={model.id} value={model.id}>
          {magpieModelOptionLabel(model)}
        </option>
      ))}
    </Select>
  );
}
