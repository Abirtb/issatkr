// Turns the teachers' timetable PDF into weekly courses: groups → classes,
// teachers → accounts (created when missing), short matière names → EE of the
// group's parcours. `planTimetableImport` only reads (preview);
// `applyTimetableImport` writes.
import { hashPassword } from "./auth";
import { prisma } from "./db";
import { unusablePassword } from "./account-tokens";
import { groupYear } from "./group-subjects";
import { personKey } from "./parse-upload";
import { dateKey, occurrenceDates, parseExcluded, removeFutureSessions, scheduleDate, type DayOffRange } from "./recurrence";
import { allowedKinds, type SessionKind } from "./session-kind";
import { bestSubject, matchTokens } from "./subject-match";
import { splitIntoSubgroups, subgroupNumber } from "./subgroups";
import type { PdfTimetable } from "./timetable-pdf";

export const classKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
// One choice per (parcours, short name): the same EE everywhere in that parcours.
export const labelKey = (parcoursId: string | null, label: string) => `${parcoursId ?? "-"}|${matchTokens(label).join(" ")}`;

export type PlanRow = {
  teacher: string;
  teacherId: string | null; // null: account to create
  classId: string;
  className: string;
  subgroup: string;
  subjectId: string | null;
  subjectName: string;
  subjectLabel: string;
  labelKey: string;
  kind: SessionKind;
  weekday: number;
  startTime: string;
  endTime: string;
  room: string;
  intervalWeeks: number;
  weekOffset: number;
  marker: string;
};

export type UnmatchedLabel = {
  key: string;
  label: string;
  parcours: string;
  groups: string[];
  lines: number;
  candidates: { id: string; code: string; name: string }[];
};

export type TimetablePlan = {
  semester: number | null;
  rows: PlanRow[];
  newTeachers: { name: string; grade: string }[];
  unknownGroups: { group: string; lines: number }[];
  unmatched: UnmatchedLabel[];
  // Classes with TP sous-groupes in the file and no student assigned yet:
  // split alphabetically at import (G1, G2…).
  subgroupSplits: { classId: string; className: string; count: number; students: number }[];
  warnings: string[];
  problems: string[];
};

type Overrides = Record<string, string>; // labelKey → subjectId, or "" to skip

