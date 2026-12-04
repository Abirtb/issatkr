import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/security-log";
import { splitIntoSubgroups } from "@/lib/subgroups";

// Splits the class's students into sous-groupes G1, G2(, G3) in alphabetical
// order (first block G1). count = 0 clears them.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const parsed = z.object({ count: z.coerce.number().int().min(0).max(4) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Nombre de sous-groupes invalide" }, { status: 400 });
    const { count } = parsed.data;
    const students = await prisma.student.count({ where: { classId: id, active: true } });
    if (!students) return NextResponse.json({ error: "Aucun étudiant dans cette classe" }, { status: 400 });
    const sizes = await prisma.$transaction((tx) => splitIntoSubgroups(tx, id, count));
    await audit(admin, "student.update", { type: "class", id }, { subgroups: count, students }, req);
    return NextResponse.json({ count, sizes });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Répartition impossible" }, { status: 400 });
  }
}
