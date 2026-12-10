/** «Игровые ресурсы»: иконки классов, гильдий, предметов, навыков и смайлы. */
import type { PageResult } from "../types";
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

async function loadJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

function guildsPane(ids: number[], icons: Record<string, string[]>): string {
  return `<div class="toolbar"><span class="chip">Иконки гильдий</span><span class="chip">${ids.length} кланов</span><span class="grow"></span><span class="muted" style="font-size:11px">кадры 16×16 из iconlist_guild.dds</span></div>
    <div class="res" style="padding:12px">${ids
      .map(
        (id) =>
          `<div class="cell guild" title="${esc((icons[String(id)] ?? []).join(", "))}">
             <img src="/guild_icons/${esc(icons[String(id)]![0])}" alt="" />
             <span class="cap">${id}</span></div>`,
      )
      .join("")}</div>`;
}

function smileysPane(items: Smiley[], set: number): string {
  return `<div class="toolbar"><span class="chip">Смайлы · набор ${set}</span><span class="chip">${items.length}</span><span class="grow"></span><span class="muted" style="font-size:11px">анимация из Emotions${set}.dds</span></div>
    <div class="res" style="padding:12px">${items
      .map(
        (s) =>
          `<div class="cell" title="${esc(s.name)} · кадров ${s.frames}">
             <img src="/${esc(s.file)}" alt="${esc(s.name)}" loading="lazy" />
             <span class="cap">${esc(s.name)}</span></div>`,
      )
      .join("")}</div>`;
}

function classesPane(icons: Record<string, string>): string {
  return `<div class="toolbar"><span class="chip">Иконки классов</span><span class="chip">${Object.keys(icons).length}</span><span class="grow"></span><span class="muted" style="font-size:11px">public/class_icons</span></div>
    <div class="res" style="padding:12px">${Object.entries(icons)
      .map(
        ([name, file]) =>
          `<div class="cell"><img class="classicon" src="/class_icons/${esc(file)}" alt="${esc(name)}" />
             <span class="cap">${esc(name)}</span></div>`,
      )
      .join("")}</div>`;
}

const ATLAS_TITLE: Record<string, string> = {
  guild: "Атлас гильдий",
  ivtrm: "Предметы (мужские)",
  ivtrf: "Предметы (женские)",
  skill: "Навыки",
  state: "Состояния",
};

/** Показать атлас с поиском по именам кадров. */
async function fillAtlas(pane: HTMLElement, kind: string): Promise<void> {
  const atlas = await loadJson<Atlas | null>(`/atlases/${kind}.json`, null);
  if (!atlas) {
    pane.innerHTML = `<div class="empty">Атлас не собран: запустите tools/extract_atlases.py.</div>`;
    return;
  }
  const scale = 32 / atlas.tile;
  const bg = `background-image:url(/atlases/${kind}.webp);background-size:${atlas.columns * atlas.tile * scale}px ${atlas.rows * atlas.tile * scale}px`;
  const cells = (q: string) => {
    const found = atlas.names
      .map((n, i) => ({ n: n.replace(/\.dds$/i, ""), i }))
      .filter((x) => x.n && x.n.toLowerCase().includes(q));
    const shown = found.slice(0, 800);
    return {
      total: found.length,
      html: shown
        .map(({ n, i }) => {
          const x = -(i % atlas.columns) * atlas.tile * scale;
          const y = -Math.floor(i / atlas.columns) * atlas.tile * scale;
          return `<div class="cell at" title="${esc(n)}">
            <span class="sprite" style="${bg};background-position:${x}px ${y}px"></span>
            <span class="cap">${esc(n)}</span></div>`;
        })
        .join(""),
    };
  };
  pane.innerHTML = `<div class="toolbar"><span class="chip">${ATLAS_TITLE[kind] ?? kind}</span>
      <input type="search" placeholder="поиск по названию…" data-atlas-q />
      <span class="grow"></span><span class="chip" data-atlas-count>${atlas.names.length}</span>
      <span class="muted" style="font-size:11px">тайл ${atlas.tile}×${atlas.tile} · ${atlas.columns}×${atlas.rows}</span></div>
    <div class="res atlas" style="padding:12px" data-atlas-grid></div>
    <div class="muted" style="font-size:11px;padding:0 12px 12px" data-atlas-more></div>`;
  const grid = pane.querySelector<HTMLElement>("[data-atlas-grid]")!;
  const more = pane.querySelector<HTMLElement>("[data-atlas-more]")!;
  const count = pane.querySelector<HTMLElement>("[data-atlas-count]")!;
  const draw = (q: string) => {
    const res = cells(q);
    grid.innerHTML = res.html;
    count.textContent = String(res.total);
    more.textContent = res.total > 800 ? `показано 800 из ${res.total} — уточните поиск` : "";
  };
  const input = pane.querySelector<HTMLInputElement>("[data-atlas-q]");
  if (input) input.oninput = () => draw(input.value.trim().toLowerCase());
  draw("");
}

export async function renderResources(): Promise<PageResult> {
  const [smileys, guildIcons, classIcons] = await Promise.all([
    loadJson<Smiley[]>("/smileys.json", []),
    loadJson<Record<string, string[]>>("/guild_icons.json", {}),
    loadJson<Record<string, string>>("/class_icons.json", {}),
  ]);
  const sets = [...new Set(smileys.map((s) => s.set))].sort((a, b) => a - b);
  const guildIds = Object.keys(guildIcons).map(Number).sort((a, b) => a - b);
  const atlases = Object.keys(ATLAS_TITLE);
  return {
    html: `
      <div class="title-row"><h1>Игровые ресурсы</h1><span class="sub">атласы иконок и справочники клиента</span></div>
      <div class="ws">
        <aside class="list" id="r-list">
          <div class="head"><span class="t">Ресурсы</span></div>
          <div class="row on" data-res="guilds"><div class="l1">Иконки гильдий</div><div class="l2"><span>${guildIds.length} кланов</span></div></div>
          <div class="row" data-res="classes"><div class="l1">Иконки классов</div><div class="l2"><span>${Object.keys(classIcons).length}</span></div></div>
          ${atlases.map((k) => `<div class="row" data-res="atlas-${k}"><div class="l1">${ATLAS_TITLE[k]}</div><div class="l2"><span>цельный атлас</span></div></div>`).join("")}
          ${sets.map((n) => `<div class="row" data-res="set-${n}"><div class="l1">Смайлы · набор ${n}</div><div class="l2"><span>${smileys.filter((s) => s.set === n).length} шт.</span></div></div>`).join("")}
        </aside>
        <div class="pane" id="r-pane">${guildsPane(guildIds, guildIcons)}</div>
      </div>`,
    mount: (root) => {
      root.querySelector("#r-list")?.addEventListener("click", async (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-res]");
        if (!row) return;
        root.querySelectorAll("#r-list .row").forEach((x) => x.classList.toggle("on", x === row));
        const key = row.dataset.res!;
        const pane = root.querySelector<HTMLElement>("#r-pane")!;
        if (key === "guilds") {
          pane.innerHTML = guildsPane(guildIds, guildIcons);
        } else if (key === "classes") {
          pane.innerHTML = classesPane(classIcons);
        } else if (key.startsWith("atlas-")) {
          await fillAtlas(pane, key.slice(6));
        } else {
          const n = Number(key.slice(4));
          pane.innerHTML = smileysPane(smileys.filter((s) => s.set === n), n);
        }
      });
    },
  };
}
