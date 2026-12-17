/** Чистая логика страницы «Арена»: шмот по дню недели, недели с среды, команда и периоды. */
import type { ArenaMatch } from "../types";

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
