// @vitest-environment jsdom
import { refreshAssembliesAfterWrite } from "@/lib/assemblyWrite";
import { queryClient as productionClient } from "@/lib/queryClient";
import { llmModelProfileKeys } from "@/lib/queryKeys";
import { listLlmModelProfiles } from "@/services/llmModelProfiles";
import {
  getLastUsedAssemblyId,
  setLastUsedAssemblyId,
} from "@/services/models";
import { type AuthUser, useAuthStore } from "@/stores/auth";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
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
const list = (id: string) => ({
  data: [{ id, name: id, kind: "system", is_default: true }],
  default_assembly_id: id,
});
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  localStorage.clear();
  useAuthStore.getState().setAuthenticated(user("A"));
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

it("does not retry an expired refresh using a new account", async () => {
  client.clear();
  client = new QueryClient({
    defaultOptions: {
      queries: {
        ...productionClient.getDefaultOptions().queries,
        retryDelay: 0,
      },
    },
  });
  let finish!: (value: Response) => void;
  const http = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    )
    .mockImplementation(async () => Response.json(list("B-unwanted")));
  vi.stubGlobal("fetch", http);
  const request = refreshAssembliesAfterWrite(client).catch(() => undefined);
  await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
  useAuthStore.getState().setAuthenticated(user("B"));
  client.setQueryData(llmModelProfileKeys.list, list("B-current"));
  setLastUsedAssemblyId("B-current");
  finish(Response.json(list("A-old")));
  await request;
  expect(http).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(llmModelProfileKeys.list)).toEqual(
    list("B-current"),
  );
  expect(getLastUsedAssemblyId()).toBe("B-current");
});

it("does not publish an old account refresh response to cache or last-used", async () => {
  let finish!: (value: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const http = vi.fn().mockReturnValue(response);
  vi.stubGlobal("fetch", http);
  const request = refreshAssembliesAfterWrite(client).catch(() => undefined);
  await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
  useAuthStore.getState().setAuthenticated(user("B"));
  client.setQueryData(llmModelProfileKeys.list, list("B-current"));
  setLastUsedAssemblyId("B-current");
  finish(Response.json(list("A-old")));
  await request;
  expect(client.getQueryData(llmModelProfileKeys.list)).toEqual(
    list("B-current"),
  );
  expect(getLastUsedAssemblyId()).toBe("B-current");
});

it("does not start a new account request after stale invalidation settles", async () => {
  client.setQueryData(llmModelProfileKeys.list, list("A-initial"));
  const observer = new QueryObserver(client, {
    queryKey: llmModelProfileKeys.list,
    queryFn: listLlmModelProfiles,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  let finish!: (value: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const http = vi
    .fn()
    .mockReturnValueOnce(response)
    .mockImplementation(async () => Response.json(list("B-unwanted")));
  vi.stubGlobal("fetch", http);
  const request = refreshAssembliesAfterWrite(client).catch(() => undefined);
  await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
  useAuthStore.getState().setAuthenticated(user("B"));
  client.setQueryData(llmModelProfileKeys.list, list("B-current"));
  setLastUsedAssemblyId("B-current");
  finish(Response.json(list("A-old")));
  await request;
  unsubscribe();
  expect(http).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(llmModelProfileKeys.list)).toEqual(
    list("B-current"),
  );
  expect(getLastUsedAssemblyId()).toBe("B-current");
});
