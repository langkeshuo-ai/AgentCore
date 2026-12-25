import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, put, setLastUsedAssemblyId } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  setLastUsedAssemblyId: vi.fn(),
}));

vi.mock("@/services/api", () => ({ api: { get, put } }));
vi.mock("@/services/models", () => ({
  resolvedProfileEffort: vi.fn(),
  setLastUsedAssemblyId,
}));

import {
  listLlmModelProfiles,
  rememberAssemblySelection,
} from "@/services/llmModelProfiles";
import { useAuthStore } from "@/stores/auth";

const user = (id: string) => ({
  id,
  username: id,
  displayName: id,
  email: null,
  emailVerifiedAt: null,
  role: "user",
  avatarUrl: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ status: "authenticated", user: user("a") });
});

describe("account generation guards", () => {
  it("rejects a profile list that resolves after the account changed", async () => {
    let resolve!: (value: unknown) => void;
    get.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const pending = listLlmModelProfiles();
    useAuthStore.setState({ status: "authenticated", user: user("b") });
    resolve({ data: [], default_assembly_id: null });
    await expect(pending).rejects.toThrow(/account changed/);
  });

  it("does not write last-used when the account changes during selection", async () => {
    let resolve!: (value: unknown) => void;
    put.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const pending = rememberAssemblySelection("assembly-1");
    useAuthStore.setState({ status: "authenticated", user: user("b") });
    resolve({ id: "assembly-1" });
    await expect(pending).rejects.toThrow(/selection expired/);
    expect(setLastUsedAssemblyId).not.toHaveBeenCalled();
  });
});
