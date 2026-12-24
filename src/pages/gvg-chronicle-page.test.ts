// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => {
  const map = {
    min_x: 0,
    max_x: 100,
    min_z: 0,
    max_z: 100,
    heat: [],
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
          [1020, 30, 30],
        ],
      },
    ],
    dragons: [],
    machines: [],
    deaths: [],
    intervals: [],
    players: 1,
    points: 2,
    self_tracks: [],
    observers: [],
    periods: ["20:00"],
    note: "",
  };
  const event = {
    date: "17.12.2026",
    event: "20:00",
    sessions: ["s1"],
    sessions_names: ["Запись 1"],
    deaths: 0,
  };
  const data = {
    event,
    report: {
      session: "s1",
      events: [],
      summary: { dragons: [], clans: [{ name: "Eternals", damage: 100000, players: 1, rows: [] }] },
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
          damage_out: 100000,
          damage_in: 20000,
          heal_out: 0,
          heal_in: 0,
          kills: 1,
          deaths: 0,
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
      periods: [],
      total_heal: 0,
      total_events: 0,
      total_casts: 0,
      total_effects: 0,
      players: [],
      pairs: [],
    },
    journal: {
      rows: [
        {
          kind: "урон",
          skill: 100,
          skill_name: "Удар",
          actors: 1,
          targets: 1,
          hits: 3,
          amount: 100000,
          first: 0,
          last: 20,
          buckets: [{ t: 0, hits: 3, amount: 100000 }],
        },
      ],
      kinds: ["урон"],
      periods: ["20:00"],
      note: "",
    },
    deaths: {
      session: "s1",
      period: "20:00",
      note: "",
      periods: [],
      deaths: [],
      players: [],
      clan_stats: [],
      other_kills: 0,
      classes: [],
      clans: [],
    },
    map,
  };
  return { map, data, event };
});

vi.mock("../api", () => ({
  gvgEvents: vi.fn(async () => [fixture.event]),
  gvgChronicle: vi.fn(async () => ({
    report: fixture.data.report,
    players: fixture.data.players,
    heal: fixture.data.heal,
    journal: fixture.data.journal,
    deaths: fixture.data.deaths,
    map: fixture.data.map,
  })),
  gvgStructuresMany: vi.fn(async () => ({
    series: [], map_series: [], usage: [], machines: [], controls: [], losses: [], periods: [], intervals: [], machine_totals: [], note: "",
  })),
  gvgJournalPairs: vi.fn(async () => ({
    kind: "урон",
    skill: 100,
    skill_name: "Удар",
    pairs: [
      { actor: 1, actor_name: "Герой", target: 2, target_name: "Враг", hits: 3, amount: 100000, first: 0, last: 20 },
    ],
    note: "",
  })),
  gvgReportManyPeriod: vi.fn(async () => fixture.data.report),
  gvgReportMany: vi.fn(async () => fixture.data.report),
  gvgPlayersMany: vi.fn(async () => fixture.data.players),
  gvgHeal: vi.fn(async () => fixture.data.heal),
  gvgJournal: vi.fn(async () => fixture.data.journal),
  gvgDeaths: vi.fn(async () => fixture.data.deaths),
  gvgMapMany: vi.fn(async () => fixture.map),
  gvgFocus: vi.fn(async () => ({
    id: 1,
    nick: "Герой",
    class: "Воин",
    guild: "Eternals",
    total_in: 0,
    total_out: 100000,
    hits_in: 0,
    hits_out: 1,
    incoming: [],
    outgoing: [],
    incoming_skills: [],
    outgoing_skills: [],
    timeline: [],
    players: [],
    periods: [],
    note: "",
  })),
  saveHtmlPdf: vi.fn(async () => ""),
  saveMapPng: vi.fn(async () => ""),
  saveMedia: vi.fn(async () => ""),
  saveTextFile: vi.fn(async () => ""),
}));

import { renderGvgChronicle } from "./gvg-chronicle";

describe("ГВГ · Хроника: страница", () => {
  it("монтируется, загружает событие и показывает секции", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
    const page = await renderGvgChronicle();
    const root = document.createElement("div");
    root.innerHTML = page.html;
    document.body.appendChild(root);
    page.mount?.(root);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(root.querySelector<HTMLElement>("#chr-body")?.hidden).toBe(false);
    expect(root.querySelector("#chr-kpis")?.textContent).toContain("100,0K");
    expect(root.querySelector("#chr-constellation")?.textContent).toContain("Герой");
    expect(root.querySelector("#chr-beats")?.children.length).toBeGreaterThan(0);
    // Чекбоксов и фильтров в хронике больше нет.
    expect(root.querySelectorAll('input[type="checkbox"]').length).toBe(0);
    expect(root.querySelector("#chr-map-player")).toBeNull();
    expect(root.querySelector("#chr-class")).toBeNull();
    root.querySelector<SVGElement>('[data-chr-player="1"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(root.querySelector("#chr-dossier")?.textContent).toContain("Герой");

    // Детализация: таблица игроков открывается в модальном окне.
    root.querySelector<HTMLElement>('[data-chr-open="players"]')?.click();
    const modal = root.querySelector<HTMLElement>("#chr-modal")!;
    expect(modal.hidden).toBe(false);
    expect(root.querySelector("#chr-modal-title")?.textContent).toContain("Полная статистика игроков");
    expect(root.querySelector("#chr-modal-body")?.textContent).toContain("Скрипт");
    expect(root.querySelectorAll("#chr-modal-body table.chr-table tbody tr").length).toBeGreaterThan(0);
    root.querySelector<HTMLElement>("[data-chr-modal-close]")?.click();
    expect(modal.hidden).toBe(true);

    // Журнал: полная таблица и пары по клику.
    root.querySelector<HTMLElement>('[data-chr-open="journal"]')?.click();
    expect(root.querySelector("#chr-modal-body")?.textContent).toContain("Удар");
    root.querySelector<HTMLElement>("[data-chr-journal-pair]")?.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.querySelector("#chr-modal-body")?.textContent).toContain("Герой");
    expect(root.querySelector("#chr-modal-body")?.textContent).toContain("пар");

    root.remove();
  });

  it("строения и машины открываются по кнопке", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
    const page = await renderGvgChronicle();
    const root = document.createElement("div");
    root.innerHTML = page.html;
    document.body.appendChild(root);
    page.mount?.(root);
    await new Promise((resolve) => setTimeout(resolve, 20));
    root.querySelector<HTMLElement>('[data-chr-open="structures"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.querySelector("#chr-modal-title")?.textContent).toContain("Строения и осадные машины");
    expect(root.querySelector("#chr-modal-body")?.textContent).toContain("История HP строений");
    root.remove();
  });
});
