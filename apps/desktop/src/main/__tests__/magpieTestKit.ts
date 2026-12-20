import type {
  LocalCliMagpieCatalog,
  LocalCliMagpieModel,
  LocalCliMagpieState,
  LocalCliMagpieStatus,
} from "@shared/local-cli-contract";
import {
  MAGPIE_MESSAGES,
  type MagpieCatalogProvider,
  MagpieError,
  type ResolvedMagpieModel,
  isValidModelId,
} from "../magpie-discovery";

export const ALL_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export function testModel(
  id: string,
  overrides: Partial<LocalCliMagpieModel> = {},
): LocalCliMagpieModel {
  return {
    id,
    displayName: id,
    vendor: "test",
    contextLength: 128_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, reasoning: true, vision: false },
    reasoningLevels: ["low", "high", "max"],
    nativeEndpoints: ["/v1/chat/completions"],
    pricing: null,
    ...overrides,
  };
}

export interface FakeMagpie extends MagpieCatalogProvider {
  readonly origin: string;
  setState(state: LocalCliMagpieState): void;
  setModels(models: LocalCliMagpieModel[]): void;
  catalogCalls: number;
}

/**
 * 测试用 Magpie 目录替身。
 * - `permissive: true`：任意语法合法的模型 ID 都视为存在（用于不关心目录的既有用例）；
 * - 否则只接受 `models` 列出的模型，可随时切换状态/目录模拟离线、移除与恢复。
 */
export function fakeMagpie(
  options: {
    state?: LocalCliMagpieState;
    models?: LocalCliMagpieModel[];
    permissive?: boolean;
    origin?: string;
  } = {},
): FakeMagpie {
  let state = options.state ?? "ready";
  let models = options.models ?? [];
  const permissive = options.permissive ?? false;
  const origin = options.origin ?? "http://127.0.0.1:3425";
  const fake: FakeMagpie = {
    origin,
    get catalogCalls() {
      return calls;
    },
    setState(next) {
      state = next;
    },
    setModels(next) {
      models = next;
    },
    async getCatalog(): Promise<LocalCliMagpieCatalog> {
      calls += 1;
      const status: LocalCliMagpieStatus = {
        origin: state === "ready" || state === "empty_catalog" ? origin : null,
        state,
        version: state === "ready" || state === "empty_catalog" ? "test" : null,
        message: MAGPIE_MESSAGES[state],
      };
      if (state !== "ready") return { status, models: [] };
      const all = permissive
        ? models.length > 0
          ? models
          : []
        : models;
      if (all.length === 0 && state === "ready") {
        // permissive 且无显式目录时返回一个占位，避免空目录把旧用例拦掉。
        return permissive
          ? { status, models: [testModel("placeholder/model")] }
          : {
              status: { ...status, state: "empty_catalog" },
              models: [],
            };
      }
      return { status, models: [...all] };
    },
    async requireModel(
      model: string | null | undefined,
    ): Promise<ResolvedMagpieModel> {
      calls += 1;
      if (state !== "ready") throw new MagpieError(state);
      if (model === undefined || model === null || model === "") {
        throw new MagpieError("model_required");
      }
      if (!isValidModelId(model)) throw new MagpieError("model_missing");
      const row = permissive
        ? (models.find((entry) => entry.id === model) ??
          testModel(model, { reasoningLevels: [...ALL_EFFORTS] }))
        : models.find((entry) => entry.id === model);
      if (!row) throw new MagpieError("model_missing");
      return {
        origin,
        row,
        status: {
          origin,
          state: "ready",
          version: "test",
          message: MAGPIE_MESSAGES.ready,
        },
      };
    },
  };
  let calls = 0;
  return fake;
}

/** 既有用例默认注入：任意合法模型 ID 都可创建/运行。 */
export function permissiveMagpie(): FakeMagpie {
  return fakeMagpie({ permissive: true });
}
