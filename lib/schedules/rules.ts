/**
 * When a scheduled task runs. Shared by the server (the scheduler) and the browser (the editor's preview), so it holds
 * no Node imports. Times are computed in the task's own IANA time zone, minute by minute in real instants, so daylight
 * saving changes are handled the way a wall clock would: a skipped local time does not run, a repeated one runs once.
 *
 * - interval: every N minutes, optionally only inside a daily time window and on some weekdays
 * - calendar: at fixed local times, every day, on some weekdays, or on some days of the month (-1 = the last day)
 * - cron: a standard five-field expression (minute hour day-of-month month day-of-week), plus @hourly/@daily/…
 */
export type ScheduleWindow = { start: string; end: string };
export type ScheduleRule =
  | { type: "interval"; minutes: number; window?: ScheduleWindow; days?: number[] }
  | { type: "calendar"; times: string[]; days?: number[]; monthDays?: number[] }
  | { type: "cron"; expr: string };

type Parts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number; daysInMonth: number };
type Matcher = { day(parts: Parts): boolean; hour(parts: Parts): boolean; minute(parts: Parts): boolean };

const MINUTE = 60_000;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const formatters = new Map<string, Intl.DateTimeFormat>();

/** A usable IANA zone name: the given one when the runtime knows it, else UTC. */
export function validTimeZone(zone: string | undefined | null) {
  if (!zone) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return "UTC"; }
}

function localParts(at: number, timeZone: string): Parts {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
    formatters.set(timeZone, format);
  }
  const values: Record<string, string> = {};
  for (const part of format.formatToParts(new Date(at))) values[part.type] = part.value;
  const year = Number(values.year), month = Number(values.month);
  return { year, month, day: Number(values.day), hour: Number(values.hour) % 24, minute: Number(values.minute), weekday: WEEKDAYS.indexOf(values.weekday.slice(0, 3).toLowerCase()), daysInMonth: new Date(Date.UTC(year, month, 0)).getUTCDate() };
}

/** "9:5", "09:05" → minutes after midnight; undefined for anything else. */
export function parseClock(value: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]), minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : undefined;
}
export const formatClock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// ------------------------------------------------------------------ cron

type CronFields = { minutes: Set<number>; hours: Set<number>; monthDays: Set<number>; months: Set<number>; weekdays: Set<number>; domAny: boolean; dowAny: boolean };
const MACROS: Record<string, string> = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };

