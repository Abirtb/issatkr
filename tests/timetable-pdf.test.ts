import assert from "node:assert/strict";
import test from "node:test";
import { cleanRoom, parseGroups } from "../src/lib/timetable-pdf";
import { bestSubject, subjectScore } from "../src/lib/subject-match";
import { classKey } from "../src/lib/timetable-import";

test("timetable PDF: group codes and sous-groupes", () => {
  assert.deepEqual(parseGroups("1EEA2"), [{ group: "1EEA2", subgroup: "" }]);
  assert.deepEqual(parseGroups("SG1ISI5_1"), [{ group: "1ISI5", subgroup: "G1" }]);
  // Both sous-groupes together = the whole group.
  assert.deepEqual(parseGroups("SG1EEA5_1,SG1EEA5_2"), [{ group: "1EEA5", subgroup: "" }]);
  assert.deepEqual(parseGroups("1ISI1,1ISI2,1ISI3").map((g) => g.group), ["1ISI1", "1ISI2", "1ISI3"]);
  assert.deepEqual(parseGroups("SG3EEA-SE1_2"), [{ group: "3EEA-SE1", subgroup: "G2" }]);
});

test("timetable PDF: letter-spaced room names", () => {
  assert.equal(cleanRoom("LAB IN F8"), "LAB INF8");
  assert.equal(cleanRoom("AMPH C hiheb Lbib"), "AMPH Chiheb Lbib");
  assert.equal(cleanRoom("LAB Asser & R égulation"), "LAB Asser & Régulation");
  assert.equal(cleanRoom("Salle 25"), "Salle 25");
  assert.equal(cleanRoom("LAB C N D & Metr"), "LAB CND & Metr");
});

test("timetable PDF: group names match class names whatever the separator", () => {
  assert.equal(classKey("2GM.2"), classKey("2GM-2"));
  assert.equal(classKey("1ENR1"), classKey("1ENR-1"));
});

test("short matière names match the EE", () => {
  const ee = [
    { name: "Électrostatique et magnétostatique" },
    { name: "Électricité et électronique" },
    { name: "Mécanique des fluides" },
    { name: "Analyse 1" },
    { name: "Analyse 2" },
    { name: "Architecture des ordinateurs" },
  ];
  assert.equal(bestSubject("électrosta & magnéto", ee)?.name, "Électrostatique et magnétostatique");
  assert.equal(bestSubject("électric-électron", ee)?.name, "Électricité et électronique");
  assert.equal(bestSubject("Méca des Fluides", ee)?.name, "Mécanique des fluides");
  assert.equal(bestSubject("Arch.ord", ee)?.name, "Architecture des ordinateurs");
  // Numbers must agree (no number = part 1); an unclear label is left for the admin to choose.
  assert.equal(bestSubject("Analyse 2", ee)?.name, "Analyse 2");
  assert.equal(bestSubject("Analyse", ee)?.name, "Analyse 1");
  assert.equal(bestSubject("Thermodynamique", ee), null);
  assert.ok(subjectScore("MSF", "Mécanique des solides et fluides") >= 1);
});
