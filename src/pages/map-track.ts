/** Чистые расчёты для карты ГВГ: стоянка, позиция на треке, смерть игрока. */
import type { GvgDeath } from "../types";

export type MapPoint = [number, number, number];

export interface StillRun {
  idx0: number;
  idx1: number;
  from: number;
  to: number;
  x: number;
  z: number;
}

export interface PreparedTrack {
  /** Точки трека; координаты стоянок заменены на неподвижный центр. */
  points: MapPoint[];
  runs: StillRun[];
}

/** Радиус дрожания координат стоящего персонажа и минимальная длительность стоянки. */
const STILL_RADIUS = 25;
const STILL_MIN_SEC = 6;

/** Разрыв трека: долгая тишина или телепорт. Через такой разрыв нельзя
 *  рисовать линию и интерполировать позицию — иначе игрок «летит». */
export const MAX_GAP_SEC = 120;
export const MAX_JUMP_DIST = 300;

/** Соединять ли две соседние точки трека. */
export function isGap(a: MapPoint, b: MapPoint): boolean {
  const dt = b[0] - a[0];
  if (dt > MAX_GAP_SEC) return true;
  return dt > 2 && Math.hypot(b[1] - a[1], b[2] - a[2]) > MAX_JUMP_DIST;
}

const prepared = new WeakMap<MapPoint[], PreparedTrack>();

/** Подготовить трек: стоянки фиксируются в одной точке, движение остаётся как есть. */
export function prepareTrack(raw: MapPoint[]): PreparedTrack {
  const cached = prepared.get(raw);
  if (cached) return cached;
  const points: MapPoint[] = raw.map((p) => [p[0], p[1], p[2]]);
  const runs: StillRun[] = [];
  let i = 0;
  while (i < raw.length) {
    const ax = raw[i][1];
    const az = raw[i][2];
    let j = i;
    while (j + 1 < raw.length) {
      const next = raw[j + 1];
      if (next[0] - raw[j][0] > 120) break;
      if (Math.hypot(next[1] - ax, next[2] - az) > STILL_RADIUS) break;
      j++;
    }
    if (j > i && raw[j][0] - raw[i][0] >= STILL_MIN_SEC) {
      let sx = 0;
      let sz = 0;
      for (let k = i; k <= j; k++) {
        sx += raw[k][1];
        sz += raw[k][2];
      }
      const x = sx / (j - i + 1);
      const z = sz / (j - i + 1);
      for (let k = i; k <= j; k++) points[k] = [raw[k][0], x, z];
      runs.push({ idx0: i, idx1: j, from: raw[i][0], to: raw[j][0], x, z });
      i = j + 1;
    } else {
      i++;
    }
  }
  const res = { points, runs };
  prepared.set(raw, res);
  return res;
}

/** Позиция на отрезке между соседними точками: движение не скачет. */
export function pointAt(
  points: MapPoint[],
  t: number,
): { x: number; z: number; idx: number; time: number } | undefined {
  if (!points.length) return undefined;
  if (t < points[0][0]) return undefined;
  const idx = points.findIndex((p) => p[0] > t);
  const i = idx < 0 ? points.length - 1 : Math.max(0, idx - 1);
  const p = points[i];
  const n = points[i + 1];
  if (!n || p[0] === n[0] || t <= p[0] || t >= n[0]) {
    return { x: p[1], z: p[2], idx: i, time: p[0] };
  }
  // Между точками с разрывом игрока не было: не придумываем позицию.
  if (isGap(p, n)) return undefined;
  const k = (t - p[0]) / (n[0] - p[0]);
  return { x: p[1] + (n[1] - p[1]) * k, z: p[2] + (n[2] - p[2]) * k, idx: i, time: p[0] };
}

/** Сколько секунд игрок стоит на месте к моменту `cutoff`. */
export function stillSeconds(prep: PreparedTrack, cutoff: number): number {
  const cur = pointAt(prep.points, cutoff);
  if (!cur) return Infinity;
  const lastTime = prep.points[prep.points.length - 1][0];
  if (cutoff > lastTime) {
    const tail = prep.runs[prep.runs.length - 1];
    if (tail && tail.idx1 === prep.points.length - 1 && cur.idx === tail.idx1) {
      return Math.max(0, cutoff - tail.from);
    }
    return Math.max(0, cutoff - lastTime);
  }
  for (const run of prep.runs) {
    if (cutoff < run.from) break;
    if (cutoff <= run.to && cur.idx >= run.idx0 && cur.idx <= run.idx1) {
      return Math.max(0, cutoff - run.from);
    }
  }
  return 0;
}

export interface DeadState {
  death: GvgDeath;
  x: number;
  z: number;
}

/** Движение дальше этого радиуса после смерти означает, что игрок возродился. */
const REVIVE_RADIUS = 30;

/** Мёртв ли игрок в момент `cutoff`; возвращает последнюю смерть и её точку. */
export function deathStateAt(
  points: MapPoint[],
  deaths: GvgDeath[],
  cutoff: number,
): DeadState | undefined {
  let latest: GvgDeath | undefined;
  for (const d of deaths) {
    if (d.time <= cutoff && (!latest || d.time >= latest.time)) latest = d;
  }
  if (!latest) return undefined;
  let x = latest.x;
  let z = latest.z;
  if (x == null || z == null) {
    let p: MapPoint | undefined;
    for (const q of points) {
      if (q[0] <= latest.time) p = q;
      else break;
    }
    if (!p) p = points[0];
    if (!p) return undefined;
    x = p[1];
    z = p[2];
  }
  for (const p of points) {
    if (p[0] <= latest.time || p[0] > cutoff) continue;
    if (Math.hypot(p[1] - x, p[2] - z) > REVIVE_RADIUS) return undefined;
  }
  return { death: latest, x, z };
}
