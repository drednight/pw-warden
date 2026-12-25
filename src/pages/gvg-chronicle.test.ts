import { describe, expect, it } from "vitest";
import type { GvgEventRef, GvgMap } from "../types";
import {
  buildChronicleBeats,
  buildChronicleRhythm,
  chronicleClans,
  chronicleDragonClans,
  chronicleDragonDamage,
  chronicleDragons,
  chronicleHealers,
  chronicleKpis,
  chronicleRange,
  chronicleStem,
  chronicleTopPlayers,
  constellationPlayers,
  mapRange,
  topJournalRows,
} from "./gvg-chronicle-core";
import type { ChronicleData } from "./gvg-chronicle-core";
import { buildChronicleMarkdown, buildChroniclePrintHtml, buildTablePrintHtml } from "./gvg-chronicle-export";
import { renderDrill } from "./gvg-chronicle-details";

const event: GvgEventRef = {
  date: "17.12.2026",
  event: "20:00",
  sessions: ["s1"],
  sessions_names: ["Запись 1"],
  deaths: 2,
};

const map: GvgMap = {
  min_x: 0,
  max_x: 100,
  min_z: 0,
  max_z: 100,
  heat: [{ x: 10, z: 20, n: 3 }],
  tracks: [
    {
      id: 1,
      nick: "Герой",
      class: "Воин",
      guild: "Eternals",
      kind: "player",
      stream: 0,
      points: [
        [1000, 10, 10],
        [1010, 30, 30],
        [1020, 40, 40],
      ],
    },
    {
      id: 2,
      nick: "Враг",
      class: "Маг",
      guild: "Aura",
      kind: "player",
      stream: 0,
      points: [
        [1000, 80, 80],
        [1015, 60, 60],
        [1030, 50, 50],
      ],
    },
  ],
  dragons: [
    {
      id: 9,
      nick: "Дракон",
      class: "",
      guild: "",
      kind: "dragon",
      stream: 0,
      points: [
        [1005, 50, 50],
        [1025, 55, 55],
      ],
    },
  ],
  machines: [],
  deaths: [
    {
      time: 1012,
      time_text: "",
      killer: 1,
      killer_nick: "Герой",
      killer_class: "Воин",
      killer_clan: "Eternals",
      victim: 2,
      victim_nick: "Враг",
      victim_class: "Маг",
      victim_clan: "Aura",
      x: 60,
      z: 60,
    },
  ],
  intervals: [{ name: "Дракон", start: 1005, end: 1025, side: "Eternals" }],
  players: 2,
  points: 6,
  periods: ["20:00"],
  note: "",
};

