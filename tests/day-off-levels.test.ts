import assert from "node:assert/strict";
import test from "node:test";
import { daysOffFor, occurrenceDates } from "../src/lib/recurrence";

const holiday = { startDate: "2026-03-20", endDate: "2026-03-20" };
// DS week of the licence only: the master levels keep their courses.
const dsWeek = { startDate: "2026-03-09", endDate: "2026-03-14", levelIds: ["L1", "L2", "L3"] };
const daysOff = [holiday, dsWeek];

test("a day off for every level concerns every group, with or without a level", () => {
  assert.deepEqual(daysOffFor([holiday], "M1"), [holiday]);
  assert.deepEqual(daysOffFor([holiday], null), [holiday]);
  assert.deepEqual(daysOffFor([{ ...holiday, levelIds: [] }], "M1").length, 1);
});

test("a day off for some levels only concerns those levels", () => {
  assert.deepEqual(daysOffFor(daysOff, "L2"), daysOff);
  assert.deepEqual(daysOffFor(daysOff, "M1"), [holiday]);
  // A group without a level only follows the days off of every level.
  assert.deepEqual(daysOffFor(daysOff, null), [holiday]);
});

test("weekly sessions: the licence skips its DS week, the master keeps it", () => {
  const period = { startDate: "2026-03-02", endDate: "2026-03-27" };
  const tuesdays = (levelId: string) => occurrenceDates(period, 2, daysOffFor(daysOff, levelId), new Set(), "2026-03-01");
  assert.deepEqual(tuesdays("L1"), ["2026-03-03", "2026-03-17", "2026-03-24"]);
  assert.deepEqual(tuesdays("M1"), ["2026-03-03", "2026-03-10", "2026-03-17", "2026-03-24"]);
  const fridays = occurrenceDates(period, 5, daysOffFor(daysOff, "M1"), new Set(), "2026-03-01");
  assert.deepEqual(fridays, ["2026-03-06", "2026-03-13", "2026-03-27"]);
});
