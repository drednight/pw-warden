/** Чистые расчёты для карты ГВГ: стоянка, позиция на треке, смерть игрока. */
import type { GvgDeath, GvgMapTrack } from "../types";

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
  const len = points.length;
  if (!len) return undefined;
  if (t < points[0][0]) return undefined;
  // Бинарный поиск: карта вызывает pointAt для каждого трека на каждом кадре.
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  const i = lo === 0 ? 0 : Math.min(len - 1, lo - 1);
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

export interface MachineStatus {
  alive: boolean;
  hp?: number;
  rate: number;
  withering: boolean;
  remaining?: number;
  driver: number;
}

/** Отсчёт жизни осадной машины: 12 500 единиц счётчика в секунду, 10 минут. */
export const MACHINE_LIFE_RATE = 12_500;
export const MACHINE_LIFE_MAX = 600;

/** Состояние осадной машины на выбранное время: HP, скорость увядания и водитель. */
export function machineStatus(track: GvgMapTrack, cutoff: number): MachineStatus {
  let driver = 0;
  let lastBind = -Infinity;
  for (const [bt, pid] of track.binds ?? []) {
    if (bt > cutoff) break;
    if (bt >= lastBind) {
      lastBind = bt;
      driver = pid;
    }
  }
  if (driver && cutoff - lastBind > 10) driver = 0;
  const hpPts = track.hp ?? [];
  // Жизнь машины не дольше 10 минут от появления; скачок счётчика вверх
  // означает новую машину с тем же WID, и отсчёт начинается заново.
  let lifeStart = Math.min(
    track.points?.[0]?.[0] ?? Infinity,
    hpPts[0]?.[0] ?? Infinity,
    track.binds?.[0]?.[0] ?? Infinity,
  );
  let prevHp = 0;
  for (const [t, v] of hpPts) {
    if (t > cutoff) break;
    if (v > prevHp + 100_000) lifeStart = t;
    prevHp = v;
  }
  if (Number.isFinite(lifeStart) && cutoff > lifeStart + MACHINE_LIFE_MAX + 2) {
    return { alive: false, rate: MACHINE_LIFE_RATE, withering: false, driver: 0 };
  }
  if (!hpPts.length) return { alive: true, rate: MACHINE_LIFE_RATE, withering: false, driver };
  let idx = -1;
  for (let i = 0; i < hpPts.length; i++) {
    if (hpPts[i][0] <= cutoff) idx = i;
    else break;
  }
  if (idx < 0) return { alive: true, rate: MACHINE_LIFE_RATE, withering: false, driver };
  let hp = hpPts[idx][1];
  let lo = idx;
  while (lo > 0 && hpPts[idx][0] - hpPts[lo - 1][0] <= 12) lo--;
  let rate = 0;
  if (idx > lo) {
    const dt = hpPts[idx][0] - hpPts[lo][0];
    const dh = hpPts[lo][1] - hpPts[idx][1];
    if (dt > 1 && dh > 0) rate = dh / dt;
  }
  if (!(rate > 1000)) rate = MACHINE_LIFE_RATE;
  const last = hpPts[hpPts.length - 1];
  let alive = hp > 0;
  if (cutoff > last[0]) {
    let l = hpPts.length - 1;
    while (l > 0 && last[0] - hpPts[l - 1][0] <= 12) l--;
    let endRate = MACHINE_LIFE_RATE;
    if (l < hpPts.length - 1) {
      const dt = last[0] - hpPts[l][0];
      const dh = hpPts[l][1] - last[1];
      if (dt > 1 && dh > 0) endRate = dh / dt;
    }
    if (!(endRate > 1000)) endRate = MACHINE_LIFE_RATE;
    rate = endRate;
    hp = Math.max(0, last[1] - endRate * (cutoff - last[0]));
    alive = cutoff <= last[0] + Math.max(0, last[1]) / endRate + 1.5;
  }
  const withering = alive && rate > 20000;
  return {
    alive,
    hp,
    rate,
    withering,
    remaining: alive ? Math.max(0, hp / rate) : 0,
    driver: alive ? driver : 0,
  };
}

/** Секунды -> `М:СС`. */
export function fmtRemain(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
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
