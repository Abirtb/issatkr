import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScheduleManager, authFailure } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  dateKey,
  describeSync,
  inTransaction,
  scheduleDate,
  syncWeeklySlots,
} from "@/lib/recurrence";
import { audit } from "@/lib/security-log";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dayOffSchema = z
  .object({
    id: z.string().min(1).optional(),
    label: z.string().trim().min(2).max(80),
    startDate: day,
    // Empty: a single day.
    endDate: z.union([day, z.literal("")]).optional(),
    // Levels concerned (e.g. a DS week for the licence only); empty = every level.
    levelIds: z.array(z.string().min(1)).max(50).default([]),
  })
  .refine((value) => !value.endDate || value.startDate <= value.endDate, {
    message: "La date de fin doit suivre la date de début",
  });

class LevelError extends Error {}

export async function GET() {
  try {
    await requireScheduleManager();
    const daysOff = await prisma.dayOff.findMany({
      orderBy: { startDate: "asc" },
      include: { levels: { select: { id: true, code: true, name: true }, orderBy: { code: "asc" } } },
    });
    return NextResponse.json(
      daysOff.map((item) => ({
        id: item.id,
        label: item.label,
        startDate: dateKey(item.startDate),
        endDate: dateKey(item.endDate),
        levels: item.levels,
      })),
    );
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
}

// Saves a day off (a new one when there is no id). The weekly-course sessions
// of the levels concerned are removed on those days (unless already marked);
// those of the other levels stay or come back. One-off sessions of the levels
// concerned on those days are left alone and counted.
async function saveDayOff(input: z.infer<typeof dayOffSchema>) {
  const levelIds = [...new Set(input.levelIds)];
  if (levelIds.length && (await prisma.academicLevel.count({ where: { id: { in: levelIds } } })) !== levelIds.length) {
    throw new LevelError("Niveau inconnu");
  }
  const startDate = scheduleDate(input.startDate);
  const endDate = scheduleDate(input.endDate || input.startDate);
  return inTransaction(async (tx) => {
    const data = { label: input.label, startDate, endDate };
    const saved = input.id
      ? await tx.dayOff.update({ where: { id: input.id }, data: { ...data, levels: { set: levelIds.map((id) => ({ id })) } } })
      : await tx.dayOff.create({ data: { ...data, levels: { connect: levelIds.map((id) => ({ id })) } } });
    const result = await syncWeeklySlots(tx);
    const oneOff = await tx.session.count({
      where: {
        weeklySlotId: null,
        date: { gte: startDate, lte: endDate },
        ...(levelIds.length ? { class: { levelId: { in: levelIds } } } : {}),
      },
    });
    return { id: saved.id, result, oneOff };
  });
}

function savedResponse(saved: Awaited<ReturnType<typeof saveDayOff>>, status = 200) {
  return NextResponse.json(
    {
      ...saved.result,
      oneOff: saved.oneOff,
      message: [
        describeSync(saved.result),
        saved.oneOff ? `${saved.oneOff} séance(s) ponctuelle(s) déjà prévue(s) ces jours-là : vérifiez-les.` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
    { status },
  );
}

function saveFailure(error: unknown, fallback: string) {
  const denied = authFailure(error);
  if (denied) return denied;
  const message =
    error instanceof z.ZodError ? error.issues[0]?.message : error instanceof LevelError ? error.message : fallback;
  return NextResponse.json({ error: message }, { status: 400 });
}

export async function POST(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const input = dayOffSchema.parse(await req.json());
    const saved = await saveDayOff({ ...input, id: undefined });
    await audit(
      actor,
      "schedule.day_off",
      { type: "dayOff", id: saved.id },
      { action: "create", levels: input.levelIds.length, ...saved.result },
      req,
    );
    return savedResponse(saved, 201);
  } catch (error) {
    return saveFailure(error, "Jour non travaillé invalide");
  }
}

// Changes the label, the dates or the levels concerned.
export async function PATCH(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const input = dayOffSchema.parse(await req.json());
    if (!input.id) return NextResponse.json({ error: "ID requis" }, { status: 400 });
    const saved = await saveDayOff(input);
    await audit(
      actor,
      "schedule.day_off",
      { type: "dayOff", id: saved.id },
      { action: "update", levels: input.levelIds.length, ...saved.result },
      req,
    );
    return savedResponse(saved);
  } catch (error) {
    return saveFailure(error, "Modification impossible");
  }
}

// Removing a day off brings the weekly-course sessions of those days back.
export async function DELETE(req: Request) {
  try {
    const actor = await requireScheduleManager();
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "ID requis" }, { status: 400 });
    const result = await inTransaction(async (tx) => {
      await tx.dayOff.delete({ where: { id } });
      return syncWeeklySlots(tx);
    });
    await audit(actor, "schedule.day_off", { type: "dayOff", id }, { action: "delete", ...result }, req);
    return NextResponse.json({ ...result, message: describeSync(result) });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    return NextResponse.json({ error: "Suppression impossible" }, { status: 400 });
  }
}
