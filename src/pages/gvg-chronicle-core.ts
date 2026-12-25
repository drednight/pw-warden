/** «Хроника ГВГ»: расчёты для нового концепта просмотра боя. */
import type {
  GvgClan,
  GvgDeath,
  GvgDeaths,
  GvgEventRef,
  GvgHealPair,
  GvgHealPlayer,
  GvgHealReport,
  GvgJournal,
  GvgMap,
  GvgMapTrack,
  GvgPlayer,
  GvgReport,
  GvgSummaryPlayer,
  PlayerSummary,
  PlayersReport,
} from "../types";

export interface ChronicleData {
  event: GvgEventRef;
  report: GvgReport;
  players: PlayersReport;
  heal: GvgHealReport;
  journal: GvgJournal;
  deaths: GvgDeaths;
  map: GvgMap;
}

export interface ChronicleRange {
  t0: number;
  t1: number;
  duration: number;
}

export type ChronicleBeatKind = "phase" | "interval" | "dragon" | "death";

export interface ChronicleBeat {
  id: string;
  kind: ChronicleBeatKind;
  t: number;
  u: number;
  title: string;
  sub: string;
  clan?: string;
  color?: string;
  weight: number;
}

export interface RhythmPoint {
  u: number;
  damage: number;
  heal: number;
  utility: number;
  deaths: number;
}

export interface ChronicleRhythm {
  points: RhythmPoint[];
  maxDamage: number;
  maxHeal: number;
  maxUtility: number;
  maxDeaths: number;
}

export interface ChronicleKpis {
  damage: number;
  damageIn: number;
  heal: number;
  kills: number;
  deaths: number;
  players: number;
  dragons: number;
  scripts: number;
  machineSeconds: number;
  journalRows: number;
}

export interface ChronicleClan {
  name: string;
  damage: number;
  players: number;
  share: number;
  hits: number;
  color: string;
}

export interface ChronicleDragon {
  key: string;
  title: string;
  name: string;
  event: string;
  date: string;
  duration: number;
  total: number;
  killer: string;
  win: string;
  spawn: string;
  clans: GvgClan[];
  topPlayers: GvgPlayer[];
  color: string;
}

export interface ChronicleHealer extends GvgHealPlayer {
  utility: number;
  totalHeal: number;
  topTarget: string;
  topTargetAmount: number;
  color: string;
}

export const CLAN_COLORS: Record<string, string> = {
  Eternals: "#5aa9ff",
  Aura: "#ff7a70",
  "Не игрок": "#667085",
};

const PALETTE = [
  "#ff7a70",
  "#5aa9ff",
  "#f0ba62",
  "#6ee7d0",
  "#c79cff",
  "#f48fb1",
  "#a3e635",
  "#ff9f43",
  "#7dd3fc",
  "#e879f9",
];

