/** Чистая логика страницы «Арена»: шмот по дню недели, недели с среды, команда и периоды. */
import type { ArenaMatch, ArenaSummonDamage } from "../types";
import { mskTime } from "../util";

export type GearKind = "own" | "equal";
export type PeriodKind = "season" | "activity" | "offseason";

export interface PeriodRange {
  kind: PeriodKind;
  /** Дата МСК `ГГГГ-ММ-ДД`; пусто — без нижней/верхней границы. */
  from: string;
  to: string;
}

export interface ArenaConfig {
  /** Активная команда (или поиск по названию). */
  team: string;
  /** Поиск по нику персонажа (в том числе по прежним командам). */
  character: string;
  /** Сохранённые команды, по которым ведётся статистика. */
  teams: string[];
  periods: PeriodRange[];
  /** Выбранные фильтры страницы (переживают переход по разделам). */
  period: PeriodKind | "all";
  gear: GearKind | "all";
  rewardFights: number;
  rewardWins: number;
}

export const DEFAULT_ARENA_CONFIG: ArenaConfig = {
  team: "",
  character: "",
  teams: [],
  periods: [],
  period: "all",
  gear: "all",
  rewardFights: 0,
  rewardWins: 0,
};

export const PERIOD_LABELS: Record<PeriodKind, string> = {
  season: "Сезон",
  activity: "Активность",
  offseason: "Межсезонье",
};

export const PERIOD_KINDS: PeriodKind[] = ["season", "activity", "offseason"];

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, "0");

function mskDate(ts: number): Date {
  return new Date((ts + 3 * 3600) * 1000);
}

/** Календарная дата по Москве: `ГГГГ-ММ-ДД`. */
export function mskDateKey(ts: number): string {
  const d = mskDate(ts);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Свой шмот: Ср, Пт, Вс, Пн. Равный: Чт, Сб, Вт. */
export function gearKind(ts?: number | null): GearKind | null {
  if (!ts) return null;
  const dow = mskDate(ts).getUTCDay();
  if (dow === 3 || dow === 5 || dow === 0 || dow === 1) return "own";
  return "equal";
}

export function gearLabel(kind: GearKind | null): string {
  if (kind === "own") return "Свой шмот";
  if (kind === "equal") return "Равный шмот";
  return "";
}

const SUMMON_KINDS: [string, number[]][] = [
  ["Дух меча (Страж)", [1878, 1879, 1880]],
  ["Фантом Мистика", [1524, 1525, 1526, 1527, 1528, 1529]],
  ["Бог пустоты", [3278, 3317, 3279, 3280, 6360]],
  ["Растения Мистика", [3274, 3264, 3267, 3268, 4087, 6334, 8641, 8645]],
  ["Питомец", [796, 798, 2079]],
];

/** Человекочитаемый тип призыва по его боевым навыкам. */
export function summonKindName(s: ArenaSummonDamage): string {
  const ids = new Set((s.skills ?? []).map((k) => k.skill));
  for (const [name, list] of SUMMON_KINDS) {
    if (list.some((id) => ids.has(id))) return name;
  }
  if ((s.skills ?? []).some((k) => /заросл|вьюнок|анемон|трав|растен|шип/i.test(k.name))) {
    return "Растение Мистика";
  }
  return `Призыв #${s.id}`;
}

const HEAL_SKILL_IDS = new Set([
  15, 16, 44, 113, 114, 115, 116, 122, 192, 227, 231, 258, 307, 329, 330, 363, 366, 370,
  462, 463, 542, 543, 544, 545, 546, 547, 552, 553, 554, 555, 568, 569, 650, 651, 664,
  1006, 1027, 1087, 1094, 1135, 1179, 1197, 1212, 1248, 1249, 1276, 1277, 1373, 1381, 1393,
  1394, 1498, 1500, 1632, 1633, 1656, 1714, 1715, 1727, 1766, 1813, 1861, 1920, 2223, 2676,
  3213, 3240, 3261, 3356, 3357, 3358, 3359, 3362, 3363, 3462, 3467, 3538, 3543, 3546, 3548,
  3549, 3550, 3552, 3553, 3555, 3556, 3559, 3560, 3561, 3562, 3563, 3830, 4052, 4053, 4054,
  4055, 4056, 4057, 4060, 4062, 4063, 4076, 4077, 4078, 4079, 4080, 4081, 5002, 5125, 5192,
  5194, 5402, 5431, 5432, 5461, 5463, 5464, 6084, 6087, 6289, 6292, 6294, 6518, 6642, 6971,
  6973, 6974, 6976, 7453, 7559, 7560, 7561, 7562, 7563, 7564, 7589, 7590, 7591, 7592, 7593,
  7594, 7622, 7623, 7875, 7876, 8118, 8119, 8253, 8493,
]);
const PET_SKILL_IDS = new Set([
  687, 748, 749, 750, 751, 752, 753, 757, 795, 796, 797, 798, 799, 802, 1560, 2079,
]);
const SUMMON_ATTACK_IDS = new Set([
  1524, 1525, 1526, 1527, 1528, 1529, 1878, 1879, 1880, 3264, 3267, 3268, 3274, 3278, 3279,
  3280, 3317, 4087, 6334, 6360, 6420, 6421, 8641, 8645,
]);

/** Короткий тип навыка для бейджа в таблицах: лечение / призыв / питомец. */
export function skillKindTag(skill: number, name = ""): string {
  if (HEAL_SKILL_IDS.has(skill) || /исцел|лечен|восстанавлива\w* здоров/i.test(name)) return "лечение";
  if (SUMMON_ATTACK_IDS.has(skill) || /заросл|вьюнок|анемон/i.test(name)) return "призыв";
  if (PET_SKILL_IDS.has(skill)) return "питомец";
  return "";
}

export type SupportKind = "лечение" | "бафф" | "дебафф";

/** Одно событие поддержки: лечение, бафф или дебафф во времени. */
export interface ArenaSupportEvent {
  t: number | null;
  skill: number;
  name: string;
  kind: SupportKind;
  /** Сумма лечения (у применений из 85 может быть 0). */
  amount: number;
}

/** Событие поддержки с игроком и направлением для окна подробностей. */
export interface ArenaSupportEventDetail extends ArenaSupportEvent {
  peer: string;
  outgoing: boolean;
}

/** Строка поддержки по одному игроку: кому/от кого и сколько. */
export interface ArenaSupportRow {
  key: string;
  name: string;
  heal: number;
  buffs: number;
  debuffs: number;
  events: ArenaSupportEvent[];
}

function nearTime(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) <= 2;
}

