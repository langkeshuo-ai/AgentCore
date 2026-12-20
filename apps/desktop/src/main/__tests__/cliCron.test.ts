import { describe, expect, it } from "vitest";
import {
  cronErrorMessage,
  nextCronTime,
  nextOccurrenceMs,
  parseCron,
} from "../cli-sessions/cron";

describe("自动化 cron 解析与下次触发时间", () => {
  it("解析标准 5 段表达式并计算严格晚于基准时间的下次触发", () => {
    const parsed = parseCron("*/15 9-17 * * 1-5");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.spec.minute).toEqual([0, 15, 30, 45]);
    expect(parsed.spec.hour).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(parsed.spec.dow).toEqual([1, 2, 3, 4, 5]);

    const base = new Date(2026, 11, 20, 8, 55, 0).getTime(); // 2026-12-20 周日
    const next = nextCronTime("*/15 9-17 * * 1-5", base);
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    const date = new Date(next.next);
    expect(date.getDay()).toBe(1); // 下周一
    expect(date.getHours()).toBe(9);
    expect(date.getMinutes()).toBe(0);
  });

  it("支持列表、范围、步长与月/周英文缩写，7 视为周日", () => {
    const base = new Date(2026, 11, 20, 10, 0, 0).getTime(); // 周日
    const next = nextCronTime("30 8 * jan-mar sun", base);
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    const date = new Date(next.next);
    expect(date.getFullYear()).toBe(2027);
    expect(date.getMonth()).toBe(0); // 1 月
    expect(date.getDate()).toBe(3); // 周日
    expect(date.getHours()).toBe(8);
    expect(date.getMinutes()).toBe(30);

    const parsed = parseCron("0 0 * * 7");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.spec.dow).toEqual([0]);
  });

  it("日字段与周字段同时限定时取并集（Vixie cron）", () => {
    const base = new Date(2026, 11, 20, 0, 0, 0).getTime(); // 周日
    // 每月 1 号或每周一
    const next = nextCronTime("0 0 1 * 1", base);
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    const date = new Date(next.next);
    expect(date.getMonth()).toBe(11);
    expect(date.getDate()).toBe(21); // 周一
  });

  it("拒绝字段数错误、语法错误、越界与永不触发表达式", () => {
    expect(parseCron("* * * *")).toEqual({ ok: false, error: "cron-fields" });
    expect(parseCron("* * * * * *")).toEqual({
      ok: false,
      error: "cron-fields",
    });
    expect(parseCron("60 * * * *")).toEqual({
      ok: false,
      error: "cron-range",
    });
    expect(parseCron("* * * * abc")).toEqual({
      ok: false,
      error: "cron-syntax",
    });
    expect(parseCron("*/0 * * * *")).toEqual({
      ok: false,
      error: "cron-range",
    });
    expect(parseCron("5-1 * * * *")).toEqual({
      ok: false,
      error: "cron-range",
    });
    expect(nextCronTime("0 0 30 2 *", new Date(2026, 0, 1).getTime())).toEqual({
      ok: false,
      error: "cron-never",
    });
    expect(cronErrorMessage("cron-never")).toContain("不会触发");
  });

  it("nextOccurrenceMs 在基准时间恰好命中时不返回同一时刻", () => {
    const parsed = parseCron("* * * * *");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const base = new Date(2026, 11, 20, 12, 0, 0).getTime();
    const next = nextOccurrenceMs(parsed.spec, base);
    expect(next).toBe(base + 60_000);
  });
});