const data: ChronicleData = {
  event,
  report: {
    session: "s1",
    events: [
      {
        event: "20:00",
        date: "17.12.2026",
        dragons: [
          {
            n: 1,
            title: "Великий дракон",
            name: "Дракон",
            mob: 9,
            event: "20:00",
            date: "17.12.2026",
            start: "20:00",
            start_ts: 1000,
            end_ts: 1060,
            duration: 60,
            total: 300000,
            pos: 10,
            zero: 0,
            caps: 0,
            players: 2,
            clans: [
              { name: "Eternals", damage: 200000, hits: 8, players: 1, share: 66.7 },
              { name: "Aura", damage: 100000, hits: 4, players: 1, share: 33.3 },
            ],
            gods: [
              { clan: "Eternals", players: 2 },
              { clan: "Aura", players: 1 },
            ],
            top_players: [],
            all_players: [
              { rank: 1, id: 1, nick: "Герой", class: "Воин", clan: "Eternals", recs: 1, pos: 5, zero: 0, damage: 200000, share: 66.7, caps: 0, skills: "", first_hit_ts: 1001.626, first_hit_text: "20:00:01.626", first_hit_spawn: 1.626 },
            ],
            skills: [],
            killer: "Герой",
            casualties: [
              { id: 3, nick: "Упавший", class: "Маг", clan: "Eternals", t: -12, time_text: "20:00:00", killer: 2, killer_nick: "Враг", killer_class: "Маг", killer_clan: "Aura", damage: 0, hits: 0, controlled: false, control: "" },
            ],
            controls: [
              { source: 2, source_nick: "Враг", source_class: "Маг", source_clan: "Aura", target: 3, target_nick: "Упавший", target_class: "Маг", target_clan: "Eternals", skill: 1826, skill_name: "Колдовство", control: "Колдовство", from: -2.201, to: 3.35, duration: 5.551 },
            ],
            mass: [
              { id: 2, nick: "Враг", class: "Маг", clan: "Aura", skill: 1839, skill_name: "Яньфу - Смертельная связь", targets: 1, on_dragon: true, burst: 1, source: "связь", at: 2.1, deadly: true, link_received: 987, link_damage: 654, link_hits: 2, link_sources: [{ id: 3, nick: "Упавший", class: "Маг", hits: 2, transferred: 654, received: 987 }] },
              { id: 2, nick: "Враг", class: "Маг", clan: "Aura", skill: 3568, skill_name: "Великое рассеивание", targets: 3, on_dragon: true, burst: 3, source: "данные+список", at: 5.2, deadly: false },
              { id: 5, nick: "Враг2", class: "Маг", clan: "Aura", skill: 3754, skill_name: "Великое изгнание", targets: 2, on_dragon: false, burst: 2, source: "список", at: -3.5, deadly: false },
            ],
          },
        ],
        coverage: { damage: 2, seen: 2, chat: 0, players: 2 },
      },
    ],
    summary: {
      dragons: [{ n: 1, name: "Дракон", title: "Великий дракон", event: "20:00", date: "17.12.2026", total: 300000 }],
      clans: [
        { name: "Eternals", damage: 200000, players: 1, rows: [] },
        { name: "Aura", damage: 100000, players: 1, rows: [] },
      ],
    },
    note: "",
  },
  players: {
    periods: ["20:00"],
    players: [
      {
        id: 1,
        nick: "Герой",
        class: "Воин",
        guild: "Eternals",
        damage_out: 350000,
        damage_in: 90000,
        script_damage: 15000,
        heal_out: 50000,
        heal_in: 10000,
        kills: 1,
        deaths: 0,
        machine_seconds: 30,
        machine_windows: 1,
      },
      {
        id: 2,
        nick: "Враг",
        class: "Маг",
        guild: "Aura",
        damage_out: 120000,
        damage_in: 300000,
        heal_out: 80000,
        heal_in: 40000,
        kills: 0,
        deaths: 1,
        machine_seconds: 0,
        machine_windows: 0,
      },
    ],
    note: "",
  },
  heal: {
    session: "s1",
    period: "20:00",
    note: "",
    periods: ["20:00"],
    total_heal: 130000,
    total_events: 4,
    total_casts: 3,
    total_effects: 2,
    players: [
      {
        id: 2,
        nick: "Враг",
        class: "Маг",
        guild: "Aura",
        heal_out: 80000,
        heal_in: 40000,
        heal_events_out: 3,
        heal_events_in: 1,
        casts_out: 2,
        effects_out: 1,
        cleanse: 1,
        dispel: 0,
        save: 0,
        control: 2,
        targets: 1,
        skills: [],
      },
      {
        id: 1,
        nick: "Герой",
        class: "Воин",
        guild: "Eternals",
        heal_out: 50000,
        heal_in: 10000,
        heal_events_out: 1,
        heal_events_in: 3,
        casts_out: 1,
        effects_out: 1,
        cleanse: 0,
        dispel: 1,
        save: 1,
        control: 0,
        targets: 1,
        skills: [],
      },
    ],
    pairs: [
      {
        healer: 2,
        healer_nick: "Враг",
        healer_class: "Маг",
        healer_guild: "Aura",
        target: 1,
        target_nick: "Герой",
        target_class: "Воин",
        target_guild: "Eternals",
        amount: 80000,
        events: 3,
        casts: 2,
        effects: 1,
        skills: [],
      },
    ],
  },
  journal: {
    rows: [
      {
        kind: "урон",
        skill: 100,
        skill_name: "Удар",
        actors: 2,
        targets: 2,
        hits: 10,
        amount: 200000,
        first: 1000,
        last: 1055,
        buckets: [
          { t: 1000, hits: 4, amount: 80000 },
          { t: 1030, hits: 6, amount: 120000 },
        ],
      },
      {
        kind: "лечение",
        skill: 200,
        skill_name: "Свет",
        actors: 2,
        targets: 2,
        hits: 4,
        amount: 130000,
        first: 1005,
        last: 1050,
        buckets: [{ t: 1030, hits: 4, amount: 130000 }],
      },
    ],
    kinds: ["урон", "лечение"],
    periods: ["20:00"],
    note: "",
  },
  deaths: {
    session: "s1",
    period: "20:00",
    note: "",
    periods: [],
    deaths: map.deaths,
    players: [],
    clan_stats: [
      { name: "Eternals", kills: 1, deaths: 0, players: 1, kd: 1 },
      { name: "Aura", kills: 0, deaths: 1, players: 1, kd: 0 },
    ],
    other_kills: 0,
    classes: [],
    clans: [],
  },
  map,
};

