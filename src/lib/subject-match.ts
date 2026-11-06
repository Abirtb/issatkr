// Matches a shortened matière name from a timetable ("électrosta & magnéto",
// "Méca des Fluides", "MSF") to the full name of an EE ("Électrostatique et
// magnétostatique"…). Every word of the short name must start a word of the
// full name (or be its initials); numbers must be equal.

const STOP = new Set(["de", "des", "du", "la", "le", "les", "et", "a", "au", "aux", "d", "l", "en", "pour", "sur", "dans", "par", "avec"]);

export function matchTokens(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token && !STOP.has(token));
}

function tokenMatches(short: string, full: string) {
  if (/^\d+$/.test(short) || /^\d+$/.test(full)) return short === full;
  return full.startsWith(short) || (short.length >= 4 && full.length >= 4 && short.startsWith(full));
}

// 0 (no match) … 1 (every word found); ties broken by how much of the full name is covered.
export function subjectScore(label: string, name: string) {
  const short = matchTokens(label);
  const full = matchTokens(name);
  if (!short.length || !full.length) return 0;
  const shortNumbers = short.filter((token) => /^\d+$/.test(token));
  const fullNumbers = full.filter((token) => /^\d+$/.test(token));
  // "Analyse 1" is not "Analyse 2".
  if (shortNumbers.some((number) => !fullNumbers.includes(number))) return 0;
  if (fullNumbers.length && !shortNumbers.length && fullNumbers.some((number) => number !== "1")) return 0;
  const initials = full.map((token) => token[0]).join("");
  const used = new Set<number>();
  let matched = 0;
  for (const token of short) {
    const index = full.findIndex((candidate, at) => !used.has(at) && tokenMatches(token, candidate));
    if (index >= 0) {
      used.add(index);
      matched++;
    } else if (token.length >= 2 && token.length <= 6 && initials.includes(token)) {
      // Acronym: "msf" for "Mécanique des solides et fluides".
      for (let at = initials.indexOf(token); at < initials.indexOf(token) + token.length; at++) used.add(at);
      matched++;
    }
  }
  return matched / short.length + used.size / full.length / 100;
}

// The best subject for a short label, if it is clear: every word matched and
// no other subject as good.
export function bestSubject<T extends { name: string }>(label: string, candidates: T[]) {
  const scored = candidates
    .map((candidate) => ({ candidate, score: subjectScore(label, candidate.name) }))
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[0].score - scored[1].score < 0.001) return null;
  return scored[0].candidate;
}