/**
 * Поддержка выбранного персонажа: лечение (602/85) и эффекты (139)
 * в направлении `out` (применил он) или `in` (применили к нему).
 */
export function supportRows(m: ArenaMatch, idx: number, direction: "out" | "in"): ArenaSupportRow[] {
  const rows = new Map<string, ArenaSupportRow>();
  const add = (peer: number | null, peerName: string, ev: ArenaSupportEvent) => {
    // В «Поддержка по» не дублируем самого персонажа: это уже в «Поддержка от».
    if (direction === "in" && peer === idx) return;
    const key = peer != null ? `p:${peer}` : `id:${peerName}`;
    const row = rows.get(key) ?? {
      key,
      name: peerName || (peer != null ? `#${peer}` : "?"),
      heal: 0,
      buffs: 0,
      debuffs: 0,
      events: [],
    };
    if (ev.kind === "лечение") row.heal += ev.amount;
    else if (ev.kind === "бафф") row.buffs += 1;
    else row.debuffs += 1;
    row.events.push(ev);
    rows.set(key, row);
  };

  const healEvents = (m.heal_events ?? []).filter((h) =>
    direction === "out" ? h.caster === idx : h.target === idx,
  );
  for (const h of healEvents) {
    add(
      direction === "out" ? h.target : h.caster,
      direction === "out" ? h.target_name : h.caster_name,
      { t: h.t, skill: h.skill, name: h.name, kind: "лечение", amount: h.amount },
    );
  }
  // Применения из 85 без парного числового события 602: показываем без суммы.
  const used = new Set<number>();
  for (const c of m.heal_casts ?? []) {
    if (direction === "out" ? c.caster !== idx : c.target !== idx) continue;
    const dup = healEvents.findIndex(
      (h, i) => !used.has(i) && h.skill === c.skill && h.target === c.target && nearTime(h.t, c.t),
    );
    if (dup >= 0) {
      used.add(dup);
      continue;
    }
    add(
      direction === "out" ? c.target : c.caster,
      direction === "out" ? c.target_name : c.caster_name,
      { t: c.t, skill: c.skill, name: c.name, kind: "лечение", amount: 0 },
    );
  }
  for (const e of m.effects ?? []) {
    if (direction === "out" ? e.caster !== idx : e.target !== idx) continue;
    // Лечение уже учтено из 602/85.
    if (skillKindTag(e.skill, e.name) === "лечение") continue;
    const casterSide = e.caster != null ? m.participants[e.caster]?.side ?? 0 : 0;
    const targetSide = e.target != null ? m.participants[e.target]?.side ?? 0 : 0;
    const kind: SupportKind = casterSide && targetSide && casterSide !== targetSide ? "дебафф" : "бафф";
    add(
      direction === "out" ? e.target : e.caster,
      direction === "out" ? e.target_name : e.caster_name,
      { t: e.t, skill: e.skill, name: e.name, kind, amount: 0 },
    );
  }
  for (const row of rows.values()) {
    row.events.sort((a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY));
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.heal + b.buffs + b.debuffs - (a.heal + a.buffs + a.debuffs) ||
      a.name.localeCompare(b.name, "ru"),
  );
}

