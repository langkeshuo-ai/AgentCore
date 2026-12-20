import type {
  LocalWorkAssistant,
  LocalWorkItem,
  LocalWorkItemProgress,
  LocalWorkItemView,
} from "@shared/local-work-contract";
import { describe, expect, it } from "vitest";
import {
  assistantName,
  dispatchScopeSummary,
  filterItemsByView,
  groupItemsByStatus,
  progressSummary,
} from "../localWorkView";

function view(
  id: string,
  status: LocalWorkItem["status"],
  owner: string | null,
): LocalWorkItemView {
  return {
    item: {
      id,
      title: id,
      notes: "",
      status,
      owner,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
    progress: {
      totalTasks: 0,
      activeTasks: 0,
      completedTasks: 0,
      failedTasks: 0,
      stoppedTasks: 0,
      percent: 0,
      latestActivityAt: null,
    },
  };
}

const ITEMS = [
  view("T-1", "open", "我"),
  view("T-2", "in_progress", "产品研发"),
  view("T-3", "archived", "我"),
];

const ASSISTANTS: LocalWorkAssistant[] = [
  {
    id: "dev",
    name: "产品研发",
    job: "实现",
    agent: "claude",
    enabled: true,
    dispatchTo: [],
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  },
  {
    id: "lead",
    name: "协调者",
    job: "派活",
    agent: "codex",
    enabled: true,
    dispatchTo: ["dev"],
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  },
];

describe("localWorkView", () => {
  it("按视图筛选并保留全部 / 我负责的（未归档）", () => {
    expect(filterItemsByView(ITEMS, "all").map((e) => e.item.id)).toEqual([
      "T-1",
      "T-2",
      "T-3",
    ]);
    expect(filterItemsByView(ITEMS, "open").map((e) => e.item.id)).toEqual([
      "T-1",
    ]);
    expect(
      filterItemsByView(ITEMS, "in_progress").map((e) => e.item.id),
    ).toEqual(["T-2"]);
    expect(filterItemsByView(ITEMS, "mine").map((e) => e.item.id)).toEqual([
      "T-1",
    ]);
    expect(filterItemsByView(ITEMS, "archived").map((e) => e.item.id)).toEqual([
      "T-3",
    ]);
  });

  it("按状态分组", () => {
    const grouped = groupItemsByStatus(ITEMS);
    expect(grouped.open.map((e) => e.item.id)).toEqual(["T-1"]);
    expect(grouped.in_progress.map((e) => e.item.id)).toEqual(["T-2"]);
    expect(grouped.archived.map((e) => e.item.id)).toEqual(["T-3"]);
  });

  it("进度摘要与助手名 / 可派发范围展示", () => {
    const progress: LocalWorkItemProgress = {
      totalTasks: 4,
      activeTasks: 1,
      completedTasks: 2,
      failedTasks: 1,
      stoppedTasks: 0,
      percent: 50,
      latestActivityAt: null,
    };
    expect(progressSummary(progress)).toBe(
      "任务 2/4 完成 · 50% · 进行中 1 · 失败 1",
    );
    expect(progressSummary({ ...progress, totalTasks: 0 })).toBe("暂无任务");
    expect(assistantName(ASSISTANTS, "dev")).toBe("产品研发（dev）");
    expect(assistantName(ASSISTANTS, "ghost")).toBe("ghost");
    expect(dispatchScopeSummary(ASSISTANTS, ASSISTANTS[0])).toBe(
      "不可派发给其他助手",
    );
    expect(dispatchScopeSummary(ASSISTANTS, ASSISTANTS[1])).toBe(
      "可派发：产品研发（dev）",
    );
  });
});
