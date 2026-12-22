import { describe, expect, it } from "vitest";
import type { ArenaMatch, ArenaPlayer, ArenaSummonDamage } from "../types";
import {
  allPlayerStats,
  allTeamStats,
  arenaSummaryCsv,
  characterTeams,
  filterArenaMatches,
  gearKind,
  matchPeriodKind,
  outsideArenaWindow,
  skillKindTag,
  sortMatchesNewestFirst,
  supportRows,
  supportSkillEvents,
  summonKindName,
  teamSide,
  teamSummary,
  weekStartWed,
  weekSummary,
  DEFAULT_ARENA_CONFIG,
  type ArenaConfig,
} from "./arena-logic";

/** Московское время → Unix-секунды. */
const msk = (y: number, mo: number, d: number, h = 20, mi = 0) =>
  Date.UTC(y, mo - 1, d, h - 3, mi) / 1000;

function player(side: number, name: string, over: Partial<ArenaPlayer> = {}): ArenaPlayer {
  return {
    side, name, class: "Лучник", clan: "", kills: 0, deaths: 0, rating: 2000,
    wins: 10, games: 20, damage_out: 0, damage_in: 0, local: false, ...over,
    assists: over.assists ?? 0,
  };
}

function match(over: Partial<ArenaMatch> = {}): ArenaMatch {
  return {
    session: "s", session_path: "p", stream: 1, status: "finished",
    teams: ["Моя", "Чужая"], winner: 1, local_team: 1,
    score: [0, 0], deaths: [0, 0], death_events: [], team_rating: [0, 0], team_rating_delta: [0, 0],
    team_games: [0, 0], team_damage: [0, 0], participants: [], damage: [], summon_damage: [], heal_casts: [], heal_events: [], summon_casts: [], hits: 0,
    local_out: null, local_in: null, observer_out: [], observer_in: [],
    started_at: msk(2026, 12, 16, 20), duration: 300, merged_sessions: [], note: "", ...over,
  };
}

