import { NextResponse } from "next/server";
import { requireAdmin, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { timetablePdfImportEnabled } from "@/lib/features";
import { MAX_IMPORT_BYTES } from "@/lib/parse-upload";
import { throttleUser } from "@/lib/rate-limit";
import { audit, logServerError } from "@/lib/security-log";
import { applyTimetableImport, planTimetableImport } from "@/lib/timetable-import";
import { parseTimetablePdf } from "@/lib/timetable-pdf";
import { hasExpectedSignature } from "@/lib/upload-signature";

// Teachers' timetable PDF (one page per teacher) → weekly courses of a
// semester, linked to the existing teachers, classes and matières.
// mode=preview reads only; mode=import writes the courses. Admin only.
export async function POST(req: Request) {
  try {
    const admin = await requireAdmin();
    if (!timetablePdfImportEnabled()) {
      return NextResponse.json({ error: "L’import du PDF des emplois du temps est désactivé." }, { status: 403 });
    }
    const throttled = throttleUser(admin.id, "import");
    if (throttled) return throttled;
    const form = await req.formData();
    const file = form.get("file");
    const periodId = String(form.get("periodId") ?? "");
    const mode = form.get("mode") === "import" ? "import" : "preview";
    if (!(file instanceof File) || !/\.pdf$/i.test(file.name)) {
      return NextResponse.json({ error: "Fichier PDF requis" }, { status: 400 });
    }
    if (file.size > MAX_IMPORT_BYTES * 4) {
      return NextResponse.json({ error: "Fichier trop volumineux (maximum 20 Mo)" }, { status: 413 });
    }
    const period = periodId ? await prisma.academicPeriod.findUnique({ where: { id: periodId } }) : null;
    if (!period) return NextResponse.json({ error: "Choisissez le semestre" }, { status: 400 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasExpectedSignature("pdf", bytes)) {
      return NextResponse.json({ error: "Ce fichier n’est pas un PDF valide" }, { status: 400 });
    }
    let overrides: Record<string, string> = {};
    try {
      const raw = JSON.parse(String(form.get("overrides") ?? "{}"));
      if (raw && typeof raw === "object") {
        overrides = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      }
    } catch {
      // No choices sent.
    }

    const parsed = await parseTimetablePdf(bytes);
    if (!parsed.courses.length) {
      return NextResponse.json(
        { error: "Aucun cours trouvé : ce PDF n’est pas un emploi du temps des enseignants (une page par enseignant)." },
        { status: 400 },
      );
    }
    const plan = await planTimetableImport(parsed, overrides);

    if (mode === "preview") {
      return NextResponse.json({
        semester: plan.semester,
        period: period.name,
        pages: new Set(parsed.courses.map((course) => course.page)).size,
        rows: plan.rows,
        unknownTeachers: plan.unknownTeachers,
        teachers: plan.teachers,
        unknownGroups: plan.unknownGroups,
        matieres: plan.matieres,
        warnings: plan.warnings,
        problems: plan.problems,
      });
    }

    const replace = form.get("replace") === "1";
    const result = await applyTimetableImport(plan, period.id, replace);
    await audit(admin, "schedule.import", { type: "pdf", id: period.id }, { ...result, file: file.name.slice(0, 120) }, req);
    return NextResponse.json(result);
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    logServerError("schedule.import-pdf", error);
    return NextResponse.json({ error: "Lecture du PDF impossible" }, { status: 500 });
  }
}
