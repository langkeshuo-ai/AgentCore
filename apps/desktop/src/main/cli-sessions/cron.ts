/**
 * 标准 5 段 cron 解析与下次触发时间计算（本地自动化用）。
 *
 * 形如 `分 时 日 月 周`，支持 `*`、列表（`,`）、范围（`-`）、步长（`/`）与月/周英文缩写；
 * 周字段 0 与 7 都表示周日。日字段与周字段同时被限定时按 Vixie cron 语义取并集。
 * 纯函数、无依赖：与 Mira 的本地自动化解析口径一致，避免为几行日历遍历引入新运行时依赖。
 */

export interface CronSpec {
  minute: number[];
  hour: number[];
  dom: number[];
  month: number[];
  dow: number[];
  domAny: boolean;
  dowAny: boolean;
}

export type CronErrorCode =
  | "cron-fields"
  | "cron-syntax"
  | "cron-range"
  | "cron-never";

export type CronParseResult =
  | { ok: true; spec: CronSpec }
  | { ok: false; error: CronErrorCode };

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

interface FieldRange {
  min: number;
  max: number;
  names?: Record<string, number>;
  /** 周字段把 7 折回 0。 */
  fold?: (value: number) => number;
}

const FIELD_RANGES: FieldRange[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: MONTH_NAMES },
  {
    min: 0,
    max: 7,
    names: DOW_NAMES,
    fold: (value) => (value === 7 ? 0 : value),
  },
];

function parseValue(raw: string, range: FieldRange): number | null {
  const lower = raw.toLowerCase();
  if (range.names && Object.hasOwn(range.names, lower)) {
    return range.names[lower] ?? null;
  }
  if (!/^\d{1,4}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return value;
}

function parseField(raw: string, range: FieldRange): number[] | CronErrorCode {
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    if (!part) return "cron-syntax";
    const [base, stepRaw, extra] = part.split("/");
    if (extra !== undefined) return "cron-syntax";
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d{1,4}$/.test(stepRaw)) return "cron-syntax";
      step = Number(stepRaw);
      if (step <= 0) return "cron-range";
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = range.min;
      end = range.max;
    } else if (base.includes("-")) {
      const [left, right, more] = base.split("-");
      if (more !== undefined) return "cron-syntax";
      const parsedLeft = parseValue(left, range);
      const parsedRight = parseValue(right, range);
      if (parsedLeft === null || parsedRight === null) return "cron-syntax";
      if (
        parsedLeft < range.min ||
        parsedLeft > range.max ||
        parsedRight < range.min ||
        parsedRight > range.max
      ) {
        return "cron-range";
      }
      if (parsedLeft > parsedRight) return "cron-range";
      start = parsedLeft;
      end = parsedRight;
    } else {
      const parsed = parseValue(base, range);
      if (parsed === null) return "cron-syntax";
      if (parsed < range.min || parsed > range.max) return "cron-range";
      start = parsed;
      end = stepRaw !== undefined ? range.max : parsed;
    }
    for (let value = start; value <= end; value += step) {
      values.add(range.fold ? range.fold(value) : value);
    }
  }
  if (values.size === 0) return "cron-syntax";
  return [...values].sort((a, b) => a - b);
}

export function parseCron(expression: string): CronParseResult {
  if (typeof expression !== "string")
    return { ok: false, error: "cron-syntax" };
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return { ok: false, error: "cron-fields" };
  const parsed: number[][] = [];
  for (let i = 0; i < 5; i += 1) {
    const result = parseField(fields[i], FIELD_RANGES[i]);
    if (typeof result === "string") return { ok: false, error: result };
    parsed.push(result);
  }
  return {
    ok: true,
    spec: {
      minute: parsed[0],
      hour: parsed[1],
      dom: parsed[2],
      month: parsed[3],
      dow: parsed[4],
      domAny: fields[2] === "*" || fields[2] === "*/1",
      dowAny: fields[4] === "*" || fields[4] === "*/1",
    },
  };
}

function dayMatches(spec: CronSpec, date: Date): boolean {
  if (!spec.month.includes(date.getMonth() + 1)) return false;
  const domMatch = spec.dom.includes(date.getDate());
  const dowMatch = spec.dow.includes(date.getDay());
  if (!spec.domAny && !spec.dowAny) return domMatch || dowMatch;
  if (spec.domAny) return spec.dowAny ? true : dowMatch;
  return domMatch;
}

const MAX_SEARCH_DAYS = 366 * 8;

/** 严格晚于 afterMs 的下一次触发时间（本地时区），找不到返回 null。 */
export function nextOccurrenceMs(
  spec: CronSpec,
  afterMs: number,
): number | null {
  const base = new Date(afterMs);
  const startMidnight = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate(),
  );
  const hours = [...spec.hour].sort((a, b) => a - b);
  const minutes = [...spec.minute].sort((a, b) => a - b);
  for (let offset = 0; offset < MAX_SEARCH_DAYS; offset += 1) {
    const day = new Date(
      startMidnight.getFullYear(),
      startMidnight.getMonth(),
      startMidnight.getDate() + offset,
    );
    if (!dayMatches(spec, day)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const candidate = new Date(
          day.getFullYear(),
          day.getMonth(),
          day.getDate(),
          hour,
          minute,
          0,
          0,
        ).getTime();
        if (candidate > afterMs) return candidate;
      }
    }
  }
  return null;
}

export function nextCronTime(
  expression: string,
  afterMs: number,
): { ok: true; next: number } | { ok: false; error: CronErrorCode } {
  const parsed = parseCron(expression);
  if (!parsed.ok) return parsed;
  const next = nextOccurrenceMs(parsed.spec, afterMs);
  if (next === null) return { ok: false, error: "cron-never" };
  return { ok: true, next };
}

export function cronErrorMessage(error: CronErrorCode): string {
  switch (error) {
    case "cron-fields":
      return "cron 表达式必须是 5 段：分 时 日 月 周";
    case "cron-syntax":
      return "cron 表达式语法无效（支持 *、列表、范围、步长）";
    case "cron-range":
      return "cron 表达式取值超出字段范围或步长无效";
    case "cron-never":
      return "cron 表达式在可预见时间内不会触发";
  }
}
