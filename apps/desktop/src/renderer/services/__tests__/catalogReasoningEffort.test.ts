import {
  type ModelCatalogItem,
  catalogReasoningEffort,
  resolvedProfileEffort,
} from "@/services/models";
import { describe, expect, it } from "vitest";

const flash: ModelCatalogItem = {
  id: "deepseek-v4-flash",
  ref: "@byok/p1/deepseek-v4-flash",
  origin: "byok",
  display_name: "DeepSeek V4 Flash",
  vendor: "DeepSeek",
  provider_id: "p1",
  capabilities: [],
  available: true,
  custom: false,
  reasoning_effort: { options: ["low", "high", "max"], default: "high" },
};

const gpt: ModelCatalogItem = {
  id: "gpt-4o",
  ref: "@byok/p2/gpt-4o",
  origin: "byok",
  display_name: "GPT-4o",
  vendor: "OpenAI",
  provider_id: "p2",
  capabilities: [],
  available: true,
  custom: false,
};

/** Magpie advertises levels but no documented default (default === ""). */
const magpie: ModelCatalogItem = {
  id: "gateway/chat",
  ref: "@magpie/gateway/chat",
  origin: "magpie",
  display_name: "Gateway Chat",
  vendor: "magpie",
  provider_id: null,
  capabilities: ["reasoning"],
  available: true,
  custom: false,
  reasoning_effort: { options: ["low", "high"], default: "" },
};

describe("catalogReasoningEffort", () => {
  it("returns official tokens for a catalog row that sends reasoning_effort", () => {
    const spec = catalogReasoningEffort(
      { model: "deepseek-v4-flash", origin: "byok", provider_id: "p1" },
      [flash, gpt],
    );
    expect(spec?.options).toEqual(["low", "high", "max"]);
    expect(spec?.default).toBe("high");
    expect(spec?.options).not.toContain("medium");
  });

  it("keeps the control for a model with options but no documented default", () => {
    const spec = catalogReasoningEffort(
      { model: "gateway/chat", origin: "magpie", provider_id: null },
      [magpie],
    );
    expect(spec?.options).toEqual(["low", "high"]);
    expect(spec?.default).toBe("");
  });

  it("returns null when the leaf does not send the field", () => {
    expect(
      catalogReasoningEffort(
        { model: "gpt-4o", origin: "byok", provider_id: "p2" },
        [flash, gpt],
      ),
    ).toBeNull();
    expect(catalogReasoningEffort(null, [flash])).toBeNull();
  });

  it("exposes Magpie options even when the gateway leaves the default empty", () => {
    const magpie: ModelCatalogItem = {
      id: "magpie-reasoner",
      ref: "@magpie/magpie-reasoner",
      origin: "magpie",
      display_name: "Magpie Reasoner",
      vendor: "Magpie",
      capabilities: [],
      available: true,
      custom: false,
      reasoning_effort: { options: ["low", "high"], default: "" },
    };
    const spec = catalogReasoningEffort(
      { model: "magpie-reasoner", origin: "magpie" },
      [magpie],
    );
    expect(spec?.options).toEqual(["low", "high"]);
    expect(spec?.default).toBe("");
    expect(
      resolvedProfileEffort(
        {
          main: { model: "magpie-reasoner", origin: "magpie" },
          reasoning_effort: null,
        },
        [magpie],
      ),
    ).toBeNull();
  });
});

describe("resolvedProfileEffort", () => {
  it("uses stored token when it is in the catalog options", () => {
    expect(
      resolvedProfileEffort(
        {
          main: {
            model: "deepseek-v4-flash",
            origin: "byok",
            provider_id: "p1",
          },
          reasoning_effort: "low",
        },
        [flash, gpt],
      ),
    ).toBe("low");
  });

  it("falls back to the catalog default when stored is empty", () => {
    expect(
      resolvedProfileEffort(
        {
          main: {
            model: "deepseek-v4-flash",
            origin: "byok",
            provider_id: "p1",
          },
          reasoning_effort: null,
        },
        [flash, gpt],
      ),
    ).toBe("high");
  });

  it("returns the stored Magpie level and null when neither stored nor default", () => {
    expect(
      resolvedProfileEffort(
        {
          main: { model: "gateway/chat", origin: "magpie", provider_id: null },
          reasoning_effort: "high",
        },
        [magpie],
      ),
    ).toBe("high");
    expect(
      resolvedProfileEffort(
        {
          main: { model: "gateway/chat", origin: "magpie", provider_id: null },
          reasoning_effort: null,
        },
        [magpie],
      ),
    ).toBeNull();
  });

  it("returns null when the leaf does not send the field", () => {
    expect(
      resolvedProfileEffort(
        {
          main: { model: "gpt-4o", origin: "byok", provider_id: "p2" },
          reasoning_effort: "low",
        },
        [flash, gpt],
      ),
    ).toBeNull();
  });
});
