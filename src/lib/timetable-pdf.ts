// Reads the teachers' timetable PDF exported by the timetable software: one
// page per teacher, a grid of days × time slots. Each filled cell holds
// "[PQ] Cr|TD|TP|CI <matière>" over "<salle> <groupe>". A cell may span
// several slots, and may be split in two halves: with PQ (par quinzaine), the
// top half is week A and the bottom half week B.
import type { SessionKind } from "./session-kind";

export type PdfCourse = {
  page: number;
  teacher: string;
  grade: string;
  weekday: number; // 1 = lundi … 7 = dimanche
  startTime: string;
  endTime: string;
  kind: SessionKind;
  subjectLabel: string;
  room: string;
  // Group code as written ("1EEA2", "2GM.2") and sous-groupe ("G1", "" = whole group).
  groups: { group: string; subgroup: string }[];
  intervalWeeks: number;
  weekOffset: number;
  // Frequency badge as printed: "PQ", "3S", "M" ("" = every week).
  marker: string;
};

export type PdfTimetable = { semester: number | null; courses: PdfCourse[]; problems: string[] };

const DAYS: Record<string, number> = { Lun: 1, Mar: 2, Mer: 3, Jeu: 4, Ven: 5, Sam: 6, Dim: 7 };
const KINDS: Record<string, SessionKind> = { Cr: "COURS", CI: "COURS", TD: "TD", TP: "TP" };
// Frequency badges before the type: PQ = par quinzaine (every 2 weeks),
// 3S = every 3 weeks, M = monthly (every 4 weeks). In a cell split in two,
// the top half is the 1st week of the cycle and the bottom half the 2nd.
export const MARKERS: Record<string, number> = { PQ: 2, "3S": 3, M: 4 };

type Item = { str: string; x0: number; x1: number; y: number }; // y: baseline, from the top
type VLine = { x: number; y0: number; y1: number };
type HLine = { y: number; x0: number; x1: number };

// "SG1EEA5_1,SG1EEA5_2" → both sous-groupes = the whole group; "SG1ISI5_1" → G1.
export function parseGroups(code: string) {
  const byGroup = new Map<string, Set<string>>();
  for (const token of code.split(",").map((part) => part.trim()).filter(Boolean)) {
    const sub = token.match(/^SG(.+)_(\d+)$/);
    const group = sub ? sub[1] : token;
    const set = byGroup.get(group) ?? new Set<string>();
    set.add(sub ? `G${sub[2]}` : "");
    byGroup.set(group, set);
  }
  return [...byGroup].map(([group, subs]) => ({
    group,
    subgroup: subs.size === 1 && !subs.has("") ? [...subs][0] : "",
  }));
}

type Matrix = [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Runs of one line back to text: a space only where there is a gap.
function join(items: Item[]) {
  let text = "";
  items.forEach((item, index) => {
    const gap = index ? item.x0 - items[index - 1].x1 : 0;
    text += (index && gap > 1.2 ? " " : "") + item.str;
  });
  return text;
}

// The PDF spaces letters out in some names ("LAB IN F8", "AMPH C hiheb",
// "LAB ELC N U M"): glue those fragments back.
export function cleanRoom(value: string) {
  const tokens = value.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const token of tokens) {
    const previous = out[out.length - 1];
    const glue =
      previous !== undefined &&
      // "C hiheb", "R égulation": one capital, then the rest of the word.
      ((/^[A-Z]$/.test(previous) && /^[a-zà-ÿ]/.test(token)) ||
        // "IN F8", "N U M", "AN AL": short capital fragments.
        (/^[A-Z0-9]{1,2}$/.test(previous) && /^[A-Z0-9]/.test(token) && !/^[A-Z][a-z]/.test(token) && out.length > 1) ||
        (/^[A-Z]$/.test(token) && /[A-Z]$/.test(previous) && out.length > 1));
    if (glue) out[out.length - 1] = previous + token;
    else out.push(token);
  }
  return out.join(" ");
}

// Group code pieces at the end of the room line: "SG", "3EEA-SE1_1,", "1EEA2"…
const GROUP_PART = /^(SG|\d[\w.,\-]*)$/;

