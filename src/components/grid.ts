/**
 * Грид данных: шапка и первая колонка закреплены, колонки можно скрывать,
 * тянуть за границу, включать перенос строк и плотный режим, искать,
 * фильтровать по каждой колонке, выбирать действие и выгружать видимое.
 */
import { esc } from "../util";

interface Prefs {
  hidden: number[];
  wrap: boolean;
  dense: boolean;
  widths: Record<string, number>;
  action?: Action;
  filters?: Record<number, string>;
  ranges?: Record<number, { min?: number; max?: number }>;
  sort?: { col: number; dir: 1 | -1 };
}

/** Выпадающий фильтр по колонке. */
export interface SelectFilter {
  options: { label: string; value: string }[];
  /** Своя проверка значения (по умолчанию точное совпадение). */
  match?: (cell: string, value: string) => boolean;
  /** Разрешить несколько значений: в строке фильтра они хранятся через разделитель. */
  multiple?: boolean;
}

/** Значения составного фильтра: одна строка хранит несколько выбранных. */
export const FILTER_SEP = "\u0001";
export const filterValues = (v: string): string[] => (v ? v.split(FILTER_SEP) : []);

/** Необязательные возможности таблицы. */
export interface GridOptions {
  onSelect?: (index: number) => void;
  selected?: number;
  /** Колонки без фильтра: ID и служебные значения. */
  noFilter?: number[];
  /** Колонки, которые нельзя править вручную. */
  noEdit?: number[];
  /** Фильтры-списки вместо текстового поля. */
  selectFilters?: Record<number, SelectFilter>;
  /** Начальные значения фильтров колонок. */
  initialFilters?: Record<number, string>;
  /** Изменение фильтров колонок: можно сохранить между перерисовками. */
  onFilterChange?: (filters: Record<number, string>) => void;
  /** Включать перенос строк по умолчанию. */
  defaultWrap?: boolean;
  onEditCell?: (row: number, col: number, value: string) => void | Promise<void>;
  onDeleteRow?: (row: number) => void | Promise<void>;
  /** CSS-класс строки (например, подсветка своих сообщений). */
  rowClass?: (index: number, row: string[]) => string;
  /** Колонки с сортировкой: значение для сравнения (число или строка). */
  sortColumns?: Record<number, (row: string[]) => number | string>;
  /** Показывать кнопку открытия в модальном окне. */
  expand?: boolean;
  /** Заголовок модального окна (по умолчанию — id таблицы). */
  title?: string;
  /** HTML перед текстом ячейки (иконка навыка и т.п.); поиск и экспорт остаются по тексту. */
  cellPrefix?: (row: number, col: number, cell: string) => string;
  /** Полный HTML ячейки вместо текста; поиск и экспорт остаются по тексту. */
  cellHtml?: (row: number, col: number, cell: string) => string | undefined;
}

type Action = "view" | "copy" | "edit" | "delete";

/** Числовой диапазон фильтра колонки. */
interface NumRange {
  min?: number;
  max?: number;
}

function multiSummary(sel: SelectFilter, raw: string): string {
  const vals = filterValues(raw);
  if (!vals.length) return "все";
  if (vals.length === 1) return sel.options.find((o) => o.value === vals[0])?.label ?? vals[0];
  return `выбрано ${vals.length}`;
}

const KEY = (id: string) => `pwgrid:${id}`;
const VIEWS_KEY = (id: string) => `pwgrid:${id}:views`;

/** Именованный вид: сохранённые фильтры, сортировка, колонки и поиск. */
interface SavedView {
  prefs: Prefs;
  query: string;
}

function loadViews(id: string): Record<string, SavedView> {
  try {
    const raw = localStorage.getItem(VIEWS_KEY(id));
    if (raw) return JSON.parse(raw) as Record<string, SavedView>;
  } catch {
    /* повреждённые виды сбрасываются */
  }
  return {};
}

function saveViews(id: string, views: Record<string, SavedView>): void {
  try {
    localStorage.setItem(VIEWS_KEY(id), JSON.stringify(views));
  } catch {
    /* нет доступа к localStorage */
  }
}

function loadPrefs(id: string, defaultWrap = false): Prefs {
  try {
    const raw = localStorage.getItem(KEY(id));
    if (raw) return { hidden: [], wrap: defaultWrap, dense: false, widths: {}, ...JSON.parse(raw) };
  } catch {
    /* повреждённые настройки просто сбрасываются */
  }
  return { hidden: [], wrap: defaultWrap, dense: false, widths: {} };
}

function savePrefs(id: string, p: Prefs): void {
  try {
    localStorage.setItem(KEY(id), JSON.stringify(p));
  } catch {
    /* нет доступа к localStorage - настройки не сохранятся */
  }
}