/** Все события одного навыка в обе стороны: кто применил/получил и когда. */
export function supportSkillEvents(m: ArenaMatch, idx: number, skill: number): ArenaSupportEventDetail[] {
  const collect = (direction: "out" | "in") =>
    supportRows(m, idx, direction).flatMap((row) =>
      row.events
        .filter((e) => e.skill === skill)
        .map((e) => ({ ...e, peer: row.name, outgoing: direction === "out" })),
    );
  return [...collect("out"), ...collect("in")].sort(
    (a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY),
  );
}

/** Бой начался вне обычного окна Арены 19:00–23:30 МСК. */
export function outsideArenaWindow(ts?: number | null): boolean {
  if (!ts) return false;
  const d = mskDate(ts);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return minutes < 19 * 60 || minutes > 23 * 60 + 30;
}

/** Начало недели Арены — среда (МСК), ключ `ГГГГ-ММ-ДД`. */
export function weekStartWed(ts: number): string {
  const d = mskDate(ts);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = new Date(day).getUTCDay();
  const sinceWed = (dow - 3 + 7) % 7;
  return new Date(day - sinceWed * DAY_MS).toISOString().slice(0, 10);
}

export function weekLabelWed(start: string): string {
  const [y, m, d] = start.split("-").map(Number);
  const base = Date.UTC(y, (m || 1) - 1, d || 1);
  const fmt = (t: number) => {
    const x = new Date(t);
    return `${pad2(x.getUTCDate())}.${pad2(x.getUTCMonth() + 1)}`;
  };
  return `Ср ${fmt(base)} – Вт ${fmt(base + 6 * DAY_MS)}`;
}

export function matchPeriodKind(m: ArenaMatch, ranges: PeriodRange[]): PeriodKind | null {
  const ts = m.started_at;
  if (!ts) return null;
  const key = mskDateKey(ts);
  let found: PeriodKind | null = null;
  for (const r of ranges) {
    if (!r.from && !r.to) continue;
    if ((!r.from || key >= r.from) && (!r.to || key <= r.to)) found = r.kind;
  }
  return found;
}

/** Сторона команды в бою: точное имя важнее вхождения подстроки. */
export function teamSide(m: ArenaMatch, query: string): 1 | 2 | 0 {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const a = (m.teams[0] ?? "").toLowerCase();
  const b = (m.teams[1] ?? "").toLowerCase();
  if (a === q) return 1;
  if (b === q) return 2;
  const inA = a.includes(q);
  const inB = b.includes(q);
  if (inA && !inB) return 1;
  if (inB && !inA) return 2;
  return inA ? 1 : 0;
}

export interface MatchFilter {
  team: string;
  character?: string;
  period: PeriodKind | "all";
  gear: GearKind | "all";
}

/** Новые бои сверху, самый старый — внизу. */
export function sortMatchesNewestFirst(matches: ArenaMatch[]): ArenaMatch[] {
  return matches.slice().sort((a, b) => {
    const ta = a.started_at ?? Number.NEGATIVE_INFINITY;
    const tb = b.started_at ?? Number.NEGATIVE_INFINITY;
    if (ta !== tb) return tb - ta;
    const bySession = b.session.localeCompare(a.session, "ru");
    if (bySession !== 0) return bySession;
    return b.stream - a.stream;
  });
}

