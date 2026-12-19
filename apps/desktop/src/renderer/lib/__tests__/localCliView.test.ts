import type { LocalCliEventRecord } from "@shared/local-cli-contract";
import { describe, expect, it } from "vitest";
import {
  foldLocalCliEvents,
  localCliQueueStatusLabel,
  localCliStatusLabel,
  localCliWorkspaceName,
} from "../localCliView";

function event<T extends LocalCliEventRecord["type"]>(
  seq: number,
  turnId: string,
  type: T,
  payload: Extract<LocalCliEventRecord, { type: T }>["payload"],
): LocalCliEventRecord {
  return {
    seq,
    session_id: "s1",
    turn_id: turnId,
    timestamp: "2026-12-19T00:00:00.000Z",
    type,
    payload,
  } as LocalCliEventRecord;
}

describe("foldLocalCliEvents", () => {
  it("按轮次折叠用户提示、流式正文、工具调用与终态", () => {
    const events: LocalCliEventRecord[] = [
      event(1, "t1", "message_start", {
        message_id: "t1",
        conversation_id: "s1",
        content: "读文件",
      }),
      event(2, "t1", "tool_use_start", {
        tool_call_id: "c1",
        tool_name: "Read",
        arguments: {},
      }),
      event(3, "t1", "tool_use_end", {
        tool_call_id: "c1",
        tool_name: "Read",
        result: "",
        status: "success",
      }),
      event(4, "t1", "content_delta", { delta: "你" }),
      event(5, "t1", "content_delta", { delta: "好" }),
      event(6, "t1", "message_end", {
        finish_reason: "end_turn",
        outcome: "ok",
        usage: {
          input_tokens: 9,
          output_tokens: 2,
          reasoning_tokens: 0,
          cache_hit_tokens: 0,
          cache_miss_tokens: 0,
        },
      }),
      event(7, "t2", "message_start", {
        message_id: "t2",
        conversation_id: "s1",
        content: "继续",
      }),
      event(8, "t2", "content_delta", { delta: "部分" }),
      event(9, "t2", "error", { code: "turn", message: "CLI 报告本轮失败。" }),
      event(10, "t2", "message_end", {
        finish_reason: "error",
        outcome: "error",
      }),
    ];
    const turns = foldLocalCliEvents(events);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      turnId: "t1",
      prompt: "读文件",
      content: "你好",
      status: "completed",
      error: null,
      usage: { input_tokens: 9, output_tokens: 2 },
      finishReason: "end_turn",
      tools: [{ toolCallId: "c1", toolName: "Read", status: "success" }],
    });
    expect(turns[1]).toMatchObject({
      turnId: "t2",
      prompt: "继续",
      content: "部分",
      status: "failed",
      error: "CLI 报告本轮失败。",
      finishReason: "error",
    });
  });

  it("乱序事件按 seq 排序，停止与运行中状态可区分", () => {
    const turns = foldLocalCliEvents([
      event(3, "t1", "message_end", { finish_reason: "cancelled" }),
      event(2, "t1", "content_delta", { delta: "半" }),
      event(1, "t1", "message_start", {
        message_id: "t1",
        conversation_id: "s1",
        content: "停一下",
      }),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0].status).toBe("stopped");
    expect(turns[0].content).toBe("半");

    const running = foldLocalCliEvents([
      event(1, "t2", "message_start", {
        message_id: "t2",
        conversation_id: "s1",
        content: "在跑",
      }),
    ]);
    expect(running[0].status).toBe("running");
  });

  it("工具结束事件缺少配对开始帧时补一行", () => {
    const turns = foldLocalCliEvents([
      event(1, "t1", "tool_use_end", {
        tool_call_id: "c2",
        tool_name: "Bash",
        result: "",
        status: "error",
      }),
    ]);
    expect(turns[0].tools).toEqual([
      { toolCallId: "c2", toolName: "Bash", status: "error" },
    ]);
  });

  it("显示名与状态文案", () => {
    expect(localCliStatusLabel("running")).toBe("生成中…");
    expect(localCliStatusLabel("completed")).toBe("已完成");
    expect(localCliWorkspaceName("C:\\work\\demo")).toBe("demo");
    expect(localCliWorkspaceName("/tmp/demo")).toBe("demo");
  });

  it("队列状态文案", () => {
    expect(localCliQueueStatusLabel("queued")).toBe("排队中");
    expect(localCliQueueStatusLabel("sending")).toBe("发送中");
    expect(localCliQueueStatusLabel("completed")).toBe("完成");
    expect(localCliQueueStatusLabel("failed")).toBe("失败");
    expect(localCliQueueStatusLabel("cancelled")).toBe("已取消");
  });
});
