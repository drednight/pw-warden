import { describe, expect, it } from "vitest";

import type { GvgEffectEvent } from "../types";
import { activeEffectsAt } from "./effect-timeline";

const ev = (t: number, kind: string, skill: number, duration = 0, source = "Тест"): GvgEffectEvent => ({
  t,
  time: "",
  source_id: 1,
  source_nick: source,
  source_class: "",
  source_guild: "",
  skill,
  name: `#${skill}`,
  kind,
  duration,
  flags: "",
});

describe("effect-timeline: активные статусы", () => {
  it("учитывает длительность и обновление", () => {
    const events = [ev(10, "бафф", 1, 30), ev(20, "бафф", 2, 5)];
    expect(activeEffectsAt(events, 20).map((x) => x.e.skill).sort()).toEqual([1, 2]);
    expect(activeEffectsAt(events, 26).map((x) => x.e.skill)).toEqual([1]);
    // Повторное наложение продлевает.
    expect(activeEffectsAt([...events, ev(40, "бафф", 1, 30)], 60).map((x) => x.e.skill)).toEqual([1]);
  });

  it("очищение снимает дебафф и контроль, но не бафф", () => {
    const events = [ev(10, "бафф", 1, 100), ev(10, "дебафф", 2, 100), ev(10, "контроль", 3, 100), ev(20, "очищение", 4)];
    expect(activeEffectsAt(events, 30).map((x) => x.e.skill).sort()).toEqual([1]);
  });

  it("рассеивание снимает бафф и спасение, но не дебафф", () => {
    const events = [ev(10, "бафф", 1, 100), ev(10, "спасение", 2, 100), ev(10, "дебафф", 3, 100), ev(20, "рассеивание", 4)];
    expect(activeEffectsAt(events, 30).map((x) => x.e.skill).sort()).toEqual([3]);
  });

  it("неизвестная длительность держится до конца", () => {
    expect(activeEffectsAt([ev(10, "дебафф", 1)], 5000)).toHaveLength(1);
  });

  it("смерть снимает все эффекты, наложенные до неё", () => {
    const events = [ev(10, "бафф", 1, 100), ev(20, "дебафф", 2, 100), ev(40, "бафф", 3, 100)];
    // Смерть в 30 с: эффекты 1 и 2 сняты, 3 наложен позже и остался.
    expect(activeEffectsAt(events, 50, [30]).map((x) => x.e.skill).sort()).toEqual([3]);
    // До смерти оба ещё висят.
    expect(activeEffectsAt(events, 25, [30]).map((x) => x.e.skill).sort()).toEqual([1, 2]);
  });
});
