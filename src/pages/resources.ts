/** «Игровые ресурсы»: иконки классов, гильдий, предметов, навыков и смайлы. */
import type { PageResult } from "../types";
import { dbCatalog } from "../api";
import { mountGrid } from "../components/grid";
import { esc } from "../util";

interface Smiley {
  set: number;
  index: number;
  name: string;
  frames: number;
  file: string;
}

interface Atlas {
  tile: number;
  columns: number;
  rows: number;
  names: string[];
}

interface WorldTag {
  type: number;
  locations: string[];
  recordings: string[];
}

/** Элемент страницы иконок; index — позиция в исходном каталоге (кадр атласа, ID гильдии). */
interface PagedItem {
  name: string;
  index: number;
}

const PER_PAGE = 64; // 8 столбцов × 8 строк

async function loadJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Показать каталог иконок страницами: поиск, «назад/вперёд» и выбор страницы.
 */
function pagedPane(
  pane: HTMLElement,
  title: string,
  hint: string,
  items: PagedItem[],
  cell: (item: PagedItem) => string,
): void {
  let page = 0;
  let query = "";
  pane.innerHTML = `
    <div class="toolbar">
      <span class="chip">${esc(title)}</span>
      <input type="search" placeholder="поиск по названию…" data-pq />
      <span class="grow"></span>
      <span class="chip" data-pcount>${items.length}</span>
      <span class="muted" style="font-size:11px">${esc(hint)}</span>
    </div>
    <div class="res paged" data-pgrid></div>
    <div class="pager" data-ppager></div>`;
  const grid = pane.querySelector<HTMLElement>("[data-pgrid]")!;
  const pager = pane.querySelector<HTMLElement>("[data-ppager]")!;
  const count = pane.querySelector<HTMLElement>("[data-pcount]")!;
  const input = pane.querySelector<HTMLInputElement>("[data-pq]");
  if (input) input.oninput = () => {
    query = input.value.trim().toLowerCase();
    page = 0;
    draw();
  };

  const draw = (): void => {
    const found = items.filter((x) => x.name.toLowerCase().includes(query));
    const pages = Math.max(1, Math.ceil(found.length / PER_PAGE));
    if (page >= pages) page = pages - 1;
    const from = page * PER_PAGE;
    const to = Math.min(from + PER_PAGE, found.length);
    grid.innerHTML =
      found.slice(from, to).map(cell).join("") || `<div class="muted" style="padding:12px">ничего не найдено</div>`;
    count.textContent = String(found.length);
    pager.innerHTML = `
      <button class="btn sm" data-pp="prev" ${page === 0 ? "disabled" : ""}>← Назад</button>
      <span class="muted" style="font-size:11px">Страница</span>
      <select data-pp="sel">${Array.from({ length: pages }, (_, i) => `<option value="${i}" ${i === page ? "selected" : ""}>${i + 1}</option>`).join("")}</select>
      <span class="muted" style="font-size:11px">из ${pages}</span>
      <button class="btn sm" data-pp="next" ${page >= pages - 1 ? "disabled" : ""}>Вперёд →</button>
      <span class="grow"></span>
      <span class="muted" style="font-size:11px">${found.length ? `${from + 1}–${to} из ${found.length}` : "0"}</span>`;
    pager.querySelector<HTMLElement>("[data-pp='prev']")?.addEventListener("click", () => {
      page = Math.max(0, page - 1);
      draw();
    });
    pager.querySelector<HTMLElement>("[data-pp='next']")?.addEventListener("click", () => {
      page = Math.min(pages - 1, page + 1);
      draw();
    });
    pager.querySelector<HTMLSelectElement>("[data-pp='sel']")?.addEventListener("change", (e) => {
      page = Number((e.target as HTMLSelectElement).value) || 0;
      draw();
    });
  };
  draw();
}

function guildPane(pane: HTMLElement, icons: Record<string, string[]>): void {
  const items = Object.keys(icons)
    .map(Number)
    .sort((a, b) => a - b)
    .map((id) => ({ name: String(id), index: id }));
  pagedPane(
    pane,
    "Иконки гильдий из базы",
    "только известные гильдии, подписан ID",
    items,
    (it) => {
      const file = icons[String(it.index)]?.[0];
      return `<div class="cell guild" title="${esc(it.name)}">
        ${file ? `<img src="/guild_icons/${esc(file)}" alt="" />` : ""}
        <span class="cap">${esc(it.name)}</span></div>`;
    },
  );
}

