import assert from "node:assert/strict";
import test from "node:test";
import { describeRule, nextOccurrence, normalizeRule, parseCron, shortestGapMinutes, upcomingOccurrences } from "./rules.ts";

const seoul = "Asia/Seoul";
const iso = (value: number | undefined) => value === undefined ? undefined : new Date(value).toISOString();

test("calendar rules run at local times on the chosen days", () => {
  const rule = normalizeRule({ type: "calendar", times: ["9:00", "18:30"], days: [1, 2, 3, 4, 5] });
  assert.deepEqual(rule, { type: "calendar", times: ["09:00", "18:30"], days: [1, 2, 3, 4, 5] });
  // Friday 2026-12-25 19:00 KST → Monday 2026-12-28 09:00 KST (00:00 UTC).
  assert.equal(iso(nextOccurrence(rule, Date.parse("2026-12-25T10:00:00Z"), seoul)), "2026-12-28T00:00:00.000Z");
  // Monday 09:00 exactly is not "after" itself: the next one is 18:30 the same day.
  assert.equal(iso(nextOccurrence(rule, Date.parse("2026-12-28T00:00:00Z"), seoul)), "2026-12-28T09:30:00.000Z");
  assert.equal(describeRule(rule, true), "평일 09:00, 18:30");
});

test("month days include the last day of the month", () => {
  const rule = normalizeRule({ type: "calendar", times: ["08:00"], monthDays: [-1, 15] });
  const list = upcomingOccurrences(rule, Date.parse("2027-02-01T00:00:00Z"), "UTC", 3).map(iso);
  assert.deepEqual(list, ["2027-02-15T08:00:00.000Z", "2027-02-28T08:00:00.000Z", "2027-03-15T08:00:00.000Z"]);
  assert.equal(describeRule(rule, true), "매월 15일·말일 08:00");
});

test("cron expressions follow the standard fields and day OR rule", () => {
  assert.throws(() => parseCron("0 9 * *"));
  assert.throws(() => parseCron("61 * * * *"));
  const weekdays = normalizeRule({ type: "cron", expr: "30 7 * * mon-fri" });
  assert.equal(iso(nextOccurrence(weekdays, Date.parse("2026-12-26T00:00:00Z"), "UTC")), "2026-12-28T07:30:00.000Z");
  const either = normalizeRule({ type: "cron", expr: "0 0 13 * 5" });
  // 13th of the month OR any Friday: Friday 2027-01-01 comes first.
  assert.equal(iso(nextOccurrence(either, Date.parse("2026-12-28T00:00:00Z"), "UTC")), "2027-01-01T00:00:00.000Z");
  assert.equal(iso(nextOccurrence(normalizeRule({ type: "cron", expr: "*/15 * * * *" }), Date.parse("2026-12-28T00:07:00Z"), "UTC")), "2026-12-28T00:15:00.000Z");
  assert.equal(iso(nextOccurrence(normalizeRule({ type: "cron", expr: "@daily" }), Date.parse("2026-12-28T00:07:00Z"), seoul)), "2026-12-28T15:00:00.000Z");
});

test("intervals keep their rhythm and wait for their window", () => {
  const plain = normalizeRule({ type: "interval", minutes: 30 });
  assert.equal(iso(nextOccurrence(plain, Date.parse("2026-12-28T00:40:00Z"), "UTC", Date.parse("2026-12-28T00:00:00Z"))), "2026-12-28T01:00:00.000Z");
  const office = normalizeRule({ type: "interval", minutes: 60, window: { start: "09:00", end: "18:00" }, days: [1, 2, 3, 4, 5] });
  // Monday 17:00 KST ran; 18:00 is outside the window, so Tuesday 09:00 KST.
  assert.equal(iso(nextOccurrence(office, Date.parse("2026-12-28T08:00:00Z"), seoul, Date.parse("2026-12-28T08:00:00Z"))), "2026-12-29T00:00:00.000Z");
  // Friday evening → Monday morning.
  assert.equal(iso(nextOccurrence(office, Date.parse("2027-01-01T09:00:00Z"), seoul, Date.parse("2027-01-01T09:00:00Z"))), "2027-01-04T00:00:00.000Z");
  assert.equal(describeRule(office, true), "1시간마다 · 09:00–18:00 · 평일");
  const night = normalizeRule({ type: "interval", minutes: 120, window: { start: "22:00", end: "02:00" } });
  assert.equal(iso(nextOccurrence(night, Date.parse("2026-12-28T12:00:00Z"), "UTC", Date.parse("2026-12-28T12:00:00Z"))), "2026-12-28T22:00:00.000Z");
  assert.equal(iso(nextOccurrence(night, Date.parse("2026-12-29T00:00:00Z"), "UTC", Date.parse("2026-12-29T00:00:00Z"))), "2026-12-29T22:00:00.000Z");
});

test("daylight saving: a skipped local time does not run and the next day keeps the wall clock", () => {
  const rule = normalizeRule({ type: "calendar", times: ["02:30"] });
  // 2027-03-14 02:30 does not exist in New York; the run after 2027-03-13 07:30Z is 2027-03-15 02:30 EDT.
  assert.equal(iso(nextOccurrence(rule, Date.parse("2027-03-13T07:31:00Z"), "America/New_York")), "2027-03-15T06:30:00.000Z");
});

test("the shortest gap is what plan limits check", () => {
  assert.equal(shortestGapMinutes(normalizeRule({ type: "calendar", times: ["09:00", "09:10"] }), "UTC"), 10);
  assert.equal(shortestGapMinutes(normalizeRule({ type: "cron", expr: "*/5 * * * *" }), "UTC"), 5);
  assert.throws(() => normalizeRule({ type: "calendar", times: ["25:00"] }));
  assert.throws(() => normalizeRule({ type: "interval", minutes: 0 }));
});
