import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/security-log";

// Splits the class's students into sous-groupes G1, G2(, G3) in alphabetical
// order (first block G1). count = 0 clears them.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const parsed = z.object({ count: z.coerce.number().int().min(0).max(4) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Nombre de sous-groupes invalide" }, { status: 400 });
    const { count } = parsed.data;
    const students = await prisma.student.findMany({
      where: { classId: id, active: true },
      select: { id: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    });
    if (!students.length) return NextResponse.json({ error: "Aucun étudiant dans cette classe" }, { status: 400 });
    const size = count ? Math.ceil(students.length / count) : 0;
    await prisma.$transaction(
      students.map((student, index) =>
        prisma.student.update({ where: { id: student.id }, data: { subgroup: count ? `G${Math.floor(index / size) + 1}` : "" } }),
      ),
    );
    await audit(admin, "student.update", { type: "class", id }, { subgroups: count, students: students.length }, req);
    const sizes = count ? Array.from({ length: count }, (_, at) => Math.min(size, students.length - at * size)) : [];
    return NextResponse.json({ count, sizes });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Répartition impossible" }, { status: 400 });
  }
}
