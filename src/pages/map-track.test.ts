import { describe, expect, it } from "vitest";
import type { GvgDeath, GvgMapTrack } from "../types";
import { deathStateAt, fmtRemain, machineStatus, pointAt, prepareTrack, stillSeconds } from "./map-track";

describe("map-track: стоянка", () => {
  it("фиксирует дрожание стоящего и не трогает ходьбу", () => {
    const raw: [number, number, number][] = [
      [0, 100, 100],
      [1, 104, 98],
      [2, 97, 102],
      [3, 101, 101],
      [4, 103, 99],
      [5, 98, 100],
      [6, 100, 102],
      [10, 140, 100],
      [14, 180, 100],
    ];
    const prep = prepareTrack(raw);
    expect(prep.runs.length).toBe(1);
    expect(prep.runs[0].x).toBeGreaterThan(97);
    expect(prep.runs[0].x).toBeLessThan(105);
    // Все точки стоянки получили одну координату — метка не дёргается.
    const first = prep.points[0];
    for (let i = 1; i <= 6; i++) {
      expect(prep.points[i][1]).toBe(first[1]);
      expect(prep.points[i][2]).toBe(first[2]);
    }
    // Движение осталось исходным.
    expect(prep.points[7]).toEqual([10, 140, 100]);
    expect(prep.points[8]).toEqual([14, 180, 100]);
    // Стоит с начала стоянки, а не с последней точки.
    expect(stillSeconds(prep, 5)).toBeCloseTo(5);
    expect(stillSeconds(prep, 6)).toBeCloseTo(6);
    expect(stillSeconds(prep, 12)).toBe(0);
    expect(pointAt(prep.points, 3)).toMatchObject({ x: first[1], z: first[2] });
  });

  it("после последней точки стоянка продолжает считаться, а после ходьбы — с последней точки", () => {
    const standing = prepareTrack([
      [0, 10, 10],
      [10, 12, 9],
      [20, 11, 11],
      [30, 10, 10],
    ]);
    expect(stillSeconds(standing, 70)).toBeCloseTo(70);

    const moving = prepareTrack([
      [0, 0, 0],
      [10, 100, 0],
      [20, 200, 0],
    ]);
    expect(moving.runs.length).toBe(0);
    expect(stillSeconds(moving, 50)).toBeCloseTo(30);
    expect(stillSeconds(moving, -1)).toBe(Infinity);
  });

  it("не считает стоянкой равномерное движение", () => {
    const moving: [number, number, number][] = [];
    for (let i = 0; i < 20; i++) moving.push([i * 2, i * 20, 0]);
    const prep = prepareTrack(moving);
    expect(prep.runs.length).toBe(0);
    expect(stillSeconds(prep, 20)).toBe(0);
  });

  it("не интерполирует через разрыв и телепорт", () => {
    const pts: [number, number, number][] = [
      [0, 0, 0],
      [10, 100, 0],
      [700, 500, 0],
    ];
    // Внутри обычного отрезка позиция считается.
    expect(pointAt(pts, 5)).toMatchObject({ x: 50, z: 0 });
    // В долгой тишине игрока не было: позицию не придумываем.
    expect(pointAt(pts, 300)).toBeUndefined();
    expect(stillSeconds(prepareTrack(pts), 300)).toBe(Infinity);
    // Мгновенный скачок на километр - тоже разрыв.
    expect(pointAt([[0, 0, 0], [10, 1000, 0]], 5)).toBeUndefined();
  });
});

