import { api } from "@/services/api";
import {
  __resetToolSwitchStoresForTests,
  getAccountToolSwitchboard,
  loadAccountToolSwitches,
  saveAccountToolSwitches,
} from "@/services/toolSwitches";
import { type AuthUser, useAuthStore } from "@/stores/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", () => ({ api: { get: vi.fn(), put: vi.fn() } }));

const user = (id: string): AuthUser => ({
  id,
  username: id,
  displayName: id,
  email: null,
  emailVerifiedAt: null,
  role: "user",
  avatarUrl: null,
});
const board = (disabled: string[]) => ({ disabled, switches: [] });

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.put).mockReset();
  __resetToolSwitchStoresForTests();
  useAuthStore.getState().setAuthenticated(user("A"));
});

describe("account tool switches", () => {
  it("clears the previous account board immediately on an identity transition", async () => {
    vi.mocked(api.get).mockResolvedValueOnce(board(["delegate"]));
    await loadAccountToolSwitches();
    expect(getAccountToolSwitchboard()?.disabled).toEqual(["delegate"]);
    useAuthStore.getState().setAuthenticated(user("B"));
    expect(getAccountToolSwitchboard()).toBeNull();
  });

  it.each(["load", "save"])(
    "does not publish a late %s after A-B-A",
    async (operation) => {
      let finish!: (value: ReturnType<typeof board>) => void;
      const pending = new Promise<ReturnType<typeof board>>((resolve) => {
        finish = resolve;
      });
      if (operation === "load") vi.mocked(api.get).mockReturnValueOnce(pending);
      else vi.mocked(api.put).mockReturnValueOnce(pending);
      const request =
        operation === "load"
          ? loadAccountToolSwitches()
          : saveAccountToolSwitches(["delegate"]);
      useAuthStore.getState().setAuthenticated(user("B"));
      useAuthStore.getState().setAuthenticated(user("A"));
      vi.mocked(api.get).mockResolvedValueOnce(board(["web"]));
      await loadAccountToolSwitches();
      finish(board(["delegate"]));
      await request;
      expect(getAccountToolSwitchboard()?.disabled).toEqual(["web"]);
    },
  );
});
