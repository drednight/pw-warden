/** «Игровые ресурсы»: иконки гильдий и анимированные смайлы из игры. */
import type { PageResult } from "../types";
import { esc } from "../util";

interface Smiley {
  set: number;
  index: number;
  name: string;
  frames: number;
  file: string;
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

export async function renderResources(): Promise<PageResult> {
  const [smileys, guildIcons] = await Promise.all([
    loadJson<Smiley[]>("/smileys.json", []),
    loadJson<Record<string, string[]>>("/guild_icons.json", {}),
  ]);
  const sets = [...new Set(smileys.map((s) => s.set))].sort((a, b) => a - b);
  const guildIds = Object.keys(guildIcons).map(Number).sort((a, b) => a - b);
  return {
    html: `
      <div class="title-row"><h1>Игровые ресурсы</h1><span class="sub">атласы иконок и справочники клиента</span></div>
      <div class="ws">
        <aside class="list" id="r-list">
          <div class="head"><span class="t">Ресурсы</span></div>
          <div class="row on" data-res="guilds"><div class="l1">Иконки гильдий</div><div class="l2"><span>${guildIds.length} кланов</span></div></div>
          ${sets.map((n) => `<div class="row" data-res="set-${n}"><div class="l1">Смайлы · набор ${n}</div><div class="l2"><span>${smileys.filter((s) => s.set === n).length} шт.</span></div></div>`).join("")}
        </aside>
        <div class="pane" id="r-pane">${guildsPane(guildIds, guildIcons)}</div>
      </div>`,
    mount: (root) => {
      root.querySelector("#r-list")?.addEventListener("click", (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-res]");
        if (!row) return;
        root.querySelectorAll("#r-list .row").forEach((x) => x.classList.toggle("on", x === row));
        const key = row.dataset.res!;
        const pane = root.querySelector<HTMLElement>("#r-pane")!;
        if (key === "guilds") {
          pane.innerHTML = guildsPane(guildIds, guildIcons);
        } else {
          const n = Number(key.slice(4));
          pane.innerHTML = smileysPane(smileys.filter((s) => s.set === n), n);
        }
      });
    },
  };
}