export async function planTimetableImport(parsed: PdfTimetable, overrides: Overrides = {}): Promise<TimetablePlan> {
  const [classes, users, subjects] = await Promise.all([
    prisma.class.findMany({
      select: { id: true, name: true, code: true, parcoursId: true, semester: true, levelId: true, level: { select: { code: true } }, parcours: { select: { code: true } } },
    }),
    prisma.user.findMany({ where: { role: { in: ["PROF", "DEPARTMENT_HEAD"] } }, select: { id: true, name: true } }),
    prisma.subject.findMany({
      where: { active: true },
      select: {
        id: true,
        code: true,
        name: true,
        elements: { select: { parcoursId: true, semester: true, hoursLecture: true, hoursTutorial: true, hoursLab: true } },
      },
    }),
  ]);
  const classByKey = new Map<string, (typeof classes)[number]>();
  for (const cls of classes) {
    classByKey.set(classKey(cls.name), cls);
    if (cls.code) classByKey.set(classKey(cls.code), cls);
  }
  const teacherByKey = new Map<string, string | null>();
  for (const user of users) {
    const key = personKey(user.name);
    // Two accounts with the same name: never guess.
    teacherByKey.set(key, teacherByKey.has(key) ? null : user.id);
  }
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));

  // EE of a class for the semester of the file (S1 of year 2 = semester 3…).
  const candidatesFor = (cls: (typeof classes)[number]) => {
    if (!cls.parcoursId) return [];
    const year = groupYear({ name: cls.name, levelId: cls.levelId, parcoursId: cls.parcoursId, semester: cls.semester, level: cls.level });
    const wanted = Number.isFinite(year) && parsed.semester ? 2 * year - (parsed.semester % 2) : null;
    const ofParcours = subjects.filter((subject) => subject.elements.some((element) => element.parcoursId === cls.parcoursId));
    const ofSemester = wanted
      ? ofParcours.filter((subject) => subject.elements.some((element) => element.parcoursId === cls.parcoursId && element.semester === wanted))
      : [];
    return ofSemester.length ? ofSemester : ofParcours;
  };

  const rows: PlanRow[] = [];
  const unknownGroups = new Map<string, number>();
  const unmatched = new Map<string, UnmatchedLabel>();
  const newTeachers = new Map<string, { name: string; grade: string }>();
  const warnings: string[] = [];
  const resolved = new Map<string, { id: string; name: string } | null>();

  for (const course of parsed.courses) {
    const key = personKey(course.teacher);
    const teacherId = teacherByKey.get(key) ?? null;
    if (!teacherId) newTeachers.set(key, { name: course.teacher, grade: course.grade });
    for (const target of course.groups) {
      const cls = classByKey.get(classKey(target.group));
      if (!cls) {
        unknownGroups.set(target.group, (unknownGroups.get(target.group) ?? 0) + 1);
        continue;
      }
      const lkey = labelKey(cls.parcoursId, course.subjectLabel);
      let subject: { id: string; name: string } | null | undefined;
      if (lkey in overrides) {
        const chosen = overrides[lkey] ? subjectById.get(overrides[lkey]) : undefined;
        subject = chosen ? { id: chosen.id, name: chosen.name } : null;
      } else {
        if (!resolved.has(lkey)) resolved.set(lkey, bestSubject(course.subjectLabel, candidatesFor(cls)));
        subject = resolved.get(lkey);
        if (!subject) {
          const entry = unmatched.get(lkey) ?? {
            key: lkey,
            label: course.subjectLabel,
            parcours: cls.parcours?.code ?? "sans parcours",
            groups: [],
            lines: 0,
            candidates: (candidatesFor(cls).length ? candidatesFor(cls) : subjects).map(({ id, code, name }) => ({ id, code, name })),
          };
          if (!entry.groups.includes(cls.name)) entry.groups.push(cls.name);
          entry.lines++;
          unmatched.set(lkey, entry);
        }
      }
      if (subject === null && lkey in overrides) continue; // skipped on purpose
      const full = subject ? subjectById.get(subject.id) : undefined;
      if (full && !allowedKinds(full.elements, cls.parcoursId).includes(course.kind)) {
        warnings.push(`${cls.name} · ${full.name} : ${course.kind === "COURS" ? "Cours" : course.kind} sans heures prévues dans l’EE (${course.teacher})`);
      }
      rows.push({
        teacher: course.teacher,
        teacherId,
        classId: cls.id,
        className: cls.name,
        subgroup: target.subgroup,
        subjectId: subject?.id ?? null,
        subjectName: subject?.name ?? "",
        subjectLabel: course.subjectLabel,
        labelKey: lkey,
        kind: course.kind,
        weekday: course.weekday,
        startTime: course.startTime,
        endTime: course.endTime,
        room: course.room,
        intervalWeeks: course.intervalWeeks,
        weekOffset: course.weekOffset,
        marker: course.marker,
      });
    }
  }

  // The same course on two teachers' pages (co-teaching): one course, first teacher.
  const seen = new Map<string, string>();
  const unique = rows.filter((row) => {
    const key = [row.classId, row.subgroup, row.subjectLabel, row.kind, row.weekday, row.startTime, row.intervalWeeks, row.weekOffset].join("|");
    const first = seen.get(key);
    if (first !== undefined) {
      if (first !== row.teacher) warnings.push(`${row.className} · ${row.subjectLabel} (${row.startTime}) aussi chez ${row.teacher} : gardé avec ${first}`);
      return false;
    }
    seen.set(key, row.teacher);
    return true;
  });

  // Sous-groupes needed per class (a "_1" alone still means at least 2).
  const needed = new Map<string, number>();
  for (const row of unique) {
    const number = subgroupNumber(row.subgroup);
    if (number) needed.set(row.classId, Math.max(needed.get(row.classId) ?? 2, number));
  }
  const counts = await prisma.student.groupBy({
    by: ["classId"],
    where: { classId: { in: [...needed.keys()] }, active: true },
    _count: { _all: true },
  });
  const assigned = new Set(
    (
      await prisma.student.findMany({
        where: { classId: { in: [...needed.keys()] }, active: true, subgroup: { not: "" } },
        select: { classId: true },
        distinct: ["classId"],
      })
    ).map((student) => student.classId),
  );
  const subgroupSplits = [...needed]
    .filter(([classId]) => !assigned.has(classId))
    .map(([classId, count]) => ({
      classId,
      className: classes.find((cls) => cls.id === classId)?.name ?? "",
      count,
      students: counts.find((entry) => entry.classId === classId)?._count._all ?? 0,
    }))
    .filter((split) => split.students > 0)
    .sort((a, b) => a.className.localeCompare(b.className));

  return {
    semester: parsed.semester,
    subgroupSplits,
    rows: unique,
    newTeachers: [...newTeachers.values()],
    unknownGroups: [...unknownGroups].map(([group, lines]) => ({ group, lines })).sort((a, b) => a.group.localeCompare(b.group)),
    unmatched: [...unmatched.values()].sort((a, b) => a.parcours.localeCompare(b.parcours) || a.label.localeCompare(b.label)),
    warnings,
    problems: parsed.problems,
  };
}