/** Колонки-идентификаторы: фильтр по ним не нужен. */
function isIdColumn(h: string): boolean {
  return /^(id|id клана|id мастера)$/i.test(h.trim());
}

/** Числовые колонки: по ним можно сортировать даже без явного sortColumns. */
function numericColumns(rows: string[][]): Set<number> {
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const out = new Set<number>();
  for (let i = 0; i < width; i++) {
    let seen = false;
    let ok = true;
    for (const r of rows) {
      const v = (r[i] ?? "").trim();
      if (!v || v.startsWith("\u0001")) continue;
      seen = true;
      if (!Number.isFinite(Number(v.replace(/\s/g, "").replace(",", ".")))) {
        ok = false;
        break;
      }
    }
    if (seen && ok) out.add(i);
  }
  return out;
}

function cellText(v: string): string {
  return v.startsWith("\u0001") ? v.slice(1) : v;
}

/** Поля с малым числом значений получают выпадающий фильтр вместо ввода. */
const AUTO_FILTER_MAX = 16;

function autoSelectFilters(
  header: string[],
  rows: string[][],
  noFilter: number[],
  explicit: Record<number, SelectFilter>,
): Record<number, SelectFilter> {
  const out: Record<number, SelectFilter> = { ...explicit };
  for (let i = 0; i < header.length; i++) {
    if (out[i] || noFilter.includes(i) || isIdColumn(header[i])) continue;
    const values = new Set<string>();
    for (const row of rows) {
      const v = (row[i] ?? "").trim();
      if (!v || v.startsWith("\u0001")) continue;
      values.add(v);
      if (values.size > AUTO_FILTER_MAX) break;
    }
    if (values.size >= 2 && values.size <= AUTO_FILTER_MAX) {
      out[i] = {
        options: [
          { label: "Все", value: "" },
          ...[...values]
            .sort((a, b) => a.localeCompare(b, "ru"))
            .map((v) => ({ label: v, value: v })),
        ],
        match: (cell, v) => cell.trim() === v,
        multiple: values.size > 3,
      };
    }
  }
  return out;
}

function toolbarHtml(
  header: string[],
  p: Prefs,
  actions: Action[],
  expand: boolean,
  viewNames: string[],
): string {
  return `<div class="toolbar">
    <input type="search" placeholder="поиск по строкам…" data-gsearch />
    <span class="grow"></span>
    ${actions.length > 1
      ? `<label class="gaction"><span>Действие</span>
          <select data-gaction>${actions
            .map((a) => `<option value="${a}">${ACTION_TITLE[a]}</option>`)
            .join("")}</select></label>`
      : ""}
    ${expand ? `<button class="btn sm" data-gact="expand" title="Открыть таблицу в большом окне">⤢</button>` : ""}
    <details class="colmenu"><summary class="btn sm">Виды ▾</summary>
      <div class="pop">
        <div style="display:flex;gap:4px;margin-bottom:6px">
          <input data-view-name placeholder="название вида" style="flex:1;min-width:110px;background:var(--bg);border:1px solid var(--border);border-radius:5px;color:var(--text);font-size:12px;padding:3px 6px" />
          <button class="btn sm" data-view-save title="Сохранить текущие фильтры как вид">＋</button>
        </div>
        ${viewNames.length
          ? viewNames
              .map(
                (n) =>
                  `<div style="display:flex;gap:4px;align-items:center;margin:2px 0"><button class="btn sm" data-view-load="${esc(n)}" style="flex:1;text-align:left">${esc(n)}</button><button class="btn sm danger" data-view-del="${esc(n)}" title="Удалить вид">×</button></div>`,
              )
              .join("")
          : `<div class="muted" style="font-size:11px">нет сохранённых видов</div>`}
      </div>
    </details>
    <button class="btn sm" data-gact="reset" title="Сбросить поиск, фильтры и сортировку">Сброс</button>
    <button class="btn sm ${p.wrap ? "pri" : ""}" data-gact="wrap">Перенос</button>
    <button class="btn sm ${p.dense ? "pri" : ""}" data-gact="dense">Плотно</button>
    <button class="btn sm" data-gact="export">Экспорт</button>
    <details class="colmenu"><summary class="btn sm">Колонки ▾</summary>
      <div class="pop">${header
        .map(
          (h, i) =>
            `<label><input type="checkbox" data-gcol="${i}" ${p.hidden.includes(i) ? "" : "checked"} />${esc(h)}</label>`,
        )
        .join("")}<div style="margin-top:6px;border-top:1px solid var(--border);padding-top:6px"><button class="btn sm" data-width-reset>Сбросить ширины</button></div></div>
    </details>
  </div>`;
}