const dataWithRows: ChronicleData = {
  ...data,
  report: {
    ...data.report,
    summary: {
      dragons: [
        { n: 1, name: "Дракон", title: "Великий дракон", event: "20:00", date: "17.12.2026", total: 300000 },
        { n: 2, name: "Дракон", title: "Второй дракон", event: "20:00", date: "17.12.2026", total: 100000 },
      ],
      clans: [
        {
          name: "Eternals",
          damage: 250000,
          players: 1,
          rows: [
            { rank: 1, id: 1, nick: "Герой", class: "Воин", clan: "Eternals", by_dragon: [200000, 50000], dragons: 2, damage: 250000, share: 62.5 },
          ],
        },
        {
          name: "Aura",
          damage: 150000,
          players: 1,
          rows: [
            { rank: 1, id: 2, nick: "Враг", class: "Маг", clan: "Aura", by_dragon: [100000, 50000], dragons: 2, damage: 150000, share: 37.5 },
          ],
        },
      ],
    },
  },
};

describe("ГВГ · Хроника: ядро", () => {
  it("считает диапазон карты и KPI", () => {
    const r = mapRange(map);
    expect(r.t0).toBe(1000);
    expect(r.t1).toBe(1030);
    expect(r.duration).toBe(30);
    const kpi = chronicleKpis(data);
    expect(kpi.damage).toBe(470000);
    expect(kpi.kills).toBe(1);
    expect(kpi.deaths).toBe(1);
    expect(kpi.dragons).toBe(1);
    expect(kpi.scripts).toBe(15000);
    expect(kpi.machineSeconds).toBe(30);
    // Начало ГВГ — вход в локацию, а не время до него.
    const fromEntry = mapRange({ ...map, entry: 1010 });
    expect(fromEntry.t0).toBe(1010);
    expect(fromEntry.duration).toBe(20);
  });

  it("строит ленту событий с фазами, драконом и смертью", () => {
    const beats = buildChronicleBeats(data, mapRange(map));
    expect(beats.some((b) => b.kind === "phase")).toBe(true);
    expect(beats.some((b) => b.kind === "dragon")).toBe(true);
    expect(beats.some((b) => b.kind === "death" && b.title.includes("Герой") && b.title.includes("Враг"))).toBe(true);
    for (const b of beats) {
      expect(b.u).toBeGreaterThanOrEqual(0);
      expect(b.u).toBeLessThanOrEqual(1);
    }
  });

  it("собирает ритм урона, лечения и смертей", () => {
    const rhythm = buildChronicleRhythm(data, mapRange(map));
    expect(rhythm.points.length).toBeGreaterThan(8);
    expect(Math.max(...rhythm.points.map((p) => p.damage))).toBe(120000);
    expect(rhythm.points.reduce((n, p) => n + p.damage, 0)).toBe(200000);
    expect(Math.max(...rhythm.points.map((p) => p.heal))).toBe(130000);
    expect(rhythm.points.reduce((n, p) => n + p.deaths, 0)).toBe(1);
  });

  it("обрезает диапазон боя по последнему боевому событию", () => {
    const base = 1_700_000_000;
    const stretched = {
      ...data,
      journal: { ...data.journal, started_at: base },
      deaths: { ...data.deaths, deaths: [] },
      map: {
        ...data.map,
        deaths: [],
        dragons: [],
        intervals: [],
        tracks: [
          {
            ...data.map.tracks[0],
            points: [
              [base + 1000, 10, 10] as [number, number, number],
              [base + 3000, 10, 10] as [number, number, number],
            ],
          },
        ],
      },
    };
    // Последнее событие журнала: base + 1055, плюс минутный хвост.
    const r = chronicleRange(stretched);
    expect(r.t0).toBe(base + 1000);
    expect(r.t1).toBe(base + 1115);
  });

  it("приводит относительное время журнала к оси карты", () => {
    const base = 1_700_000_000;
    const shifted = { ...data, journal: { ...data.journal, started_at: base } };
    const rhythm = buildChronicleRhythm(shifted, { t0: base + 1000, t1: base + 1030, duration: 30 });
    // Корзины 1000 и 1030 от начала записи попадают в начало и конец окна,
    // а не обе в нулевую точку.
    expect(rhythm.points[0].damage).toBe(80000);
    const last = rhythm.points[rhythm.points.length - 1];
    expect(last.damage).toBe(120000);
    expect(last.heal).toBe(130000);
  });

  it("агрегирует урон по драконам и топ-5 игроков", () => {
    const dd = chronicleDragonDamage(dataWithRows);
    expect(dd).toHaveLength(2);
    expect(dd[0].total).toBe(300000);
    expect(dd[0].players).toBe(2);
    expect(dd[0].clans).toBe(2);
    expect(dd[0].share).toBeCloseTo(75, 1);
    expect(dd[0].top[0].nick).toBe("Герой");
    expect(dd[0].top[0].share).toBeCloseTo(66.67, 1);
    expect(dd[1].top.map((p) => p.nick)).toEqual(["Враг", "Герой"]);
    const top = chronicleTopPlayers(dataWithRows, 5);
    expect(top[0].nick).toBe("Герой");
    expect(top[0].dragons).toBe(2);
    expect(top[1].nick).toBe("Враг");
    // Без разбивки в сводке топ строится по отчёту игроков.
    const fallback = chronicleTopPlayers(data, 1);
    expect(fallback).toHaveLength(1);
    expect(fallback[0].nick).toBe("Герой");
  });

  it("группирует кланы, драконов, лекарей и игроков", () => {
    const clans = chronicleClans(data);
    expect(clans[0].name).toBe("Eternals");
    expect(clans[0].share).toBeCloseTo(66.67, 1);
    const dragons = chronicleDragons(data);
    expect(dragons).toHaveLength(1);
    expect(dragons[0].topPlayers[0].nick).toBe("Герой");
    const healers = chronicleHealers(data);
    expect(healers[0].nick).toBe("Враг");
    expect(healers[0].utility).toBe(3);
    expect(healers[0].topTarget).toBe("Герой");
    const stars = constellationPlayers(data);
    expect(stars[0].nick).toBe("Герой");
    // Фильтр класса применяется до отбора топ-22.
    const warriors = constellationPlayers(data, "Воин");
    expect(warriors.length).toBe(1);
    expect(warriors[0].class).toBe("Воин");
    const rows = topJournalRows(data.journal, "лечение");
    expect(rows).toHaveLength(1);
    expect(rows[0].skill_name).toBe("Свет");
    expect(chronicleStem(event)).toContain("ГВГ_Хроника_17.12.2026_20_00");
  });
});

