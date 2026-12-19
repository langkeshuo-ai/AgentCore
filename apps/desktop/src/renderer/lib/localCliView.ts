import type {
  LocalCliEventRecord,
  LocalCliQueueEntryStatus,
  LocalCliTurnStatus,
} from "@shared/local-cli-contract";

export interface LocalCliToolView {
  toolCallId: string;
  toolName: string;
  status: "running" | "success" | "error";
}

export interface LocalCliTurnView {
  turnId: string;
  prompt: string;
  content: string;
  tools: LocalCliToolView[];
  status: LocalCliTurnStatus | "running";
  error: string | null;
  usage: { input_tokens: number; output_tokens: number } | null;
  finishReason: string | null;
}

function emptyTurn(turnId: string): LocalCliTurnView {
  return {
    turnId,
    prompt: "",
    content: "",
    tools: [],
    status: "running",
    error: null,
    usage: null,
    finishReason: null,
  };
}

/** 把本地 CLI 事件记录按轮次折成聊天视图（纯函数，直播与回看共用）。 */
export function foldLocalCliEvents(
  events: readonly LocalCliEventRecord[],
): LocalCliTurnView[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const turns: LocalCliTurnView[] = [];
  const byId = new Map<string, LocalCliTurnView>();

  const ensureTurn = (turnId: string): LocalCliTurnView => {
    let turn = byId.get(turnId);
    if (!turn) {
      turn = emptyTurn(turnId);
      byId.set(turnId, turn);
      turns.push(turn);
    }
    return turn;
  };

  for (const event of sorted) {
    const turn = ensureTurn(event.turn_id);
    switch (event.type) {
      case "message_start": {
        if (event.payload.content) turn.prompt = event.payload.content;
        break;
      }
      case "content_delta": {
        turn.content += event.payload.delta;
        break;
      }
      case "tool_use_start": {
        turn.tools.push({
          toolCallId: event.payload.tool_call_id,
          toolName: event.payload.tool_name,
          status: "running",
        });
        break;
      }
      case "tool_use_end": {
        const existing = turn.tools.find(
          (tool) => tool.toolCallId === event.payload.tool_call_id,
        );
        const status = event.payload.status === "success" ? "success" : "error";
        if (existing) existing.status = status;
        else
          turn.tools.push({
            toolCallId: event.payload.tool_call_id,
            toolName: event.payload.tool_name,
            status,
          });
        break;
      }
      case "error": {
        turn.error = event.payload.message;
        turn.status = "failed";
        break;
      }
      case "message_end": {
        const reason = event.payload.finish_reason;
        turn.finishReason = reason;
        turn.status =
          reason === "end_turn"
            ? "completed"
            : reason === "cancelled"
              ? "stopped"
              : "failed";
        if (event.payload.usage) {
          turn.usage = {
            input_tokens: event.payload.usage.input_tokens,
            output_tokens: event.payload.usage.output_tokens,
          };
        }
        break;
      }
    }
  }
  return turns;
}

export function localCliStatusLabel(
  status: LocalCliTurnView["status"],
): string {
  switch (status) {
    case "running":
      return "生成中…";
    case "completed":
      return "已完成";
    case "stopped":
      return "已停止";
    case "failed":
      return "失败";
  }
}

export function localCliWorkspaceName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}

export function localCliQueueStatusLabel(
  status: LocalCliQueueEntryStatus,
): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "sending":
      return "发送中";
    case "completed":
      return "完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
  }
}
