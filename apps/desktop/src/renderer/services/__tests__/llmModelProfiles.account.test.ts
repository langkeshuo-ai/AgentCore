// @vitest-environment jsdom
import { rememberAssemblySelection } from "@/services/llmModelProfiles";
import {
  getLastUsedAssemblyId,
  setLastUsedAssemblyId,
} from "@/services/models";
import { type AuthUser, useAuthStore } from "@/stores/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const user = (id: string): AuthUser => ({
  id,
  username: id,
  displayName: id,
  email: null,
  emailVerifiedAt: null,
  role: "user",
  avatarUrl: null,
});
beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().setAuthenticated(user("A"));
});
afterEach(() => vi.unstubAllGlobals());

it("remembers a current selection after same-ID profile refresh", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    ),
  );
  const request = rememberAssemblySelection("selected");
  useAuthStore
    .getState()
    .setAuthenticated({ ...user("A"), displayName: "Updated" });
  finish(Response.json({ id: "selected", name: "selected", kind: "system" }));
  await request;
  expect(getLastUsedAssemblyId()).toBe("selected");
});

it("does not start a default PUT for an expired caller", async () => {
  const http = vi.fn();
  vi.stubGlobal("fetch", http);
  await expect(rememberAssemblySelection("old", () => false)).rejects.toThrow();
  expect(http).not.toHaveBeenCalled();
});

it.each(["A-B", "A-B-A"])(
  "does not remember a late default PUT after %s",
  async (transition) => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
      ),
    );
    const request = rememberAssemblySelection("A-old").catch(() => undefined);
    useAuthStore.getState().setAuthenticated(user("B"));
    if (transition === "A-B-A")
      useAuthStore.getState().setAuthenticated(user("A"));
    setLastUsedAssemblyId("new-choice");
    finish(Response.json({ id: "A-old", name: "old", kind: "system" }));
    await request;
    expect(getLastUsedAssemblyId()).toBe("new-choice");
  },
);