function hashText(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

export function clanColor(name: string): string {
  const key = (name || "").trim();
  if (CLAN_COLORS[key]) return CLAN_COLORS[key];
  if (!key) return "#7c8ba3";
  return PALETTE[hashText(key) % PALETTE.length];
}

export function fmtClock(sec: number | null | undefined): string {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function shortNum(n: number | null | undefined): string {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2).replace(".", ",")}M`;
  if (Math.abs(v) >= 10_000) return `${(v / 1000).toFixed(1).replace(".", ",")}K`;
  return Math.round(v).toLocaleString("ru-RU");
}

export function exactNum(n: number | null | undefined): string {
  return Math.round(Number(n) || 0).toLocaleString("ru-RU");
}

export function eventDateKey(date: string): number {
  const [d, m, y] = (date || "").split(".").map(Number);
  if (!d || !m || !y) return 0;
  return y * 10000 + m * 100 + d;
}

function windowSpan(hour: string): string {
  const h = Number(hour.slice(0, 2));
  if (!Number.isFinite(h) || !hour) return hour;
  return `${hour}–${String((h + 2) % 24).padStart(2, "0")}:00`;
}

function mskClock(epoch: number): string {
  if (!epoch) return "";
  const d = new Date((epoch + 3 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** Промежуток окна: реальные границы по HP строений, иначе номинальные 2 часа. */
export function eventWindowSpan(ev: GvgEventRef, hour: string): string {
  const span = ev.spans?.find((s) => s.window === hour);
  if (span && span.end > span.start) return `${mskClock(span.start)}–${mskClock(span.end)}`;
  return windowSpan(hour);
}

/** Название события: дата · промежутки записей · ники (мои записи — «моя»). */
export function eventHeading(ev: GvgEventRef): string {
  const windows = ev.windows?.length ? ev.windows : ev.event ? [ev.event] : [];
  const parts = [ev.date || "дата неизвестна"];
  if (windows.length) parts.push(windows.map((w) => eventWindowSpan(ev, w)).join(", "));
  const recorders = (ev.recorders ?? []).filter(Boolean);
  if (recorders.length) parts.push(recorders.join("+"));
  return parts.join(" · ");
}

export function chronicleStem(ev: GvgEventRef): string {
  const date = (ev.date || "ГВГ").replace(/[^\d.-]+/g, "_");
  const period = (ev.event || "всё").replace(/[^\wа-яА-Я-]+/g, "_");
  return `ГВГ_Хроника_${date}_${period}`;
}

/** Диапазон времени боя по карте: от первого появления до последнего события. */
export function mapRange(m: GvgMap): ChronicleRange {
  let t0 = Infinity;
  let t1 = -Infinity;
  const touch = (t: number) => {
    if (!Number.isFinite(t)) return;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  };
  for (const t of [...(m.tracks ?? []), ...(m.dragons ?? []), ...(m.machines ?? []), ...(m.self_tracks ?? [])]) {
    for (const p of t.points ?? []) touch(p[0]);
    for (const p of t.hp ?? []) touch(p[0]);
  }
  for (const d of m.deaths ?? []) touch(d.time);
  for (const i of m.intervals ?? []) {
    touch(i.start);
    touch(i.end);
  }
  for (const d of m.dragons ?? []) {
    for (const p of d.points ?? []) touch(p[0]);
  }
  // Начало ГВГ — вход в локацию, а не время до него.
  if (m.entry != null && Number.isFinite(m.entry) && Number.isFinite(t1) && m.entry < t1) {
    t0 = Math.max(t0, m.entry);
  }
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
    return { t0: 0, t1: 1, duration: 1 };
  }
  return { t0, t1, duration: t1 - t0 };
}

/** Хвост после последнего боевого события, чтобы в диапазон попал итог боя. */
const BATTLE_TAIL = 60;

/**
 * Диапазон боя для хроники: от входа в локацию/первой точки до последнего
 * боевого события (урон, лечение, смерть) плюс хвост. Иначе проигрывание
 * тянется всё время записи, включая простой после ГВГ.
 */
export function chronicleRange(data: ChronicleData): ChronicleRange {
  const r = mapRange(data.map);
  let last = -Infinity;
  const startedAt = data.journal?.started_at ?? 0;
  if (startedAt > 1_000_000_000) {
    for (const row of data.journal?.rows ?? []) {
      for (const b of row.buckets ?? []) last = Math.max(last, startedAt + b.t);
      last = Math.max(last, startedAt + (row.last ?? 0));
    }
  }
  for (const d of data.deaths?.deaths ?? []) last = Math.max(last, d.time);
  for (const d of data.map?.deaths ?? []) last = Math.max(last, d.time);
  if (!Number.isFinite(last)) return r;
  const end = Math.min(r.t1, Math.max(r.t0 + 1, last + BATTLE_TAIL));
  return { t0: r.t0, t1: end, duration: end - r.t0 };
}

export function timeAtU(range: ChronicleRange, u: number): number {
  return range.t0 + range.duration * Math.min(1, Math.max(0, u));
}

function trackStart(track: GvgMapTrack): number | undefined {
  const first = track.points?.[0]?.[0];
  return Number.isFinite(first) ? first : undefined;
}

export function buildChronicleBeats(
  data: ChronicleData,
  range: ChronicleRange,
  deathsList?: GvgDeath[],
): ChronicleBeat[] {
  const beats: ChronicleBeat[] = [];
  const uOf = (t: number) => Math.min(1, Math.max(0, (t - range.t0) / range.duration));
  const add = (
    id: string,
    kind: ChronicleBeatKind,
    t: number,
    title: string,
    sub: string,
    weight: number,
    clan?: string,
  ) => {
    if (!Number.isFinite(t)) return;
    if (t < range.t0 - 1 || t > range.t1 + 1) return;
    beats.push({
      id,
      kind,
      t,
      u: uOf(t),
      title,
      sub,
      clan,
      color: clan ? clanColor(clan) : undefined,
      weight,
    });
  };

  // Фазы по 10 отрезкам, чтобы даже без событий у ленты был ритм.
  for (let k = 1; k < 10; k++) {
    const t = range.t0 + (range.duration * k) / 10;
    add(`phase-${k}`, "phase", t, `Фаза ${k + 1}`, `${fmtClock(t - range.t0)} от входа в зону`, 0.35);
  }

  for (const [i, interval] of (data.map.intervals ?? []).entries()) {
    const title = interval.name || (interval.mob ? `Окно #${interval.mob}` : "Окно события");
    const side = interval.side ? ` · ${interval.side}` : "";
    add(
      `interval-${i}`,
      "interval",
      interval.start,
      title,
      `${fmtClock(interval.start - range.t0)}–${fmtClock(interval.end - range.t0)}${side}`,
      0.9,
      interval.side || undefined,
    );
  }

  const seenDragon = new Set<string>();
  for (const [i, d] of (data.map.dragons ?? []).entries()) {
    const t = trackStart(d) ?? range.t0;
    const key = `${d.id}:${d.nick}`;
    if (seenDragon.has(key)) continue;
    seenDragon.add(key);
    add(
      `dragon-${i}`,
      "dragon",
      t,
      `Дракон${d.nick ? ` · ${d.nick}` : ""}`,
      `появился на карте · ${fmtClock(t - range.t0)}`,
      1.1,
      d.guild || undefined,
    );
  }

  const deathsApi = data.deaths?.deaths ?? [];
  const list = deathsList ?? (deathsApi.length ? deathsApi : data.map?.deaths ?? []);
  for (const [i, d] of list.entries()) {
    const killer = d.killer_nick || (d.killer ? `#${d.killer}` : "неизвестный");
    const victim = d.victim_nick || (d.victim ? `#${d.victim}` : "неизвестный");
    const cls = [d.killer_class, d.victim_class].filter(Boolean).join(" → ");
    add(
      `death-${i}`,
      "death",
      d.time,
      `${killer} → ${victim}`,
      `${fmtClock(d.time - range.t0)}${cls ? ` · ${cls}` : ""}${d.victim_clan ? ` · ${d.victim_clan}` : ""}`,
      1.35,
      d.killer_clan || d.victim_clan || undefined,
    );
  }

  beats.sort((a, b) => a.t - b.t || b.weight - a.weight);
  // Оставляем ленту обозримой: если смертей очень много, самые плотные фазы всё равно видны.
  if (beats.length > 180) {
    const compact = beats.filter((b) => b.kind !== "phase");
    if (compact.length > 180) return compact.filter((_, i) => i % Math.ceil(compact.length / 180) === 0);
    return compact;
  }
  return beats;
}