function classesPane(pane: HTMLElement, icons: Record<string, string>): void {
  const items = Object.entries(icons).map(([name], i) => ({ name, index: i }));
  const files = Object.values(icons);
  pagedPane(pane, "Иконки классов", "public/class_icons", items, (it) => {
    const file = files[it.index];
    return `<div class="cell"><img class="classicon" src="/class_icons/${esc(file)}" alt="${esc(it.name)}" />
      <span class="cap">${esc(it.name)}</span></div>`;
  });
}

function smileysPane(pane: HTMLElement, all: Smiley[], set: number): void {
  const list = all.filter((s) => s.set === set);
  const items = list.map((s, i) => ({ name: s.name, index: i }));
  pagedPane(pane, `Смайлы · набор ${set}`, `анимация из Emotions${set}.dds`, items, (it) => {
    const s = list[it.index];
    return `<div class="cell" title="${esc(s.name)} · кадров ${s.frames}">
      <img src="/${esc(s.file)}" alt="${esc(s.name)}" loading="lazy" />
      <span class="cap">${esc(s.name)}</span></div>`;
  });
}

const ATLAS_TITLE: Record<string, string> = {
  guild: "Атлас гильдий — все кадры",
  ivtrm: "Предметы (мужские)",
  ivtrf: "Предметы (женские)",
  skill: "Навыки",
  state: "Состояния",
};

/** Показать атлас страницами с поиском по именам кадров. */
async function fillAtlas(pane: HTMLElement, kind: string): Promise<void> {
  const atlas = await loadJson<Atlas | null>(`/atlases/${kind}.json`, null);
  if (!atlas) {
    pane.innerHTML = `<div class="empty">Атлас не собран: запустите tools/extract_atlases.py.</div>`;
    return;
  }
  const scale = 32 / atlas.tile;
  const bg = `background-image:url(/atlases/${kind}.webp);background-size:${atlas.columns * atlas.tile * scale}px ${atlas.rows * atlas.tile * scale}px`;
  const items = atlas.names
    .map((n, i) => ({ name: n.replace(/\.dds$/i, ""), index: i }))
    .filter((x) => x.name);
  pagedPane(
    pane,
    ATLAS_TITLE[kind] ?? kind,
    `тайл ${atlas.tile}×${atlas.tile} · кадров ${atlas.columns * atlas.rows}`,
    items,
    (it) => {
      const x = -(it.index % atlas.columns) * atlas.tile * scale;
      const y = -Math.floor(it.index / atlas.columns) * atlas.tile * scale;
      return `<div class="cell at" title="${esc(it.name)}">
        <span class="sprite" style="${bg};background-position:${x}px ${y}px"></span>
        <span class="cap">${esc(it.name)}</span></div>`;
    },
  );
}

function catalogPane(pane: HTMLElement): void {
  pane.innerHTML = `
    <div class="toolbar">
      <span class="chip">Справочник элементов</span>
      <input type="search" placeholder="ID или имя…" data-cq />
      <span class="grow"></span>
      <span class="muted" style="font-size:11px">ID → имя из elements.data</span>
    </div>
    <div data-gridbox="catalog"></div>`;
  const input = pane.querySelector<HTMLInputElement>("[data-cq]");
  let timer: number | undefined;
  const run = async () => {
    try {
      const data = await dbCatalog(input?.value.trim() ?? "");
      mountGrid(pane, "catalog", data.header, data.rows);
    } catch (e) {
      const box = pane.querySelector<HTMLElement>('[data-gridbox="catalog"]');
      if (box) box.innerHTML = `<div class="empty">${esc(String(e))}</div>`;
    }
  };
  if (input) {
    input.oninput = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), 250);
    };
  }
  void run();
}

/**
 * Названия серверов по типу мира из пакета 4.
 *
 * Привязка от пользователя: сервер 3 — Фенрир. Центавр и Цефей пока не
 * встречались в записях, поэтому их номеров здесь нет. Инстансы (31/41)
 * подписываются отдельно.
 */
const WORLD_SERVER: Record<number, string> = {
  3: "Фенрир",
};

function worldTypeName(t: number): string {
  if (t === 31 || t === 41) return `${t} - инстанс`;
  const server = WORLD_SERVER[t];
  return server ? `${t} - ${server}` : `${t} - неизвестно`;
}

/** «Регион·Зона» → две колонки; без разделителя регион пустой. */
function splitLocation(label: string): [string, string] {
  const i = label.indexOf("·");
  if (i < 0) return ["", label.trim()];
  return [label.slice(0, i).trim(), label.slice(i + 1).trim()];
}