function openGridModal(
  id: string,
  header: string[],
  rows: string[][],
  opts: GridOptions,
): void {
  const overlay = document.createElement("div");
  overlay.className = "grid-modal";
  overlay.innerHTML = `<div class="grid-modal-panel">
    <div class="grid-modal-head"><b>${esc(opts.title ?? id)}</b><button class="btn sm" data-gclose>Закрыть</button></div>
    <div data-gridbox="${id}:modal"></div>
  </div>`;
  document.body.append(overlay);
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  overlay.querySelector<HTMLElement>("[data-gclose]")!.onclick = close;
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  mountGrid(overlay, `${id}:modal`, header, rows, { ...opts, expand: false });
}

const ACTION_TITLE: Record<Action, string> = {
  view: "Просмотр",
  copy: "Копировать",
  edit: "Редактировать",
  delete: "Удалить",
};

function tableHtml(
  id: string,
  header: string[],
  filters: Record<number, string>,
  p: Prefs,
  noFilter: number[],
  selectFilters: Record<number, SelectFilter>,
  numeric: Set<number>,
  ranges: Record<number, NumRange>,
  sort?: { col: number; dir: 1 | -1 },
): string {
  const cls = ["grid", "firstcol", p.wrap ? "wrap" : "", p.dense ? "dense" : "", Object.keys(p.widths).length ? "sized" : ""]
    .join(" ")
    .trim();
  const widths = header.map((_, i) => (p.hidden.includes(i) ? 0 : p.widths[i]));
  const total = widths.every((w) => w !== undefined) ? widths.reduce((s, w) => s + (w ?? 0), 0) : 0;
  const widthStyle = total ? ` style="width:${total}px"` : "";
  return `<div class="gridwrap"><table class="${cls}"${widthStyle} data-gridtable="${id}">
    <colgroup>${header
      .map((_, i) => `<col style="width:${p.hidden.includes(i) ? 0 : p.widths[i] ? p.widths[i] + "px" : "auto"}" />`)
      .join("")}</colgroup>
    <thead>
      <tr>${header
        .map(
          (h, i) =>
            `<th class="${p.hidden.includes(i) ? "hid" : ""}${numeric.has(i) ? " num" : ""} sortable${sort?.col === i ? " on" : ""}" data-sortcol="${i}" title="Нажмите для сортировки">${esc(h)}<span class="sort-ind">${sort?.col === i ? (sort.dir > 0 ? "▲" : "▼") : ""}</span><span class="resizer" data-resize="${i}" title="Потяните для ширины; двойной клик — по содержимому"></span></th>`,
        )
        .join("")}</tr>
      <tr class="filterrow">${header
        .map((h, i) => {
          const hidden = p.hidden.includes(i);
          // Скрытая колонка убирает и ячейку фильтра, а колонка без фильтра
          // (ID) остаётся пустой: иначе вся строка фильтров съезжает влево.
          const skip = noFilter.includes(i) || isIdColumn(h);
          const sel = selectFilters[i];
          const parts: string[] = [];
          if (!hidden) {
            if (sel) {
              parts.push(
                sel.multiple
                  ? `<button type="button" class="msel-btn" data-msel="${i}" title="Можно выбрать несколько значений">${esc(multiSummary(sel, filters[i] ?? ""))} ▾</button>`
                  : `<select data-filter="${i}">${sel.options
                      .map(
                        (o) =>
                          `<option value="${esc(o.value)}"${(filters[i] ?? "") === o.value ? " selected" : ""}>${esc(o.label)}</option>`,
                      )
                      .join("")}</select>`,
              );
            } else if (!skip) {
              parts.push(`<input type="search" size="1" data-filter="${i}" placeholder="фильтр" value="${esc(filters[i] ?? "")}" />`);
            }
            if (!sel && numeric.has(i)) {
              const r = ranges[i] ?? {};
              parts.push(`<div class="numrange"><input type="number" data-rmin="${i}" placeholder="от" value="${r.min ?? ""}" /><input type="number" data-rmax="${i}" placeholder="до" value="${r.max ?? ""}" /></div>`);
            }
          }
          return `<th class="${hidden ? "hid" : ""}">${parts.join("")}</th>`;
        })
        .join("")}</tr>
    </thead>
    <tbody data-tbody="${id}"></tbody>
  </table><div class="gridmore" data-morebox="${id}"></div></div>`;
}

/** Скопировать текст в буфер обмена (с запасным путём для окна Tauri). */
function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  });
}

/**
 * Нарисовать грид в контейнере.
 */