function journalKindGroup(kind: string): "damage" | "heal" | "utility" {
  const k = (kind || "").toLowerCase();
  if (k.includes("урон")) return "damage";
  if (k.includes("леч")) return "heal";
  return "utility";
}

export function buildChronicleRhythm(
  data: ChronicleData,
  range: ChronicleRange,
  buckets = 58,
): ChronicleRhythm {
  const n = Math.max(8, buckets);
  const points: RhythmPoint[] = Array.from({ length: n }, (_, i) => ({
    u: n > 1 ? i / (n - 1) : 0,
    damage: 0,
    heal: 0,
    utility: 0,
    deaths: 0,
  }));
  const rows = data.journal?.rows ?? [];
  const startedAt = data.journal?.started_at ?? 0;
  const journalLast =
    rows.reduce((n, r) => Math.max(n, r.last ?? 0, ...(r.buckets ?? []).map((b) => b.t)), 0) || 1;
  // Журнал хранит секунды от начала записи, а карта и смерти — Unix-время.
  // Приводим журнал к оси карты; если карты нет, считаем от начала журнала.
  const hasMap = range.duration > 1 && range.t0 > 1_000_000_000;
  const axis0 = hasMap ? range.t0 : startedAt;
  const axisSpan = hasMap ? range.duration : journalLast;
  const absToU = (abs: number) => Math.min(1, Math.max(0, (abs - axis0) / axisSpan));
  const toAbs = (t: number) => {
    if (startedAt > 1_000_000_000) return startedAt + t;
    // Старые записи могли хранить в журнале уже абсолютное время.
    if (hasMap && t >= range.t0 - 3600 && t <= range.t0 + range.duration + 3600) return t;
    return axis0 + t;
  };
  const toU = (t: number) => absToU(toAbs(t));

  for (const row of rows) {
    const group = journalKindGroup(row.kind);
    for (const b of row.buckets ?? []) {
      const u = toU(b.t);
      const idx = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
      const value = group === "utility" ? b.hits : b.amount || b.hits;
      if (group === "damage") points[idx].damage += value;
      else if (group === "heal") points[idx].heal += value;
      else points[idx].utility += value;
    }
  }

  const deathList = data.deaths?.deaths?.length ? data.deaths.deaths : data.map?.deaths ?? [];
  for (const d of deathList) {
    const u = absToU(d.time);
    const idx = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
    points[idx].deaths += 1;
  }

  return {
    points,
    maxDamage: Math.max(1, ...points.map((p) => p.damage)),
    maxHeal: Math.max(1, ...points.map((p) => p.heal)),
    maxUtility: Math.max(1, ...points.map((p) => p.utility)),
    maxDeaths: Math.max(1, ...points.map((p) => p.deaths)),
  };
}

