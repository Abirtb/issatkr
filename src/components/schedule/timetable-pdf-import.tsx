"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FileDropZone } from "@/components/ui/file-drop-zone";
import { kindLabel } from "@/lib/session-kind";

type Row = {
  teacher: string;
  teacherId: string | null;
  className: string;
  subgroup: string;
  subjectId: string | null;
  subjectName: string;
  subjectLabel: string;
  labelKey: string;
  kind: string;
  weekday: number;
  startTime: string;
  endTime: string;
  room: string;
  intervalWeeks: number;
  weekOffset: number;
  marker: string;
};
type Unmatched = {
  key: string;
  label: string;
  parcours: string;
  groups: string[];
  lines: number;
  candidates: { id: string; code: string; name: string }[];
};
type Preview = {
  semester: number | null;
  period: string;
  pages: number;
  rows: Row[];
  newTeachers: { name: string; grade: string }[];
  subgroupSplits: { className: string; count: number; students: number }[];
  unknownGroups: { group: string; lines: number }[];
  unmatched: Unmatched[];
  warnings: string[];
  problems: string[];
};

const days = ["", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const SKIP = "__skip__";

function frequency(row: Row) {
  if (row.intervalWeeks === 1) return "Chaque semaine";
  if (row.intervalWeeks === 2) return row.weekOffset ? "1 sem. sur 2 (B)" : "1 sem. sur 2 (A)";
  return `1 sem. sur ${row.intervalWeeks} (sem. ${row.weekOffset + 1})`;
}

// Teachers' timetable PDF (one page per teacher) → weekly courses. Preview
// first; nothing is written before « Importer ».
export function TimetablePdfImport({ periods, onDone }: { periods: { id: string; name: string }[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [periodId, setPeriodId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [replace, setReplace] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [teacher, setTeacher] = useState("");

  async function send(mode: "preview" | "import", nextChoices = choices) {
    if (!file || !periodId) return;
    setBusy(true);
    setMessage(mode === "import" ? "Import en cours… (jusqu’à une minute)" : "Lecture du PDF…");
    const body = new FormData();
    body.set("file", file);
    body.set("periodId", periodId);
    body.set("mode", mode);
    body.set("replace", replace ? "1" : "0");
    // "" = skip this matière; unanswered ones are left out.
    body.set(
      "overrides",
      JSON.stringify(Object.fromEntries(Object.entries(nextChoices).filter(([, value]) => value).map(([key, value]) => [key, value === SKIP ? "" : value]))),
    );
    const response = await fetch("/api/admin/emploi/pdf", { method: "POST", body });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) {
      setMessage(data.error ?? "Erreur");
      return;
    }
    if (mode === "preview") {
      setPreview(data);
      setMessage("");
      return;
    }
    setMessage(
      `Import terminé : ${data.courses} cours hebdomadaires, ${data.sessions} séances créées` +
        (data.teachersCreated ? `, ${data.teachersCreated} enseignants ajoutés (sans e-mail)` : "") +
        (data.classesSplit ? `, ${data.classesSplit} classes réparties en sous-groupes TP` : "") +
        (data.replaced ? `, ${data.replaced} anciens cours remplacés` : "") +
        (data.skipped ? `, ${data.skipped} déjà présents` : "") +
        ".",
    );
    setPreview(null);
    setFile(null);
    setChoices({});
    onDone();
  }

  const ready = preview ? preview.rows.filter((row) => row.subjectId).length : 0;
  const teachers = useMemo(() => [...new Set(preview?.rows.map((row) => row.teacher) ?? [])].sort((a, b) => a.localeCompare(b, "fr")), [preview]);
  const shown = preview?.rows.filter((row) => row.teacher === (teacher || teachers[0])) ?? [];
  const markers = preview
    ? (["PQ", "3S", "M"] as const).map((marker) => [marker, preview.rows.filter((row) => row.marker === marker).length] as const).filter(([, count]) => count)
    : [];

  if (!open) {
    return (
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
        <div>
          <p className="font-medium">Importer l’emploi du temps des enseignants (PDF)</p>
          <p className="text-sm text-muted">Le PDF du logiciel d’emploi du temps, une page par enseignant : tous les cours hebdomadaires du semestre en une fois.</p>
        </div>
        <Button variant="gold" onClick={() => setOpen(true)}>Importer un PDF</Button>
      </div>
    );
  }

  return (
    <section className="surface-card space-y-4 rounded-xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">Importer l’emploi du temps des enseignants (PDF)</h2>
          <p className="text-sm text-muted">
            Enseignants, groupes, sous-groupes, matières, type (Cours / TD / TP), salles et fréquence (PQ = une semaine sur deux) sont lus dans le PDF.
            Rien n’est enregistré avant « Importer ».
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => { setOpen(false); setPreview(null); setMessage(""); }}>Fermer</Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-[220px_1fr] sm:items-start">
        <select
          value={periodId}
          onChange={(event) => { setPeriodId(event.target.value); setPreview(null); }}
          className="h-10 rounded-lg border border-border bg-surface px-3 text-sm"
          aria-label="Semestre de l’import"
        >
          <option value="">{periods.length ? "Semestre" : "Ajoutez d’abord un semestre"}</option>
          {periods.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <FileDropZone
          accept=".pdf"
          file={file}
          onFile={(next) => { setFile(next); setPreview(null); setChoices({}); }}
          disabled={busy}
          label="Glissez le PDF de l’emploi du temps des enseignants"
          hint="PDF · une page par enseignant"
        />
      </div>
      {!preview ? (
        <Button onClick={() => void send("preview")} disabled={!file || !periodId || busy}>
          {busy ? "Lecture…" : "Analyser le PDF"}
        </Button>
      ) : null}
      {message ? <p className="text-sm text-gold">{message}</p> : null}

      {preview ? (
        <div className="space-y-4">
          <div className="grid gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{preview.pages}</b><br />enseignants dans le PDF</div>
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{ready}</b> / {preview.rows.length}<br />cours prêts à importer</div>
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{preview.newTeachers.length}</b><br />enseignants à créer (sans e-mail)</div>
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{preview.unmatched.length}</b><br />matières à choisir</div>
          </div>
          {preview.semester && !preview.period.includes(String(preview.semester)) ? (
            <p className="rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm">
              Le PDF indique « Semestre {preview.semester} » : vérifiez que « {preview.period} » est le bon semestre.
            </p>
          ) : null}
          {markers.length ? (
            <p className="text-sm text-muted">
              Fréquences : {markers.map(([marker, count]) => `${marker} (${count} cours) = ${marker === "PQ" ? "une semaine sur deux" : marker === "3S" ? "une semaine sur trois" : "une semaine sur quatre"}`).join(" · ")}.
              Dans une case partagée en deux, la moitié du haut est la 1re semaine, celle du bas la 2e.
            </p>
          ) : null}

          {preview.unknownGroups.length ? (
            <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm">
              <p className="font-medium">Groupes absents de la plateforme (leurs cours ne seront pas importés) :</p>
              <p className="mt-1">{preview.unknownGroups.map((item) => `${item.group} (${item.lines})`).join(", ")}</p>
              <p className="mt-1 text-xs text-muted">Importez d’abord leur fichier scolarité (menu Classes), puis analysez de nouveau.</p>
            </div>
          ) : null}

          {preview.unmatched.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                Matières non reconnues : choisissez l’élément d’enseignement correspondant (une fois par parcours), puis « Mettre à jour ».
              </p>
              <div className="max-h-[420px] overflow-auto rounded-lg border border-border">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="sticky top-0 bg-surface-2 text-left text-muted">
                    <tr><th className="px-3 py-2">Dans le PDF</th><th className="px-3 py-2">Parcours · groupes</th><th className="px-3 py-2">Matière</th></tr>
                  </thead>
                  <tbody>
                    {preview.unmatched.map((item) => (
                      <tr key={item.key} className="border-t border-border">
                        <td className="px-3 py-2 font-medium">{item.label} <span className="text-xs text-muted">({item.lines})</span></td>
                        <td className="px-3 py-2 text-muted">{item.parcours} · {item.groups.slice(0, 4).join(", ")}{item.groups.length > 4 ? "…" : ""}</td>
                        <td className="px-3 py-2">
                          <select
                            value={choices[item.key] ?? ""}
                            onChange={(event) => setChoices({ ...choices, [item.key]: event.target.value })}
                            className="h-9 w-full rounded-lg border border-border bg-surface px-2"
                            aria-label={`Matière pour ${item.label}`}
                          >
                            <option value="">À choisir…</option>
                            <option value={SKIP}>Ne pas importer</option>
                            {item.candidates.map((candidate) => (
                              <option key={candidate.id} value={candidate.id}>{candidate.code} · {candidate.name}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button variant="secondary" onClick={() => void send("preview")} disabled={busy}>Mettre à jour l’aperçu</Button>
            </div>
          ) : null}

          {preview.subgroupSplits.length ? (
            <div className="rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm">
              <p className="font-medium">
                Sous-groupes TP : {preview.subgroupSplits.length} classes seront réparties automatiquement, par ordre alphabétique
              </p>
              <p className="mt-1 text-muted">
                {preview.subgroupSplits.map((split) => `${split.className} : ${split.students} étudiants → ${Array.from({ length: split.count }, (_, at) => `G${at + 1}`).join(" / ")}`).join(" · ")}
              </p>
              <p className="mt-1 text-xs text-muted">
                Chaque séance de TP « G1 » ne listera que les étudiants de G1. Pour suivre les listes officielles de TP, déplacez les étudiants dans Classes → Gérer → Modifier. Une répartition déjà faite n’est jamais modifiée.
              </p>
            </div>
          ) : null}
          {preview.newTeachers.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Enseignants à créer ({preview.newTeachers.length})</summary>
              <p className="mt-1 text-muted">{preview.newTeachers.map((item) => item.name).join(", ")}</p>
              <p className="mt-1 text-xs text-muted">Comptes sans e-mail : ajoutez l’e-mail puis envoyez l’invitation depuis « Utilisateurs ».</p>
            </details>
          ) : null}
          {preview.warnings.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Remarques ({preview.warnings.length})</summary>
              <ul className="mt-1 max-h-48 list-disc overflow-auto pl-5 text-muted">
                {preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            </details>
          ) : null}

          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Voir les cours par enseignant</summary>
            <select value={teacher || teachers[0] || ""} onChange={(event) => setTeacher(event.target.value)} className="mt-2 h-9 rounded-lg border border-border bg-surface px-2" aria-label="Enseignant de l’aperçu">
              {teachers.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <div className="mt-2 overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-surface-2 text-left text-muted">
                  <tr><th className="px-3 py-2">Jour</th><th className="px-3 py-2">Horaire</th><th className="px-3 py-2">Groupe</th><th className="px-3 py-2">Matière</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Salle</th><th className="px-3 py-2">Fréquence</th></tr>
                </thead>
                <tbody>
                  {shown.map((row, index) => (
                    <tr key={index} className="border-t border-border">
                      <td className="px-3 py-2">{days[row.weekday]}</td>
                      <td className="px-3 py-2">{row.startTime}–{row.endTime}</td>
                      <td className="px-3 py-2">{row.className}{row.subgroup ? ` (${row.subgroup})` : ""}</td>
                      <td className="px-3 py-2">{row.subjectName || <span className="text-red-600">{row.subjectLabel} : à choisir</span>}</td>
                      <td className="px-3 py-2">{kindLabel(row.kind)}</td>
                      <td className="px-3 py-2">{row.room}</td>
                      <td className="px-3 py-2">{frequency(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} className="mt-1" />
            <span>
              Remplacer les cours hebdomadaires déjà saisis pour ces groupes dans « {preview.period} »
              <span className="block text-xs text-muted">Les séances passées ou déjà pointées sont toujours conservées.</span>
            </span>
          </label>
          <Button variant="gold" onClick={() => void send("import")} disabled={busy || !ready}>
            {busy ? "Import…" : `Importer ${ready} cours`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
