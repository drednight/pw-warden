// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => {
  const event = {
    date: "17.12.2026",
    event: "20:00",
    sessions: ["s1"],
    sessions_names: ["Запись 1"],
    deaths: 0,
  };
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
  return {
    event,
    map,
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
          heal_out: 10000,
          heal_in: 0,
          kills: 1,
          deaths: 0,
          machine_seconds: 5,
          machine_windows: 1,
        },
      ],
      note: "",
    },
    heal: {
      session: "s1",
      period: "20:00",
      note: "",
      periods: [],
      total_heal: 10000,
      total_events: 1,
      total_casts: 1,
      total_effects: 0,
      players: [
        {
          id: 1,
          nick: "Герой",
          class: "Воин",
          guild: "Eternals",
          heal_out: 10000,
          heal_in: 0,
          heal_events_out: 1,
          heal_events_in: 0,
          casts_out: 1,
          effects_out: 0,
          cleanse: 0,
          dispel: 0,
          save: 0,
          control: 0,
          targets: 1,
          skills: [],
        },
      ],
      pairs: [],
    },
    journal: { rows: [], kinds: [], periods: [], note: "" },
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
  };
});

vi.mock("../api", () => ({
  gvgEvents: vi.fn(async () => [fixture.event]),
  gvgChronicle: vi.fn(async () => ({
    report: fixture.report,
    players: fixture.players,
    heal: fixture.heal,
    journal: fixture.journal,
    deaths: fixture.deaths,
    map: fixture.map,
  })),
  gvgStructuresMany: vi.fn(async () => ({
    series: [], map_series: [], usage: [], machines: [], controls: [], losses: [], periods: [], intervals: [], machine_totals: [], note: "",
  })),
  gvgJournalPairs: vi.fn(async () => ({ kind: "урон", skill: 100, skill_name: "Удар", pairs: [], note: "" })),
  gvgReportManyPeriod: vi.fn(async () => fixture.report),
  gvgReportMany: vi.fn(async () => fixture.report),
  gvgPlayersMany: vi.fn(async () => fixture.players),
  gvgHeal: vi.fn(async () => fixture.heal),
  gvgJournal: vi.fn(async () => fixture.journal),
  gvgDeaths: vi.fn(async () => fixture.deaths),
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

import { renderGvgDeck } from "./gvg-deck";
import { renderGvgEditorial } from "./gvg-editorial";
import { renderGvgStories } from "./gvg-stories";

describe("ГВГ · дополнительные концепты", () => {
  it("монтируют Пульт, Репортаж и Истории с данными события", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });

    const cases: [() => Promise<{ html: string; mount?: (root: HTMLElement) => void }>, string, string[]][] = [
      [renderGvgDeck, "[data-gvd-body]", ["[data-gvd-kpis]", "100,0K"]],
      [renderGvgEditorial, "[data-gve-body]", ["[data-gve-stats]", "100"]],
      [renderGvgStories, "[data-gvst-body]", ["[data-gvst-kpis]", "100,0K"]],
    ];

    for (const [render, bodySel, [contentSel, text]] of cases) {
      const page = await render();
      const root = document.createElement("div");
      root.innerHTML = page.html;
      document.body.appendChild(root);
      page.mount?.(root);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(root.querySelector<HTMLElement>(bodySel)?.hidden).toBe(false);
      expect(root.querySelector(contentSel)?.textContent).toContain(text);
      root.remove();
    }
  });
});
