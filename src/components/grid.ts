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
}

/** Выпадающий фильтр по колонке. */
export interface SelectFilter {
  options: { label: string; value: string }[];
  /** Своя проверка значения (по умолчанию точное совпадение). */
  match?: (cell: string, value: string) => boolean;
}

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
  /** Колонки с сортировкой вместо фильтра: значение для сравнения. */
  sortColumns?: Record<number, (row: string[]) => number>;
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

const KEY = (id: string) => `pwgrid:${id}`;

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
      };
    }
  }
  return out;
}

function toolbarHtml(header: string[], p: Prefs, actions: Action[], expand: boolean): string {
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
    <button class="btn sm ${p.wrap ? "pri" : ""}" data-gact="wrap">Перенос</button>
    <button class="btn sm ${p.dense ? "pri" : ""}" data-gact="dense">Плотно</button>
    <button class="btn sm" data-gact="export">Экспорт</button>
    <details class="colmenu"><summary class="btn sm">Колонки ▾</summary>
      <div class="pop">${header
        .map(
          (h, i) =>
            `<label><input type="checkbox" data-gcol="${i}" ${p.hidden.includes(i) ? "" : "checked"} />${esc(h)}</label>`,
        )
        .join("")}</div>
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
  sortColumns: Record<number, (row: string[]) => number>,
  sort?: { col: number; dir: 1 | -1 },
): string {
  const cls = ["grid", "firstcol", p.wrap ? "wrap" : "", p.dense ? "dense" : "", Object.keys(p.widths).length ? "sized" : ""]
    .join(" ")
    .trim();
  const widths = header.map((_, i) => p.widths[i]);
  const total = widths.every((w) => w) ? widths.reduce((s, w) => s + (w ?? 0), 0) : 0;
  const widthStyle = total ? ` style="width:${total}px"` : "";
  return `<div class="gridwrap"><table class="${cls}"${widthStyle} data-gridtable="${id}">
    <colgroup>${header
      .map((_, i) => `<col style="width:${p.widths[i] ? p.widths[i] + "px" : "auto"}" />`)
      .join("")}</colgroup>
    <thead>
      <tr>${header
        .map(
          (h, i) =>
            `<th class="${p.hidden.includes(i) ? "hid" : ""}">${esc(h)}<span class="resizer" data-resize="${i}"></span></th>`,
        )
        .join("")}</tr>
      <tr class="filterrow">${header
        .map((h, i) => {
          const hidden = p.hidden.includes(i);
          // Скрытая колонка убирает и ячейку фильтра, а колонка без фильтра
          // (ID) остаётся пустой: иначе вся строка фильтров съезжает влево.
          const skip = noFilter.includes(i) || isIdColumn(h);
          const sel = selectFilters[i];
          let control = "";
          if (!hidden && (!skip || sortColumns[i])) {
            if (sortColumns[i]) {
              const dir = sort?.col === i ? sort.dir : 0;
              control = `<select data-sort="${i}" title="Сортировка: все / по возрастанию / по убыванию">
                <option value="0"${dir === 0 ? " selected" : ""}>все</option>
                <option value="1"${dir === 1 ? " selected" : ""}>↑</option>
                <option value="-1"${dir === -1 ? " selected" : ""}>↓</option>
              </select>`;
            } else {
              control = sel
                ? `<select data-filter="${i}">${sel.options
                    .map(
                      (o) =>
                        `<option value="${esc(o.value)}"${(filters[i] ?? "") === o.value ? " selected" : ""}>${esc(o.label)}</option>`,
                    )
                    .join("")}</select>`
                : `<input type="search" size="1" data-filter="${i}" placeholder="фильтр" value="${esc(filters[i] ?? "")}" />`;
            }
          }
          return `<th class="${hidden ? "hid" : ""}">${control}</th>`;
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
  const noFilter = opts.noFilter ?? [];
  const numeric = numericColumns(rows);
  const numericKey = (i: number) => (r: string[]) =>
    Number((r[i] ?? "").replace(/\s/g, "").replace(",", ".")) || 0;
  const sortColumns: Record<number, (row: string[]) => number> = { ...(opts.sortColumns ?? {}) };
  for (const i of numeric) if (!sortColumns[i]) sortColumns[i] = numericKey(i);
  const selectFilters = autoSelectFilters(
    header,
    rows,
    noFilter,
    opts.selectFilters ?? {},
  );
  let sel = opts.selected ?? -1;
  let query = "";
  let filters: Record<number, string> = { ...(opts.initialFilters ?? {}) };
  let sort: { col: number; dir: 1 | -1 } | undefined;
  let action: Action = prefs.action ?? "view";
  const actions: Action[] = ["view", "copy"];
  if (opts.onEditCell) actions.push("edit");
  if (opts.onDeleteRow) actions.push("delete");
  if (!actions.includes(action)) action = "view";

  // Отфильтрованный список считается один раз на изменение поиска/фильтров/
  // сортировки: прокрутка большой таблицы не должна заново джойнить все строки.
  let cachedVisible: number[] | undefined;
  const invalidateVisible = () => {
    cachedVisible = undefined;
  };

  const visibleIndexes = (): number[] => {
    if (cachedVisible) return cachedVisible;
    const out = rows
      .map((_, i) => i)
      .filter((i) => {
        const r = rows[i];
        return (
          (!query || r.join(" ").toLowerCase().includes(query)) &&
          Object.entries(filters).every(([ci, v]) => {
            if (!v) return true;
            const cell = r[Number(ci)] ?? "";
            const sel = selectFilters[Number(ci)];
            if (!sel) return cell.toLowerCase().includes(v);
            return sel.match ? sel.match(cell, v) : cell === v;
          })
        );
      });
    if (sort && sortColumns[sort.col]) {
      const key = sortColumns[sort.col];
      out.sort((a, b) => (key(rows[a]) - key(rows[b])) * sort!.dir);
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
    return `<tr data-row="${ri}" class="${[ri === sel ? "sel" : "", opts.rowClass?.(ri, r) ?? ""].join(" ").trim()}">${r
      .map((c, ci) => {
        const img = c.startsWith("\u0001");
        const text = img ? c.slice(1) : c;
        const custom = img ? undefined : opts.cellHtml?.(ri, ci, c);
        const prefix = img || custom ? "" : (opts.cellPrefix?.(ri, ci, c) ?? "");
        const inner = img ? `<img class="ico16" src="${esc(text)}" alt="" />` : custom ?? `${prefix}${esc(c)}`;
        return `<td class="${prefs.hidden.includes(ci) ? "hid" : ""}" title="${esc(text)}">${inner}</td>`;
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
      tbody.innerHTML = vis.map(rowHtml).join("");
    }
    const more = box.querySelector<HTMLElement>(`[data-morebox="${id}"]`);
    if (more) {
      more.innerHTML = status ? `<span class="muted">${status}</span>` : "";
    }
    bindRows(tbody);
  };

  const draw = () => {
    box.innerHTML = toolbarHtml(header, prefs, actions, opts.expand !== false) + tableHtml(id, header, filters, prefs, noFilter, selectFilters, sortColumns, sort);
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
    });
  };

  const bind = () => {
    box.querySelectorAll<HTMLElement>("[data-gact]").forEach((b) => {
      b.onclick = () => {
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
        applyFilters();
        opts.onFilterChange?.({ ...filters });
      };
      if (f.tagName === "SELECT") (f as HTMLSelectElement).onchange = apply;
      else (f as HTMLInputElement).oninput = apply;
    });
    box.querySelectorAll<HTMLSelectElement>("[data-sort]").forEach((s) => {
      s.onchange = () => {
        const v = Number(s.value);
        sort = v === 0 ? undefined : { col: Number(s.dataset.sort), dir: v > 0 ? 1 : -1 };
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
      handle.onpointerdown = (ev) => {
        ev.preventDefault();
        const i = Number(handle.dataset.resize);
        const table = box.querySelector<HTMLTableElement>("table")!;
        const ths = Array.from(table.querySelectorAll<HTMLElement>("th"));
        // Первое изменение фиксирует все ширины: дальше колонки не «плывут»
        // и таблица не растягивается пустым местом.
        if (header.some((_, j) => !prefs.widths[j])) {
          ths.forEach((th, j) => (prefs.widths[j] = Math.round(th.offsetWidth)));
          table.classList.add("sized");
        }
        const startX = ev.clientX;
        const startW = prefs.widths[i] ?? ths[i].offsetWidth;
        const update = (w: number) => {
          prefs.widths[i] = w;
          const col = table.querySelectorAll<HTMLElement>("col")[i];
          if (col) col.style.width = `${w}px`;
          table.style.width = `${Object.values(prefs.widths).reduce((s, x) => s + x, 0)}px`;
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
