import { errorActionForCode } from "@/lib/errors";
import { afterEach, expect, it, vi } from "vitest";

const deployment = vi.hoisted(() => ({ local: false }));
vi.mock("@/lib/deployment", () => ({
  isLocalDeployment: () => deployment.local,
}));
afterEach(() => {
  deployment.local = false;
});

it.each([true, false])(
  "quota remedy has no subscription destination in local=%s",
  (local) => {
    deployment.local = local;
    expect(errorActionForCode("QUOTA_EXCEEDED")?.href).toBe(
      local ? "/more/providers" : "/more/subscription",
    );
  },
);
