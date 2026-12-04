"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type Period = {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  _count: { weeklySlots: number };
};
export type Level = { id: string; code: string; name: string };
// levels: the levels concerned; empty = every level.
export type DayOff = { id: string; label: string; startDate: string; endDate: string; levels: Level[] };

const formatDay = (key: string) =>
  new Date(`${key}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });

const emptyPeriod = { id: "", name: "", startDate: "", endDate: "" };
// notConcerned: ids of the levels the day off does not apply to (DS week of
// the licence only: the master levels keep their courses).
const emptyDayOff = { id: "", label: "", startDate: "", endDate: "", notConcerned: [] as string[] };

// « Concernés : L1, L2 · Non concernés : M1 » (or every level).
export function concernedText(item: DayOff, levels: Level[]) {
  if (!item.levels.length) return "Tous les niveaux";
  const concerned = new Set(item.levels.map((level) => level.id));
  const others = levels.filter((level) => !concerned.has(level.id));
  return [
    `Concernés : ${item.levels.map((level) => level.code).join(", ")}`,
    others.length ? `Non concernés : ${others.map((level) => level.code).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Semesters (when weekly courses repeat) and days off (when they don't).
export function CalendarPanel({
  periods,
  daysOff,
  levels,
  onChange,
  onMessage,
}: {
  periods: Period[];
  daysOff: DayOff[];
  levels: Level[];
  onChange: () => Promise<void>;
  onMessage: (message: string) => void;
}) {
  const [period, setPeriod] = useState(emptyPeriod);
  const [dayOff, setDayOff] = useState(emptyDayOff);

  async function send(url: string, method: string, body?: unknown) {
    const response = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    return { ok: response.ok, data };
  }

  async function savePeriod(event: React.FormEvent) {
    event.preventDefault();
    const { ok, data } = await send("/api/schedule/periods", period.id ? "PATCH" : "POST", {
      ...period,
      id: period.id || undefined,
    });
    if (!ok) return onMessage(data.error);
    onMessage(period.id ? `Semestre modifié. ${data.message}` : "Semestre ajouté.");
    setPeriod(emptyPeriod);
    await onChange();
  }

  async function removePeriod(item: Period) {
    if (
      !window.confirm(
        `Supprimer « ${item.name} » et ses ${item._count.weeklySlots} cours hebdomadaire(s) ?\nLes séances futures non pointées seront retirées ; les séances passées restent.`,
      )
    ) {
      return;
    }
    const { ok, data } = await send(`/api/schedule/periods?id=${item.id}`, "DELETE");
    onMessage(ok ? `Semestre supprimé (${data.removed} séance(s) future(s) retirée(s)).` : data.error);
    if (ok) await onChange();
  }

  async function saveDayOff(event: React.FormEvent) {
    event.preventDefault();
    const concerned = levels.filter((level) => !dayOff.notConcerned.includes(level.id));
    if (levels.length && !concerned.length) return onMessage("Cochez au moins un niveau concerné.");
    const { ok, data } = await send("/api/schedule/days-off", dayOff.id ? "PATCH" : "POST", {
      id: dayOff.id || undefined,
      label: dayOff.label,
      startDate: dayOff.startDate,
      endDate: dayOff.endDate,
      // Every level ticked: [] = all levels, new ones included.
      levelIds: dayOff.notConcerned.length ? concerned.map((level) => level.id) : [],
    });
    if (!ok) return onMessage(data.error);
    onMessage(`« ${dayOff.label} » ${dayOff.id ? "modifié" : "ajouté"}. ${data.message}`);
    setDayOff(emptyDayOff);
    await onChange();
  }

  function editDayOff(item: DayOff) {
    const concerned = new Set(item.levels.map((level) => level.id));
    setDayOff({
      id: item.id,
      label: item.label,
      startDate: item.startDate,
      endDate: item.endDate === item.startDate ? "" : item.endDate,
      notConcerned: item.levels.length ? levels.filter((level) => !concerned.has(level.id)).map((level) => level.id) : [],
    });
  }

  function toggleLevel(levelId: string) {
    setDayOff((current) => ({
      ...current,
      notConcerned: current.notConcerned.includes(levelId)
        ? current.notConcerned.filter((id) => id !== levelId)
        : [...current.notConcerned, levelId],
    }));
  }

  async function removeDayOff(item: DayOff) {
    if (!window.confirm(`Retirer « ${item.label} » ? Les cours hebdomadaires de ces jours seront replanifiés.`)) return;
    const { ok, data } = await send(`/api/schedule/days-off?id=${item.id}`, "DELETE");
    onMessage(ok ? `« ${item.label} » retiré. ${data.message}` : data.error);
    if (ok) await onChange();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="surface-card rounded-xl p-5">
        <h2 className="font-semibold">Semestres</h2>
        <p className="mt-1 text-xs text-muted">
          Les cours hebdomadaires se répètent entre ces deux dates.
        </p>
        <ul className="mt-3 divide-y divide-border text-sm">
          {periods.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{item.name}</span>
                <span className="block text-xs text-muted">
                  {formatDay(item.startDate)} → {formatDay(item.endDate)} · {item._count.weeklySlots} cours
                </span>
              </span>
              <button type="button" className="text-navy hover:underline" onClick={() => setPeriod(item)}>
                Modifier
              </button>
              <button type="button" className="text-red-700 hover:underline" onClick={() => void removePeriod(item)}>
                Supprimer
              </button>
            </li>
          ))}
          {periods.length === 0 ? <li className="py-2 text-muted">Aucun semestre.</li> : null}
        </ul>
        <form onSubmit={savePeriod} className="mt-3 grid gap-2 sm:grid-cols-3">
          <Input
            required
            placeholder="S1 2025-2026"
            value={period.name}
            onChange={(event) => setPeriod({ ...period, name: event.target.value })}
            className="sm:col-span-3"
            aria-label="Nom du semestre"
          />
          <label className="text-xs text-muted">
            Début
            <Input required type="date" value={period.startDate} onChange={(event) => setPeriod({ ...period, startDate: event.target.value })} />
          </label>
          <label className="text-xs text-muted">
            Fin
            <Input required type="date" value={period.endDate} onChange={(event) => setPeriod({ ...period, endDate: event.target.value })} />
          </label>
          <div className="flex items-end gap-2">
            <Button type="submit" size="sm" className="flex-1">
              {period.id ? "Enregistrer" : "Ajouter"}
            </Button>
            {period.id ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setPeriod(emptyPeriod)}>
                Annuler
              </Button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="surface-card rounded-xl p-5">
        <h2 className="font-semibold">Jours fériés et vacances</h2>
        <p className="mt-1 text-xs text-muted">
          Aucun cours hebdomadaire n’est planifié ces jours-là pour les niveaux concernés ; les autres niveaux gardent leurs cours
          (ex. semaine des DS de la licence : décochez les masters).
        </p>
        <ul className="mt-3 divide-y divide-border text-sm">
          {daysOff.map((item) => (
            <li key={item.id} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{item.label}</span>
                <span className="block text-xs text-muted">
                  {item.startDate === item.endDate
                    ? formatDay(item.startDate)
                    : `${formatDay(item.startDate)} → ${formatDay(item.endDate)}`}
                </span>
                <span className="block text-xs text-muted">{concernedText(item, levels)}</span>
              </span>
              <button type="button" className="text-navy hover:underline" onClick={() => editDayOff(item)}>
                Modifier
              </button>
              <button type="button" className="text-red-700 hover:underline" onClick={() => void removeDayOff(item)}>
                Retirer
              </button>
            </li>
          ))}
          {daysOff.length === 0 ? <li className="py-2 text-muted">Aucun jour non travaillé.</li> : null}
        </ul>
        <form onSubmit={saveDayOff} className="mt-3 grid gap-2 sm:grid-cols-3">
          <Input
            required
            placeholder="Vacances d’hiver, Fête de l’indépendance…"
            value={dayOff.label}
            onChange={(event) => setDayOff({ ...dayOff, label: event.target.value })}
            className="sm:col-span-3"
            aria-label="Libellé"
          />
          <label className="text-xs text-muted">
            Du
            <Input required type="date" value={dayOff.startDate} onChange={(event) => setDayOff({ ...dayOff, startDate: event.target.value })} />
          </label>
          <label className="text-xs text-muted">
            Au (vide = 1 jour)
            <Input type="date" value={dayOff.endDate} min={dayOff.startDate} onChange={(event) => setDayOff({ ...dayOff, endDate: event.target.value })} />
          </label>
          <div className="flex items-end gap-2">
            <Button type="submit" size="sm" className="flex-1">
              {dayOff.id ? "Enregistrer" : "Ajouter"}
            </Button>
            {dayOff.id ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setDayOff(emptyDayOff)}>
                Annuler
              </Button>
            ) : null}
          </div>
          {levels.length ? (
            <fieldset className="sm:col-span-3">
              <legend className="text-xs text-muted">Niveaux concernés (décochez les niveaux non concernés)</legend>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {levels.map((level) => (
                  <label key={level.id} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={!dayOff.notConcerned.includes(level.id)}
                      onChange={() => toggleLevel(level.id)}
                    />
                    <span title={level.name}>{level.code}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
        </form>
      </section>
    </div>
  );
}
