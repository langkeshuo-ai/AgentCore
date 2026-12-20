/** 本地单轮入口。以当前目录作为工作区；默认沿用原生账号，--magpie 走 Magpie 链路。 */
import { text } from "node:stream/consumers";
import { runCli, type CliProvider } from "../src/main/cli-adapters";
import { MagpieDiscovery } from "../src/main/magpie-discovery";

async function main() {
  const args = process.argv.slice(2);
  const magpieMode = args.includes("--magpie");
  const modelFlag = args.find((arg) => arg.startsWith("--model="));
  const model = modelFlag?.slice("--model=".length);
  const [agent, sessionId, ...extra] = args.filter(
    (arg) => !arg.startsWith("--model=") && arg !== "--magpie",
  );
  if (
    (agent !== "claude" && agent !== "codex") ||
    extra.length ||
    (modelFlag !== undefined && !model) ||
    (magpieMode && !model)
  ) {
    throw new Error(
      "Usage: local-agent.ts <claude|codex> [session-uuid] [--model=<id>] [--magpie] < prompt.txt",
    );
  }
  let provider: CliProvider | undefined;
  if (magpieMode && model) {
    const resolved = await new MagpieDiscovery().requireModel(model);
    provider = { kind: "magpie", origin: resolved.origin };
  }
  const prompt = await text(process.stdin);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    for await (const event of runCli(agent, {
      cwd: process.cwd(),
      prompt,
      sessionId,
      model,
      ...(provider ? { provider } : {}),
      signal: controller.signal,
    })) {
      process.stdout.write(`${JSON.stringify(event)}\n`);
      if (event.type === "error") process.exitCode = 1;
      if (event.type === "stopped") process.exitCode = 130;
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
