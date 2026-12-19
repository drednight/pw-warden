import { describe, expect, it } from "vitest";
import type { GvgEventRef, Recording } from "../types";
import { groupRecordingsByDay, recorderNicks } from "./rec-groups";
import { eventHeading } from "./gvg-chronicle-core";

function rec(over: Partial<Recording>): Recording {
  return { path: "p", name: "n", incoming: false, started: 0, ...over } as Recording;
}

// 13.12.2026 20:13 и 21:56 МСК
const t1 = Date.UTC(2026, 11, 13, 17, 13) / 1000 - 0; // 20:13 МСК
const t2 = Date.UTC(2026, 11, 13, 18, 56) / 1000; // 21:56 МСК

describe("группировка записей по дням", () => {
  it("вытаскивает ник из имени папки", () => {
    expect(recorderNicks("13-12-2026 20-45 мешок")).toEqual(["мешок"]);
    expect(recorderNicks("13.12 ГВГ объединенный")).toEqual([]);
    expect(recorderNicks("13-12-2026 21-56 Дреднайт")).toEqual(["Дреднайт"]);
    expect(
      recorderNicks("13.12.2026 21_56 (13-12-2026 21-56 Дреднайт + 13-12-2026 21-52 мeшок + 13-12-2026 20-45 мeшок)"),
    ).toEqual(["Дреднайт", "мeшок"]);
  });

  it("объединяет мои и чужие записи одного дня", () => {
    const groups = groupRecordingsByDay([
      { r: rec({ name: "13-12-2026 20-13", incoming: false, started: t1 }), i: 0 },
      { r: rec({ name: "13-12-2026 20-45 мешок", incoming: true, started: t2 }), i: 1 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("13.12.2026 · 20:13, 21:56 · мешок+моя");
    expect(groups[0].items).toHaveLength(2);
  });
});

describe("название ГВГ-дня", () => {
  it("показывает промежутки окон и ники", () => {
    const ev: GvgEventRef = {
      date: "13.12.2026",
      event: "",
      windows: ["20:00", "22:00"],
      sessions: ["s1"],
      sessions_names: ["Запись"],
      recorders: ["мешок", "моя"],
      deaths: 0,
    };
    expect(eventHeading(ev)).toBe("13.12.2026 · 20:00–22:00, 22:00–00:00 · мешок+моя");
  });

  it("берёт реальные границы окон по HP строений", () => {
    const msk = (h: number, m: number) => Date.UTC(2026, 11, 13, h - 3, m) / 1000;
    const ev: GvgEventRef = {
      date: "13.12.2026",
      event: "",
      windows: ["20:00", "22:00"],
      spans: [
        { window: "20:00", start: msk(20, 5), end: msk(21, 47), dragons: 1 },
        { window: "22:00", start: msk(22, 3), end: msk(23, 30), dragons: 3 },
      ],
      sessions: ["s1"],
      sessions_names: ["Запись"],
      recorders: ["моя"],
      deaths: 0,
    };
    expect(eventHeading(ev)).toBe("13.12.2026 · 20:05–21:47, 22:03–23:30 · моя");
  });
});