export function filterArenaMatches(matches: ArenaMatch[], cfg: ArenaConfig, f: MatchFilter): ArenaMatch[] {
  const q = f.team.trim().toLowerCase();
  const nick = (f.character ?? "").trim().toLowerCase();
  return matches.filter((m) => {
    if (q && !m.teams.some((t) => t.toLowerCase().includes(q))) return false;
    if (nick && !m.participants.some((p) => p.name.toLowerCase().includes(nick))) return false;
    if (f.gear !== "all" && gearKind(m.started_at) !== f.gear) return false;
    if (f.period !== "all" && matchPeriodKind(m, cfg.periods) !== f.period) return false;
    return true;
  });
}

export function uniqueTeams(matches: ArenaMatch[]): string[] {
  const set = new Set<string>();
  for (const m of matches) for (const t of m.teams) if (t.trim()) set.add(t.trim());
  return [...set].sort((a, b) => a.localeCompare(b, "ru"));
}

export function uniqueCharacters(matches: ArenaMatch[]): string[] {
  const set = new Set<string>();
  for (const m of matches) for (const p of m.participants) if (p.name.trim()) set.add(p.name.trim());
  return [...set].sort((a, b) => a.localeCompare(b, "ru"));
}

export interface CharacterTeamStat {
  team: string;
  matches: number;
  wins: number;
  losses: number;
  lastTs: number;
}

/** Команды, в которых встречался персонаж (по всем выбранным боям). */
export function characterTeams(matches: ArenaMatch[], query: string): CharacterTeamStat[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const byTeam = new Map<string, CharacterTeamStat>();
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const sides = new Set<number>();
    for (const p of m.participants) {
      if (p.name.toLowerCase().includes(q)) sides.add(p.side);
    }
    if (!sides.size) continue;
    for (const side of sides) {
      const team = (m.teams[side - 1] ?? "").trim();
      if (!team) continue;
      let e = byTeam.get(team);
      if (!e) {
        e = { team, matches: 0, wins: 0, losses: 0, lastTs: 0 };
        byTeam.set(team, e);
      }
      e.matches += 1;
      if (m.winner === side) e.wins += 1;
      else if (m.winner) e.losses += 1;
      if ((m.started_at ?? 0) > e.lastTs) e.lastTs = m.started_at ?? 0;
    }
  }
  return [...byTeam.values()].sort((a, b) => b.matches - a.matches || a.team.localeCompare(b.team, "ru"));
}

export interface TeamPlayerStat {
  name: string;
  clan: string;
  cls: string;
  games: number;
  wins: number;
  losses: number;
  kills: number;
  deaths: number;
  damageOut: number;
  damageIn: number;
  rating: number;
  bestRating: number;
  winRate: number;
}

export interface TeamSummary {
  team: string;
  matches: number;
  wins: number;
  losses: number;
  players: TeamPlayerStat[];
}

export function teamSummary(matches: ArenaMatch[], query: string): TeamSummary | null {
  const q = query.trim();
  if (!q) return null;
  const players = new Map<string, TeamPlayerStat & { lastTs: number }>();
  let total = 0;
  let wins = 0;
  let losses = 0;
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const side = teamSide(m, q);
    if (!side) continue;
    total += 1;
    const won = m.winner === side;
    if (won) wins += 1;
    else if (m.winner) losses += 1;
    const ts = m.started_at ?? 0;
    for (const p of m.participants) {
      if (p.side !== side) continue;
      let e = players.get(p.name);
      if (!e) {
        e = {
          name: p.name, clan: "", cls: "", games: 0, wins: 0, losses: 0, kills: 0, deaths: 0,
          damageOut: 0, damageIn: 0, rating: 0, bestRating: 0, winRate: 0, lastTs: 0,
        };
        players.set(p.name, e);
      }
      e.games += 1;
      if (won) e.wins += 1;
      else if (m.winner) e.losses += 1;
      e.kills += p.kills;
      e.deaths += p.deaths;
      e.damageOut += p.damage_out;
      e.damageIn += p.damage_in;
      if (p.rating > e.bestRating) e.bestRating = p.rating;
      if (ts >= e.lastTs) {
        e.lastTs = ts;
        e.rating = p.rating;
        e.clan = p.clan;
        e.cls = p.class;
      }
    }
  }
  const list: TeamPlayerStat[] = [...players.values()]
    .map(({ lastTs: _lastTs, ...p }) => ({ ...p, winRate: p.games ? p.wins / p.games : 0 }))
    .sort((a, b) => b.games - a.games || b.damageOut - a.damageOut || a.name.localeCompare(b.name, "ru"));
  return { team: q, matches: total, wins, losses, players: list };
}

