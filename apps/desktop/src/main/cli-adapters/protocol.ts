import type {
  ContentDeltaPayload,
  ToolUseEndPayload,
  ToolUseStartPayload,
} from "@agentcore/contract-types";

export type CliEvent =
  | { type: "session"; sessionId: string }
  | ({ type: "content_delta" } & ContentDeltaPayload)
  | ({ type: "tool_use_start" } & ToolUseStartPayload)
  | ({ type: "tool_use_end" } & ToolUseEndPayload)
  | { type: "usage"; input_tokens: number; output_tokens: number }
  | { type: "done" | "stopped" }
  | {
      type: "error";
      code: "spawn" | "protocol" | "turn" | "exit" | "incomplete";
      exitCode?: number | null;
    };

const capabilities = {
  steer: false,
  interact: false,
  resume: true,
  fork: true,
  rewind: false,
  importHistory: false,
  contextBreakdown: false,
} as const;

export interface CliArgOptions {
  /** 原生 fork：Claude 传 `--fork-session`（配合 `--resume`），Codex 用 `exec fork`。 */
  fork?: boolean;
  /** 可选推理强度。 */
  effort?: string;
}

type Frame = Record<string, unknown>;
type Decode = (frame: Frame) => CliEvent[];
export interface CliAdapter {
  capabilities: Readonly<Record<keyof typeof capabilities, boolean>>;
  args(sessionId?: string, model?: string, options?: CliArgOptions): string[];
  decoder(): Decode;
}

export function object(value: unknown): Frame {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid CLI frame");
  return value as Frame;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid CLI field");
  return value;
}
function finish(usage: unknown): CliEvent[] {
  const events: CliEvent[] = [];
  if (usage) {
    const { input_tokens, output_tokens } = object(usage);
    if (typeof input_tokens === "number" && typeof output_tokens === "number") {
      events.push({ type: "usage", input_tokens, output_tokens });
    }
  }
  return [...events, { type: "done" }];
}

// 仅传递工具元数据。原始命令、参数和输出可能包含用户数据。
function toolStart(id: unknown, name: unknown): CliEvent {
  return {
    type: "tool_use_start",
    tool_call_id: text(id),
    tool_name: text(name),
    arguments: {},
  };
}
function toolEnd(id: unknown, name: string, ok: boolean): CliEvent {
  return {
    type: "tool_use_end",
    tool_call_id: text(id),
    tool_name: name,
    result: "",
    status: ok ? "success" : "error",
  };
}

const claude: CliAdapter = {
  capabilities,
  args: (id, model, options) => [
    "-p",
    "--verbose",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    ...(model ? ["--model", model] : []),
    ...(options?.effort ? ["--effort", options.effort] : []),
    ...(id ? ["--resume", id] : []),
    ...(id && options?.fork ? ["--fork-session"] : []),
  ],
  decoder() {
    let streamed = false;
    const tools = new Map<string, string>();
    return (frame) => {
      if (frame.type === "system" && frame.subtype === "init")
        return [{ type: "session", sessionId: text(frame.session_id) }];
      if (frame.type === "result") {
        if (frame.is_error || frame.subtype !== "success")
          return [{ type: "error", code: "turn" }];
        return finish(frame.usage);
      }
      if (frame.parent_tool_use_id) return [];
      if (frame.type === "stream_event") {
        const event = object(frame.event);
        if (event.type === "message_start") streamed = false;
        if (event.type !== "content_block_delta") return [];
        const delta = object(event.delta);
        if (delta.type !== "text_delta") return [];
        streamed = true;
        return [{ type: "content_delta", delta: text(delta.text) }];
      }
      const events: CliEvent[] = [];
      if (frame.type === "assistant" || frame.type === "user") {
        const content = object(frame.message).content;
        if (!Array.isArray(content)) return [];
        for (const entry of content) {
          const block = object(entry);
          if (block.type === "text" && frame.type === "assistant" && !streamed)
            events.push({ type: "content_delta", delta: text(block.text) });
          if (block.type === "tool_use") {
            tools.set(text(block.id), text(block.name));
            events.push(toolStart(block.id, block.name));
          }
          if (block.type === "tool_result") {
            const id = text(block.tool_use_id);
            const name = tools.get(id);
            if (name) events.push(toolEnd(id, name, !block.is_error));
            tools.delete(id);
          }
        }
      }
      return events;
    };
  },
};

const codex: CliAdapter = {
  capabilities,
  args: (id, model, options) => {
    const effortArgs = options?.effort
      ? ["-c", `model_reasoning_effort=${options.effort}`]
      : [];
    if (id && options?.fork) {
      // `codex exec fork` 不接受 `--sandbox`；在其子命令参数里显式指定模型与强度。
      return [
        "exec",
        "fork",
        "--json",
        ...(model ? ["-m", model] : []),
        ...effortArgs,
        id,
        "-",
      ];
    }
    return [
      "exec",
      "--json",
      "--sandbox",
      "read-only",
      ...(id ? ["resume"] : []),
      ...(model ? ["-m", model] : []),
      ...effortArgs,
      ...(id ? [id] : []),
      "-",
    ];
  },
  decoder: () => (frame) => {
    switch (frame.type) {
      case "thread.started":
        return [{ type: "session", sessionId: text(frame.thread_id) }];
      case "turn.completed":
        return finish(frame.usage);
      case "turn.failed":
        return [{ type: "error", code: "turn" }];
      case "item.started":
      case "item.completed": {
        const item = object(frame.item);
        if (item.type === "agent_message" && frame.type === "item.completed")
          return [{ type: "content_delta", delta: text(item.text) }];
        if (
          item.type === "command_execution" ||
          item.type === "mcp_tool_call"
        ) {
          return [
            frame.type === "item.started"
              ? toolStart(item.id, item.type)
              : toolEnd(item.id, item.type, item.status === "completed"),
          ];
        }
        return [];
      }
      default:
        return [];
    }
  },
};

export const adapters = { claude, codex };