describe("map-track: осадная машина", () => {
  const machine = (hp: [number, number][], binds: [number, number][] = []): GvgMapTrack => ({
    id: 1,
    nick: "Водитель",
    class: "",
    guild: "Eternals",
    kind: "machine",
    stream: 0,
    owner: 10,
    points: [[0, 0, 0], [100, 10, 10]],
    hp,
    binds,
  });

  it("считает остаток жизни по обычному и ускоренному расходу HP", () => {
    const normal = machine([
      [0, 1_000_000],
      [5, 937_500],
      [10, 875_000],
    ]);
    const st = machineStatus(normal, 10);
    expect(st.alive).toBe(true);
    expect(st.withering).toBe(false);
    expect(st.rate).toBeCloseTo(12500, 0);
    expect(st.remaining).toBeCloseTo(70, 0);
    expect(fmtRemain(st.remaining ?? 0)).toBe("1:10");

    const wither = machine([
      [0, 2_000_000],
      [5, 1_812_500],
      [10, 1_625_000],
    ]);
    const ws = machineStatus(wither, 10);
    expect(ws.withering).toBe(true);
    expect(ws.rate).toBeCloseTo(37500, 0);
    expect(ws.remaining).toBeCloseTo(1625000 / 37500, 0);
  });

  it("берёт водителя только пока свежая привязка, а после конца HP машина мертва", () => {
    const m = machine(
      [
        [0, 500_000],
        [10, 375_000],
      ],
      [
        [0, 10],
        [8, 20],
      ],
    );
    expect(machineStatus(m, 12).driver).toBe(20);
    expect(machineStatus(m, 25).driver).toBe(0);
    // HP кончилось примерно на 40-й секунде: дальше машины нет.
    expect(machineStatus(m, 45).alive).toBe(false);
  });

  it("не держит машину дольше 10 минут и сбрасывает отсчёт на новой машине", () => {
    // Без HP: живёт ровно 10 минут от появления.
    const noHp = machine([]);
    expect(machineStatus(noHp, 60).alive).toBe(true);
    expect(machineStatus(noHp, 603).alive).toBe(false);
    // HP закончилось давно, но последняя точка высокая: кэп по 10 минутам.
    const stale = machine([
      [0, 7_500_000],
      [10, 7_375_000],
    ]);
    expect(machineStatus(stale, 605).alive).toBe(false);
    // Счётчик вырос заново: это уже новая машина, отсчёт с момента скачка.
    const reused = machine([
      [0, 7_500_000],
      [300, 3_750_000],
      [400, 7_500_000],
      [410, 7_375_000],
    ]);
    expect(machineStatus(reused, 500).alive).toBe(true);
  });
});

describe("map-track: смерти", () => {
  const death = (time: number, x = 50, z = 50): GvgDeath => ({
    time,
    time_text: "20:00:00",
    killer: 1,
    killer_nick: "Killer",
    killer_class: "",
    killer_clan: "Aura",
    victim: 2,
    victim_nick: "Victim",
    victim_class: "",
    victim_clan: "Eternals",
    x,
    z,
  });

  it("до смерти жив, после смерти мёртв; дрожание трупа не оживляет", () => {
    const pts: [number, number, number][] = [
      [10, 0, 0],
      [20, 50, 50],
      [30, 54, 51],
      [40, 49, 52],
    ];
    expect(deathStateAt(pts, [death(25)], 20)).toBeUndefined();
    const dead = deathStateAt(pts, [death(25)], 45);
    expect(dead?.death.time).toBe(25);
    expect(dead?.x).toBe(50);
  });

  it("движение после смерти означает возрождение", () => {
    const pts: [number, number, number][] = [
      [10, 0, 0],
      [20, 50, 50],
      [30, 120, 50],
      [40, 200, 50],
    ];
    expect(deathStateAt(pts, [death(25)], 45)).toBeUndefined();
  });

  it("берёт последнюю смерть и заменяет пустые координаты позицией трека", () => {
    const pts: [number, number, number][] = [
      [10, 0, 0],
      [20, 50, 50],
    ];
    const d = { ...death(25), x: null, z: null };
    const dead = deathStateAt(pts, [death(15), d], 30);
    expect(dead?.death).toBe(d);
    expect([dead?.x, dead?.z]).toEqual([50, 50]);
  });
});
