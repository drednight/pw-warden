// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mountGrid } from "./grid";

/**
 * jsdom не считает размеры элементов, поэтому задаём их вручную:
 * контейнер таблицы получает высоту, остальное — маленькие дефолты.
 */
beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("gridwrap") ? 480 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      return this.tagName === "THEAD" ? 40 : 24;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return 5000 * 26;
    },
  });
  // В jsdom requestAnimationFrame может отсутствовать.
  window.requestAnimationFrame = (cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(performance.now()), 0) as unknown as number;
});

function host(id: string): HTMLElement {
  document.body.innerHTML = `<div id="host"><div data-gridbox="${id}"></div></div>`;
  return document.getElementById("host") as HTMLElement;
}

function rows(n: number): string[][] {
  return Array.from({ length: n }, (_, i) => [String(i), `Игрок ${i}`, i % 2 ? "онлайн" : "оффлайн"]);
}

describe("mountGrid", () => {
  it("рисует окно строк, а не всю таблицу", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(5000));
    const trs = box.querySelectorAll("tbody tr[data-row]");
    expect(trs.length).toBeGreaterThan(10);
    expect(trs.length).toBeLessThan(200);
    expect(box.querySelector('[data-morebox="t"]')?.textContent).toContain("из 5000");
  });

  it("прокрутка сдвигает окно", async () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(5000));
    const wrap = box.querySelector(".gridwrap") as HTMLElement;
    const before = Number(box.querySelector("tbody tr[data-row]")?.getAttribute("data-row"));
    wrap.scrollTop = 12000;
    wrap.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    const after = Number(box.querySelector("tbody tr[data-row]")?.getAttribute("data-row"));
    expect(after).toBeGreaterThan(before);
  });

  it("поиск оставляет только подходящие строки", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(5000));
    const search = box.querySelector('[data-gsearch]') as HTMLInputElement;
    search.value = "Игрок 42 ";
    search.dispatchEvent(new Event("input"));
    const trs = [...box.querySelectorAll("tbody tr[data-row]")];
    expect(trs.length).toBeGreaterThan(0);
    expect(trs.every((tr) => tr.textContent?.includes("42"))).toBe(true);
  });

  it("числовые колонки сортируются без явного sortColumns", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(100));
    const sel = box.querySelector('[data-sort="0"]') as HTMLSelectElement;
    expect(sel).toBeTruthy();
    sel.value = "-1";
    sel.dispatchEvent(new Event("change"));
    expect(box.querySelector("tbody tr[data-row]")?.getAttribute("data-row")).toBe("99");
    sel.value = "1";
    sel.dispatchEvent(new Event("change"));
    expect(box.querySelector("tbody tr[data-row]")?.getAttribute("data-row")).toBe("0");
  });

  it("cellHtml рисует разметку, а поиск идёт по исходному тексту", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(20), {
      cellHtml: (_ri, ci, cell) => (ci === 1 ? `<span class="custom">${cell}</span>` : undefined),
    });
    expect(box.querySelector("tbody span.custom")?.textContent).toBe("Игрок 0");
    const search = box.querySelector('[data-gsearch]') as HTMLInputElement;
    search.value = "Игрок 7";
    search.dispatchEvent(new Event("input"));
    const tr = box.querySelector("tbody tr[data-row]");
    expect(tr?.textContent).toContain("Игрок 7");
  });
});