describe("ГВГ · Хроника: экспорт", () => {
  it("собирает Markdown со всеми смысловыми блоками", () => {
    const md = buildChronicleMarkdown(data);
    expect(md).toContain("# ГВГ · Хроника — 17.12.2026 · 20:00–22:00");
    expect(md).toContain("## Ключевые показатели");
    expect(md).toContain("## Кланы");
    expect(md).toContain("## Драконы");
    expect(md).toContain("## Игроки");
    expect(md).toContain("## Лечение и поддержка");
    expect(md).toContain("## Журнал событий");
    expect(md).toContain("## Смерти");
    expect(md).toContain("## Карта и видео");
    expect(md).toContain("## Дракон подробно");
    expect(md).toContain("#### Не смогли бить дракона");
    expect(md).toContain("| -12.000 |");
    expect(md).toContain("#### Контроль");
    expect(md).toContain("| -02.201 |");
    expect(md).toContain("#### Смертельная связь");
    expect(md).toContain("| Получено | Перенесено | Ударов | От кого |");
    expect(md).toContain("| 987 | 654 | 2 | Упавший×2 (654) |");
    expect(md).toContain("Великое рассеивание");
    expect(md).toContain("| Герой |");
    expect(md).toContain("| 00:12 | Герой | Враг | Aura |");
    // Массовые навыки отсортированы по времени дракона: от минуса к плюсу.
    const massMd = md.slice(md.indexOf("#### Массовые навыки"));
    expect(massMd.indexOf("-03.500")).toBeGreaterThan(-1);
    expect(massMd.indexOf("-03.500")).toBeLessThan(massMd.indexOf("+05.200"));
  });

  it("собирает печатный HTML для PDF", () => {
    const html = buildChroniclePrintHtml(data, "AAAA", undefined, "data:image/webp;base64,ICON");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("ХРОНИКА СРАЖЕНИЯ");
    expect(html).toContain("17.12.2026 · 20:00–22:00");
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain("Великий дракон");
    expect(html).toContain("Герой");
    // Полный PDF раскрывает, кто применял массовые навыки, и сортирует по времени дракона.
    expect(html).toContain("Дракон подробно · павшие, контроль и массовые навыки");
    expect(html).toContain("Массовые навыки · кто масил");
    expect(html).toContain("Смертельная связь");
    expect(html).toContain("Получено");
    expect(html).toContain("Перенесено");
    expect(html).toContain("Ударов");
    expect(html).toContain("От кого");
    expect(html).toContain("987");
    expect(html).toContain("654");
    expect(html).toContain("Упавший×2 (654)");
    expect(html).toContain("Великое изгнание");
    expect(html).toContain("Великое рассеивание");
    expect(html).toContain("Враг2");
    const massHtml = html.slice(html.indexOf("Массовые навыки · кто масил"));
    expect(massHtml.indexOf("-03.500")).toBeGreaterThan(-1);
    expect(massHtml.indexOf("-03.500")).toBeLessThan(massHtml.indexOf("+05.200"));
    // Иконки навыков в PDF: атлас встроен в CSS, а не потерян.
    expect(html).toContain('background-image:url("data:image/webp;base64,ICON")');
    expect(massHtml).toContain('<span class="skill-ico"');
    // Прежние «кружки»-чипы в шапке заменены плоским списком.
    expect(html).not.toContain(".chip { font-size: 10px; padding: 3px 8px; border-radius: 20px");
  });

  it("печатный HTML умеет выгрузить только дракона подробно", () => {
    const html = buildChroniclePrintHtml(data, undefined, ["dragon_details"]);
    expect(html).toContain("Дракон подробно");
    expect(html).toContain("кто масил");
    expect(html).not.toContain("Игроки · топ по урону");
  });

  it("одиночная таблица выгружается тем же шаблоном", () => {
    const html = buildTablePrintHtml(
      "Массовые навыки",
      "13.12.2026 · 20:00–22:00",
      '<div class="chr-table-block"><div class="chr-table-tools"><button data-chr-table-pdf>PDF</button></div><table><tbody><tr><td><span class="chr-clan-dot" style="--c:#ff7a70"></span><span class="skill-ico"></span>1</td></tr></tbody></table></div>',
      "Сформировано PW Warden",
      "data:image/webp;base64,ICON",
    );
    expect(html).toContain("PW WARDEN · ГВГ · ХРОНИКА");
    expect(html).toContain("Массовые навыки");
    expect(html).toContain('<span class="skill-ico"></span>1');
    expect(html).toContain('background-image:url("data:image/webp;base64,ICON")');
    expect(html).toContain(".chr-clan-dot");
    expect(html).not.toContain("data-chr-table-pdf");
    expect(html).not.toContain(">PDF<");
    expect(html).toContain("Сформировано PW Warden");
    expect(html).toContain("@page");
  });

  it("суммирует урон по драконам среди кланов", () => {
    const rows = chronicleDragonClans(data);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.reduce((n, r) => n + r.damage, 0)).toBeGreaterThan(0);
    expect(rows.every((r) => r.dragons > 0 && r.share > 0)).toBe(true);
    expect(rows.map((r) => r.damage)).toEqual([...rows.map((r) => r.damage)].sort((a, b) => b - a));
  });

  it("печатный HTML умеет добавлять смертельную связь", () => {
    const html = buildChroniclePrintHtml(data, undefined, ["links"]);
    expect(html).toContain("Смертельная связь · по драконам");
    expect(html).toContain("Получено");
    expect(html).toContain("Перенесено");
    expect(html).toContain("Ударов");
    expect(html).toContain("От кого");
    expect(html).not.toContain("Игроки · топ по урону");
  });

  it("печатный HTML умеет добавлять инфографику урона по кланам", () => {
    const html = buildChroniclePrintHtml(data, undefined, ["dragon_clans"]);
    expect(html).toContain("Драконы · урон по кланам");
    expect(html).not.toContain("Игроки · топ по урону");
  });

  it("печатный HTML включает только выбранные разделы", () => {
    const html = buildChroniclePrintHtml(data, "AAAA", ["players"]);
    expect(html).toContain("Игроки · топ по урону");
    expect(html).not.toContain("Кланы · вклад в урон");
    expect(html).not.toContain("Карта ГВГ");
    expect(html).not.toContain("Лента падений");
    expect(html).not.toContain('src="data:image/png;base64,AAAA"');
    // Шапка события остаётся всегда.
    expect(html).toContain("ХРОНИКА СРАЖЕНИЯ");
    expect(html).toContain("17.12.2026 · 20:00–22:00");
  });

});