export function chronicleKpis(data: ChronicleData): ChronicleKpis {
  const players = data.players?.players ?? [];
  const sum = (fn: (p: PlayerSummary) => number) => players.reduce((acc, p) => acc + (Number(fn(p)) || 0), 0);
  const dragons = (data.report?.events ?? []).reduce((n, e) => n + (e.dragons?.length ?? 0), 0);
  const fallbackDragons = data.report?.summary?.dragons?.length ?? 0;
  return {
    damage: sum((p) => p.damage_out),
    damageIn: sum((p) => p.damage_in),
    heal: data.heal?.total_heal || sum((p) => p.heal_out),
    kills: sum((p) => p.kills),
    deaths: sum((p) => p.deaths),
    players: players.length,
    dragons: dragons || fallbackDragons,
    scripts: sum((p) => p.script_damage ?? 0),
    machineSeconds: sum((p) => p.machine_seconds),
    journalRows: data.journal?.rows?.length ?? 0,
  };
}

export function chronicleClans(data: ChronicleData): ChronicleClan[] {
  const raw = data.report?.summary?.clans ?? [];
  if (raw.length) {
    const total = raw.reduce((n, c) => n + (c.damage || 0), 0) || 1;
    return raw
      .slice()
      .sort((a, b) => b.damage - a.damage)
      .map((c) => ({
        name: c.name,
        damage: c.damage,
        players: c.players,
        share: (100 * c.damage) / total,
        hits: c.rows?.reduce((n, p) => n + (p.dragons || 0), 0) ?? 0,
        color: clanColor(c.name),
      }));
  }
  const map = new Map<string, ChronicleClan>();
  let total = 0;
  for (const p of data.players?.players ?? []) {
    const name = p.guild || "Без клана";
    const cur = map.get(name) ?? { name, damage: 0, players: 0, share: 0, hits: 0, color: clanColor(name) };
    cur.damage += p.damage_out;
    cur.players += 1;
    cur.hits += p.kills;
    map.set(name, cur);
    total += p.damage_out;
  }
  return [...map.values()]
    .sort((a, b) => b.damage - a.damage)
    .map((c) => ({ ...c, share: total ? (100 * c.damage) / total : 0 }));
}

export interface ChronicleDragonClan {
  name: string;
  damage: number;
  /** Сколько разных драконов бил клан. */
  dragons: number;
  share: number;
  color: string;
}

/** Урон по драконам в разрезе кланов (сумма по всем драконам события). */
export function chronicleDragonClans(data: ChronicleData): ChronicleDragonClan[] {
  const map = new Map<string, { damage: number; dragons: Set<string> }>();
  for (const d of chronicleDragons(data)) {
    for (const c of d.clans) {
      if (!c.name || c.damage <= 0) continue;
      const cur = map.get(c.name) ?? { damage: 0, dragons: new Set<string>() };
      cur.damage += c.damage;
      cur.dragons.add(d.key);
      map.set(c.name, cur);
    }
  }
  const total = [...map.values()].reduce((n, x) => n + x.damage, 0) || 1;
  return [...map.entries()]
    .map(([name, x]) => ({
      name,
      damage: x.damage,
      dragons: x.dragons.size,
      share: (100 * x.damage) / total,
      color: clanColor(name),
    }))
    .sort((a, b) => b.damage - a.damage);
}

