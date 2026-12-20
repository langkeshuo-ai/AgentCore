import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAGPIE_APPLICATION_KEY,
  MAGPIE_MESSAGES,
  MAGPIE_MODEL_MESSAGES,
  MagpieDiscovery,
  MagpieError,
  type MagpieFetch,
  decorateModelForAgent,
  discoverPorts,
  effortOptionsFor,
  isChatModel,
  isValidModelId,
  loopbackOrigin,
  projectModelRow,
} from "../magpie-discovery";

interface FixtureReply {
  status: number;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}

interface ConnectionCase {
  name: string;
  hello: FixtureReply;
  models: FixtureReply;
  expected: {
    state: string;
    version: string | null;
    origin: string | null;
    calls: string[];
    model_ids?: string[];
  };
}

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../server/tests/fixtures/magpie_contract.json"),
    "utf8",
  ),
);

const tempDirs: string[] = [];

function tempConfig(): string {
  const dir = mkdtempSync(join(tmpdir(), "magpie-config-"));
  tempDirs.push(dir);
  const config = join(dir, ".config");
  mkdirSync(config, { recursive: true });
  return config;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function toResponse(reply: FixtureReply): Response {
  if (reply.raw !== undefined) {
    return new Response(reply.raw, {
      status: reply.status,
      headers: reply.headers,
    });
  }
  return new Response(
    reply.body === undefined ? null : JSON.stringify(reply.body),
    {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    },
  );
}

function mockFetch(routes: Record<string, FixtureReply>): {
  fetch: MagpieFetch;
  calls: { url: string; init?: RequestInit }[];
} {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl: MagpieFetch = async (input, init) => {
    calls.push({ url: input, ...(init ? { init } : {}) });
    const url = new URL(input);
    const reply = routes[url.pathname];
    if (!reply) return new Response(null, { status: 404 });
    return toResponse(reply);
  };
  return { fetch: fetchImpl, calls };
}

describe("Magpie 发现契约（与 magpie.py 共享 fixture）", () => {
  it("中文文案与真源一致", () => {
    expect(MAGPIE_MESSAGES).toEqual(fixture.messages);
    expect(MAGPIE_MODEL_MESSAGES).toEqual(fixture.model_messages);
  });

  it("loopback origin 规范化与拒绝", () => {
    for (const item of fixture.loopback) {
      if (item.expected) {
        expect(loopbackOrigin(item.input), item.input).toBe(item.expected);
      } else {
        expect(() => loopbackOrigin(item.input), item.input).toThrow();
      }
    }
  });

  it("聊天模型过滤", () => {
    for (const item of fixture.chat_model) {
      expect(isChatModel(item.row), JSON.stringify(item.row)).toBe(item.chat);
    }
    expect(isChatModel(null)).toBe(false);
    expect(isChatModel("x")).toBe(false);
    expect(isChatModel([])).toBe(false);
  });

  it("模型 ID 校验", () => {
    for (const item of fixture.model_ids) {
      expect(isValidModelId(item.id), JSON.stringify(item.id)).toBe(item.valid);
    }
    expect(isValidModelId(null)).toBe(false);
    expect(isValidModelId(7)).toBe(false);
  });

  it("settings.json 端口解析", async () => {
    for (const item of fixture.port_discovery) {
      const configRoot = tempConfig();
      if (item.oversized) {
        mkdirSync(join(configRoot, "magpie"), { recursive: true });
        writeFileSync(
          join(configRoot, "magpie", "settings.json"),
          `{"theme":"${"x".repeat(70_000)}"}`,
        );
      } else if (item.settings !== null) {
        mkdirSync(join(configRoot, "magpie"), { recursive: true });
        writeFileSync(
          join(configRoot, "magpie", "settings.json"),
          item.settings,
        );
      }
      if (item.expected.ports) {
        expect(await discoverPorts({ configRoot }), item.name).toEqual(
          item.expected.ports,
        );
      } else {
        await expect(
          discoverPorts({ configRoot }),
          item.name,
        ).rejects.toMatchObject({
          code: item.expected.state,
        });
      }
    }
  });

  it("目录行投影", () => {
    expect(projectModelRow(fixture.model_projection.raw)).toEqual(
      fixture.model_projection.expected,
    );
  });

  it("连接状态机与调用路径", async () => {
    for (const item of fixture.connection as ConnectionCase[]) {
      const configRoot = tempConfig();
      const { fetch, calls } = mockFetch({
        "/api/hello": item.hello,
        "/v1/models": item.models,
      });
      const discovery = new MagpieDiscovery({ fetch, configRoot });
      const catalog = await discovery.getCatalog();
      expect(catalog.status.state, item.name).toBe(item.expected.state);
      expect(catalog.status.version, item.name).toBe(item.expected.version);
      expect(catalog.status.origin, item.name).toBe(item.expected.origin);
      expect(catalog.status.message, item.name).toBe(
        fixture.messages[item.expected.state as keyof typeof fixture.messages],
      );
      expect(
        calls.map((call) => new URL(call.url).pathname),
        item.name,
      ).toEqual(item.expected.calls);
      if (item.expected.model_ids) {
        expect(
          catalog.models.map((model) => model.id),
          item.name,
        ).toEqual(item.expected.model_ids);
      } else {
        expect(catalog.models, item.name).toEqual([]);
      }
      for (const call of calls) {
        expect(call.init?.method).toBe("GET");
        expect(call.init?.redirect).toBe("manual");
        expect(new Headers(call.init?.headers).get("authorization")).toBe(
          `Bearer ${MAGPIE_APPLICATION_KEY}`,
        );
      }
    }
  });

  it("成功缓存 60s、失败缓存 3s", async () => {
    const configRoot = tempConfig();
    let now = 1_000;
    const ready = mockFetch({
      "/api/hello": { status: 200, body: { name: "magpie", version: "1" } },
      "/v1/models": {
        status: 200,
        body: { data: [{ id: "a/b", display_name: "A/B" }] },
      },
    });
    const ok = new MagpieDiscovery({
      fetch: ready.fetch,
      configRoot,
      now: () => now,
    });
    expect((await ok.getCatalog()).status.state).toBe("ready");
    expect(ready.calls).toHaveLength(2);
    now += 59_000;
    expect((await ok.getCatalog()).status.state).toBe("ready");
    expect(ready.calls).toHaveLength(2);
    now += 2_000;
    await ok.getCatalog();
    expect(ready.calls).toHaveLength(4);

    let nowFail = 1_000;
    const failing = mockFetch({
      "/api/hello": { status: 503 },
      "/v1/models": { status: 503 },
    });
    const bad = new MagpieDiscovery({
      fetch: failing.fetch,
      configRoot,
      now: () => nowFail,
    });
    expect((await bad.getCatalog()).status.state).toBe("unavailable");
    expect(failing.calls).toHaveLength(1);
    nowFail += 2_000;
    expect((await bad.getCatalog()).status.state).toBe("unavailable");
    expect(failing.calls).toHaveLength(1);
    nowFail += 1_500;
    expect((await bad.getCatalog()).status.state).toBe("unavailable");
    expect(failing.calls).toHaveLength(2);
  });

  it("自定义端口不可达时回退默认端口；auth 拒绝不换端口", async () => {
    const configRoot = tempConfig();
    mkdirSync(join(configRoot, "magpie"), { recursive: true });
    writeFileSync(
      join(configRoot, "magpie", "settings.json"),
      JSON.stringify({ port: 4567 }),
    );
    const seen: string[] = [];
    const fallingBack: MagpieFetch = async (input) => {
      seen.push(input);
      const url = new URL(input);
      if (url.port === "4567") throw new Error("ECONNREFUSED");
      if (url.pathname === "/api/hello") {
        return new Response(JSON.stringify({ name: "magpie", version: "9" }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ data: [{ id: "m/1" }] }), {
        status: 200,
      });
    };
    const discovery = new MagpieDiscovery({
      fetch: fallingBack,
      configRoot,
    });
    const catalog = await discovery.getCatalog();
    expect(catalog.status.state).toBe("ready");
    expect(catalog.status.origin).toBe("http://127.0.0.1:3425");
    expect(seen).toEqual([
      "http://127.0.0.1:4567/api/hello",
      "http://127.0.0.1:3425/api/hello",
      "http://127.0.0.1:3425/v1/models",
    ]);

    const denied: string[] = [];
    const authFetch: MagpieFetch = async (input) => {
      denied.push(input);
      return new Response(null, { status: 401 });
    };
    const auth = new MagpieDiscovery({ fetch: authFetch, configRoot });
    const deniedCatalog = await auth.getCatalog();
    expect(deniedCatalog.status.state).toBe("auth_required");
    expect(denied).toEqual(["http://127.0.0.1:4567/api/hello"]);
  });

  it("单请求超时映射为 unavailable", async () => {
    const configRoot = tempConfig();
    const hanging: MagpieFetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      });
    const discovery = new MagpieDiscovery({
      fetch: hanging,
      configRoot,
      requestTimeoutMs: 20,
      cacheOkMs: 0,
      cacheFailMs: 0,
    });
    const catalog = await discovery.getCatalog();
    expect(catalog.status.state).toBe("unavailable");
  });

  it("requireModel 校验与刷新", async () => {
    const configRoot = tempConfig();
    let ready = true;
    const fetchImpl: MagpieFetch = async (input) => {
      const path = new URL(input).pathname;
      if (!ready) return new Response(null, { status: 503 });
      if (path === "/api/hello") {
        return new Response(JSON.stringify({ name: "magpie", version: "2" }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          data: fixture.model_projection.raw
            ? [fixture.model_projection.raw, { id: "other/model" }]
            : [],
        }),
        { status: 200 },
      );
    };
    const discovery = new MagpieDiscovery({
      fetch: fetchImpl,
      configRoot,
      cacheOkMs: 0,
      cacheFailMs: 0,
    });
    const resolved = await discovery.requireModel(
      fixture.model_projection.raw.id,
    );
    expect(resolved.origin).toBe("http://127.0.0.1:3425");
    expect(resolved.row).toEqual(fixture.model_projection.expected);
    expect((await discovery.status()).state).toBe("ready");

    await expect(discovery.requireModel(null)).rejects.toMatchObject({
      code: "model_required",
      message: MAGPIE_MODEL_MESSAGES.required,
      eventCode: "magpie_model_required",
    });
    await expect(
      discovery.requireModel("not/in-catalog"),
    ).rejects.toMatchObject({
      code: "model_missing",
      message: MAGPIE_MODEL_MESSAGES.missing,
      eventCode: "magpie_model_missing",
    });
    await expect(discovery.requireModel(" lead")).rejects.toMatchObject({
      code: "model_missing",
    });

    ready = false;
    expect((await discovery.refresh()).status.state).toBe("unavailable");
    await expect(
      discovery.requireModel(fixture.model_projection.raw.id),
    ).rejects.toBeInstanceOf(MagpieError);
    await expect(discovery.requireModel("x")).rejects.toMatchObject({
      code: "unavailable",
      eventCode: "magpie_unavailable",
    });
  });

  it("推理档位与 [1m] 装饰由目录生成", () => {
    const free = projectModelRow(fixture.model_projection.raw);
    expect(effortOptionsFor("claude", free)).toEqual(["low", "high", "max"]);
    expect(effortOptionsFor("codex", free)).toEqual(["low", "high", "max"]);
    const withUltra = {
      ...free,
      reasoningLevels: ["low", "ultra", "persistent"],
    };
    expect(effortOptionsFor("codex", withUltra)).toEqual([
      "low",
      "ultra",
      "persistent",
    ]);
    expect(effortOptionsFor("claude", withUltra)).toEqual(["low"]);
    expect(effortOptionsFor("codex", null)).toEqual([]);

    expect(decorateModelForAgent("claude", free.id, free)).toBe(
      `${free.id}[1m]`,
    );
    expect(decorateModelForAgent("codex", free.id, free)).toBe(free.id);
    const small = { ...free, contextLength: 128_000 };
    expect(decorateModelForAgent("claude", free.id, small)).toBe(free.id);
  });

  it("supported_reasoning_levels 优先且去重", () => {
    const row = projectModelRow({
      id: "a/b",
      supported_reasoning_levels: [
        { effort: "low" },
        { effort: "ultra" },
        { effort: "low" },
        { effort: "" },
        { other: "x" },
        "high",
      ],
      reasoning_levels: ["max"],
      modalities: ["text", "image"],
      supported_parameters: ["tools"],
    });
    expect(row.reasoningLevels).toEqual(["low", "ultra", "high"]);
    expect(row.capabilities.vision).toBe(true);
    expect(row.capabilities.tools).toBe(true);
    expect(row.vendor).toBe("magpie");
    expect(row.displayName).toBe("a/b");
    expect(row.pricing).toBeNull();
  });
});
