"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FileDropZone } from "@/components/ui/file-drop-zone";
import { kindLabel } from "@/lib/session-kind";

type Row = {
  teacher: string;
  teacherId: string | null;
  className: string;
  level: string;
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
type Matiere = {
  key: string;
  label: string;
  parcours: string;
  level: string;
  groups: string[];
  lines: number;
  candidates: { id: string; code: string; name: string }[];
  subjectId: string;
  auto: boolean;
  skipped: boolean;
};
type Preview = {
  semester: number | null;
  period: string;
  pages: number;
  rows: Row[];
  unknownTeachers: { key: string; name: string; lines: number }[];
  teachers: { id: string; name: string }[];
  unknownGroups: { group: string; lines: number }[];
  matieres: Matiere[];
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
        (data.notImported ? `, ${data.notImported} lignes non importées (enseignant ou matière non choisis)` : "") +
        (data.replaced ? `, ${data.replaced} anciens cours remplacés` : "") +
        (data.skipped ? `, ${data.skipped} déjà présents` : "") +
        "." +
        (data.conflicts?.length
          ? `\n${data.conflicts.length} ligne(s) non importée(s), créneau déjà occupé :\n${data.conflicts.slice(0, 20).join("\n")}` +
            (data.conflicts.length > 20 ? `\n… et ${data.conflicts.length - 20} autre(s)` : "")
          : ""),
    );
    setPreview(null);
    setFile(null);
    setChoices({});
    onDone();
  }

  const ready = preview ? preview.rows.filter((row) => row.subjectId && row.teacherId).length : 0;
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
            Chaque cours du PDF est relié aux enseignants, groupes et matières déjà présents sur la plateforme : rien d’autre n’est créé ni modifié.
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
      {message ? <p className="whitespace-pre-line text-sm text-gold">{message}</p> : null}

      {preview ? (
        <div className="space-y-4">
          <div className="grid gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{preview.pages}</b><br />enseignants dans le PDF</div>
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{ready}</b> / {preview.rows.length}<br />cours prêts à importer</div>
            <div className="rounded-lg bg-surface-2 p-3"><b className="text-lg">{preview.unknownTeachers.length}</b><br />enseignants à relier</div>
            <div className="rounded-lg bg-surface-2 p-3">
              <b className="text-lg">{preview.matieres.filter((item) => !item.subjectId && !item.skipped).length}</b> / {preview.matieres.length}
              <br />matières à choisir
            </div>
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

          {preview.matieres.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                Matières : chaque nom du PDF est relié à une matière du niveau du groupe. Vérifiez, changez si besoin
                (une fois par parcours), puis « Mettre à jour l’aperçu ».
              </p>
              <div className="max-h-[460px] overflow-auto rounded-lg border border-border">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="sticky top-0 bg-surface-2 text-left text-muted">
                    <tr>
                      <th className="px-3 py-2">Dans le PDF</th>
                      <th className="px-3 py-2">Niveau · groupes</th>
                      <th className="px-3 py-2">Matière (du niveau)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.matieres.map((item) => {
                      const value = choices[item.key] ?? (item.skipped ? SKIP : item.subjectId);
                      return (
                        <tr key={item.key} className={`border-t border-border ${value ? "" : "bg-red-500/5"}`}>
                          <td className="px-3 py-2 font-medium">
                            {item.label} <span className="text-xs text-muted">({item.lines})</span>
                            {item.auto && !choices[item.key] ? <span className="block text-xs text-muted">trouvée automatiquement</span> : null}
                          </td>
                          <td className="px-3 py-2 text-muted">
                            {item.level || "—"} · {item.groups.slice(0, 4).join(", ")}{item.groups.length > 4 ? "…" : ""}
                          </td>
                          <td className="px-3 py-2">
                            <select
                              value={value}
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
                            {!item.candidates.length ? (
                              <span className="mt-1 block text-xs text-red-600">Aucune matière pour ce niveau : importez les EE du parcours.</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Button variant="secondary" onClick={() => void send("preview")} disabled={busy}>Mettre à jour l’aperçu</Button>
            </div>
          ) : null}

          {preview.unknownTeachers.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                Enseignants du PDF introuvables sur la plateforme : choisissez le compte correspondant, puis « Mettre à jour ».
                Aucun compte n’est créé ; sans choix, leurs cours ne sont pas importés.
              </p>
              <div className="max-h-[320px] overflow-auto rounded-lg border border-border">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="sticky top-0 bg-surface-2 text-left text-muted">
                    <tr><th className="px-3 py-2">Dans le PDF</th><th className="px-3 py-2">Compte sur la plateforme</th></tr>
                  </thead>
                  <tbody>
                    {preview.unknownTeachers.map((item) => (
                      <tr key={item.key} className="border-t border-border">
                        <td className="px-3 py-2 font-medium">{item.name} <span className="text-xs text-muted">({item.lines} cours)</span></td>
                        <td className="px-3 py-2">
                          <select
                            value={choices[item.key] ?? ""}
                            onChange={(event) => setChoices({ ...choices, [item.key]: event.target.value })}
                            className="h-9 w-full rounded-lg border border-border bg-surface px-2"
                            aria-label={`Compte pour ${item.name}`}
                          >
                            <option value="">À choisir…</option>
                            <option value={SKIP}>Ne pas importer</option>
                            {preview.teachers.map((teacherOption) => (
                              <option key={teacherOption.id} value={teacherOption.id}>{teacherOption.name}</option>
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
                  <tr><th className="px-3 py-2">Jour</th><th className="px-3 py-2">Horaire</th><th className="px-3 py-2">Niveau</th><th className="px-3 py-2">Groupe</th><th className="px-3 py-2">Matière</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Salle</th><th className="px-3 py-2">Fréquence</th></tr>
                </thead>
                <tbody>
                  {shown.map((row, index) => (
                    <tr key={index} className="border-t border-border">
                      <td className="px-3 py-2">{days[row.weekday]}</td>
                      <td className="px-3 py-2">{row.startTime}–{row.endTime}</td>
                      <td className="px-3 py-2">{row.level || "—"}</td>
                      <td className="px-3 py-2">{row.className}{row.subgroup ? ` (${row.subgroup})` : ""}</td>
                      <td className="px-3 py-2">
                        {row.subjectName || <span className="text-red-600">{row.subjectLabel} : à choisir</span>}
                        {row.teacherId ? null : <span className="block text-xs text-red-600">enseignant à relier</span>}
                      </td>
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