export interface WeekStat {
  start: string;
  label: string;
  matches: number;
  wins: number;
  losses: number;
  own: number;
  equal: number;
}

export function weekSummary(matches: ArenaMatch[], team: string): WeekStat[] {
  const byWeek = new Map<string, WeekStat>();
  for (const m of matches) {
    if (m.status !== "finished" || !m.started_at) continue;
    const start = weekStartWed(m.started_at);
    let e = byWeek.get(start);
    if (!e) {
      e = { start, label: weekLabelWed(start), matches: 0, wins: 0, losses: 0, own: 0, equal: 0 };
      byWeek.set(start, e);
    }
    e.matches += 1;
    const side = team.trim() ? teamSide(m, team) : m.local_team;
    if (side && m.winner) {
      if (m.winner === side) e.wins += 1;
      else e.losses += 1;
    }
    if (gearKind(m.started_at) === "own") e.own += 1;
    else e.equal += 1;
  }
  return [...byWeek.values()].sort((a, b) => b.start.localeCompare(a.start));
}

export interface PeriodStat {
  kind: PeriodKind;
  matches: number;
  wins: number;
  losses: number;
}

export function periodBreakdown(matches: ArenaMatch[], team: string, ranges: PeriodRange[]): PeriodStat[] {
  const out = new Map<PeriodKind, PeriodStat>(
    PERIOD_KINDS.map((kind) => [kind, { kind, matches: 0, wins: 0, losses: 0 }]),
  );
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const kind = matchPeriodKind(m, ranges);
    if (!kind) continue;
    const e = out.get(kind)!;
    e.matches += 1;
    const side = team.trim() ? teamSide(m, team) : m.local_team;
    if (side && m.winner) {
      if (m.winner === side) e.wins += 1;
      else e.losses += 1;
    }
  }
  return PERIOD_KINDS.map((kind) => out.get(kind)!);
}

export interface TeamOverviewRow {
  team: string;
  matches: number;
  wins: number;
  losses: number;
  players: number;
  kills: number;
  deaths: number;
  damage: number;
  rating: number;
  ratingDelta: number;
}

/** Сводка по всем командам из выборки (для карточки и CSV). */
export function allTeamStats(matches: ArenaMatch[]): TeamOverviewRow[] {
  interface Acc extends TeamOverviewRow {
    lastTs: number;
    names: Set<string>;
  }
  const by = new Map<string, Acc>();
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const ts = m.started_at ?? 0;
    for (const side of [1, 2] as const) {
      const name = (m.teams[side - 1] ?? "").trim() || `Команда ${side}`;
      let e = by.get(name);
      if (!e) {
        e = {
          team: name, matches: 0, wins: 0, losses: 0, players: 0,
          kills: 0, deaths: 0, damage: 0, rating: 0, ratingDelta: 0, lastTs: 0, names: new Set(),
        };
        by.set(name, e);
      }
      e.matches += 1;
      if (m.winner === side) e.wins += 1;
      else if (m.winner) e.losses += 1;
      e.kills += m.score[side - 1] ?? 0;
      e.deaths += m.deaths[side - 1] ?? 0;
      e.damage += m.team_damage[side - 1] ?? 0;
      e.ratingDelta += m.team_rating_delta[side - 1] ?? 0;
      if (ts >= e.lastTs) {
        e.lastTs = ts;
        e.rating = m.team_rating[side - 1] ?? 0;
      }
      for (const p of m.participants) if (p.side === side) e.names.add(p.name);
    }
  }
  return [...by.values()]
    .map(({ lastTs: _lastTs, names, ...row }) => ({ ...row, players: names.size }))
    .sort((a, b) => b.matches - a.matches || b.wins - a.wins || a.team.localeCompare(b.team, "ru"));
}

