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
    map,
  };
  return { map, data, event };
});

vi.mock("../api", () => ({
  gvgEvents: vi.fn(async () => [fixture.event]),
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
    const playerSelect = root.querySelector<HTMLSelectElement>("#chr-map-player")!;
    playerSelect.value = "1";
    playerSelect.dispatchEvent(new Event("change"));
    expect(root.querySelector("#chr-dossier")?.textContent).toContain("Герой");

    root.remove();
  });
});