describe("Убийства и смерти: фильтр по убийствам", () => {
  it("оставляет только убийства игроков и разделяет убийства и смерти", () => {
    const range = mapRange(map);
    const deathsData: ChronicleData = {
      ...data,
      deaths: {
        ...data.deaths,
        deaths: [
          ...data.deaths.deaths,
          {
            time: 1015,
            time_text: "00:00:15",
            killer: 0xffffffff,
            killer_nick: "моб/не игрок",
            killer_class: "",
            killer_clan: "",
            victim: 99,
            victim_nick: "Мирный",
            victim_class: "Маг",
            victim_clan: "Aura",
            x: 1,
            z: 2,
          },
        ],
        players: [
          { id: 1, nick: "Герой", class: "Воин", clan: "Eternals", kills: 2, deaths: 1, kd: 2, assists: 0, dead_seconds: 0, rank: 1 },
          { id: 2, nick: "БезУбийств", class: "Маг", clan: "Aura", kills: 0, deaths: 3, kd: 0, assists: 0, dead_seconds: 0, rank: 2 },
        ],
      },
    };
    const html = renderDrill("deaths", { data: deathsData, range });
    expect(html).toContain("Убийства игроков");
    expect(html).toContain("Убийства");
    expect(html).toContain("Смерти");
    expect(html).not.toContain("моб/не игрок");
    expect(html).not.toContain("Мирный");
    // Сначала таблица игроков, потом общая информация.
    expect(html.indexOf("Игроки: убийства и смерти")).toBeLessThan(html.indexOf("Убийства и смерти по цветам"));
    expect(html.indexOf("Игроки: убийства и смерти")).toBeLessThan(html.indexOf("Итоги убийств"));
    expect(html.indexOf("Игроки: убийства и смерти")).toBeLessThan(html.indexOf("Убийства игроков</b>"));
    // Цвета: Eternals синий, Aura красный.
    expect(html).toContain("--c:#5aa9ff");
    expect(html).toContain("--c:#ff7a70");
    const playersHtml = html.slice(html.indexOf("Игроки: убийства и смерти"));
    expect(playersHtml).toContain("Герой");
    expect(playersHtml).not.toContain("БезУбийств");
  });
});