export type ImportResult = {
  teachersCreated: number;
  courses: number;
  sessions: number;
  replaced: number;
  skipped: number;
  classesSplit: number;
};

// Writes the plan: missing teachers, weekly courses and their sessions from
// today to the end of the period. With `replace`, the period's weekly courses
// of the groups in the file are stopped first (their past or marked sessions stay).
export async function applyTimetableImport(plan: TimetablePlan, periodId: string, replace: boolean): Promise<ImportResult> {
  const rows = plan.rows.filter((row) => row.subjectId);
  const period = await prisma.academicPeriod.findUniqueOrThrow({ where: { id: periodId } });
  const placeholderHash = await hashPassword(unusablePassword());
  const today = dateKey(new Date());
  const daysOff: DayOffRange[] = (await prisma.dayOff.findMany()).map((item) => ({ startDate: dateKey(item.startDate), endDate: dateKey(item.endDate) }));
  const subjectIds = [...new Set(rows.map((row) => row.subjectId!))];
  const subjects = new Map(
    (await prisma.subject.findMany({ where: { id: { in: subjectIds } }, select: { id: true, name: true, code: true } })).map((s) => [s.id, s]),
  );
  const classIds = [...new Set(rows.map((row) => row.classId))];

  return prisma.$transaction(
    async (tx) => {
      // Teachers missing from the platform (no e-mail, invitation later).
      const teacherIds = new Map<string, string>();
      let teachersCreated = 0;
      for (const row of rows) {
        if (row.teacherId) teacherIds.set(personKey(row.teacher), row.teacherId);
      }
      // Accounts created since the preview (another import): never twice.
      for (const user of await tx.user.findMany({ where: { role: { in: ["PROF", "DEPARTMENT_HEAD"] } }, select: { id: true, name: true } })) {
        const key = personKey(user.name);
        if (!teacherIds.has(key)) teacherIds.set(key, user.id);
      }
      for (const teacher of plan.newTeachers) {
        const key = personKey(teacher.name);
        if (teacherIds.has(key) || !rows.some((row) => personKey(row.teacher) === key)) continue;
        const user = await tx.user.create({
          data: { name: teacher.name, grade: teacher.grade || null, password: placeholderHash, role: "PROF", awaitingActivation: true },
          select: { id: true },
        });
        teacherIds.set(key, user.id);
        teachersCreated++;
      }

      // TP sous-groupes: each class with none assigned yet is split in
      // alphabetical order (a split made by hand is kept).
      let classesSplit = 0;
      for (const split of plan.subgroupSplits) {
        const already = await tx.student.count({ where: { classId: split.classId, active: true, subgroup: { not: "" } } });
        if (already) continue;
        await splitIntoSubgroups(tx, split.classId, split.count);
        classesSplit++;
      }

      let replaced = 0;
      const existing = await tx.weeklySlot.findMany({
        where: { periodId, classId: { in: classIds } },
        select: { id: true, classId: true, subjectId: true, weekday: true, startTime: true, subgroup: true, intervalWeeks: true, weekOffset: true },
      });
      const existingKeys = new Set<string>();
      if (replace && existing.length) {
        const ids = existing.map((slot) => slot.id);
        await removeFutureSessions(tx, { weeklySlotId: { in: ids } });
        replaced = (await tx.weeklySlot.deleteMany({ where: { id: { in: ids } } })).count;
      } else {
        for (const slot of existing) {
          existingKeys.add([slot.classId, slot.subjectId, slot.weekday, slot.startTime, slot.subgroup, slot.intervalWeeks, slot.weekOffset].join("|"));
        }
      }

      // Sessions already planned (one-off ones included): never duplicated.
      const taken = new Set(
        (
          await tx.session.findMany({
            where: { classId: { in: classIds }, date: { gte: period.startDate, lte: period.endDate } },
            select: { classId: true, courseName: true, date: true, startTime: true, subgroup: true },
          })
        ).map((session) => [session.classId, session.courseName, dateKey(session.date), session.startTime, session.subgroup].join("|")),
      );

      let courses = 0;
      let sessions = 0;
      let skipped = 0;
      for (const row of rows) {
        const key = [row.classId, row.subjectId, row.weekday, row.startTime, row.subgroup, row.intervalWeeks, row.weekOffset].join("|");
        if (existingKeys.has(key)) {
          skipped++;
          continue;
        }
        existingKeys.add(key);
        const subject = subjects.get(row.subjectId!)!;
        const slot = await tx.weeklySlot.create({
          data: {
            periodId,
            classId: row.classId,
            subjectId: subject.id,
            professorId: teacherIds.get(personKey(row.teacher)) ?? null,
            weekday: row.weekday,
            startTime: row.startTime,
            endTime: row.endTime,
            room: row.room || null,
            subgroup: row.subgroup,
            kind: row.kind,
            intervalWeeks: row.intervalWeeks,
            weekOffset: row.weekOffset,
          },
          select: { id: true, professorId: true },
        });
        courses++;
        const dates = occurrenceDates(
          { startDate: dateKey(period.startDate), endDate: dateKey(period.endDate) },
          row.weekday,
          daysOff,
          parseExcluded(""),
          today,
          row.intervalWeeks,
          row.weekOffset,
        ).filter((date) => {
          const sessionKey = [row.classId, subject.name, date, row.startTime, row.subgroup].join("|");
          if (taken.has(sessionKey)) return false;
          taken.add(sessionKey);
          return true;
        });
        if (dates.length) {
          await tx.session.createMany({
            data: dates.map((date) => ({
              classId: row.classId,
              subjectId: subject.id,
              professorId: slot.professorId,
              courseName: subject.name,
              courseCode: subject.code,
              date: scheduleDate(date),
              startTime: row.startTime,
              endTime: row.endTime,
              room: row.room || null,
              subgroup: row.subgroup,
              kind: row.kind,
              weeklySlotId: slot.id,
            })),
          });
          sessions += dates.length;
        }
      }
      return { teachersCreated, courses, sessions, replaced, skipped, classesSplit };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
