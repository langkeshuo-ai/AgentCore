import { modelConfigApiErrorMessage } from "@/components/llm/ModelKeyForm";
import {
  byokVisionDeclareRef,
  profileCanSeeImages,
} from "@/lib/composerModelProfile";
import { describeError, isFeatureUnavailable } from "@/lib/errors";
import {
  MAGPIE_POINTER_ID,
  buildDefaultProviderGroups,
  decodePointer,
  encodePointer,
  pointerValue,
} from "@/lib/llmDefaults";
import {
  byokHandFillGroups,
  emptyByokGroups,
  flattenPickerRows,
  settingsChannelGroups,
} from "@/lib/modelPicker";
import { ApiError, api } from "@/services/api";
import { slotDisplayName } from "@/services/llmModelProfiles";
import {
  type MagpieStatus,
  defaultChatSupportsTools,
  getMagpieStatus,
} from "@/services/llmProviders";
import {
  type ModelCatalog,
  type ModelCatalogItem,
  catalogItemRef,
} from "@/services/models";
import { afterEach, describe, expect, it, vi } from "vitest";

const id = "route/team/vendor/Model:Exact";
const ref = `@magpie/${id}`;
const slot = { origin: "magpie", provider_id: null, model: id } as const;
const row: ModelCatalogItem = {
  id,
  ref,
  origin: "magpie",
  provider_id: null,
  display_name: "Live model",
  vendor: "Magpie",
  available: true,
  custom: false,
  capabilities: ["vision", "tools"],
};
const catalog: ModelCatalog = {
  current: { id, ref, origin: "magpie", provider_id: null },
  byok_configured: false,
  models: [row],
  enabled_refs: [],
  hidden_refs: [],
};

afterEach(() => vi.restoreAllMocks());

describe("Magpie renderer contract", () => {
  it("reads authenticated deployment status through the existing API client", async () => {
    const status: MagpieStatus = {
      backend: "magpie",
      state: "empty_catalog",
      version: "1.0",
      model_count: 0,
      network_policy: "magpie_managed",
      message: "暂无模型",
    };
    const get = vi.spyOn(api, "get").mockResolvedValue(status);
    expect(await getMagpieStatus()).toEqual(status);
    expect(get).toHaveBeenCalledExactlyOnceWith("/v1/users/me/magpie");
  });

  it("round-trips full opaque IDs without inventing a provider UUID", () => {
    expect(pointerValue(slot)).toBe(ref);
    expect(encodePointer(MAGPIE_POINTER_ID, id)).toBe(ref);
    expect(decodePointer(ref)).toEqual(slot);
    expect(decodePointer("@magpie/")).toBeNull();
    expect(catalogItemRef({ id, origin: "magpie", provider_id: null })).toBe(
      ref,
    );
  });

  it("groups zero-provider Magpie rows and enables them by default", () => {
    const groups = buildDefaultProviderGroups([], catalog);
    expect(groups).toHaveLength(1);
    expect(groups[0].providerId).toBe(MAGPIE_POINTER_ID);
    expect(groups[0].models[0].origin).toBe("magpie");
    expect(flattenPickerRows(groups).map((r) => r.pointer)).toEqual([ref]);
    expect(flattenPickerRows(groups, { hiddenRefs: [ref] })).toEqual([]);
    expect(
      flattenPickerRows(groups, { hiddenRefs: [ref], currentPointer: ref }).map(
        (r) => r.pointer,
      ),
    ).toEqual([ref]);
    expect(settingsChannelGroups(groups)[0].rows[0].hidden).toBe(false);
    expect(settingsChannelGroups(groups, [ref])[0].rows[0].hidden).toBe(true);
    expect(byokHandFillGroups(groups)).toEqual([]);
    expect(emptyByokGroups(groups)).toEqual([]);
  });

  it("retains missing saved selections as unavailable, not a platform or manual model", () => {
    const groups = buildDefaultProviderGroups(
      [],
      { ...catalog, models: [] },
      slot,
    );
    expect(groups[0].providerId).toBe(MAGPIE_POINTER_ID);
    expect(groups[0].models[0]).toMatchObject({
      model: id,
      origin: "magpie",
      available: false,
    });
    expect(emptyByokGroups(groups)).toEqual([]);
    expect(pointerValue(slot)).toBe(ref);
    expect(
      slotDisplayName(slot, [
        { ...row, origin: "byok", display_name: "Wrong source" },
      ]),
    ).toBe(id);
  });

  it("uses the live row's tools capability without a BYOK provider", () => {
    expect(defaultChatSupportsTools(undefined, null, catalog)).toBe(true);
    expect(
      defaultChatSupportsTools(undefined, null, {
        ...catalog,
        models: [{ ...row, capabilities: ["vision"] }],
      }),
    ).toBe(false);
    expect(
      defaultChatSupportsTools(undefined, null, { ...catalog, models: [] }),
    ).toBe(false);
  });

  it("uses live vision capabilities and never offers a BYOK declaration for Magpie", () => {
    expect(profileCanSeeImages({ main: slot }, catalog.models)).toBe(true);
    expect(
      profileCanSeeImages({ main: slot }, [{ ...row, capabilities: [] }]),
    ).toBe(false);
    expect(byokVisionDeclareRef({ main: slot })).toBeNull();
  });

  it.each([
    "MAGPIE_UNAVAILABLE",
    "MAGPIE_INCOMPATIBLE",
    "MAGPIE_AUTH_REQUIRED",
    "MAGPIE_EMPTY_CATALOG",
    "MAGPIE_POLICY_BLOCKED",
  ])("surfaces %s before generic HTTP/version messages", (code) => {
    const error = new ApiError(
      424,
      JSON.stringify({ error: { code, message: "请在 Magpie 处理" } }),
    );
    expect(describeError(error)).toMatchObject({
      code,
      message: "请在 Magpie 处理",
      action: { href: "/more/providers", label: "查看 Magpie 状态" },
    });
    expect(modelConfigApiErrorMessage(error, "fallback")).toBe(
      "请在 Magpie 处理",
    );
    const oldDependency = new ApiError(
      501,
      JSON.stringify({ error: { code } }),
    );
    expect(modelConfigApiErrorMessage(oldDependency, "fallback")).toContain(
      "Magpie",
    );
    expect(isFeatureUnavailable(oldDependency)).toBe(false);
  });
});
