import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScheduleManager, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { dateKey, daysOffFor, isDayOff, scheduleDate } from "@/lib/recurrence";
import { audit } from "@/lib/security-log";
import { recalculateAlertsForStudents } from "@/lib/alerts";
import { allowedKinds, kindLabel, SESSION_KINDS } from "@/lib/session-kind";
import { ClashError, clashMessage, findClash } from "@/lib/schedule-conflicts";

// The group, the teacher and the room must be free at that time on that date,
// weekly courses' sessions included (lib/schedule-conflicts).
async function checkFree(input: z.infer<typeof sessionSchema>) {
  const others = await prisma.session.findMany({
    where: { date: scheduleDate(input.date), ...(input.id ? { id: { not: input.id } } : {}) },
    include: {
      class: { select: { name: true } },
      professor: { select: { name: true } },
    },
  });
  const candidate = {
    id: input.id,
    classId: input.classId,
    subgroup: input.subgroup ?? "",
    professorId: input.professorId,
    subjectId: input.subjectId,
    room: input.room || null,
    startTime: input.startTime,
    endTime: input.endTime || null,
  };
  const found = findClash(candidate, others);
  if (found) {
    const other = found.other;
    const day = new Date(`${input.date}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    throw new ClashError(
      clashMessage(found.reason, { ...other, className: other.class.name, subjectName: other.courseName, professorName: other.professor?.name }, day),
    );
  }
}

const sessionSchema = z.object({
  id: z.string().min(1).optional(),
  classId: z.string().min(1),
  professorId: z.string().min(1),
  subjectId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z
    .union([z.string().regex(/^\d{2}:\d{2}$/), z.literal("")])
    .optional(),
  room: z.string().trim().max(80).optional(),
  // "" = the whole class.
  subgroup: z.string().trim().max(20).optional(),
  // Cours, TD or TP: one the EE of the parcours plans hours for.
  kind: z.enum(SESSION_KINDS, { message: "Choisissez le type de séance : Cours, TD ou TP" }),
});

// A Cours / TD / TP the EE plans no hours for.
class KindError extends Error {
  constructor(kind: string) {
    super(`Pas de ${kindLabel(kind)} prévu pour cette matière dans le parcours (0 h dans l’élément d’enseignement).`);
  }
}

// A one-off session on a holiday is allowed (e.g. a make-up class), with a warning.
// Only the days off concerning the group's level count.
async function dayOffWarning(date: string, levelId: string | null) {
  const daysOff = await prisma.dayOff.findMany({
    where: { startDate: { lte: scheduleDate(date) }, endDate: { gte: scheduleDate(date) } },
    include: { levels: { select: { id: true } } },
  });
  const concerned = daysOff.filter(
    (item) => daysOffFor([{ startDate: "", endDate: "", levelIds: item.levels.map((level) => level.id) }], levelId).length,
  );
  const ranges = concerned.map((item) => ({ startDate: dateKey(item.startDate), endDate: dateKey(item.endDate) }));
  return isDayOff(date, ranges) ? `Attention : ${concerned[0].label} (jour non travaillé).` : null;
}

// Moving or deleting one occurrence of a weekly course: it must not come back
// at the next re-generation.
async function excludeOccurrence(weeklySlotId: string, date: Date) {
  const slot = await prisma.weeklySlot.findUnique({
    where: { id: weeklySlotId },
    select: { excludedDates: true },
  });
  if (!slot) return;
  const dates = new Set(slot.excludedDates.split(",").filter(Boolean));
  dates.add(dateKey(date));
  await prisma.weeklySlot.update({
    where: { id: weeklySlotId },
    data: { excludedDates: [...dates].sort().join(",") },
  });
}

async function resolveReferences(input: z.infer<typeof sessionSchema>) {
  const [cls, professor, subject] = await Promise.all([
    prisma.class.findUnique({ where: { id: input.classId } }),
    prisma.user.findFirst({
      where: {
        id: input.professorId,
        active: true,
        role: { in: ["PROF", "DEPARTMENT_HEAD"] },
      },
    }),
    prisma.subject.findFirst({
      where: { id: input.subjectId, active: true },
      include: { elements: { select: { parcoursId: true, hoursLecture: true, hoursTutorial: true, hoursLab: true } } },
    }),
  ]);
  if (!cls || !professor || !subject) throw new Error("INVALID_REFERENCE");
  if (!allowedKinds(subject.elements, cls.parcoursId).includes(input.kind)) throw new KindError(input.kind);
  return { cls, professor, subject };
}

export async function GET(req: Request) {
  try {
    await requireScheduleManager();
    const url = new URL(req.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const classId = url.searchParams.get("classId");
    const sessions = await prisma.session.findMany({
      where: {
        ...(from || to
          ? {
              date: {
                ...(from ? { gte: scheduleDate(from) } : {}),
                ...(to ? { lte: scheduleDate(to) } : {}),
              },
            }
          : {}),
        ...(classId ? { classId } : {}),
      },
      include: {
        class: { include: { level: true } },
        professor: { select: { id: true, name: true, email: true } },
        subject: true,
        _count: { select: { attendances: true } },
      },
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
      take: 500,
    });
    return NextResponse.json(sessions);
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
}

export async function POST(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const input = sessionSchema.parse(await req.json());
    const { cls, subject } = await resolveReferences(input);
    await checkFree(input);
    const session = await prisma.session.create({
      data: {
        classId: input.classId,
        professorId: input.professorId,
        subjectId: input.subjectId,
        courseName: subject.name,
        courseCode: subject.code,
        date: scheduleDate(input.date),
        startTime: input.startTime,
        endTime: input.endTime || null,
        room: input.room || null,
        subgroup: input.subgroup ?? "",
        kind: input.kind,
      },
    });
    // Actor = the logged-in user (never the request body); professorId = assigned teacher.
    await audit(actor, "schedule.create", { type: "session", id: session.id }, {
      classId: session.classId,
      professorId: session.professorId,
      selfAssigned: session.professorId === actor.id,
    }, req);
    return NextResponse.json(
      { ...session, warning: await dayOffWarning(input.date, cls.levelId) },
      { status: 201 },
    );
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    const message =
      error instanceof z.ZodError
        ? error.issues[0]?.message
        : error instanceof KindError || error instanceof ClashError
          ? error.message
          : "Séance invalide ou déjà existante";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const input = sessionSchema.parse(await req.json());
    if (!input.id) {
      return NextResponse.json({ error: "ID requis" }, { status: 400 });
    }
    const { cls, subject } = await resolveReferences(input);
    await checkFree(input);
    const before = await prisma.session.findUnique({
      where: { id: input.id },
      select: { weeklySlotId: true, date: true, kind: true, subjectId: true, attendances: { select: { studentId: true } } },
    });
    // An occurrence edited by hand leaves its weekly course (becomes one-off).
    if (before?.weeklySlotId) await excludeOccurrence(before.weeklySlotId, before.date);
    const session = await prisma.session.update({
      where: { id: input.id },
      data: {
        weeklySlotId: null,
        classId: input.classId,
        professorId: input.professorId,
        subjectId: input.subjectId,
        courseName: subject.name,
        courseCode: subject.code,
        date: scheduleDate(input.date),
        startTime: input.startTime,
        endTime: input.endTime || null,
        room: input.room || null,
        subgroup: input.subgroup ?? "",
        kind: input.kind,
      },
    });
    if (before?.attendances.length && (before.kind !== session.kind || before.subjectId !== session.subjectId)) {
      const studentIds = before.attendances.map((item) => item.studentId);
      for (const subjectId of new Set([before.subjectId, session.subjectId])) {
        if (subjectId) await recalculateAlertsForStudents(studentIds, subjectId);
      }
    }
    await audit(actor, "schedule.update", { type: "session", id: session.id }, {
      classId: session.classId,
      professorId: session.professorId,
      selfAssigned: session.professorId === actor.id,
    }, req);
    return NextResponse.json({ ...session, warning: await dayOffWarning(input.date, cls.levelId) });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    const message =
      error instanceof z.ZodError
        ? error.issues[0]?.message
        : error instanceof KindError || error instanceof ClashError
          ? error.message
          : "Modification impossible";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "ID requis" }, { status: 400 });
    const attendanceCount = await prisma.attendance.count({
      where: { sessionId: id },
    });
    if (attendanceCount) {
      return NextResponse.json(
        { error: "Impossible de supprimer une séance déjà pointée" },
        { status: 409 },
      );
    }
    const deleted = await prisma.session.delete({ where: { id } });
    if (deleted.weeklySlotId) await excludeOccurrence(deleted.weeklySlotId, deleted.date);
    await audit(actor, "schedule.delete", { type: "session", id }, undefined, req);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Suppression impossible" }, { status: 400 });
  }
}
