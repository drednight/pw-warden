import { describe, expect, it } from "vitest";
import { windowRange } from "./vtable";

describe("окно виртуальной таблицы", () => {
  it("держит запас строк вокруг прокрутки", () => {
    expect(windowRange(1000, 20, 400, 2000, 10)).toEqual({ start: 90, end: 130 });
  });

  it("не выходит за границы таблицы", () => {
    expect(windowRange(50, 20, 400, 0, 10)).toEqual({ start: 0, end: 40 });
    // Низ списка: окно доходит ровно до последней строки.
    expect(windowRange(1000, 20, 400, 19_600, 10)).toEqual({ start: 970, end: 1000 });
    expect(windowRange(0, 20, 400, 0, 10)).toEqual({ start: 0, end: 0 });
  });

  it("переживает нулевую высоту строки и окна", () => {
    expect(windowRange(100, 0, 0, 0, 5)).toEqual({ start: 0, end: 11 });
  });
});