/** Найденные runtime-миры и зоны, в которых клиент был в записях. */
function worldTagsPane(pane: HTMLElement, tags: Record<string, WorldTag>): void {
  const rows: string[][] = [];
  for (const [tag, t] of Object.entries(tags).sort(([a], [b]) => Number(a) - Number(b))) {
    for (const loc of t.locations) {
      const [zone, location] = splitLocation(loc);
      rows.push([tag, worldTypeName(t.type), zone, location, t.recordings.join("; ")]);
    }
  }
  pane.innerHTML = `
    <div class="toolbar">
      <span class="chip">worldtag → зоны</span>
      <span class="muted" style="font-size:11px">Зона и локация взяты из меток &lt;11&gt; в чате; сервер по типу мира</span>
      <span class="grow"></span>
      <span class="chip">${rows.length}</span>
    </div>
    <div data-gridbox="worldtags"></div>`;
  if (!rows.length) {
    pane.querySelector<HTMLElement>('[data-gridbox="worldtags"]')!.innerHTML =
      `<div class="empty"><b>Пока нет сопоставлений</b>Запустите tools\\worldtag_map.py на записях с метками &lt;11&gt;.</div>`;
    return;
  }
  mountGrid(
    pane,
    "worldtags",
    ["worldtag", "Тип мира", "Зона", "Локация", "Записи"],
    rows,
    { defaultWrap: true, noFilter: [0, 1] },
  );
}

export async function renderResources(): Promise<PageResult> {
  const [smileys, guildIcons, classIcons, worldTags] = await Promise.all([
    loadJson<Smiley[]>("/smileys.json", []),
    loadJson<Record<string, string[]>>("/guild_icons.json", {}),
    loadJson<Record<string, string>>("/class_icons.json", {}),
    loadJson<Record<string, WorldTag>>("/worldtags.json", {}),
  ]);
  const sets = [...new Set(smileys.map((s) => s.set))].sort((a, b) => a - b);
  const atlases = Object.keys(ATLAS_TITLE);
  return {
    html: `
      <div class="title-row"><h1>Игровые ресурсы</h1><span class="sub">атласы иконок и справочники клиента</span></div>
      <div class="ws">
        <aside class="list" id="r-list">
          <div class="head"><span class="t">Ресурсы</span></div>
          <div class="row on" data-res="guilds"><div class="l1">Иконки гильдий из базы</div><div class="l2"><span>${Object.keys(guildIcons).length} кланов</span></div></div>
          <div class="row" data-res="catalog"><div class="l1">Каталог ID → имя</div><div class="l2"><span>elements.data</span></div></div>
          <div class="row" data-res="worldtags"><div class="l1">Миры и локации</div><div class="l2"><span>${Object.keys(worldTags).length} миров</span></div></div>
          <div class="row" data-res="classes"><div class="l1">Иконки классов</div><div class="l2"><span>${Object.keys(classIcons).length}</span></div></div>
          ${atlases.map((k) => `<div class="row" data-res="atlas-${k}"><div class="l1">${ATLAS_TITLE[k]}</div><div class="l2"><span>цельный DDS-атлас</span></div></div>`).join("")}
          ${sets.map((n) => `<div class="row" data-res="set-${n}"><div class="l1">Смайлы · набор ${n}</div><div class="l2"><span>${smileys.filter((s) => s.set === n).length} шт.</span></div></div>`).join("")}
        </aside>
        <div class="pane" id="r-pane"></div>
      </div>`,
    mount: (root) => {
      const pane = root.querySelector<HTMLElement>("#r-pane")!;
      guildPane(pane, guildIcons);
      root.querySelector("#r-list")?.addEventListener("click", async (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-res]");
        if (!row) return;
        root.querySelectorAll("#r-list .row").forEach((x) => x.classList.toggle("on", x === row));
        const key = row.dataset.res!;
        if (key === "guilds") {
          guildPane(pane, guildIcons);
        } else if (key === "classes") {
          classesPane(pane, classIcons);
        } else if (key === "catalog") {
          catalogPane(pane);
        } else if (key === "worldtags") {
          worldTagsPane(pane, worldTags);
        } else if (key.startsWith("atlas-")) {
          await fillAtlas(pane, key.slice(6));
        } else {
          const n = Number(key.slice(4));
          smileysPane(pane, smileys, n);
        }
      });
    },
  };
}
