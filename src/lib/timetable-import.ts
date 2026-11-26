// Turns the teachers' timetable PDF into weekly courses, linked only to what
// already exists: groups → classes, teachers → their accounts, short matière
// names → EE of the group's parcours. Nothing else is created or changed (no
// teacher, class, matière or student). `planTimetableImport` only reads
// (preview); `applyTimetableImport` writes the courses and their sessions.
import { prisma } from "./db";
import { groupYear } from "./group-subjects";
import { personKey } from "./parse-upload";
import { dateKey, daysOffFor, loadDaysOff, occurrenceDates, parseExcluded, removeFutureSessions, scheduleDate } from "./recurrence";
import { allowedKinds, type SessionKind } from "./session-kind";
import { bestSubject, matchTokens } from "./subject-match";
import type { PdfTimetable } from "./timetable-pdf";
import { clashMessage, findClash, type Named } from "./schedule-conflicts";

export const classKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
// One choice per (parcours, short name): the same EE everywhere in that parcours.
export const labelKey = (parcoursId: string | null, label: string) => `${parcoursId ?? "-"}|${matchTokens(label).join(" ")}`;
// Choice of account for a teacher name of the PDF.
export const teacherKey = (name: string) => `teacher|${personKey(name)}`;

export type PlanRow = {
  teacher: string;
  teacherId: string | null; // null: no account found (course not imported)
  classId: string;
  className: string;
  level: string; // level code of the group (L1, L2…)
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

// One short matière name of the PDF, per parcours: the EE it is linked to
// (found automatically or chosen), among the matières of the group's level.
export type MatiereChoice = {
  key: string;
  label: string;
  parcours: string;
  level: string;
  groups: string[];
  lines: number;
  candidates: { id: string; code: string; name: string }[];
  subjectId: string; // "" = none yet
  auto: boolean; // found automatically (not chosen by hand)
  skipped: boolean; // « Ne pas importer »
};

export type TimetablePlan = {
  semester: number | null;
  rows: PlanRow[];
  // Names of the PDF without an account on the platform: to link by hand.
  unknownTeachers: { key: string; name: string; lines: number }[];
  teachers: { id: string; name: string }[];
  unknownGroups: { group: string; lines: number }[];
  matieres: MatiereChoice[];
  warnings: string[];
  problems: string[];
};

// labelKey → subjectId, teacherKey → userId; "" = do not import.
type Overrides = Record<string, string>;

export async function planTimetableImport(parsed: PdfTimetable, overrides: Overrides = {}): Promise<TimetablePlan> {
  const [classes, users, subjects] = await Promise.all([
    prisma.class.findMany({
      select: {
        id: true,
        name: true,
        code: true,
        parcoursId: true,
        semester: true,
        levelId: true,
        level: { select: { code: true } },
        parcours: { select: { code: true } },
      },
    }),
    prisma.user.findMany({
      where: { role: { in: ["PROF", "DEPARTMENT_HEAD"] }, active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.subject.findMany({
      where: { active: true },
      select: {
        id: true,
        code: true,
        name: true,
        elements: { select: { parcoursId: true, semester: true, hoursLecture: true, hoursTutorial: true, hoursLab: true } },
        curricula: { select: { levelId: true } },
      },
      orderBy: { name: "asc" },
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
  const userIds = new Set(users.map((user) => user.id));

  // Matières of the group's level only: the EE of its parcours for its year
  // (the semester of the file first: S1 of year 2 = semester 3…), else its
  // programme (level). Never the whole catalogue.
  const levelSubjects = new Map<string, { semester: typeof subjects; level: typeof subjects }>();
  const candidatesFor = (cls: (typeof classes)[number]) => {
    const cached = levelSubjects.get(cls.id);
    if (cached) return cached;
    const year = groupYear({ name: cls.name, levelId: cls.levelId, parcoursId: cls.parcoursId, semester: cls.semester, level: cls.level });
    const wanted = Number.isFinite(year) && parsed.semester ? 2 * year - (parsed.semester % 2) : null;
    const ofYear = subjects.filter((subject) =>
      subject.elements.some(
        (element) => element.parcoursId === cls.parcoursId && (!Number.isFinite(year) || Math.ceil(element.semester / 2) === year),
      ),
    );
    const ofSemester = ofYear.filter((subject) =>
      subject.elements.some((element) => element.parcoursId === cls.parcoursId && element.semester === wanted),
    );
    const ofProgramme = cls.levelId ? subjects.filter((subject) => subject.curricula.some((entry) => entry.levelId === cls.levelId)) : [];
    const level = [...new Set([...ofSemester, ...ofYear, ...ofProgramme])];
    const result = { semester: ofSemester.length ? ofSemester : level, level };
    levelSubjects.set(cls.id, result);
    return result;
  };

  const rows: PlanRow[] = [];
  const unknownGroups = new Map<string, number>();
  const matieres = new Map<string, MatiereChoice>();
  const unknownTeachers = new Map<string, { key: string; name: string; lines: number }>();
  const warnings: string[] = [];
  const resolved = new Map<string, { id: string; name: string } | null>();

  for (const course of parsed.courses) {
    const tkey = teacherKey(course.teacher);
    let teacherId: string | null;
    if (tkey in overrides) {
      teacherId = userIds.has(overrides[tkey]) ? overrides[tkey] : null;
      if (!teacherId) continue; // "do not import" for this teacher
    } else {
      teacherId = teacherByKey.get(personKey(course.teacher)) ?? null;
      if (!teacherId) {
        const entry = unknownTeachers.get(tkey) ?? { key: tkey, name: course.teacher, lines: 0 };
        entry.lines += course.groups.length;
        unknownTeachers.set(tkey, entry);
      }
    }
    for (const target of course.groups) {
      const cls = classByKey.get(classKey(target.group));
      if (!cls) {
        unknownGroups.set(target.group, (unknownGroups.get(target.group) ?? 0) + 1);
        continue;
      }
      const lkey = labelKey(cls.parcoursId, course.subjectLabel);
      const candidates = candidatesFor(cls);
      if (!resolved.has(lkey)) {
        const found = bestSubject(course.subjectLabel, candidates.semester) ?? bestSubject(course.subjectLabel, candidates.level);
        resolved.set(lkey, found ? { id: found.id, name: found.name } : null);
      }
      const automatic = resolved.get(lkey) ?? null;
      const chosenId = lkey in overrides ? overrides[lkey] : undefined;
      const chosen = chosenId ? subjectById.get(chosenId) : undefined;
      const subject = chosenId === undefined ? automatic : chosen ? { id: chosen.id, name: chosen.name } : null;
      const entry = matieres.get(lkey) ?? {
        key: lkey,
        label: course.subjectLabel,
        parcours: cls.parcours?.code ?? "sans parcours",
        level: cls.level?.code ?? "",
        groups: [],
        lines: 0,
        candidates: candidates.level.map(({ id, code, name }) => ({ id, code, name })),
        subjectId: subject?.id ?? "",
        auto: chosenId === undefined && Boolean(automatic),
        skipped: chosenId === "",
      };
      if (!entry.groups.includes(cls.name)) entry.groups.push(cls.name);
      entry.lines++;
      matieres.set(lkey, entry);
      if (chosenId === "") continue; // « Ne pas importer »
      const full = subject ? subjectById.get(subject.id) : undefined;
      if (full && !allowedKinds(full.elements, cls.parcoursId).includes(course.kind)) {
        warnings.push(`${cls.name} · ${full.name} : ${course.kind === "COURS" ? "Cours" : course.kind} sans heures prévues dans l’EE (${course.teacher})`);
      }
      rows.push({
        teacher: course.teacher,
        teacherId,
        classId: cls.id,
        className: cls.name,
        level: cls.level?.code ?? "",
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

  return {
    semester: parsed.semester,
    rows: unique,
    unknownTeachers: [...unknownTeachers.values()].sort((a, b) => a.name.localeCompare(b.name, "fr")),
    teachers: users.map(({ id, name }) => ({ id, name })),
    unknownGroups: [...unknownGroups].map(([group, lines]) => ({ group, lines })).sort((a, b) => a.group.localeCompare(b.group)),
    // Still to choose first, then by level and name.
    matieres: [...matieres.values()].sort(
      (a, b) =>
        Number(Boolean(a.subjectId) || a.skipped) - Number(Boolean(b.subjectId) || b.skipped) ||
        a.level.localeCompare(b.level) ||
        a.parcours.localeCompare(b.parcours) ||
        a.label.localeCompare(b.label, "fr"),
    ),
    warnings,
    problems: parsed.problems,
  };
}

export type ImportResult = {
  courses: number;
  sessions: number;
  replaced: number;
  skipped: number;
  // Lines left out: no matière chosen or no teacher account.
  notImported: number;
  // Lines left out because the group, the teacher or the room is already booked.
  conflicts: string[];
};

const WEEKDAYS = ["", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

// Writes the plan: weekly courses and their sessions from today to the end of
// the period, only for lines linked to a teacher and a matière. With `replace`, the period's weekly courses
// of the groups in the file are stopped first (their past or marked sessions stay).
export async function applyTimetableImport(plan: TimetablePlan, periodId: string, replace: boolean): Promise<ImportResult> {
  const rows = plan.rows.filter((row) => row.subjectId && row.teacherId);
  const period = await prisma.academicPeriod.findUniqueOrThrow({ where: { id: periodId } });
  const today = dateKey(new Date());
  const daysOff = await loadDaysOff(prisma);
  const subjectIds = [...new Set(rows.map((row) => row.subjectId!))];
  const subjects = new Map(
    (await prisma.subject.findMany({ where: { id: { in: subjectIds } }, select: { id: true, name: true, code: true } })).map((s) => [s.id, s]),
  );
  const classIds = [...new Set(rows.map((row) => row.classId))];
  // Days off concerning each group's level only.
  const levelOf = new Map(
    (await prisma.class.findMany({ where: { id: { in: classIds } }, select: { id: true, levelId: true } })).map((cls) => [cls.id, cls.levelId]),
  );

  return prisma.$transaction(
    async (tx) => {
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

      // Courses of the period already booked (all groups, for teachers and
      // rooms too): a line that clashes with one is left out (lib/schedule-conflicts).
      const booked: (Named & { weekday: number })[] = (
        await tx.weeklySlot.findMany({
          where: { periodId },
          include: { class: { select: { name: true } }, subject: { select: { name: true } }, professor: { select: { name: true } } },
        })
      ).map((slot) => ({ ...slot, className: slot.class.name, subjectName: slot.subject.name, professorName: slot.professor?.name }));
      const conflicts: string[] = [];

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
        const candidate: Named = {
          classId: row.classId,
          subgroup: row.subgroup,
          professorId: row.teacherId,
          subjectId: subject.id,
          room: row.room || null,
          startTime: row.startTime,
          endTime: row.endTime,
          intervalWeeks: row.intervalWeeks,
          weekOffset: row.weekOffset,
          className: row.className,
          subjectName: subject.name,
          professorName: row.teacher,
        };
        const found = findClash(
          candidate,
          booked.filter((slot) => slot.weekday === row.weekday),
        );
        if (found) {
          conflicts.push(`${row.teacher} · ${row.className}${row.subgroup ? ` ${row.subgroup}` : ""} · ${subject.name} : ${clashMessage(found.reason, found.other, WEEKDAYS[row.weekday])}`);
          continue;
        }
        booked.push({ ...candidate, weekday: row.weekday });
        const slot = await tx.weeklySlot.create({
          data: {
            periodId,
            classId: row.classId,
            subjectId: subject.id,
            professorId: row.teacherId,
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
          daysOffFor(daysOff, levelOf.get(row.classId)),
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
      return { courses, sessions, replaced, skipped, notImported: plan.rows.length - rows.length, conflicts };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