export function chronicleDragons(data: ChronicleData): ChronicleDragon[] {
  const dragons = (data.report?.events ?? []).flatMap((ev) => ev.dragons ?? []);
  if (dragons.length) {
    return dragons.map((d, i) => ({
      key: `${d.mob || d.n}:${i}`,
      title: d.title || `Дракон ${d.n || i + 1}`,
      name: d.name || "—",
      event: d.event || "",
      date: d.date || "",
      duration: d.duration || 0,
      total: d.total || d.clans?.reduce((n, c) => n + c.damage, 0) || 0,
      killer: d.killer || "",
      win: d.win || "",
      spawn: d.spawn || "",
      clans: (d.clans ?? []).slice().sort((a, b) => b.damage - a.damage),
      topPlayers: ((d.all_players?.length ? d.all_players : d.top_players) ?? []).slice(0, 4),
      color: clanColor(d.clans?.[0]?.name || ""),
    }));
  }
  return (data.report?.summary?.dragons ?? []).map((d, i) => ({
    key: `summary-${d.n}:${i}`,
    title: `Д${d.n}`,
    name: d.name || "Дракон",
    event: d.event || "",
    date: d.date || "",
    duration: 0,
    total: d.total || 0,
    killer: "",
    win: "",
    spawn: "",
    clans: [],
    topPlayers: [],
    color: "#f0ba62",
  }));
}

export interface ChronicleLink {
  dragon: string;
  nick: string;
  class: string;
  clan: string;
  skillId: number;
  skill: string;
  /** Секунда от первого удара по дракону. */
  at: number;
  /** Урон, полученный убийцей за время связи. */
  received: number;
  /** Урон, перенесённый связью на дракона. */
  transferred: number;
  /** Число перенесённых ударов. */
  hits: number;
  /** Источники входящего урона, который был перенесён. */
  sources: {
    id: number;
    nick: string;
    class: string;
    hits: number;
    transferred: number;
    received: number;
  }[];
}

/** Применения «Смертельной связи» Убийцами по драконам. */
export function chronicleLinks(data: ChronicleData): ChronicleLink[] {
  const out: ChronicleLink[] = [];
  for (const ev of data.report?.events ?? []) {
    for (const d of ev.dragons ?? []) {
      for (const m of d.mass ?? []) {
        if (!m.deadly) continue;
        out.push({
          dragon: d.title || d.name || `Дракон ${d.n}`,
          nick: m.nick,
          class: m.class,
          clan: m.clan,
          skillId: m.skill,
          skill: m.skill_name,
          at: m.at,
          received: m.link_received ?? 0,
          transferred: m.link_damage ?? 0,
          hits: m.link_hits ?? 0,
          sources: m.link_sources ?? [],
        });
      }
    }
  }
  return out.sort((a, b) => a.dragon.localeCompare(b.dragon, "ru") || a.at - b.at);
}

export interface ChronicleDragonTopPlayer {
  id: number;
  nick: string;
  class: string;
  clan: string;
  damage: number;
  share: number;
}

export interface ChronicleDragonDamage {
  key: string;
  title: string;
  name: string;
  event: string;
  date: string;
  total: number;
  share: number;
  players: number;
  clans: number;
  top: ChronicleDragonTopPlayer[];
}

export interface ChronicleTopPlayer {
  id: number;
  nick: string;
  class: string;
  clan: string;
  damage: number;
  share: number;
  dragons: number;
}

function summaryPlayerRows(data: ChronicleData): GvgSummaryPlayer[] {
  return (data.report?.summary?.clans ?? []).flatMap((c) => c.rows ?? []);
}

/** Урон по каждому дракону с топом игроков: агрегирует разбивку из сводки отчёта. */
export function chronicleDragonDamage(data: ChronicleData, topLimit = 5): ChronicleDragonDamage[] {
  const dragons = data.report?.summary?.dragons ?? [];
  const rows = summaryPlayerRows(data);
  const list = dragons.map((d, i) => {
    const per = rows
      .map((p) => ({ p, damage: p.by_dragon?.[i] ?? 0 }))
      .filter((x) => x.damage > 0)
      .sort((a, b) => b.damage - a.damage || a.p.nick.localeCompare(b.p.nick, "ru"));
    const total = per.length ? per.reduce((n, x) => n + x.damage, 0) : d.total || 0;
    return {
      key: `${d.n}:${i}`,
      title: d.title || `Дракон ${d.n}`,
      name: d.name || "Дракон",
      event: d.event || "",
      date: d.date || "",
      total,
      share: 0,
      players: per.length,
      clans: new Set(per.map((x) => x.p.clan).filter(Boolean)).size,
      top: per.slice(0, Math.max(0, topLimit)).map((x) => ({
        id: x.p.id,
        nick: x.p.nick,
        class: x.p.class,
        clan: x.p.clan,
        damage: x.damage,
        share: total ? (100 * x.damage) / total : 0,
      })),
    };
  });
  const grand = list.reduce((n, d) => n + d.total, 0);
  return list.map((d) => ({ ...d, share: grand ? (100 * d.total) / grand : 0 }));
}

