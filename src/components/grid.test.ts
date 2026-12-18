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

  it("мультивыбор фильтрует по нескольким значениям", () => {
    const box = host("t");
    const many = Array.from({ length: 50 }, (_, i) => [String(i), `Игрок ${i}`, `Тип ${i % 5}`]);
    mountGrid(box, "t", ["id", "Ник", "Тип"], many);
    const btn = box.querySelector('[data-msel="2"]') as HTMLElement;
    expect(btn).toBeTruthy();
    btn.click();
    const pop = document.querySelector(".msel-pop") as HTMLElement;
    expect(pop).toBeTruthy();
    const cbs = [...pop.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(cbs.length).toBe(5);
    for (const cb of cbs.slice(0, 2)) {
      cb.checked = true;
      cb.dispatchEvent(new Event("change"));
    }
    const trs = [...box.querySelectorAll("tbody tr[data-row]")];
    expect(trs.length).toBeGreaterThan(0);
    expect(trs.every((tr) => /Тип [01]$/.test(tr.textContent ?? ""))).toBe(true);
  });

  it("числовой диапазон от/до фильтрует строки", async () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(100));
    const min = box.querySelector('[data-rmin="0"]') as HTMLInputElement;
    const max = box.querySelector('[data-rmax="0"]') as HTMLInputElement;
    expect(min).toBeTruthy();
    min.value = "20";
    min.dispatchEvent(new Event("input"));
    max.value = "40";
    max.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 300));
    const ids = [...box.querySelectorAll("tbody tr[data-row]")].map((tr) => Number(tr.firstElementChild?.textContent));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((v) => v >= 20 && v <= 40)).toBe(true);
  });

  it("строку можно открыть с клавиатуры", () => {
    const box = host("t");
    let picked = -1;
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(10), { onSelect: (i) => (picked = i) });
    const tr = box.querySelector("tbody tr[data-row]") as HTMLElement;
    tr.focus();
    tr.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(picked).toBe(0);
  });

  it("фильтры сохраняются и сбрасываются", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(20));
    const f = box.querySelector('[data-filter="1"]') as HTMLInputElement;
    f.value = "Игрок 4";
    f.dispatchEvent(new Event("input"));
    const box2 = host("t");
    mountGrid(box2, "t", ["id", "Ник", "Статус"], rows(20));
    expect((box2.querySelector('[data-filter="1"]') as HTMLInputElement).value).toBe("игрок 4");
    (box2.querySelector('[data-gact="reset"]') as HTMLElement).click();
    expect((box2.querySelector('[data-filter="1"]') as HTMLInputElement).value).toBe("");
  });

  it("именованный вид возвращает сохранённые фильтры", () => {
    const box = host("t");
    mountGrid(box, "t", ["id", "Ник", "Статус"], rows(20));
    const f = box.querySelector('[data-filter="1"]') as HTMLInputElement;
    f.value = "Игрок 3";
    f.dispatchEvent(new Event("input"));
    const name = box.querySelector("[data-view-name]") as HTMLInputElement;
    name.value = "мой вид";
    (box.querySelector("[data-view-save]") as HTMLElement).click();
    const f2 = box.querySelector('[data-filter="1"]') as HTMLInputElement;
    f2.value = "";
    f2.dispatchEvent(new Event("input"));
    (box.querySelector('[data-view-load="мой вид"]') as HTMLElement).click();
    expect((box.querySelector('[data-filter="1"]') as HTMLInputElement).value).toBe("игрок 3");
  });
});
