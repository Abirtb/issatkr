import { NextResponse } from "next/server";
import { requireSession, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit, logServerError } from "@/lib/security-log";
import { canAccessSession } from "@/lib/access";
import { z } from "zod";
import { recalculateAlertsForStudents } from "@/lib/alerts";
import { sendPendingNotifications } from "@/lib/mail";
import { getAttendanceWindow } from "@/lib/attendance-window";
import { isExempt } from "@/lib/student-status";
import { getAllowedNetworks } from "@/lib/settings";
import { ipAllowed } from "@/lib/network";
import { clientIp } from "@/lib/rate-limit";

// Teachers take the roll call at the fac only: on one of the networks set in
// Paramètres (none set: anywhere). Administrators are not restricted.
async function onFacNetwork(req: Request, role: string) {
  return role === "ADMIN" || ipAllowed(clientIp(req), await getAllowedNetworks());
}
// A sub-group session (G1…) lists its students. While nobody in the class is
// assigned to that sub-group yet, the whole class, so the roll call stays possible.
async function subgroupFilter(classId: string, subgroup: string) {
  if (!subgroup) return {};
  const assigned = await prisma.student.count({ where: { classId, active: true, subgroup } });
  return assigned ? { subgroup } : {};
}

const OFF_NETWORK =
  "Appel impossible hors de la faculté : connectez-vous au WiFi de la faculté puis réessayez.";

const marksSchema = z.object({
  marks: z
    .array(z.object({ studentId: z.string().min(1), present: z.boolean() }))
    .min(1)
    .max(500),
});

export async function GET(
  req: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const user = await requireSession();
    const { sessionId } = await params;
    const access = await canAccessSession(user, sessionId);
    if (!access.exists) {
      return NextResponse.json({ error: "Introuvable" }, { status: 404 });
    }
    if (!access.allowed) {
      return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
    }
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        class: { select: { id: true, name: true, code: true } },
        attendances: { select: { studentId: true, present: true } },
      },
    });
    if (!session) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

    // A sub-group session (TP1…) lists only the students of that sub-group.
    const students = await prisma.student.findMany({
      where: { classId: session.classId, active: true, ...(await subgroupFilter(session.classId, session.subgroup)) },
      select: { id: true, matricule: true, firstName: true, lastName: true, status: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    });

    const map = Object.fromEntries(session.attendances.map((a) => [a.studentId, a]));
    const rows = students.map((s) => ({
      student: s,
      attendance: map[s.id] ?? null,
    }));

    const window = getAttendanceWindow(session.date, session.startTime, session.endTime);
    return NextResponse.json({
      session,
      rows,
      window,
      serverNow: new Date(),
      bypassWindow: user.role === "ADMIN",
      offNetwork: !(await onFacNetwork(req, user.role)),
    });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const user = await requireSession();
    const { sessionId } = await params;
    const { marks } = marksSchema.parse(await req.json());

    const access = await canAccessSession(user, sessionId);
    if (!access.exists) {
      return NextResponse.json({ error: "Introuvable" }, { status: 404 });
    }
    if (!access.allowed) {
      return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
    }

    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { classId: true, subjectId: true, date: true, startTime: true, endTime: true, subgroup: true },
    });
    if (!session) {
      return NextResponse.json({ error: "Introuvable" }, { status: 404 });
    }
    if (!(await onFacNetwork(req, user.role))) {
      return NextResponse.json({ error: OFF_NETWORK }, { status: 403 });
    }
    if (user.role !== "ADMIN") {
      const window = getAttendanceWindow(session.date, session.startTime, session.endTime);
      if (window?.state !== "open") {
        return NextResponse.json(
          {
            error:
              window?.state === "upcoming"
                ? "L’appel n’est pas encore ouvert pour cette séance."
                : "L’appel est fermé : la séance est terminée. Contactez l’administration.",
          },
          { status: 409 },
        );
      }
    }

    const uniqueStudentIds = [...new Set(marks.map((mark) => mark.studentId))];
    const validStudents = await prisma.student.findMany({
      where: {
        id: { in: uniqueStudentIds },
        classId: session.classId,
        active: true,
        ...(await subgroupFilter(session.classId, session.subgroup)),
      },
      select: { id: true, status: true },
    });
    // Dispensé (statut D): always recorded present, whatever was sent.
    const exempt = new Set(validStudents.filter((student) => isExempt(student.status)).map((student) => student.id));
    if (
      validStudents.length !== uniqueStudentIds.length ||
      uniqueStudentIds.length !== marks.length
    ) {
      return NextResponse.json(
        { error: "Liste d’étudiants invalide pour cette classe" },
        { status: 400 },
      );
    }

    await prisma.$transaction([
      ...marks
        .map((m) => (exempt.has(m.studentId) ? { ...m, present: true } : m))
        .map((m) =>
        prisma.attendance.upsert({
        where: {
          studentId_sessionId: { studentId: m.studentId, sessionId },
        },
        create: {
          studentId: m.studentId,
          sessionId,
          present: m.present,
        },
          update: {
            present: m.present,
            ...(m.present ? { justification: null } : {}),
          },
        }),
      ),
      prisma.session.update({
        where: { id: sessionId },
        data: { finalizedAt: new Date() },
      }),
    ]);
    if (session.subjectId) {
      const notifications = await recalculateAlertsForStudents(
        uniqueStudentIds,
        session.subjectId,
      );
      if (notifications.length) {
        await sendPendingNotifications(Math.min(notifications.length, 10));
      }
    }

    await audit(user, "attendance.record", { type: "session", id: sessionId }, { marks: marks.length, absent: marks.filter((m) => !m.present).length }, req);
    return NextResponse.json({ ok: true, count: marks.length });
  } catch (e) {
    const denied = authFailure(e);
    if (denied) return denied;
    logServerError("sessions.save", e);
    return NextResponse.json({ error: "Enregistrement échoué" }, { status: 400 });
  }
}