/** Топ игроков по урону в драконах: из сводки отчёта, а без неё — из отчёта игроков. */
export function chronicleTopPlayers(data: ChronicleData, limit = 5): ChronicleTopPlayer[] {
  const rows = summaryPlayerRows(data);
  if (rows.length) {
    const total = rows.reduce((n, p) => n + (p.damage || 0), 0) || 1;
    return rows
      .slice()
      .sort((a, b) => b.damage - a.damage || a.nick.localeCompare(b.nick, "ru"))
      .slice(0, Math.max(0, limit))
      .map((p) => ({
        id: p.id,
        nick: p.nick,
        class: p.class,
        clan: p.clan,
        damage: p.damage,
        share: (100 * p.damage) / total,
        dragons: p.dragons,
      }));
  }
  const players = data.players?.players ?? [];
  const total = players.reduce((n, p) => n + (p.damage_out || 0), 0) || 1;
  return players
    .slice()
    .sort((a, b) => b.damage_out - a.damage_out || a.nick.localeCompare(b.nick, "ru"))
    .slice(0, Math.max(0, limit))
    .map((p) => ({
      id: p.id,
      nick: p.nick,
      class: p.class,
      clan: p.guild,
      damage: p.damage_out || 0,
      share: (100 * (p.damage_out || 0)) / total,
      dragons: 0,
    }));
}

export function chronicleHealers(data: ChronicleData): ChronicleHealer[] {
  const pairs = data.heal?.pairs ?? [];
  const players = data.heal?.players ?? [];
  const bestPair = new Map<number, GvgHealPair>();
  for (const pair of pairs) {
    const cur = bestPair.get(pair.healer);
    if (!cur || pair.amount > cur.amount) bestPair.set(pair.healer, pair);
  }
  return players
    .map((p) => {
      const utility = (p.cleanse || 0) + (p.dispel || 0) + (p.save || 0) + (p.control || 0);
      const top = bestPair.get(p.id);
      const totalHeal = (p.heal_out || 0) + (p.heal_in || 0);
      return {
        ...p,
        utility,
        totalHeal,
        topTarget: top?.target_nick || "",
        topTargetAmount: top?.amount || 0,
        color: clanColor(p.guild || ""),
      };
    })
    .sort((a, b) => b.heal_out - a.heal_out || b.utility - a.utility || a.nick.localeCompare(b.nick, "ru"));
}

export function constellationPlayers(data: ChronicleData, className = ""): PlayerSummary[] {
  const players = (data.players?.players ?? []).filter(
    (p) =>
      (p.damage_out || 0) + (p.heal_out || 0) > 0 &&
      (!className || p.class === className),
  );
  const impact = (p: PlayerSummary) => (p.damage_out || 0) + (p.heal_out || 0) * 3 + (p.kills || 0) * 12000;
  return players.sort((a, b) => impact(b) - impact(a) || a.nick.localeCompare(b.nick, "ru")).slice(0, 22);
}

export function topJournalRows(journal: GvgJournal, kindFilter = ""): GvgJournal["rows"] {
  const rows = journal?.rows ?? [];
  const filtered = kindFilter ? rows.filter((r) => r.kind === kindFilter) : rows;
  return filtered
    .slice()
    .sort((a, b) => (b.amount || 0) - (a.amount || 0) || (b.hits || 0) - (a.hits || 0) || a.skill_name.localeCompare(b.skill_name, "ru"));
}

export function journalKindColor(kind: string): string {
  const k = (kind || "").toLowerCase();
  if (k.includes("урон")) return "#ff7a70";
  if (k.includes("леч")) return "#6ee7d0";
  if (k.includes("очищ")) return "#f0ba62";
  if (k.includes("рассеив")) return "#c79cff";
  if (k.includes("контрол")) return "#f48fb1";
  if (k.includes("бафф")) return "#5aa9ff";
  if (k.includes("дебафф")) return "#ff9f43";
  if (k.includes("смерт")) return "#94a3b8";
  return "#a3e635";
}
