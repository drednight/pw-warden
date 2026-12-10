/** «Разборы»: у каждой страницы свой список слева, содержимое и карточка справа. */
import { chat, recordings, saveChat, saveTable, table } from "../api";
import type { PageResult, Recording, TableData } from "../types";
import { mountGrid } from "../components/grid";
import { bytes, esc } from "../util";

const VIEWS = [
  ["summary", "◈", "Сводка"],
  ["tables", "▦", "Таблицы"],
  ["chat", "✉", "Чат"],
  ["history", "♜", "История гильдии"],
  ["events", "≡", "События"],
  ["anomalies", "!", "Стоит посмотреть"],
  ["compare", "⇄", "Сравнение"],
  ["search", "⌕", "Поиск"],
] as const;
type ViewId = (typeof VIEWS)[number][0];

interface State {
  view: ViewId;
  recs: Recording[];
  rec: number;
  tableFile?: string;
  grid?: TableData;
  chatRows?: TableData;
  channel: string;
  row?: number;
  focus: boolean;
}

export async function renderAnalysis(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Разборы</h1><span class="sub">записи, таблицы, чат и отчёты</span></div>
      <div class="tabs" id="an-tabs">${VIEWS.map(
        ([id, ic, title], i) =>
          `<button data-view="${id}" class="${i === 0 ? "on" : ""}">${ic} ${title}</button>`,
      ).join("")}<span style="flex:1"></span><button data-focus title="Скрыть боковые панели">⇔ во всю ширину</button></div>
      <div class="ws">
        <aside class="list" id="an-list"></aside>
        <div class="pane" id="an-pane"></div>
        <aside class="inspector" id="an-insp"></aside>
      </div>`,
    mount: (root) => {
      const state: State = { view: "summary", recs, rec: 0, channel: "все", focus: false };
      const draw = async () => {
        root.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => {
          b.classList.toggle("on", b.dataset.view === state.view);
        });
        await drawView(root, state);
      };
      root.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        const focus = t.closest<HTMLElement>("[data-focus]");
        if (focus) {
          state.focus = !state.focus;
          void draw();
          return;
        }
        const tab = t.closest<HTMLElement>("[data-view]");
        if (tab) {
          state.view = tab.dataset.view as ViewId;
          state.row = undefined;
          void draw();
          return;
        }
        const rec = t.closest<HTMLElement>("[data-rec]");
        if (rec) {
          state.rec = Number(rec.dataset.rec);
          state.grid = undefined;
          state.chatRows = undefined;
          state.tableFile = undefined;
          state.row = undefined;
          void draw();
          return;
        }
        const tbl = t.closest<HTMLElement>("[data-table]");
        if (tbl) {
          state.tableFile = tbl.dataset.table;
          state.grid = undefined;
          void draw();
          return;
        }
        const ch = t.closest<HTMLElement>("[data-channel]");
        if (ch) {
          state.channel = ch.dataset.channel!;
          state.row = undefined;
          void draw();
          return;
        }
        const row = t.closest<HTMLElement>("tr[data-row]");
        if (row) {
          state.row = Number(row.dataset.row);
          void draw();
        }
      });
      void draw();
    },
  };
}

async function drawView(root: HTMLElement, s: State): Promise<void> {
  root.querySelector(".ws")?.classList.toggle("focus", s.focus);
  const list = root.querySelector<HTMLElement>("#an-list")!;
  const pane = root.querySelector<HTMLElement>("#an-pane")!;
  const insp = root.querySelector<HTMLElement>("#an-insp")!;
  const rec = s.recs[s.rec];
  if (!rec) {
    list.innerHTML = `<div class="empty">записей нет</div>`;
    pane.innerHTML = "";
    insp.innerHTML = "";
    return;
  }
  if (s.view === "tables") {
    await drawTables(s, rec, list, pane, insp);
  } else if (s.view === "chat") {
    await drawChat(s, rec, list, pane, insp);
  } else if (s.view === "summary") {
    drawSummary(s, rec, list, pane, insp);
  } else {
    drawSimple(s, rec, list, pane, insp);
  }
}

function recList(s: State): string {
  return `<div class="head"><span class="t">Записи · ${s.recs.length}</span></div>` +
    s.recs.map((r, i) => `<div class="row ${i === s.rec ? "on" : ""}" data-rec="${i}">
      <div class="l1">${esc(r.name)}</div>
      <div class="l2"><span class="${r.decoded ? "ok-text" : "warn-text"}">${r.decoded ? "расшифровано" : "исходная"}</span><span>${bytes(r.size)}</span></div>
    </div>`).join("");
}

function drawSummary(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): void {
  list.innerHTML = recList(s);
  pane.innerHTML = `
    <div class="tiles">
      <div class="tile g"><div class="k">Состояние</div><div class="v ${rec.decoded ? "ok-text" : "warn-text"}">${rec.decoded ? "расшифровано" : "исходная"}</div><div class="s">${rec.decoded ? "0 байт потерь" : "ключ не найден"}</div></div>
      <div class="tile t"><div class="k">Таблиц</div><div class="v">${rec.tables.length}</div><div class="s">в записи</div></div>
      <div class="tile w"><div class="k">Чат</div><div class="v">${rec.has_chat ? "есть" : "нет"}</div><div class="s">чат_весь.csv</div></div>
      <div class="tile"><div class="k">Размер</div><div class="v">${bytes(rec.size)}</div><div class="s">папка записи</div></div>
    </div>
    <div class="card"><div class="hd"><span class="t">Разделы разбора</span><span class="right"><span class="chip">${rec.tables.length} таблиц</span></span></div>
      <div class="bd" style="display:flex;flex-wrap:wrap;gap:8px">
        <button class="btn" data-view="tables">▦ Таблицы · ${rec.tables.length}</button>
        <button class="btn" data-view="chat">✉ Чат</button>
        <button class="btn" data-view="history">♜ История гильдии</button>
        <button class="btn" data-view="events">≡ События</button>
        <button class="btn" data-view="anomalies">! Стоит посмотреть</button>
      </div></div>
    <div class="card"><div class="hd"><span class="t">Файлы записи</span><span class="right"><span class="chip">${rec.tables.length + 1} файлов</span></span></div>
      <div class="bd"><div class="filelist">
        ${rec.tables.map((t) => `<div class="file"><span>▤</span><span class="nm">таблицы\\${esc(t)}</span><span class="sz">таблица</span></div>`).join("")}
        ${rec.has_chat ? `<div class="file"><span>▤</span><span class="nm">чат_весь.csv</span><span class="sz">чат</span></div>` : ""}
        <div class="file"><span>▣</span><span class="nm">s2c.bin / c2s.bin</span><span class="sz">расшифрованные потоки</span></div>
      </div></div></div>`;
  insp.innerHTML = `
    <h3>Запись</h3>
    <div class="kv"><span class="k">Имя</span><span class="v">${esc(rec.name)}</span>
      <span class="k">Размер</span><span class="v">${bytes(rec.size)}</span>
      <span class="k">Расшифровка</span><span class="v">${rec.decoded ? "есть" : "нет"}</span>
      <span class="k">Таблиц</span><span class="v">${rec.tables.length}</span></div>`;
}

async function drawTables(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  if (!rec.tables.length) {
    list.innerHTML = `<div class="head"><span class="t">Таблицы</span></div><div class="empty">таблиц нет</div>`;
    pane.innerHTML = `<div class="empty"><b>Таблицы не собраны</b>Разберите запись или откройте другую.</div>`;
    insp.innerHTML = "";
    return;
  }
  if (!s.tableFile) s.tableFile = rec.tables[0];
  list.innerHTML = `<div class="head"><span class="t">Таблицы · ${rec.tables.length}</span></div>` +
    rec.tables.map((t) => `<div class="row ${t === s.tableFile ? "on" : ""}" data-table="${esc(t)}">
      <div class="l1">${esc(t)}</div><div class="l2"><span>CSV из потока</span></div></div>`).join("");
  if (!s.grid) s.grid = await table(rec.path, s.tableFile);
  const g = s.grid;
  const save = () => saveTable(rec.path, s.tableFile!, g.header, g.rows);
  const drawInsp = () => {
    insp.innerHTML = `
      <h3>Таблица</h3>
      <div class="kv"><span class="k">Файл</span><span class="v">${esc(s.tableFile ?? "")}</span>
        <span class="k">Строк</span><span class="v">${g.rows.length}</span>
        <span class="k">Колонок</span><span class="v">${g.header.length}</span></div>
      ${s.row !== undefined && g.rows[s.row] ? `
        <div class="mini"><div class="t">Строка ${s.row + 1}</div>
          ${g.header.map((h, i) => `<div class="row"><span>${esc(h)}</span><b>${esc(g.rows[s.row!][i] ?? "")}</b></div>`).join("")}
        </div>` : ""}`;
  };
  pane.innerHTML = `<div class="card" style="margin:0"><div data-gridbox="tables"></div>
    <div class="foot"><span>${esc(s.tableFile ?? "")}</span><span class="grow"></span><span>строка: подробности справа</span></div></div>`;
  mountGrid(pane, "tables", g.header, g.rows, {
    selected: s.row ?? -1,
    onSelect: (i) => { s.row = i; drawInsp(); },
    onEditCell: async () => { await save(); },
    onDeleteRow: async (i) => {
      g.rows.splice(i, 1);
      s.row = undefined;
      await save();
      await drawTables(s, rec, list, pane, insp);
    },
  });
  drawInsp();
}

async function drawChat(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  if (!s.chatRows) s.chatRows = await chat(rec.path);
  const c = s.chatRows;
  const channels = [...new Set(c.rows.map((r) => r[2]).filter(Boolean))];
  list.innerHTML = `<div class="head"><span class="t">Каналы</span></div>
    <div class="row ${s.channel === "все" ? "on" : ""}" data-channel="все"><div class="l1">Все каналы</div></div>` +
    channels.map((ch) => `<div class="row ${s.channel === ch ? "on" : ""}" data-channel="${esc(ch)}">
      <div class="l1">Канал ${esc(ch)}</div><div class="l2"><span>${c.rows.filter((r) => r[2] === ch).length} сообщений</span></div></div>`).join("");
  const indexes = c.rows.map((_, i) => i).filter((i) => s.channel === "все" || c.rows[i][2] === s.channel);
  const rows = indexes.map((i) => c.rows[i]);
  const drawInsp = () => {
    insp.innerHTML = `<h3>Сообщение</h3>` + (s.row !== undefined && rows[s.row]
      ? `<div class="kv">${c.header.map((h, i) => `<span class="k">${esc(h)}</span><span class="v">${esc(rows[s.row!][i] ?? "")}</span>`).join("")}</div>`
      : `<div class="muted" style="font-size:12px">Выберите сообщение в таблице.</div>`);
  };
  pane.innerHTML = `
    <div class="card" style="margin:0"><div class="hd"><span class="t">Чат</span><span class="right"><span class="chip">${rows.length}</span></span></div>
      <div data-gridbox="chat"></div></div>`;
  mountGrid(pane, "chat", c.header, rows, {
    selected: s.row ?? -1,
    onSelect: (i) => { s.row = i; drawInsp(); },
    onEditCell: async () => { await saveChat(rec.path, c.header, c.rows); },
    onDeleteRow: async (i) => {
      c.rows.splice(indexes[i], 1);
      s.row = undefined;
      await saveChat(rec.path, c.header, c.rows);
      await drawChat(s, rec, list, pane, insp);
    },
  });
  drawInsp();
}

function drawSimple(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): void {
  list.innerHTML = recList(s);
  const titles: Record<string, string> = {
    history: "История гильдии", events: "События", anomalies: "Стоит посмотреть",
    compare: "Сравнение", search: "Поиск",
  };
  pane.innerHTML = `
    <div class="card" style="margin:0"><div class="hd"><span class="t">${titles[s.view] ?? s.view}</span></div>
      <div class="bd muted" style="font-size:12px">
        Этот экран перенесён из PWtool по частям. Данные записи доступны через Rust-ядро;
        разметка страницы готова, разбор содержимого подключается следующим шагом.
        <br /><br />Запись: <b>${esc(rec.name)}</b>.
      </div></div>`;
  insp.innerHTML = `<h3>${titles[s.view] ?? ""}</h3><div class="muted" style="font-size:12px">Инспектор появится вместе с содержимым.</div>`;
}