export interface PlayerSummaryRow {
  team: string;
  name: string;
  clan: string;
  cls: string;
  games: number;
  wins: number;
  losses: number;
  kills: number;
  deaths: number;
  damageOut: number;
  damageIn: number;
  rating: number;
}

/** Сводка по всем игрокам выборки с привязкой к команде боя. */
export function allPlayerStats(matches: ArenaMatch[]): PlayerSummaryRow[] {
  interface Acc extends PlayerSummaryRow {
    lastTs: number;
  }
  const by = new Map<string, Acc>();
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const ts = m.started_at ?? 0;
    for (const p of m.participants) {
      const team = (m.teams[p.side - 1] ?? "").trim() || `Команда ${p.side}`;
      const key = `${team}\u0001${p.name}`;
      let e = by.get(key);
      if (!e) {
        e = {
          team, name: p.name, clan: "", cls: "", games: 0, wins: 0, losses: 0,
          kills: 0, deaths: 0, damageOut: 0, damageIn: 0, rating: 0, lastTs: 0,
        };
        by.set(key, e);
      }
      e.games += 1;
      if (m.winner === p.side) e.wins += 1;
      else if (m.winner) e.losses += 1;
      e.kills += p.kills;
      e.deaths += p.deaths;
      e.damageOut += p.damage_out;
      e.damageIn += p.damage_in;
      if (ts >= e.lastTs) {
        e.lastTs = ts;
        e.rating = p.rating;
        e.clan = p.clan;
        e.cls = p.class;
      }
    }
  }
  return [...by.values()]
    .map(({ lastTs: _lastTs, ...row }) => row)
    .sort(
      (a, b) =>
        a.team.localeCompare(b.team, "ru") ||
        b.games - a.games ||
        b.damageOut - a.damageOut ||
        a.name.localeCompare(b.name, "ru"),
    );
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvLine(cells: unknown[]): string {
  return cells.map(csvCell).join(";");
}

