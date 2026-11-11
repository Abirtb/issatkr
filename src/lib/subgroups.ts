import type { Prisma } from "@prisma/client";

// Splits a class's active students into sous-groupes G1…Gn in alphabetical
// order (first block G1); count = 0 clears them. Returns the size of each.
export async function splitIntoSubgroups(tx: Prisma.TransactionClient, classId: string, count: number) {
  const students = await tx.student.findMany({
    where: { classId, active: true },
    select: { id: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  if (!count) {
    await tx.student.updateMany({ where: { classId, active: true }, data: { subgroup: "" } });
    return [];
  }
  const size = Math.ceil(students.length / count);
  const sizes: number[] = [];
  for (let group = 0; group < count; group++) {
    const ids = students.slice(group * size, (group + 1) * size).map((student) => student.id);
    sizes.push(ids.length);
    if (ids.length) await tx.student.updateMany({ where: { id: { in: ids } }, data: { subgroup: `G${group + 1}` } });
  }
  return sizes;
}

// "G2" → 2 (0 when not a numbered sous-groupe).
export const subgroupNumber = (value: string) => Number(value.match(/^G(\d+)$/)?.[1] ?? 0);

// After a scolarité import: a class nobody has split yet is divided into
// G1 / G2 (alphabetical); in a class already split, new students join the
// smaller group. A split changed by hand is kept.
export async function ensureClassGroups(tx: Prisma.TransactionClient, classId: string) {
  const students = await tx.student.findMany({
    where: { classId, active: true },
    select: { id: true, subgroup: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  if (!students.length) return "none";
  const unassigned = students.filter((student) => !student.subgroup);
  if (unassigned.length === students.length) {
    await splitIntoSubgroups(tx, classId, 2);
    return "split";
  }
  const sizes = new Map<string, number>();
  for (const student of students) if (student.subgroup) sizes.set(student.subgroup, (sizes.get(student.subgroup) ?? 0) + 1);
  for (const student of unassigned) {
    const smallest = [...sizes].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0][0];
    await tx.student.update({ where: { id: student.id }, data: { subgroup: smallest } });
    sizes.set(smallest, (sizes.get(smallest) ?? 0) + 1);
  }
  return unassigned.length ? "completed" : "kept";
}
