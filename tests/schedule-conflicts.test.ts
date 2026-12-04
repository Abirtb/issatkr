import assert from "node:assert/strict";
import test from "node:test";
import { clash, clashMessage, findClash, timesOverlap, weeksOverlap, type Booking } from "../src/lib/schedule-conflicts";

const course = (over: Partial<Booking> = {}): Booking => ({
  classId: "1ENR-1",
  subgroup: "",
  professorId: "prof-a",
  subjectId: "meca",
  room: "A12",
  startTime: "08:30",
  endTime: "10:00",
  ...over,
});

test("times: overlapping ranges clash, back-to-back ones do not", () => {
  assert.equal(timesOverlap(course(), course({ startTime: "09:00", endTime: "10:30" })), true);
  assert.equal(timesOverlap(course(), course({ startTime: "10:00", endTime: "11:30" })), false);
  assert.equal(timesOverlap(course(), course({ startTime: "07:00", endTime: "08:30" })), false);
  // No end time: only a course across that time, or starting then, clashes.
  assert.equal(timesOverlap(course({ endTime: null }), course({ startTime: "08:30", endTime: null })), true);
  assert.equal(timesOverlap(course({ startTime: "09:00", endTime: null }), course()), true);
  assert.equal(timesOverlap(course({ startTime: "10:15", endTime: null }), course()), false);
});

test("weeks: A/B alternation and 3/4-week courses only clash on shared weeks", () => {
  assert.equal(weeksOverlap(course(), course({ intervalWeeks: 2, weekOffset: 1 })), true);
  assert.equal(weeksOverlap(course({ intervalWeeks: 2, weekOffset: 0 }), course({ intervalWeeks: 2, weekOffset: 1 })), false);
  assert.equal(weeksOverlap(course({ intervalWeeks: 2, weekOffset: 0 }), course({ intervalWeeks: 4, weekOffset: 2 })), true);
  assert.equal(weeksOverlap(course({ intervalWeeks: 2, weekOffset: 0 }), course({ intervalWeeks: 4, weekOffset: 1 })), false);
  assert.equal(weeksOverlap(course({ intervalWeeks: 3, weekOffset: 1 }), course({ intervalWeeks: 2, weekOffset: 0 })), true);
});

test("group: the same group twice at the same time is refused", () => {
  const other = course({ professorId: "prof-b", subjectId: "elec", room: "B3" });
  assert.equal(clash(course(), other), "group");
  // Whole class against one of its sous-groupes.
  assert.equal(clash(course({ subgroup: "G1" }), other), "group");
  assert.equal(clash(course({ subgroup: "G1" }), course({ subgroup: "G1", professorId: "prof-b", room: "B3" })), "group");
  // G1 and G2 in parallel (two TP rooms): allowed.
  assert.equal(clash(course({ subgroup: "G1" }), course({ subgroup: "G2", professorId: "prof-b", room: "B3" })), null);
  // Different weeks (A / B): allowed.
  assert.equal(clash(course({ intervalWeeks: 2, weekOffset: 0 }), { ...other, intervalWeeks: 2, weekOffset: 1 }), null);
  // Another time of the day: allowed.
  assert.equal(clash(course(), { ...other, startTime: "10:15", endTime: "11:45" }), null);
});

test("teacher: two places at once is refused, a joint lecture to several groups is not", () => {
  assert.equal(clash(course(), course({ classId: "1ENR-2", subjectId: "elec", room: "B3" })), "teacher");
  assert.equal(clash(course(), course({ classId: "1ENR-2", startTime: "09:00", room: "B3" })), "teacher");
  assert.equal(clash(course(), course({ classId: "1ENR-2" })), null);
});

test("room: one room, two courses at the same time is refused", () => {
  assert.equal(clash(course(), course({ classId: "1ENR-2", professorId: "prof-b", room: " a12 " })), "room");
  assert.equal(clash(course(), course({ classId: "1ENR-2", professorId: "prof-b", room: "A13" })), null);
  assert.equal(clash(course({ room: null }), course({ classId: "1ENR-2", professorId: "prof-b", room: null })), null);
});

test("an edited course never clashes with itself", () => {
  assert.equal(clash(course({ id: "slot-1" }), course({ id: "slot-1" })), null);
  assert.equal(clash(course({ id: "slot-1" }), course({ id: "slot-2" })), "group");
});

test("findClash names the course already there", () => {
  const found = findClash(course(), [course({ classId: "x", professorId: "p", room: "Z" }), course({ professorId: "prof-b", room: "B3" })]);
  assert.equal(found?.reason, "group");
  const message = clashMessage("group", { ...found!.other, className: "1ENR-1", subjectName: "Électronique" }, "lundi");
  assert.match(message, /Le groupe 1ENR-1 a déjà « Électronique » \(1ENR-1\) le lundi 08:30–10:00/);
});