function cronField(source: string, min: number, max: number, names?: string[], sunday7 = false): Set<number> {
  const values = new Set<number>();
  const value = (text: string) => {
    const lower = text.toLowerCase();
    const named = names?.indexOf(lower.slice(0, 3));
    const number = named !== undefined && named >= 0 && /^[a-z]+$/.test(lower) ? named + min : Number(text);
    if (!Number.isInteger(number)) throw new Error(`"${text}" is not a number.`);
    const normalized = sunday7 && number === 7 ? 0 : number;
    if (normalized < min || normalized > max) throw new Error(`${text} is outside ${min}-${max}.`);
    return normalized;
  };
  for (const item of source.split(",")) {
    if (!item) throw new Error("An empty list item.");
    const [range, stepText] = item.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Step "${stepText}" must be a positive whole number.`);
    let start: number, end: number;
    if (range === "*") { start = min; end = sunday7 ? 6 : max; }
    else if (range.includes("-")) { const [a, b] = range.split("-"); start = value(a); end = sunday7 && b === "7" ? 7 : value(b); }
    else { start = value(range); end = stepText === undefined ? start : (sunday7 ? 6 : max); }
    if (end < start) throw new Error(`Range ${range} runs backwards.`);
    for (let number = start; number <= end; number += step) values.add(sunday7 && number === 7 ? 0 : number);
  }
  return values;
}

/** Parses a cron expression; throws with a readable reason when it is not one. */
export function parseCron(expression: string): CronFields {
  const source = MACROS[expression.trim().toLowerCase()] ?? expression.trim();
  const fields = source.split(/\s+/);
  if (fields.length !== 5) throw new Error("A cron expression has five fields: minute hour day-of-month month day-of-week.");
  const [minute, hour, dom, month, dow] = fields;
  return {
    minutes: cronField(minute, 0, 59), hours: cronField(hour, 0, 23), monthDays: cronField(dom, 1, 31), months: cronField(month, 1, 12, MONTHS),
    weekdays: cronField(dow, 0, 7, WEEKDAYS, true), domAny: dom === "*" || dom === "?", dowAny: dow === "*" || dow === "?",
  };
}

function cronMatcher(fields: CronFields): Matcher {
  return {
    // Standard cron: when both day fields are restricted, a day matching either one runs.
    day: parts => fields.months.has(parts.month) && (fields.domAny && fields.dowAny ? true : fields.domAny ? fields.weekdays.has(parts.weekday) : fields.dowAny ? fields.monthDays.has(parts.day) : fields.monthDays.has(parts.day) || fields.weekdays.has(parts.weekday)),
    hour: parts => fields.hours.has(parts.hour),
    minute: parts => fields.minutes.has(parts.minute),
  };
}

// ------------------------------------------------------------------ rules

const dayList = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))].sort() : [];
const monthDayList = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(Number).filter(day => Number.isInteger(day) && (day === -1 || (day >= 1 && day <= 31))))].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)) : [];
const windowOf = (value: unknown): ScheduleWindow | undefined => {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  const start = typeof source?.start === "string" ? parseClock(source.start) : undefined, end = typeof source?.end === "string" ? parseClock(source.end) : undefined;
  return start === undefined || end === undefined || start === end ? undefined : { start: formatClock(start), end: formatClock(end) };
};

/** A rule checked and cleaned; throws with the reason when it cannot run. */
export function normalizeRule(value: unknown): ScheduleRule {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (source.type === "interval") {
    const minutes = Math.round(Number(source.minutes));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 525_600) throw new Error("An interval must be between 1 minute and 1 year.");
    const window = windowOf(source.window), days = dayList(source.days);
    return { type: "interval", minutes, ...(window ? { window } : {}), ...(days.length && days.length < 7 ? { days } : {}) };
  }
  if (source.type === "calendar") {
    const times = [...new Set((Array.isArray(source.times) ? source.times : []).map(item => typeof item === "string" ? parseClock(item) : undefined).filter((item): item is number => item !== undefined))].sort((a, b) => a - b).slice(0, 48).map(formatClock);
    if (!times.length) throw new Error("Give at least one time of day (HH:MM).");
    const days = dayList(source.days), monthDays = monthDayList(source.monthDays);
    return { type: "calendar", times, ...(monthDays.length ? { monthDays } : days.length && days.length < 7 ? { days } : {}) };
  }
  if (source.type === "cron") {
    const expr = String(source.expr || "").trim().replace(/\s+/g, " ").slice(0, 200);
    parseCron(expr);
    return { type: "cron", expr };
  }
  throw new Error("The repeat rule must be interval, calendar or cron.");
}

const inWindow = (window: ScheduleWindow | undefined, minutes: number) => {
  if (!window) return true;
  const start = parseClock(window.start)!, end = parseClock(window.end)!;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
};

function calendarMatcher(rule: Extract<ScheduleRule, { type: "calendar" }>): Matcher {
  const times = new Set(rule.times.map(item => parseClock(item)!));
  const hours = new Set([...times].map(item => Math.floor(item / 60)));
  return {
    day: parts => rule.monthDays?.length ? rule.monthDays.some(day => day === parts.day || (day === -1 && parts.day === parts.daysInMonth)) : !rule.days?.length || rule.days.includes(parts.weekday),
    hour: parts => hours.has(parts.hour),
    minute: parts => times.has(parts.hour * 60 + parts.minute),
  };
}

/** Minutes an interval rule may run in: inside its window, on its days (an overnight window belongs to the day it starts). */
function windowMatcher(rule: Extract<ScheduleRule, { type: "interval" }>): Matcher {
  const allowed = (parts: Parts) => {
    const minutes = parts.hour * 60 + parts.minute;
    if (!inWindow(rule.window, minutes)) return false;
    if (!rule.days?.length) return true;
    const overnight = rule.window && parseClock(rule.window.end)! < parseClock(rule.window.start)! && minutes < parseClock(rule.window.end)!;
    return rule.days.includes(overnight ? (parts.weekday + 6) % 7 : parts.weekday);
  };
  const overnightWindow = rule.window !== undefined && parseClock(rule.window.end)! < parseClock(rule.window.start)!;
  const start = rule.window ? parseClock(rule.window.start)! : 0, end = rule.window ? parseClock(rule.window.end)! : 24 * 60;
  return {
    day: parts => !rule.days?.length || rule.days.includes(parts.weekday) || (overnightWindow && rule.days.includes((parts.weekday + 6) % 7)),
    // An hour with no minute inside the window is skipped whole.
    hour: parts => !rule.window || (overnightWindow ? true : parts.hour * 60 + 59 >= start && parts.hour * 60 < end),
    minute: allowed,
  };
}

/** Whether the clock showed this same local time once before: the hour that comes twice when daylight saving ends. */
function repeatedTime(at: number, parts: Parts, timeZone: string) {
  return [30, 60, 120].some(shift => {
    const earlier = localParts(at - shift * MINUTE, timeZone);
    return earlier.day === parts.day && earlier.hour === parts.hour && earlier.minute === parts.minute;
  });
}

/**
 * The first whole minute strictly after `after` that the matcher accepts, within about two years. `inclusive` takes
 * `after` itself too; `once` leaves out the second pass of a repeated hour.
 */
function nextMatch(matcher: Matcher, after: number, timeZone: string, { inclusive = false, once = false } = {}): number | undefined {
  let at = Math.floor(after / MINUTE) * MINUTE + (inclusive && after % MINUTE === 0 ? 0 : MINUTE);
  const limit = after + 2 * 366 * 24 * 60 * MINUTE;
  for (let guard = 0; guard < 200_000 && at <= limit; guard++) {
    const parts = localParts(at, timeZone);
    if (!matcher.day(parts)) {
      // A day can be an hour shorter than the clock suggests, so the jump stops an hour early and the rest is looked at again.
      const left = 24 * 60 - (parts.hour * 60 + parts.minute);
      at += (left > 60 ? left - 60 : left) * MINUTE;
      continue;
    }
    if (!matcher.hour(parts)) { at += Math.max(1, 60 - parts.minute) * MINUTE; continue; }
    if (!matcher.minute(parts) || (once && repeatedTime(at, parts, timeZone))) { at += MINUTE; continue; }
    return at;
  }
  return undefined;
}

/**
 * When the rule runs next after `after` (epoch ms). An interval keeps its rhythm from `previous` (the slot that just
 * ran, or the first one); outside its window it waits for the window to open and starts counting again from there.
 */
export function nextOccurrence(rule: ScheduleRule, after: number, timeZone: string, previous?: number): number | undefined {
  const zone = validTimeZone(timeZone);
  if (rule.type === "cron") {
    const fields = parseCron(rule.expr);
    // Work for every hour of the day goes on through a repeated hour; work for certain hours runs once.
    return nextMatch(cronMatcher(fields), after, zone, { once: fields.hours.size < 24 });
  }
  if (rule.type === "calendar") return nextMatch(calendarMatcher(rule), after, zone, { once: true });
  const step = rule.minutes * MINUTE;
  let candidate = previous !== undefined && Number.isFinite(previous) ? previous : after;
  if (candidate <= after) candidate += Math.ceil((after - candidate + 1) / step) * step;
  if (!rule.window && !rule.days?.length) return candidate;
  return nextMatch(windowMatcher(rule), candidate, zone, { inclusive: true });
}

/** The next `count` runs from `after`, for previews and for checking how close together they come. */
export function upcomingOccurrences(rule: ScheduleRule, after: number, timeZone: string, count: number, first?: number): number[] {
  const list: number[] = [];
  let next = first ?? nextOccurrence(rule, after, timeZone);
  while (next !== undefined && list.length < count) {
    list.push(next);
    next = nextOccurrence(rule, next, timeZone, rule.type === "interval" ? next : undefined);
  }
  return list;
}

/** The shortest gap between consecutive runs over the next stretch, in minutes; plans set a lower limit on it. */
export function shortestGapMinutes(rule: ScheduleRule, timeZone: string, after = Date.now()): number | undefined {
  if (rule.type === "interval") return rule.minutes;
  const list = upcomingOccurrences(rule, after, timeZone, 48);
  let gap: number | undefined;
  for (let index = 1; index < list.length; index++) gap = Math.min(gap ?? Infinity, (list[index] - list[index - 1]) / MINUTE);
  return gap;
}

// ------------------------------------------------------------------ words

const KO_DAYS = ["일", "월", "화", "수", "목", "금", "토"];
const EN_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const weekdayLabel = (day: number, ko: boolean) => (ko ? KO_DAYS : EN_DAYS)[day] ?? "";

function daysWords(days: number[] | undefined, ko: boolean) {
  if (!days?.length || days.length === 7) return ko ? "매일" : "Every day";
  const key = [...days].sort().join(",");
  if (key === "1,2,3,4,5") return ko ? "평일" : "Weekdays";
  if (key === "0,6") return ko ? "주말" : "Weekends";
  return ko ? `매주 ${days.map(day => KO_DAYS[day]).join("·")}` : `Every ${days.map(day => EN_DAYS[day]).join(", ")}`;
}

export function minutesWords(minutes: number, ko: boolean) {
  if (minutes % 1440 === 0) return ko ? `${minutes / 1440}일` : `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return ko ? `${minutes / 60}시간` : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return ko ? `${minutes}분` : `${minutes} min`;
}

/** One line a person reads: "평일 09:00", "30분마다 · 09:00–18:00 · 평일", "매월 1일·말일 09:00", "cron 0 9 * * 1-5". */
export function describeRule(rule: ScheduleRule, ko: boolean): string {
  if (rule.type === "cron") return `cron ${rule.expr}`;
  if (rule.type === "calendar") {
    const times = rule.times.join(", ");
    if (rule.monthDays?.length) {
      const days = rule.monthDays.map(day => day === -1 ? (ko ? "말일" : "last day") : ko ? `${day}일` : String(day)).join(ko ? "·" : ", ");
      return ko ? `매월 ${days} ${times}` : `Monthly on ${days} at ${times}`;
    }
    return ko ? `${daysWords(rule.days, true)} ${times}` : `${daysWords(rule.days, false)} at ${times}`;
  }
  const every = ko ? `${minutesWords(rule.minutes, true)}마다` : `Every ${minutesWords(rule.minutes, false)}`;
  return [every, rule.window ? `${rule.window.start}–${rule.window.end}` : "", rule.days?.length ? daysWords(rule.days, ko) : ""].filter(Boolean).join(" · ");
}