describe("Дракон подробно: без скрытий, чекбоксов и фильтров", () => {
  const range = mapRange(map);
  it("показывает все таблицы раскрытыми и сортирует массовые навыки по времени", () => {
    const all = renderDrill("dragons", { data, range });
    expect(all).toContain("Массовые навыки");
    expect(all).toContain("Великое рассеивание");
    expect(all).toContain("Великое изгнание");
    expect(all).not.toContain("<details");
    expect(all).not.toContain('type="checkbox"');
    expect(all).not.toContain("все кланы");
    expect(all).not.toContain("все классы");
    expect(all).not.toContain("data-chr-table-pick");
    expect(all).not.toContain("data-chr-mass-filter");
    // Сначала общая информация, затем данные по дракону.
    expect(all.indexOf("Драконы · общая информация")).toBeGreaterThan(-1);
    expect(all.indexOf("Драконы · общая информация")).toBeLessThan(all.indexOf("Кланы по цветам ·"));
    expect(all.indexOf("Кланы по цветам ·")).toBeLessThan(all.indexOf("Все игроки ·"));
    expect(all.indexOf("Все игроки ·")).toBeLessThan(all.indexOf("Массовые навыки ·"));
    // Цвета: Eternals синий, Aura красный.
    expect(all).toContain("--c:#5aa9ff");
    expect(all).toContain("--c:#ff7a70");
    expect(all).toContain("Богов (Покров света)");
    expect(all).toContain("использовано богов (Покров света): 3");
    expect(all).toContain("Первый удар от спавна");
    expect(all).toContain("+1.626 с");
    expect(all).not.toContain("20:00:01.626");
    expect(all).toContain("Смертельная связь");
    expect(all).toContain("Упавший×2 (654)");
    // Печатный HTML не разрывает заголовок таблицы от самой таблицы.
    expect(buildTablePrintHtml("Тест", "Подпись", all, "", "")).toContain(".chr-table-title { break-after: avoid");
    // В таблице «Дракон подробно» массовые навыки идут от минуса к плюсу.
    const massHtml = all.slice(all.indexOf("Массовые навыки ·"));
    expect(massHtml.indexOf("-03.500")).toBeGreaterThan(-1);
    expect(massHtml.indexOf("-03.500")).toBeLessThan(massHtml.indexOf("+05.200"));
  });
});