export async function parseTimetablePdf(data: Uint8Array): Promise<PdfTimetable> {
  // The worker runs in this thread; importing it by name also makes the
  // standalone build include it (pdfjs would load it from a computed path).
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= worker;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: false }).promise;
  const courses: PdfCourse[] = [];
  const problems: string[] = [];
  let semester: number | null = null;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const height = page.getViewport({ scale: 1 }).height;

      // Text runs (bold text is drawn twice, slightly shifted: keep one).
      const items: Item[] = [];
      for (const raw of (await page.getTextContent()).items) {
        if (!("str" in raw) || !raw.str.trim()) continue;
        const item = { str: raw.str.trim(), x0: raw.transform[4], x1: raw.transform[4] + raw.width, y: height - raw.transform[5] };
        const twin = items.some(
          (other) => other.str === item.str && Math.abs(other.x0 - item.x0) < 1.5 && Math.abs(other.y - item.y) < 1.5,
        );
        if (!twin) items.push(item);
      }

      // Grid lines: thin black filled rectangles.
      const ops = await page.getOperatorList();
      const vlines: VLine[] = [];
      const hlines: HLine[] = [];
      let ctm: Matrix = [1, 0, 0, 1, 0, 0];
      const stack: Matrix[] = [];
      let black = true;
      let box: number[] | null = null;
      ops.fnArray.forEach((fn, i) => {
        const args = ops.argsArray[i];
        if (fn === pdfjs.OPS.save) stack.push(ctm);
        else if (fn === pdfjs.OPS.restore) ctm = stack.pop() ?? ctm;
        else if (fn === pdfjs.OPS.transform) ctm = multiply(ctm, args as Matrix);
        else if (fn === pdfjs.OPS.setFillRGBColor) {
          const color = Object.values(args as Record<string, number>);
          black = color.length >= 3 && color.slice(0, 3).every((value) => value === 0);
        } else if (fn === pdfjs.OPS.constructPath) {
          const [x0, y0, x1, y1] = args[2] as number[];
          const corners = [apply(ctm, x0, y0), apply(ctm, x1, y1)];
          box = [
            Math.min(corners[0][0], corners[1][0]),
            height - Math.max(corners[0][1], corners[1][1]),
            Math.max(corners[0][0], corners[1][0]),
            height - Math.min(corners[0][1], corners[1][1]),
          ];
        } else if ((fn === pdfjs.OPS.fill || fn === pdfjs.OPS.eoFill) && box) {
          const [left, top, right, bottom] = box;
          if (black && right - left < 2 && bottom - top > 2) vlines.push({ x: (left + right) / 2, y0: top, y1: bottom });
          if (black && bottom - top < 2 && right - left > 2) hlines.push({ y: (top + bottom) / 2, x0: left, x1: right });
          box = null;
        }
      });

      const semesterItem = items.find((item) => /^Semestre\s*:\s*\d/.test(item.str));
      if (semesterItem && semester === null) semester = Number(semesterItem.str.match(/\d+/)![0]);

      // Teacher: the line under the "Enseignant … Grade" header.
      const gradeHeader = items.find((item) => item.str === "Grade");
      const headerY = gradeHeader?.y ?? 0;
      // The grade column ends where the hours columns ("Cr") start.
      const hoursHeader = items.find((item) => item.str === "Cr" && Math.abs(item.y - headerY) < 3);
      const gradeEnd = hoursHeader ? hoursHeader.x0 - 5 : (gradeHeader?.x0 ?? 0) + 200;
      const nameLine = items
        .filter((item) => item.y > headerY + 5 && item.y < headerY + 30)
        .sort((a, b) => a.x0 - b.x0);
      const teacher = join(nameLine.filter((item) => gradeHeader && item.x0 < gradeHeader.x0 - 5));
      const grade = join(nameLine.filter((item) => gradeHeader && item.x0 >= gradeHeader.x0 - 5 && item.x0 < gradeEnd));
      if (!teacher) {
        problems.push(`Page ${n} : enseignant introuvable`);
        continue;
      }

      // Slot columns from the "08:30 - 10:00" headers and the lines around them.
      const heads = items
        .map((item) => ({ item, match: item.str.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/) }))
        .filter((entry) => entry.match)
        .map(({ item, match }) => ({ center: (item.x0 + item.x1) / 2, y: item.y, start: match![1].padStart(5, "0"), end: match![2].padStart(5, "0") }));
      if (!heads.length) {
        problems.push(`Page ${n} (${teacher}) : grille horaire introuvable`);
        continue;
      }
      const crossing = (y: number) => vlines.filter((line) => line.y0 - 1 <= y && y <= line.y1 + 1);
      const columns = heads.map((head) => {
        const xs = crossing(head.y - 3).map((line) => line.x);
        return {
          left: Math.max(...xs.filter((x) => x < head.center)),
          right: Math.min(...xs.filter((x) => x > head.center)),
          start: head.start,
          end: head.end,
        };
      });
      const gridLeft = Math.min(...columns.map((column) => column.left));
      const headerBottom = Math.max(...heads.map((head) => head.y));

      for (const dayItem of items.filter((item) => item.str in DAYS && item.x1 <= gridLeft + 1)) {
        const cy = dayItem.y - 3;
        const rowLines = hlines.filter((line) => line.x0 <= gridLeft - 5);
        const top = Math.max(...rowLines.filter((line) => line.y < cy).map((line) => line.y));
        const bottom = Math.min(...rowLines.filter((line) => line.y > cy).map((line) => line.y));
        const inRow = items
          .filter((item) => item.x0 > gridLeft + 1 && item.y > headerBottom + 2 && item.y - 3 > top && item.y - 3 < bottom)
          .sort((a, b) => a.y - b.y || a.x0 - b.x0);

        // Chunks: runs on one text line, inside one cell (between two vertical lines).
        const chunks: { left: number; right: number; y: number; items: Item[] }[] = [];
        for (const item of inRow) {
          const xs = crossing(item.y - 3).map((line) => line.x);
          const left = Math.max(...xs.filter((x) => x < item.x0 - 1));
          const right = Math.min(...xs.filter((x) => x > item.x0 + 1));
          const chunk = chunks.find((entry) => entry.left === left && Math.abs(entry.y - item.y) < 2.5);
          if (chunk) chunk.items.push(item);
          else chunks.push({ left, right, y: item.y, items: [item] });
        }
        chunks.forEach((chunk) => chunk.items.sort((a, b) => a.x0 - b.x0));
        const isTitle = (chunk: (typeof chunks)[number]) => {
          const words = chunk.items.map((item) => item.str);
          return (words[0] in MARKERS ? words[1] : words[0]) in KINDS;
        };
        const used = new Set<number>();
        for (const title of chunks.filter(isTitle)) {
          const words = title.items.map((item) => item.str);
          const marker = words[0] in MARKERS ? words[0] : "";
          const kindCode = marker ? words[1] : words[0];
          const subjectLabel = join(title.items.slice(marker ? 2 : 1));
          // Lines under the title, in the same cell, down to the next title:
          // the room (at the left edge) and the group code, which may wrap.
          const nextTitle = Math.min(
            ...chunks.filter((chunk) => isTitle(chunk) && chunk.left === title.left && chunk.y > title.y + 3).map((chunk) => chunk.y),
          );
          const belowIndexes = chunks
            .map((chunk, index) => ({ chunk, index }))
            .filter(({ chunk, index }) => !used.has(index) && !isTitle(chunk) && chunk.left === title.left && chunk.y > title.y + 3 && chunk.y < nextTitle)
            .map(({ index }) => index);
          if (!belowIndexes.length) {
            problems.push(`Page ${n} (${teacher}) : salle / groupe introuvable pour « ${subjectLabel} »`);
            continue;
          }
          belowIndexes.forEach((index) => used.add(index));
          // Reading order: line by line (runs of a line can differ by < 1 pt), then left to right.
          const belowItems = belowIndexes
            .map((index) => chunks[index])
            .sort((a, b) => a.y - b.y)
            .flatMap((chunk) => chunk.items);
          // Room: the run(s) starting at the cell's left edge, up to a group
          // part or a wide gap (the group code is aligned on the right).
          const roomItems: Item[] = [];
          const roomChunk = belowIndexes.map((index) => chunks[index]).find((chunk) => chunk.items[0].x0 < title.left + 15);
          for (const item of roomChunk?.items ?? []) {
            const previous = roomItems[roomItems.length - 1];
            if (GROUP_PART.test(item.str) || (previous && item.x0 - previous.x1 > 8)) break;
            roomItems.push(item);
          }
          const code = belowItems.filter((item) => !roomItems.includes(item)).map((item) => item.str).join("");
          const room = cleanRoom(join(roomItems));
          // Half cell: a horizontal line across the cell, inside the row.
          const split = hlines.find(
            (line) => line.y > top + 5 && line.y < bottom - 5 && line.x0 <= title.left + 2 && line.x1 >= title.left + 5,
          );
          const half = split ? (title.y < split.y ? "top" : "bottom") : "full";
          const start = columns.find((column) => Math.abs(column.left - title.left) < 2);
          const end = columns.find((column) => Math.abs(column.right - title.right) < 2);
          if (!start || !end) {
            problems.push(`Page ${n} (${teacher}) : horaire illisible pour « ${subjectLabel} »`);
            continue;
          }
          courses.push({
            page: n,
            teacher,
            grade,
            weekday: DAYS[dayItem.str],
            startTime: start.start,
            endTime: end.end,
            kind: KINDS[kindCode],
            subjectLabel,
            room,
            groups: parseGroups(code),
            intervalWeeks: marker ? MARKERS[marker] : 1,
            weekOffset: marker && half === "bottom" ? 1 : 0,
            marker,
          });
        }
      }
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return { semester, courses, problems };
}
