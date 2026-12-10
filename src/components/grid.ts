/**
 * Грид данных: шапка и первая колонка закреплены, колонки можно скрывать,
 * тянуть за границу, включать перенос строк и плотный режим, искать и
 * выгружать видимое. Настройки запоминаются в localStorage по id таблицы.
 */
import { esc } from "../util";

interface Prefs {
  hidden: number[];
  wrap: boolean;
  dense: boolean;
  widths: Record<string, number>;
}

const KEY = (id: string) => `pwgrid:${id}`;

function loadPrefs(id: string): Prefs {
  try {
    const raw = localStorage.getItem(KEY(id));
    if (raw) return { hidden: [], wrap: false, dense: false, widths: {}, ...JSON.parse(raw) };
  } catch {
    /* повреждённые настройки просто сбрасываются */
  }
  return { hidden: [], wrap: false, dense: false, widths: {} };
}

function savePrefs(id: string, p: Prefs): void {
  try {
    localStorage.setItem(KEY(id), JSON.stringify(p));
  } catch {
    /* нет доступа к localStorage - настройки не сохранятся */
  }
}

function toolbarHtml(header: string[], p: Prefs): string {
  return `<div class="toolbar">
    <input type="search" placeholder="поиск по строкам…" data-gsearch />
    <span class="grow"></span>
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

function tableHtml(id: string, header: string[], rows: string[][], selected: number, p: Prefs): string {
  const cls = ["grid", "firstcol", p.wrap ? "wrap" : "", p.dense ? "dense" : ""].join(" ").trim();
  return `<div class="gridwrap"><table class="${cls}" data-gridtable="${id}">
    <colgroup>${header
      .map((_, i) => `<col style="width:${p.widths[i] ? p.widths[i] + "px" : "auto"}" />`)
      .join("")}</colgroup>
    <thead><tr>${header
      .map(
        (h, i) =>
          `<th class="${p.hidden.includes(i) ? "hid" : ""}">${esc(h)}<span class="resizer" data-resize="${i}"></span></th>`,
      )
      .join("")}</tr></thead>
    <tbody>${rows
      .map(
        (r, ri) =>
          `<tr data-row="${ri}" class="${ri === selected ? "sel" : ""}">${r
            .map((c, ci) => {
              const img = c.startsWith("\u0001");
              const text = img ? c.slice(1) : c;
              const inner = img
                ? `<img class="ico16" src="${esc(text)}" alt="" />`
                : esc(c);
              return `<td class="${p.hidden.includes(ci) ? "hid" : ""}" title="${esc(text)}">${inner}</td>`;
            })
            .join("")}</tr>`,
      )
      .join("")}</tbody>
  </table></div>`;
}

/**
 * Нарисовать грид в контейнере. `onSelect` получает индекс выбранной строки;
 * без него строка просто подсвечивается.
 */
export function mountGrid(
  root: HTMLElement,
  id: string,
  header: string[],
  rows: string[][],
  onSelect?: (index: number) => void,
  selected = -1,
): void {
  const box = root.querySelector<HTMLElement>(`[data-gridbox="${id}"]`);
  if (!box) return;
  const prefs = loadPrefs(id);
  let sel = selected;
  let query = "";

  const visibleRows = (): string[][] =>
    rows.filter((r) => r.join(" ").toLowerCase().includes(query));

  const draw = () => {
    box.innerHTML = toolbarHtml(header, prefs) + tableHtml(id, header, rows, sel, prefs);
    const input = box.querySelector<HTMLInputElement>("[data-gsearch]");
    if (input) input.value = query;
    if (query) {
      box.querySelectorAll<HTMLElement>("tbody tr").forEach((tr) => {
        tr.style.display = tr.textContent!.toLowerCase().includes(query) ? "" : "none";
      });
    }
    bind();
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
        box.querySelectorAll<HTMLElement>("tbody tr").forEach((tr) => {
          tr.style.display = tr.textContent!.toLowerCase().includes(query) ? "" : "none";
        });
      };
    }
    box.querySelectorAll<HTMLElement>("tbody tr[data-row]").forEach((tr) => {
      tr.onclick = () => {
        sel = Number(tr.dataset.row);
        box.querySelectorAll("tbody tr").forEach((x) => x.classList.toggle("sel", x === tr));
        onSelect?.(sel);
      };
    });
    // Изменение ширины колонки перетаскиванием границы шапки.
    box.querySelectorAll<HTMLElement>("[data-resize]").forEach((handle) => {
      handle.onpointerdown = (ev) => {
        ev.preventDefault();
        const i = Number(handle.dataset.resize);
        const table = box.querySelector<HTMLTableElement>("table")!;
        const th = table.querySelectorAll("th")[i] as HTMLElement;
        const startX = ev.clientX;
        const startW = th.offsetWidth;
        const col = table.querySelectorAll("col")[i] as HTMLElement;
        const move = (e: PointerEvent) => {
          const w = Math.max(48, startW + e.clientX - startX);
          col.style.width = `${w}px`;
        };
        const up = (e: PointerEvent) => {
          prefs.widths[i] = Math.max(48, Math.round(startW + e.clientX - startX));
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