function csvClock(t: number): string {
  const total = Math.max(0, Math.floor(t));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** CSV сводки выборки: команды, игроки, недели и список боёв. */
export function arenaSummaryCsv(matches: ArenaMatch[], cfg: ArenaConfig, title: string): string {
  const lines: string[] = [];
  const finished = matches.filter((m) => m.status === "finished");
  lines.push(csvLine([title]));
  lines.push(csvLine(["Сформировано", `${mskTime(Date.now() / 1000)} МСК`, "Боёв", matches.length, "Завершённых", finished.length]));
  lines.push("");

  lines.push("КОМАНДЫ");
  lines.push(csvLine(["Команда", "Боёв", "Побед", "Поражений", "Игроков", "Убийств", "Смертей", "Урон", "Рейтинг", "Δ рейтинга"]));
  for (const t of allTeamStats(matches)) {
    lines.push(csvLine([t.team, t.matches, t.wins, t.losses, t.players, t.kills, t.deaths, t.damage, t.rating, t.ratingDelta]));
  }
  lines.push("");

  lines.push("ИГРОКИ");
  lines.push(csvLine(["Команда", "Игрок", "Клан", "Класс", "Боёв", "Побед", "Поражений", "Убийств", "Смертей", "Урон", "Получено", "Рейтинг"]));
  for (const p of allPlayerStats(matches)) {
    lines.push(csvLine([p.team, p.name, p.clan, p.cls, p.games, p.wins, p.losses, p.kills, p.deaths, p.damageOut, p.damageIn, p.rating]));
  }
  lines.push("");

  lines.push("НЕДЕЛИ");
  lines.push(csvLine(["Неделя", "Боёв", "Свой шмот", "Равный шмот", "Побед", "Поражений"]));
  for (const w of weekSummary(matches, cfg.team)) {
    lines.push(csvLine([w.label, w.matches, w.own, w.equal, w.wins, w.losses]));
  }
  lines.push("");

  lines.push("БОИ");
  lines.push(csvLine(["Дата и время МСК", "Команда 1", "Команда 2", "Победитель", "Счёт", "Длительность", "Шмот", "Период", "Урон 1", "Урон 2"]));
  for (const m of matches) {
    if (m.status !== "finished") {
      lines.push(csvLine([m.started_at ? mskTime(m.started_at) : "", m.teams[0] ?? "", m.teams[1] ?? "", "", "", "", "", "", "", ""]));
      continue;
    }
    const kind = gearKind(m.started_at);
    const period = matchPeriodKind(m, cfg.periods);
    lines.push(
      csvLine([
        m.started_at ? mskTime(m.started_at) : "",
        m.teams[0] ?? "",
        m.teams[1] ?? "",
        m.winner ? (m.teams[m.winner - 1] ?? "") : "",
        `${m.score[0] ?? 0}:${m.score[1] ?? 0}`,
        csvClock(m.duration || 0),
        kind ? gearLabel(kind) : "",
        period ? PERIOD_LABELS[period] : "",
        m.team_damage[0] ?? 0,
        m.team_damage[1] ?? 0,
      ]),
    );
  }

  const summons: (string | number)[][] = [];
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const date = m.started_at ? mskTime(m.started_at) : "";
    for (const s of m.summon_damage ?? []) {
      const skills = s.skills
        .map((k) => `${k.name || `#${k.skill}`} — ${k.damage}${k.hits > 1 ? ` (${k.hits})` : ""}`)
        .join(", ");
      summons.push([
        date,
        m.teams[s.side - 1] ?? `Команда ${s.side}`,
        s.owner_name || "—",
        summonKindName(s),
        s.damage,
        s.hits,
        skills,
      ]);
    }
  }
  if (summons.length) {
    lines.push("");
    lines.push("ПРИЗЫВЫ");
    lines.push(csvLine(["Дата и время МСК", "Команда", "Владелец", "Призыв", "Урон", "Удары", "Навыки"]));
    for (const row of summons) lines.push(csvLine(row));
  }

  const heals: (string | number)[][] = [];
  const summonCasts: (string | number)[][] = [];
  for (const m of matches) {
    if (m.status !== "finished") continue;
    const date = m.started_at ? mskTime(m.started_at) : "";
    const healBy = new Map<
      string,
      { caster: string; skill: string; amount: number; events: number; casts: number; targets: Set<string> }
    >();
    const healEntry = (caster: string, skillId: number, name: string) => {
      const key = `${caster}\u0001${skillId}`;
      let e = healBy.get(key);
      if (!e) {
        e = { caster, skill: name, amount: 0, events: 0, casts: 0, targets: new Set<string>() };
        healBy.set(key, e);
      }
      return e;
    };
    for (const h of m.heal_events ?? []) {
      const e = healEntry(h.caster_name, h.skill, h.name);
      e.amount += h.amount;
      e.events += 1;
      e.targets.add(h.target_name || `#${h.target ?? 0}`);
    }
    for (const h of m.heal_casts ?? []) {
      const e = healEntry(h.caster_name, h.skill, h.name);
      e.casts += 1;
      e.targets.add(h.target_name || `#${h.target ?? 0}`);
    }
    for (const h of healBy.values()) {
      heals.push([date, h.caster, h.skill, h.amount, h.events, h.casts, h.targets.size]);
    }
    const sumBy = new Map<string, { caster: string; kind: string; skill: string; count: number }>();
    for (const s of m.summon_casts ?? []) {
      const key = `${s.caster_name}\u0001${s.skill}`;
      const e = sumBy.get(key) ?? { caster: s.caster_name, kind: s.kind, skill: s.name, count: 0 };
      e.count += 1;
      sumBy.set(key, e);
    }
    for (const s of sumBy.values()) {
      summonCasts.push([date, s.caster, s.kind, s.skill, s.count]);
    }
  }
  if (heals.length) {
    lines.push("");
    lines.push("ЛЕЧЕНИЕ");
    lines.push(csvLine(["Дата и время МСК", "Игрок", "Навык", "Сумма лечения", "Событий (602)", "Применений (85)", "Целей"]));
    for (const row of heals) lines.push(csvLine(row));
  }
  if (summonCasts.length) {
    lines.push("");
    lines.push("ПРИЗЫВЫ (ПРИМЕНЕНИЯ)");
    lines.push(csvLine(["Дата и время МСК", "Игрок", "Призыв", "Навык", "Применений"]));
    for (const row of summonCasts) lines.push(csvLine(row));
  }
  return lines.join("\r\n") + "\r\n";
}
