/**
 * Оконная отрисовка длинных HTML-таблиц.
 *
 * В DOM живут только строки вокруг прокрутки, высоту держат строки-распорки.
 * Полные данные строк остаются в памяти строками HTML: сортировка, фильтр и
 * выгрузки работают по ним, а не по обрезанному DOM.
 */

export interface VTableRow {
  /** Готовая HTML-строка `<tr>…</tr>`. */
  html: string;
  /** Текст строки в нижнем регистре для поиска. */
  text: string;
  /** Тексты ячеек: сортировка и выгрузки. */
  cells: string[];
}

export interface VTable {
  readonly total: number;
  /** Сколько строк осталось после фильтра. */
  readonly shown: number;
  readonly expanded: boolean;
  render(): void;
  filter(query: string): void;
  sort(col: number, dir: 1 | -1): void;
  /** Видимые строки в текущем порядке (после фильтра и сортировки). */
  rows(): VTableRow[];
  /** Показать все строки в DOM: нужно для печати/PDF. */
  expand(): void;
  collapse(): void;
}

/** Диапазон строк для окна: с запасом сверху и снизу. */
export function windowRange(
  total: number,
  rowH: number,
  viewH: number,
  scrollTop: number,
  buffer = 12,
): { start: number; end: number } {
  if (total <= 0) return { start: 0, end: 0 };
  const h = Math.max(1, rowH);
  const per = Math.max(1, Math.ceil(viewH / h));
  const start = Math.max(0, Math.min(total - 1, Math.floor(Math.max(0, scrollTop) / h) - buffer));
  const end = Math.min(total, start + per + buffer * 2);
  return { start, end };
}

const MIN_ROWS = 200;
const DEFAULT_ROW_H = 26;

export function virtualizeTable(
  table: HTMLTableElement,
  wrap: HTMLElement,
  minRows = MIN_ROWS,
): VTable | undefined {
  const tbody = table.tBodies[0];
  if (!tbody) return undefined;
  const originals = Array.from(tbody.rows);
  if (originals.length <= minRows) return undefined;
  const cols = table.querySelector("thead tr")?.children.length ?? 1;
  const all: VTableRow[] = originals.map((tr) => ({
    html: tr.outerHTML,
    text: (tr.textContent || "").toLowerCase(),
    cells: Array.from(tr.cells).map((c) => (c.textContent || "").replace(/\s+/g, " ").trim()),
  }));
  let base = all.map((_, i) => i);
  let order = base.slice();
  let query = "";
  let expanded = false;
  let rowH = DEFAULT_ROW_H;
  let measured = false;
  let queued = false;

  const spacer = (h: number): string =>
    `<tr class="vspacer" aria-hidden="true"><td colspan="${cols}" style="height:${Math.max(0, Math.round(h))}px;padding:0;border:0"></td></tr>`;

  const render = (): void => {
    if (expanded) {
      tbody.innerHTML = order.map((i) => all[i].html).join("");
      return;
    }
    const total = order.length;
    if (!total) {
      tbody.innerHTML = "";
      return;
    }
    const viewH = Math.max(wrap.clientHeight, 240);
    const { start, end } = windowRange(total, rowH, viewH, wrap.scrollTop);
    tbody.innerHTML =
      (start > 0 ? spacer(start * rowH) : "") +
      order
        .slice(start, end)
        .map((i) => all[i].html)
        .join("") +
      (end < total ? spacer((total - end) * rowH) : "");
    if (!measured) {
      measured = true;
      const trs = tbody.querySelectorAll<HTMLElement>("tr:not(.vspacer)");
      if (trs.length > 1) {
        const first = trs[0].getBoundingClientRect();
        const last = trs[trs.length - 1].getBoundingClientRect();
        const avg = (last.bottom - first.top) / trs.length;
        if (avg > 8 && Math.abs(avg - rowH) > 1) {
          // Средняя высота строки: перенос текста делает строки разными.
          rowH = avg;
          render();
        }
      }
    }
  };

  const apply = (): void => {
    const q = query.trim().toLowerCase();
    order = q ? base.filter((i) => all[i].text.includes(q)) : base.slice();
    measured = false;
    wrap.scrollTop = 0;
    render();
  };

  wrap.addEventListener("scroll", () => {
    if (expanded || queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render();
    });
  });

  return {
    total: all.length,
    get shown() {
      return order.length;
    },
    get expanded() {
      return expanded;
    },
    render,
    filter(q: string) {
      query = q;
      apply();
    },
    sort(col: number, dir: 1 | -1) {
      const numeric = base.every((i) =>
        /^-?[\d\s\u00a0]+([.,]\d+)?%?$/.test(all[i].cells[col] ?? ""),
      );
      const parse = (s: string) =>
        Number((s || "").replace(/[\s\u00a0%]/g, "").replace(",", "."));
      base.sort((a, b) => {
        const av = all[a].cells[col] ?? "";
        const bv = all[b].cells[col] ?? "";
        const cmp = numeric ? parse(av) - parse(bv) : av.localeCompare(bv, "ru");
        return dir === 1 ? cmp : -cmp;
      });
      apply();
    },
    rows() {
      return order.map((i) => all[i]);
    },
    expand() {
      expanded = true;
      render();
    },
    collapse() {
      expanded = false;
      measured = false;
      render();
    },
  };
}