export function mountGrid(
  root: HTMLElement,
  id: string,
  header: string[],
  rows: string[][],
  opts: GridOptions = {},
): void {
  const box = root.querySelector<HTMLElement>(`[data-gridbox="${id}"]`);
  if (!box) return;
  const prefs = loadPrefs(id, opts.defaultWrap);
  // Старые сохранённые ширины могли испортиться: оставляем только колонки
  // этой таблицы и положительные числа.
  prefs.widths = Object.fromEntries(
    Object.entries(prefs.widths).filter(([k, w]) => Number(k) < header.length && Number(w) > 0),
  );
  let savedViews = loadViews(id);
  const noFilter = opts.noFilter ?? [];
  const numeric = numericColumns(rows);
  const numericKey = (i: number) => (r: string[]) =>
    Number((r[i] ?? "").replace(/\s/g, "").replace(",", ".")) || 0;
  const sortColumns: Record<number, (row: string[]) => number | string> = { ...(opts.sortColumns ?? {}) };
  for (let i = 0; i < header.length; i++) {
    if (!sortColumns[i]) {
      sortColumns[i] = numeric.has(i) ? numericKey(i) : (r) => (r[i] ?? "").toLowerCase();
    }
  }
  const selectFilters = autoSelectFilters(
    header,
    rows,
    noFilter,
    opts.selectFilters ?? {},
  );
  let sel = opts.selected ?? -1;
  let query = "";
  let filters: Record<number, string> = { ...(prefs.filters ?? {}), ...(opts.initialFilters ?? {}) };
  let ranges: Record<number, NumRange> = { ...(prefs.ranges ?? {}) };
  let sort: { col: number; dir: 1 | -1 } | undefined = prefs.sort;
  let action: Action = prefs.action ?? "view";
  const actions: Action[] = ["view", "copy"];
  if (opts.onEditCell) actions.push("edit");
  if (opts.onDeleteRow) actions.push("delete");
  if (!actions.includes(action)) action = "view";
  let closeMulti: (() => void) | undefined;

  // Отфильтрованный список считается один раз на изменение поиска/фильтров/
  // сортировки: прокрутка большой таблицы не должна заново джойнить все строки.
  let cachedVisible: number[] | undefined;
  const invalidateVisible = () => {
    cachedVisible = undefined;
  };

  const visibleIndexes = (): number[] => {
    if (cachedVisible) return cachedVisible;
    const matchFilter = (ci: number, cell: string, raw: string): boolean => {
      if (!raw) return true;
      const sel = selectFilters[ci];
      if (sel?.multiple) {
        return filterValues(raw).some((v) => (sel.match ? sel.match(cell, v) : cell === v));
      }
      return sel ? (sel.match ? sel.match(cell, raw) : cell === raw) : cell.toLowerCase().includes(raw);
    };
    const out = rows
      .map((_, i) => i)
      .filter((i) => {
        const r = rows[i];
        return (
          (!query || r.join(" ").toLowerCase().includes(query)) &&
          Object.entries(filters).every(([ci, v]) => matchFilter(Number(ci), r[Number(ci)] ?? "", v)) &&
          Object.entries(ranges).every(([ci, range]) => {
            if (range.min == null && range.max == null) return true;
            const v = Number((r[Number(ci)] ?? "").replace(/\s/g, "").replace(",", "."));
            if (!Number.isFinite(v)) return false;
            return (range.min == null || v >= range.min) && (range.max == null || v <= range.max);
          })
        );
      });
    if (sort && sortColumns[sort.col]) {
      const key = sortColumns[sort.col];
      out.sort((a, b) => {
        const ka = key(rows[a]);
        const kb = key(rows[b]);
        const cmp =
          typeof ka === "number" && typeof kb === "number"
            ? ka - kb
            : String(ka).localeCompare(String(kb), "ru");
        return cmp * sort!.dir;
      });
    }
    cachedVisible = out;
    return out;
  };

  const visibleRows = (): string[][] => visibleIndexes().map((i) => rows[i]);

  // Оконная отрисовка: для больших таблиц рисуются только строки вокруг
  // прокрутки, а высоту сохраняют строки-распорки. Высота строки оценивается
  // по средней высоте отрисованного окна, поэтому работает и с переносом.
  const VIRTUAL_MIN = 600;
  let rowH = 26;
  let measured = false;
  let scrollQueued = false;

  const rowHtml = (ri: number): string => {
    const r = rows[ri];
    return `<tr data-row="${ri}" tabindex="0" class="${[ri === sel ? "sel" : "", opts.rowClass?.(ri, r) ?? ""].join(" ").trim()}">${r
      .map((c, ci) => {
        const img = c.startsWith("\u0001");
        const text = img ? c.slice(1) : c;
        const custom = img ? undefined : opts.cellHtml?.(ri, ci, c);
        const prefix = img || custom ? "" : (opts.cellPrefix?.(ri, ci, c) ?? "");
        const inner = img ? `<img class="ico16" src="${esc(text)}" alt="" />` : custom ?? `${prefix}${esc(c)}`;
        const cls = [prefs.hidden.includes(ci) ? "hid" : "", numeric.has(ci) ? "num" : ""].filter(Boolean).join(" ");
        return `<td class="${cls}" title="${esc(text)}">${inner}</td>`;
      })
      .join("")}</tr>`;
  };

  const renderBody = () => {
    const tbody = box.querySelector<HTMLElement>(`tbody[data-tbody="${id}"]`);
    if (!tbody) return;
    const vis = visibleIndexes();
    const total = vis.length;
    const wrap = box.querySelector<HTMLElement>(".gridwrap");
    let status = "";
    if (wrap && total > VIRTUAL_MIN) {
      // Оконная отрисовка: распорки сверху и снизу сохраняют высоту,
      // в DOM живут только строки вокруг текущей прокрутки.
      const headH = wrap.querySelector<HTMLElement>("thead")?.offsetHeight ?? 0;
      const viewH = Math.max(wrap.clientHeight, 240);
      const buffer = 20;
      const start = Math.max(
        0,
        Math.min(
          total - 1,
          Math.floor(Math.max(0, wrap.scrollTop - headH) / rowH) - buffer,
        ),
      );
      const end = Math.min(total, start + Math.ceil(viewH / rowH) + buffer * 2);
      const top =
        start > 0
          ? `<tr class="vspacer"><td colspan="${header.length}" style="height:${start * rowH}px"></td></tr>`
          : "";
      const bottom =
        end < total
          ? `<tr class="vspacer"><td colspan="${header.length}" style="height:${(total - end) * rowH}px"></td></tr>`
          : "";
      tbody.innerHTML = top + vis.slice(start, end).map(rowHtml).join("") + bottom;
      status = `окно ${start + 1}–${end} из ${total}`;
      if (!measured) {
        const dataRows = tbody.querySelectorAll<HTMLElement>("tr[data-row]");
        measured = true;
        if (dataRows.length > 1) {
          const first = dataRows[0].getBoundingClientRect();
          const last = dataRows[dataRows.length - 1].getBoundingClientRect();
          const avg = (last.bottom - first.top) / dataRows.length;
          if (avg > 8 && Math.abs(avg - rowH) > 1) {
            // Сохраняем первую видимую строку на месте при смене оценки.
            const offset = wrap.scrollTop - start * rowH;
            rowH = avg;
            wrap.scrollTop = Math.max(0, start * rowH + offset);
            renderBody();
            return;
          }
        }
      }
    } else {
      // Небольшая таблица: все строки сразу.
      tbody.innerHTML = vis.length
        ? vis.map(rowHtml).join("")
        : `<tr><td colspan="${header.length}" class="muted" style="padding:10px 12px">нет строк по фильтру</td></tr>`;
    }
    const more = box.querySelector<HTMLElement>(`[data-morebox="${id}"]`);
    if (more) {
      const count = `строк ${total}${total !== rows.length ? ` из ${rows.length}` : ""}`;
      more.innerHTML = `<span class="muted">${status ? status + " · " : ""}${count}</span>`;
    }
    bindRows(tbody);
  };

  const draw = () => {
    closeMulti?.();
    savedViews = loadViews(id);
    const viewNames = Object.keys(savedViews).sort((a, b) => a.localeCompare(b, "ru"));
    box.innerHTML = toolbarHtml(header, prefs, actions, opts.expand !== false, viewNames) + tableHtml(id, header, filters, prefs, noFilter, selectFilters, numeric, ranges, sort);
    const input = box.querySelector<HTMLInputElement>("[data-gsearch]");
    if (input) input.value = query;
    const act = box.querySelector<HTMLSelectElement>("[data-gaction]");
    if (act) act.value = action;
    bind();
    measured = false;
    renderBody();
    const wrap = box.querySelector<HTMLElement>(".gridwrap");
    if (wrap) {
      wrap.onscroll = () => {
        if (visibleIndexes().length <= VIRTUAL_MIN) return;
        if (scrollQueued) return;
        scrollQueued = true;
        requestAnimationFrame(() => {
          scrollQueued = false;
          renderBody();
        });
      };
    }
  };

  /** Пересчитать строки после общего поиска или фильтра колонки. */
  const applyFilters = () => {
    invalidateVisible();
    measured = false;
    renderBody();
    const wrap = box.querySelector<HTMLElement>(".gridwrap");
    if (wrap) wrap.scrollTop = 0;
  };

  /** События строк текущей порции. */
  const bindRows = (tbody: HTMLElement) => {
    tbody.querySelectorAll<HTMLElement>("tr[data-row]").forEach((tr) => {
      const rowIndex = () => Number(tr.dataset.row);
      tr.onclick = (ev) => {
        const td = (ev.target as HTMLElement).closest("td");
        const ci = td ? Array.from(tr.children).indexOf(td) : -1;
        if (action === "copy" && ci >= 0) {
          copyText(cellText(rows[rowIndex()]?.[ci] ?? ""));
          return;
        }
        if (action === "delete") {
          if (confirm("Удалить строку? Действие можно отменить только вручную.")) {
            void opts.onDeleteRow?.(rowIndex());
          }
          return;
        }
        if (action === "edit" && ci >= 0 && td && !(opts.noEdit ?? []).includes(ci)) {
          const value = prompt(`Новое значение «${header[ci] ?? ""}»:`, cellText(rows[rowIndex()]?.[ci] ?? ""));
          if (value === null) return;
          rows[rowIndex()][ci] = value;
          td.textContent = value;
          td.title = value;
          invalidateVisible();
          void opts.onEditCell?.(rowIndex(), ci, value);
          return;
        }
        sel = rowIndex();
        tbody.querySelectorAll("tr").forEach((x) => x.classList.toggle("sel", x === tr));
        opts.onSelect?.(sel);
      };
      tr.ondblclick = () => {
        if (action === "copy") copyText(rows[rowIndex()]?.map(cellText).join(" | ") ?? "");
      };
      tr.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          tr.click();
          return;
        }
        const dir = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
        if (!dir) return;
        ev.preventDefault();
        let next = (dir > 0 ? tr.nextElementSibling : tr.previousElementSibling) as HTMLElement | null;
        while (next && !next.matches("tr[data-row]")) {
          next = (dir > 0 ? next.nextElementSibling : next.previousElementSibling) as HTMLElement | null;
        }
        next?.focus();
      };
    });
  };

  const bind = () => {
    box.querySelectorAll<HTMLElement>("[data-gact]").forEach((b) => {
      b.onclick = () => {
        if (b.dataset.gact === "reset") {
          query = "";
          filters = {};
          ranges = {};
          sort = undefined;
          prefs.filters = undefined;
          prefs.ranges = undefined;
          prefs.sort = undefined;
          savePrefs(id, prefs);
          draw();
          return;
        }
        if (b.dataset.gact === "wrap") prefs.wrap = !prefs.wrap;
        if (b.dataset.gact === "dense") prefs.dense = !prefs.dense;
        if (b.dataset.gact === "export") {
          exportCsv(id, header, visibleRows(), prefs);
          return;
        }
        if (b.dataset.gact === "expand") {
          openGridModal(id, header, rows, opts);
          return;
        }
        savePrefs(id, prefs);
        draw();
      };
    });
    box.querySelectorAll<HTMLInputElement>("[data-gcol]").forEach((cb) => {
      cb.onchange = () => {
        const i = Number(cb.dataset.gcol);
        prefs.hidden = cb.checked ? prefs.hidden.filter((x) => x !== i) : [...prefs.hidden, i];
        savePrefs(id, prefs);
        draw();
      };
    });
    box.querySelectorAll<HTMLElement>("[data-width-reset]").forEach((b) => {
      b.onclick = () => {
        prefs.widths = {};
        savePrefs(id, prefs);
        draw();
      };
    });
    box.querySelectorAll<HTMLElement>("[data-view-save]").forEach((b) => {
      b.onclick = () => {
        const input = box.querySelector<HTMLInputElement>("[data-view-name]");
        const name = input?.value.trim();
        if (!name) {
          input?.focus();
          return;
        }
        savedViews[name] = { prefs: JSON.parse(JSON.stringify(prefs)), query };
        saveViews(id, savedViews);
        draw();
      };
    });
    box.querySelectorAll<HTMLElement>("[data-view-load]").forEach((b) => {
      b.onclick = () => {
        const v = savedViews[b.dataset.viewLoad || ""];
        if (!v) return;
        Object.assign(prefs, JSON.parse(JSON.stringify(v.prefs)));
        filters = { ...(prefs.filters ?? {}) };
        ranges = { ...(prefs.ranges ?? {}) };
        sort = prefs.sort;
        query = v.query ?? "";
        savePrefs(id, prefs);
        draw();
      };
    });
    box.querySelectorAll<HTMLElement>("[data-view-del]").forEach((b) => {
      b.onclick = () => {
        delete savedViews[b.dataset.viewDel || ""];
        saveViews(id, savedViews);
        draw();
      };
    });
    const search = box.querySelector<HTMLInputElement>("[data-gsearch]");
    if (search) {
      search.oninput = () => {
        query = search.value.toLowerCase();
        applyFilters();
      };
    }
    box.querySelectorAll<HTMLElement>("[data-filter]").forEach((f) => {
      const i = Number(f.dataset.filter);
      const apply = () => {
        const v = (f as HTMLInputElement | HTMLSelectElement).value;
        filters[i] = selectFilters[i] ? v : v.trim().toLowerCase();
        prefs.filters = { ...filters };
        savePrefs(id, prefs);
        applyFilters();
        opts.onFilterChange?.({ ...filters });
      };
      if (f.tagName === "SELECT") (f as HTMLSelectElement).onchange = apply;
      else (f as HTMLInputElement).oninput = apply;
    });
    // Мультивыбор: поповер с чекбоксами поверх таблицы.
    box.querySelectorAll<HTMLElement>("[data-msel]").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        if (btn.dataset.open === "1") {
          closeMulti?.();
          return;
        }
        closeMulti?.();
        const i = Number(btn.dataset.msel);
        const sel = selectFilters[i];
        if (!sel) return;
        const chosen = new Set(filterValues(filters[i] ?? ""));
        const pop = document.createElement("div");
        pop.className = "msel-pop";
        pop.innerHTML = `<div class="msel-head"><b>${esc(header[i] ?? "")}</b><button type="button" class="btn sm" data-mclear>Сброс</button></div>
          <div class="msel-list">${sel.options
            .filter((o) => o.value)
            .map(
              (o) =>
                `<label><input type="checkbox" value="${esc(o.value)}"${chosen.has(o.value) ? " checked" : ""}/>${esc(o.label)}</label>`,
            )
            .join("")}</div>`;
        document.body.append(pop);
        const rect = btn.getBoundingClientRect();
        pop.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 270))}px`;
        pop.style.top = `${Math.max(4, Math.min(rect.bottom + 4, window.innerHeight - 330))}px`;
        const sync = () => {
          filters[i] = [...chosen].join(FILTER_SEP);
          prefs.filters = { ...filters };
          savePrefs(id, prefs);
          btn.textContent = `${multiSummary(sel, filters[i])} ▾`;
          applyFilters();
          opts.onFilterChange?.({ ...filters });
        };
        pop.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) chosen.add(cb.value);
            else chosen.delete(cb.value);
            sync();
          };
        });
        pop.querySelector<HTMLElement>("[data-mclear]")!.onclick = () => {
          chosen.clear();
          pop.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((cb) => (cb.checked = false));
          sync();
        };
        const outside = (e: MouseEvent) => {
          if (pop.contains(e.target as Node) || btn.contains(e.target as Node)) return;
          close();
        };
        const onKey = (e: KeyboardEvent) => {
          if (e.key === "Escape") close();
        };
        const close = () => {
          pop.remove();
          btn.dataset.open = "";
          document.removeEventListener("mousedown", outside, true);
          document.removeEventListener("keydown", onKey);
          if (closeMulti === close) closeMulti = undefined;
        };
        btn.dataset.open = "1";
        closeMulti = close;
        window.setTimeout(() => {
          document.addEventListener("mousedown", outside, true);
          document.addEventListener("keydown", onKey);
        }, 0);
      };
    });
    // Числовой диапазон «от / до» с небольшой задержкой ввода.
    box.querySelectorAll<HTMLInputElement>("[data-rmin],[data-rmax]").forEach((inp) => {
      const isMin = inp.hasAttribute("data-rmin");
      const i = Number(isMin ? inp.dataset.rmin : inp.dataset.rmax);
      let timer: number | undefined;
      inp.oninput = () => {
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          const cur = ranges[i] ?? {};
          const raw = inp.value.trim();
          const v = raw === "" ? undefined : Number(raw);
          const value = v !== undefined && Number.isFinite(v) ? v : undefined;
          if (isMin) cur.min = value;
          else cur.max = value;
          ranges[i] = cur;
          prefs.ranges = { ...ranges };
          savePrefs(id, prefs);
          applyFilters();
        }, 250);
      };
    });
    box.querySelectorAll<HTMLElement>("[data-sortcol]").forEach((th) => {
      th.onclick = (ev) => {
        if ((ev.target as HTMLElement).classList.contains("resizer")) return;
        const i = Number(th.dataset.sortcol);
        if (sort?.col === i) {
          sort = sort.dir === 1 ? { col: i, dir: -1 } : undefined;
        } else {
          sort = { col: i, dir: 1 };
        }
        prefs.sort = sort;
        savePrefs(id, prefs);
        box.querySelectorAll<HTMLElement>("[data-sortcol]").forEach((x) => {
          x.classList.remove("on");
          const ind = x.querySelector<HTMLElement>(".sort-ind");
          if (ind) ind.textContent = "";
        });
        if (sort) {
          th.classList.add("on");
          const ind = th.querySelector<HTMLElement>(".sort-ind");
          if (ind) ind.textContent = sort.dir > 0 ? "▲" : "▼";
        }
        applyFilters();
      };
    });
    const act = box.querySelector<HTMLSelectElement>("[data-gaction]");
    if (act) act.onchange = () => {
      action = act.value as Action;
      prefs.action = action;
      savePrefs(id, prefs);
    };
    // Изменение ширины колонки перетаскиванием границы шапки.
    box.querySelectorAll<HTMLElement>("[data-resize]").forEach((handle) => {
      handle.onclick = (ev) => ev.stopPropagation();
      const table = box.querySelector<HTMLTableElement>("table")!;
      // Только заголовки первой строки: ниже идёт строка фильтров с такими же th.
      const ths = Array.from(table.querySelectorAll<HTMLElement>("thead tr:first-child th"));
      const visibleTotal = () =>
        Object.entries(prefs.widths).reduce(
          (s, [j, x]) => s + (prefs.hidden.includes(Number(j)) ? 0 : x),
          0,
        );
      // Первое изменение фиксирует все ширины: дальше колонки не «плывут»
      // и таблица не растягивается пустым местом.
      const ensureWidths = () => {
        if (!header.some((_, j) => !prefs.widths[j])) return;
        ths.forEach((th, j) => {
          prefs.widths[j] = prefs.hidden.includes(j)
            ? (prefs.widths[j] ?? 120)
            : Math.max(48, Math.round(th.offsetWidth));
        });
        table.classList.add("sized");
        const cols = table.querySelectorAll<HTMLElement>("col");
        ths.forEach((_, j) => {
          if (cols[j]) cols[j].style.width = prefs.hidden.includes(j) ? "0" : `${prefs.widths[j]}px`;
        });
        table.style.width = `${visibleTotal()}px`;
      };
      /** Ширина по самой длинной заполненной ячейке, а не по максимуму таблицы. */
      const autoWidth = (i: number): number => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (!ctx) return prefs.widths[i] ?? ths[i]?.offsetWidth ?? 120;
        const th = ths[i];
        const td = table.querySelector<HTMLElement>("tbody td");
        const thCss = th ? getComputedStyle(th) : undefined;
        const tdCss = td ? getComputedStyle(td) : undefined;
        const thPad = thCss ? parseFloat(thCss.paddingLeft) + parseFloat(thCss.paddingRight) : 18;
        const tdPad = tdCss ? parseFloat(tdCss.paddingLeft) + parseFloat(tdCss.paddingRight) : 18;
        ctx.font = thCss
          ? `${thCss.fontWeight} ${thCss.fontSize} ${thCss.fontFamily}`
          : "600 11px sans-serif";
        let max = ctx.measureText(header[i] ?? "").width + thPad + 18;
        ctx.font = tdCss
          ? `${tdCss.fontWeight} ${tdCss.fontSize} ${tdCss.fontFamily}`
          : "12px sans-serif";
        const sample = rows[0]?.[i] ?? "";
        const extra = Math.max(
          opts.cellHtml?.(0, i, sample) ? 22 : 0,
          opts.cellPrefix?.(0, i, sample) ? 22 : 0,
        );
        for (const r of rows) {
          const raw = r[i] ?? "";
          const w = raw.startsWith("\u0001") ? 18 : ctx.measureText(raw).width + extra;
          if (w > max) max = w;
        }
        return Math.max(48, Math.min(800, Math.ceil(max + tdPad + 4)));
      };
      handle.onpointerdown = (ev) => {
        ev.preventDefault();
        const i = Number(handle.dataset.resize);
        ensureWidths();
        const startX = ev.clientX;
        const startW = prefs.widths[i] ?? ths[i].offsetWidth;
        const update = (w: number) => {
          prefs.widths[i] = w;
          const col = table.querySelectorAll<HTMLElement>("col")[i];
          if (col) col.style.width = `${w}px`;
          table.style.width = `${visibleTotal()}px`;
        };
        const move = (e: PointerEvent) => update(Math.max(48, startW + e.clientX - startX));
        const up = () => {
          savePrefs(id, prefs);
          document.removeEventListener("pointermove", move);
          document.removeEventListener("pointerup", up);
        };
        document.addEventListener("pointermove", move);
        document.addEventListener("pointerup", up);
      };
      handle.ondblclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const i = Number(handle.dataset.resize);
        ensureWidths();
        const w = autoWidth(i);
        prefs.widths[i] = w;
        const col = table.querySelectorAll<HTMLElement>("col")[i];
        if (col) col.style.width = `${w}px`;
        table.style.width = `${visibleTotal()}px`;
        savePrefs(id, prefs);
      };
    });
  };

  draw();
}

function exportCsv(id: string, header: string[], rows: string[][], p: Prefs): void {
  const cols = header.map((_, i) => i).filter((i) => !p.hidden.includes(i));
  const cell = (v: string) => (v.startsWith("\u0001") ? v.slice(1) : v);
  const lines = [cols.map((i) => header[i]).join(";"), ...rows.map((r) => cols.map((i) => cell(r[i] ?? "")).join(";"))];
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${id.replace(/[^\w.-]+/g, "_")}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