describe("arena-logic: шмот и недели", () => {
  it("делит дни недели на свой и равный шмот", () => {
    expect(gearKind(msk(2026, 12, 16))).toBe("own");   // среда
    expect(gearKind(msk(2026, 12, 17))).toBe("equal"); // четверг
    expect(gearKind(msk(2026, 12, 18))).toBe("own");   // пятница
    expect(gearKind(msk(2026, 12, 19))).toBe("equal"); // суббота
    expect(gearKind(msk(2026, 12, 20))).toBe("own");   // воскресенье
    expect(gearKind(msk(2026, 12, 21))).toBe("own");   // понедельник
    expect(gearKind(msk(2026, 12, 22))).toBe("equal"); // вторник
    expect(gearKind(null)).toBeNull();
  });

  it("помечает бои вне окна 19:00–23:30 МСК", () => {
    expect(outsideArenaWindow(msk(2026, 12, 16, 18, 59))).toBe(true);
    expect(outsideArenaWindow(msk(2026, 12, 16, 19, 0))).toBe(false);
    expect(outsideArenaWindow(msk(2026, 12, 16, 23, 30))).toBe(false);
    expect(outsideArenaWindow(msk(2026, 12, 16, 23, 31))).toBe(true);
    expect(outsideArenaWindow(null)).toBe(false);
  });

  it("определяет тип призыва по навыкам", () => {
    const base: ArenaSummonDamage = { id: 1, owner: null, owner_name: "", side: 1, damage: 100, hits: 2, skills: [], events: [] };
    expect(summonKindName({ ...base, skills: [{ skill: 1879, name: "Удар демона", damage: 50, hits: 1 }] })).toContain("Дух меча");
    expect(summonKindName({ ...base, skills: [{ skill: 1524, name: "Стремительная птица", damage: 50, hits: 1 }] })).toContain("Фантом");
    expect(summonKindName({ ...base, skills: [{ skill: 3278, name: "Бог пустоты", damage: 50, hits: 1 }] })).toContain("Бог пустоты");
    expect(summonKindName({ ...base, skills: [{ skill: 8645, name: "Пань Гу·Заросли", damage: 50, hits: 1 }] })).toContain("Растения");
    expect(summonKindName({ ...base, skills: [{ skill: 0, name: "авто", damage: 50, hits: 1 }] })).toBe("Призыв #1");
  });

  it("собирает поддержку: лечение и эффекты по направлениям", () => {
    const m = match({
      participants: [player(1, "Я"), player(1, "Союзник"), player(2, "Враг")],
      heal_events: [
        { t: 10, caster: 0, caster_name: "Я", target: 1, target_name: "Союзник", skill: 4054, name: "Великий целительный свет", amount: 5000 },
      ],
      heal_casts: [
        { t: 10.5, caster: 0, caster_name: "Я", target: 1, target_name: "Союзник", skill: 4054, name: "Великий целительный свет" },
        { t: 20, caster: 0, caster_name: "Я", target: 1, target_name: "Союзник", skill: 4052, name: "Исцеляющий свет" },
      ],
      effects: [
        { t: 11, caster: 0, caster_name: "Я", target: 1, target_name: "Союзник", skill: 3568, name: "Великое рассеивание", kind: "", duration: 0, flags: "" },
        { t: 13, caster: 2, caster_name: "Враг", target: 0, target_name: "Я", skill: 1826, name: "Колдовство", kind: "", duration: 0, flags: "" },
        { t: 14, caster: 0, caster_name: "Я", target: 2, target_name: "Враг", skill: 3754, name: "Великое изгнание", kind: "", duration: 0, flags: "" },
        { t: 15, caster: 0, caster_name: "Я", target: 0, target_name: "Я", skill: 3568, name: "Великое рассеивание", kind: "", duration: 0, flags: "" },
      ],
    });
    const out = supportRows(m, 0, "out");
    const ally = out.find((r) => r.name === "Союзник")!;
    expect(ally.heal).toBe(5000);
    expect(ally.buffs).toBe(1);
    // Событие 602 + неприменённый 85 + эффект; парное применение 85 не задваивается.
    expect(ally.events.length).toBe(3);
    const enemy = out.find((r) => r.name === "Враг")!;
    expect(enemy.debuffs).toBe(1);
    const inc = supportRows(m, 0, "in");
    expect(inc.find((r) => r.name === "Враг")!.debuffs).toBe(1);
    // Себя в «Поддержка по» не дублируем.
    expect(inc.some((r) => r.name === "Я")).toBe(false);
    const evs = supportSkillEvents(m, 0, 3568);
    expect(evs.every((e) => e.outgoing)).toBe(true);
    expect(evs.map((e) => e.peer)).toContain("Союзник");
    const incEv = supportSkillEvents(m, 0, 1826);
    expect(incEv).toHaveLength(1);
    expect(incEv[0]).toMatchObject({ outgoing: false, peer: "Враг" });
    expect(supportRows(m, 1, "out").length).toBe(0);
  });

  it("неделя наград считается со среды", () => {
    expect(weekStartWed(msk(2026, 12, 16, 19))).toBe("2026-12-16");
    expect(weekStartWed(msk(2026, 12, 22, 23))).toBe("2026-12-16");
    expect(weekStartWed(msk(2026, 12, 23, 0, 5))).toBe("2026-12-23");
    const weeks = weekSummary([
      match({ started_at: msk(2026, 12, 16, 20), winner: 1 }),
      match({ started_at: msk(2026, 12, 17, 20), winner: 2 }),
      match({ started_at: msk(2026, 12, 23, 20), winner: 1 }),
    ], "Моя");
    expect(weeks.length).toBe(2);
    expect(weeks[0]).toMatchObject({ start: "2026-12-23", matches: 1, wins: 1 });
    expect(weeks[1]).toMatchObject({ start: "2026-12-16", matches: 2, wins: 1, losses: 1, own: 1, equal: 1 });
  });

  it("фильтрует по команде, шмоту и периоду", () => {
    const cfg: ArenaConfig = {
      ...DEFAULT_ARENA_CONFIG,
      periods: [
        { kind: "season", from: "2026-12-01", to: "2026-12-31" },
        { kind: "offseason", from: "2027-01-01", to: "2027-01-31" },
      ],
    };
    const list = [
      match({ teams: ["Моя", "Чужая"], started_at: msk(2026, 12, 16, 20) }),
      match({ teams: ["Другая", "Моя"], started_at: msk(2026, 12, 17, 20) }),
      match({ teams: ["Моя", "Четвёртая"], started_at: msk(2027, 1, 6, 20) }),
    ];
    expect(matchPeriodKind(list[0], cfg.periods)).toBe("season");
    expect(matchPeriodKind(list[2], cfg.periods)).toBe("offseason");
    expect(filterArenaMatches(list, cfg, { team: "моя", period: "all", gear: "own" }).length).toBe(2);
    expect(filterArenaMatches(list, cfg, { team: "моя", period: "season", gear: "own" }).length).toBe(1);
    expect(filterArenaMatches(list, cfg, { team: "моя", period: "offseason", gear: "all" }).length).toBe(1);
    expect(filterArenaMatches(list, cfg, { team: "другая", period: "all", gear: "all" }).length).toBe(1);
    expect(teamSide(list[1], "моя")).toBe(2);
    expect(teamSide(list[0], "моя")).toBe(1);
  });

  it("ищет персонажа и его команды, даже если он их менял", () => {
    const cfg = DEFAULT_ARENA_CONFIG;
    const first = match({
      started_at: msk(2026, 12, 16),
      teams: ["Команда А", "Соперник"],
      winner: 1,
      participants: [player(1, "Герой"), player(2, "Враг")],
    });
    const second = match({
      started_at: msk(2026, 12, 17),
      teams: ["Соперник", "Команда Б"],
      winner: 2,
      participants: [player(1, "Другой"), player(2, "Герой")],
    });
    const third = match({
      started_at: msk(2026, 12, 19),
      teams: ["Команда В", "Соперник"],
      winner: 1,
      participants: [player(1, "Никто"), player(2, "Враг")],
    });
    const all = [first, second, third];
    expect(filterArenaMatches(all, cfg, { team: "", character: "герой", period: "all", gear: "all" })).toHaveLength(2);
    expect(filterArenaMatches(all, cfg, { team: "", character: "герой", period: "all", gear: "own" })).toHaveLength(1);
    const teams = characterTeams(all, "герой");
    expect(teams.map((t) => [t.team, t.matches, t.wins, t.losses])).toEqual([
      ["Команда А", 1, 1, 0],
      ["Команда Б", 1, 1, 0],
    ]);
  });

  it("сводит статистику игроков выбранной команды", () => {
    const m1 = match({
      started_at: msk(2026, 12, 16),
      participants: [
        player(1, "Игрок", { kills: 2, deaths: 1, damage_out: 1000, damage_in: 400, rating: 2100, clan: "Клан" }),
        player(2, "Враг", { kills: 1, deaths: 2, damage_out: 300, damage_in: 500 }),
      ],
    });
    const m2 = match({
      started_at: msk(2026, 12, 17),
      winner: 2,
      participants: [
        player(1, "Игрок", { kills: 1, deaths: 3, damage_out: 500, damage_in: 900, rating: 2050 }),
        player(1, "Второй", { kills: 0, deaths: 2, damage_out: 200, damage_in: 300 }),
        player(2, "Враг", {}),
      ],
    });
    const s = teamSummary([m1, m2], "Моя")!;
    expect(s.matches).toBe(2);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.players.map((p) => p.name)).toEqual(["Игрок", "Второй"]);
    expect(s.players[0]).toMatchObject({
      games: 2, wins: 1, losses: 1, kills: 3, deaths: 4,
      damageOut: 1500, damageIn: 1300, rating: 2050, bestRating: 2100, clan: "",
    });
  });

  it("собирает сводку команд/игроков и CSV выборки", () => {
    const m1 = match({
      started_at: msk(2026, 12, 16),
      teams: ["Альфа", "Бета"],
      winner: 1,
      score: [3, 1],
      deaths: [1, 3],
      team_damage: [1000, 500],
      team_rating: [2000, 1900],
      team_rating_delta: [12, -12],
      participants: [
        player(1, "Герой", { kills: 2, deaths: 1, damage_out: 800, damage_in: 200 }),
        player(2, "Враг", { kills: 1, deaths: 2, damage_out: 400, damage_in: 600 }),
      ],
    });
    const m2 = match({
      started_at: msk(2026, 12, 17),
      teams: ["Альфа", "Гамма"],
      winner: 2,
      score: [0, 2],
      deaths: [2, 0],
      team_damage: [300, 900],
      team_rating: [1990, 1800],
      team_rating_delta: [-10, 15],
      participants: [
        player(1, "Герой", { kills: 0, deaths: 2, damage_out: 300, damage_in: 900 }),
        player(2, "Новый", { kills: 2, deaths: 0, damage_out: 900, damage_in: 300 }),
      ],
    });
    const teams = allTeamStats([m1, m2]);
    expect(teams.map((t) => [t.team, t.matches, t.wins, t.losses, t.players])).toEqual([
      ["Альфа", 2, 1, 1, 1],
      ["Гамма", 1, 1, 0, 1],
      ["Бета", 1, 0, 1, 1],
    ]);
    const players = allPlayerStats([m1, m2]);
    expect(players.find((p) => p.team === "Альфа" && p.name === "Герой")).toMatchObject({
      games: 2, wins: 1, losses: 1, damageOut: 1100, damageIn: 1100, rating: 2000,
    });
    m1.summon_damage = [
      {
        id: 123,
        owner: 0,
        owner_name: "Герой",
        side: 1,
        damage: 500,
        hits: 3,
        skills: [{ skill: 1879, name: "Удар демона", damage: 500, hits: 3 }],
        events: [],
      },
    ];
    m1.heal_casts = [
      { t: 10, caster: 0, caster_name: "Герой", target: 1, target_name: "Враг", skill: 113, name: "Молитва о ясности" },
    ];
    m1.heal_events = [
      { t: 10, caster: 0, caster_name: "Герой", target: 1, target_name: "Враг", skill: 113, name: "Молитва о ясности", amount: 1500 },
    ];
    m1.summon_casts = [
      { t: 20, caster: 0, caster_name: "Герой", skill: 1870, name: "Зов меча", kind: "Дух меча (Страж)" },
    ];
    const csv = arenaSummaryCsv([m1, m2], { ...DEFAULT_ARENA_CONFIG, team: "Альфа" }, "Тестовая выборка");
    expect(csv).toContain("Тестовая выборка");
    expect(csv).toContain("КОМАНДЫ");
    expect(csv).toContain("ИГРОКИ");
    expect(csv).toContain("НЕДЕЛИ");
    expect(csv).toContain("БОИ");
    expect(csv).toContain("ПРИЗЫВЫ");
    expect(csv).toContain("ЛЕЧЕНИЕ");
    expect(csv).toContain("ПРИЗЫВЫ (ПРИМЕНЕНИЯ)");
    expect(csv).toContain("Альфа;2;1;1;1;3;3;1300;1990;2");
    expect(csv).toContain("Свой шмот;Равный шмот");
    expect(csv).toContain("Альфа;Герой;Дух меча (Страж);500;3");
    expect(csv).toContain("Молитва о ясности;1500;1;1;1");
    expect(csv).toContain("Дух меча (Страж);Зов меча;1");
  });

  it("сортирует бои: новые сверху, старые снизу", () => {
    const old = match({ session: "old", started_at: msk(2026, 12, 16, 19, 0) });
    const mid = match({ session: "mid", started_at: msk(2026, 12, 16, 21, 0) });
    const fresh = match({ session: "fresh", started_at: msk(2026, 12, 16, 23, 0) });
    const sorted = sortMatchesNewestFirst([old, fresh, mid]);
    expect(sorted.map((m) => m.session)).toEqual(["fresh", "mid", "old"]);
  });

  it("ставит бейджи типов навыков", () => {
    expect(skillKindTag(1879, "Удар демона")).toBe("призыв");
    expect(skillKindTag(796, "Похищение энергии")).toBe("питомец");
    expect(skillKindTag(113, "Молитва о ясности")).toBe("лечение");
    expect(skillKindTag(4054)).toBe("лечение");
    expect(skillKindTag(3556)).toBe("лечение");
    expect(skillKindTag(12345, "Обычный удар")).toBe("");
  });
});
