// Double booking in the timetable: a group, a teacher or a room cannot have
// two courses at the same time of the same day.
//
// - Same group: refused, unless the two are different sous-groupes (G1 TP and
//   G2 TP in parallel). "" = the whole class, which clashes with any sub-group.
// - Same teacher: refused, unless it is one lecture given to several groups
//   together (same matière, same start and end).
// - Same room: refused, under the same exception.
// Courses every 2 / 3 / 4 weeks only clash when they fall on the same weeks.

export type Booking = {
  id?: string;
  classId: string;
  subgroup: string;
  professorId: string | null;
  subjectId: string | null;
  room: string | null;
  startTime: string;
  endTime: string | null;
  intervalWeeks?: number;
  weekOffset?: number;
};

export type Named = Booking & {
  className?: string;
  subjectName?: string;
  professorName?: string | null;
};

const minutes = (time: string) => {
  const [hours, mins] = time.split(":").map(Number);
  return hours * 60 + mins;
};

// A missing end counts as the start time only: then only courses that start
// at the same time, or run across that time, clash.
export function timesOverlap(a: Booking, b: Booking) {
  const aStart = minutes(a.startTime);
  const bStart = minutes(b.startTime);
  const aEnd = a.endTime ? minutes(a.endTime) : aStart;
  const bEnd = b.endTime ? minutes(b.endTime) : bStart;
  return aStart === bStart || (aStart < bEnd && bStart < aEnd);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

// Week k of the period runs a course when k % interval === offset: two courses
// share a week when their offsets agree modulo gcd(intervals).
export function weeksOverlap(a: Booking, b: Booking) {
  const aInterval = a.intervalWeeks ?? 1;
  const bInterval = b.intervalWeeks ?? 1;
  const step = gcd(aInterval, bInterval);
  return ((a.weekOffset ?? 0) - (b.weekOffset ?? 0)) % step === 0;
}

const roomKey = (room: string | null) => (room ?? "").replace(/\s+/g, "").toLowerCase();

const sameLecture = (a: Booking, b: Booking) =>
  Boolean(a.subjectId) && a.subjectId === b.subjectId && a.startTime === b.startTime && (a.endTime ?? "") === (b.endTime ?? "");

// Why `candidate` cannot be placed next to `other` (same day), or null.
export function clash(candidate: Booking, other: Booking): "group" | "teacher" | "room" | null {
  if (candidate.id && candidate.id === other.id) return null;
  if (!timesOverlap(candidate, other) || !weeksOverlap(candidate, other)) return null;
  if (
    candidate.classId === other.classId &&
    (!candidate.subgroup || !other.subgroup || candidate.subgroup === other.subgroup)
  ) {
    return "group";
  }
  if (candidate.professorId && candidate.professorId === other.professorId && !sameLecture(candidate, other)) return "teacher";
  const room = roomKey(candidate.room);
  if (room && room === roomKey(other.room) && !(candidate.professorId === other.professorId && sameLecture(candidate, other))) {
    return "room";
  }
  return null;
}

export function findClash<T extends Booking>(candidate: Booking, others: T[]) {
  for (const other of others) {
    const reason = clash(candidate, other);
    if (reason) return { reason, other };
  }
  return null;
}

// The message shown to the user, naming the course already there.
export function clashMessage(reason: "group" | "teacher" | "room", other: Named, day: string) {
  const time = `${day} ${other.startTime}${other.endTime ? `–${other.endTime}` : ""}`;
  const course = `« ${other.subjectName ?? "un cours"} »${other.className ? ` (${other.className}${other.subgroup ? ` ${other.subgroup}` : ""})` : ""}`;
  const who =
    reason === "group"
      ? `Le groupe ${other.className ?? ""}${other.subgroup ? ` ${other.subgroup}` : ""} a déjà`
      : reason === "teacher"
        ? `${other.professorName ?? "L’enseignant"} a déjà`
        : `La salle ${other.room} est déjà prise par`;
  return `Créneau déjà occupé : ${who.replace(/\s+/g, " ")} ${course} le ${time}. Changez l’horaire ou supprimez l’autre cours.`;
}

export class ClashError extends Error {}
