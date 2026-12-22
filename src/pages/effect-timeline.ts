/** Расчёт активных статусов на момент времени по событиям 139. */
import type { GvgEffectEvent } from "../types";

export interface ActiveEffect {
  e: GvgEffectEvent;
  since: number;
}

/** Эффекты, которые длятся: баффы, дебаффы, контроль и спасение. */
const PERSISTENT = new Set(["бафф", "дебафф", "контроль", "спасение"]);

/**
 * Активные эффекты на момент `t`.
 *
 * Событие 139 — наложение эффекта; конец берётся из длительности описания
 * навыка. Повторное наложение обновляет эффект. Очищение снимает негативные
 * эффекты (дебаффы и контроль), рассеивание — положительные (баффы и
 * спасение), смерть снимает все эффекты. Точный снятый эффект сервер не
 * присылает, поэтому это оценка.
 *
 * `deaths` — времена смертей персонажа (секунды от начала, как у событий).
 */
export function activeEffectsAt(
  events: GvgEffectEvent[],
  t: number,
  deaths: number[] = [],
): ActiveEffect[] {
  const active = new Map<string, ActiveEffect>();
  const prune = (now: number) => {
    for (const [key, x] of active) {
      if (x.e.duration > 0 && now > x.since + x.e.duration) active.delete(key);
    }
  };
  const deathTimes = deaths.slice().sort((a, b) => a - b);
  let nextDeath = 0;
  const clearDeaths = (now: number) => {
    while (nextDeath < deathTimes.length && deathTimes[nextDeath] <= now + 0.001) {
      active.clear();
      nextDeath += 1;
    }
  };
  const upTo = events
    .filter((e) => e.t <= t + 0.001)
    .sort((a, b) => a.t - b.t);
  for (const e of upTo) {
    clearDeaths(e.t);
    prune(e.t);
    if (e.kind === "очищение" || e.kind === "рассеивание") {
      const negative = e.kind === "очищение";
      for (const [key, x] of active) {
        const isNegative = x.e.kind === "дебафф" || x.e.kind === "контроль";
        if (isNegative === negative) active.delete(key);
      }
      continue;
    }
    if (!PERSISTENT.has(e.kind)) continue;
    active.set(`${e.source_nick}\u0001${e.skill}`, { e, since: e.t });
  }
  clearDeaths(t);
  prune(t);
  return [...active.values()];
}
