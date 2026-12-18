/** «ГВГ · Репортаж» — светлый журнальный концепт: газетная вёрстка и длинный заголовок. */
import "./gvg-editorial.css";
import type { GvgEventRef, PageResult } from "../types";
import { esc } from "../util";
import {
  buildChronicleBeats,
  buildChronicleRhythm,
  chronicleClans,
  chronicleDragons,
  chronicleHealers,
  chronicleKpis,
  clanColor,
  eventHeading,
  exactNum,
  fmtClock,
  journalKindColor,
  mapRange,
  shortNum,
  topJournalRows,
} from "./gvg-chronicle-core";
import type {
  ChronicleBeat,
  ChronicleData,
  ChronicleKpis,
  ChronicleRange,
  ChronicleRhythm,
} from "./gvg-chronicle-core";
import { drawChronicleMap } from "./gvg-chronicle-map";
import type { ChronicleMapLayers } from "./gvg-chronicle-map";
import {
  defaultLayers,
  exportVariantMapPng,
  exportVariantMd,
  exportVariantPdf,
  exportVariantPng,
  exportVariantVideo,
  loadChronicleData,
  loadGvgEventsSorted,
  setVariantStatus,
} from "./gvg-variants-common";

interface EditorialState {
  events: GvgEventRef[];
  data?: ChronicleData;
  range: ChronicleRange;
  rhythm?: ChronicleRhythm;
  beats: ChronicleBeat[];
  layers: ChronicleMapLayers;
  u: number;
  playing: boolean;
  raf: number;
  lastTs: number;
  lastMapDraw: number;
  selectedPlayer: number | null;
  activeBeatId: string;
  recording: boolean;
}

function editorialDateParts(ev: GvgEventRef): { date: string; window: string } {
  return { date: ev.date || "дата не указана", window: ev.event || "окно не указано" };
}

function editorialStoryHtml(data: ChronicleData, kpi: ChronicleKpis): string {
  const players = data.players.players.slice().sort((a, b) => b.damage_out - a.damage_out);
  const top = players[0];
  const clans = chronicleClans(data);
  const dragons = chronicleDragons(data);
  const healers = chronicleHealers(data);
  const topHealer = healers[0];
  const first = `Бой длился ${fmtClock(data.players.players.length ? mapRange(data.map).duration : 0)}. За это время ${kpi.players} игроков нанесли ${exactNum(kpi.damage)} урона и получили ${exactNum(kpi.damageIn)} в ответ.`;
  const hero = top
    ? `Главным действующим лицом стал ${top.nick || `#${top.id}`} (${top.class || "класс неизвестен"}, ${top.guild || "без клана"}): ${exactNum(top.damage_out)} урона, ${top.kills} убийств и ${top.deaths} смертей.`
    : "Ярко выраженного героя по урону в этом бою нет.";
  const clanText = clans.length
    ? `В клановом зачёте впереди ${clans[0].name} — ${exactNum(clans[0].damage)} (${clans[0].share.toFixed(1)}% общего урона по драконам).`
    : "Клановый зачёт по урону по драконам пуст.";
  const dragonText = dragons.length
    ? `На карте разыграли ${dragons.length} ${dragons.length === 1 ? "дракона" : "драконов"}; крупнейшая дуэль — ${dragons[0].title}${dragons[0].name !== "—" ? ` (${dragons[0].name})` : ""} с уроном ${exactNum(dragons[0].total)}${dragons[0].killer ? `, добил ${dragons[0].killer}` : ""}.`
    : "Драконов в выбранном событии не было.";
  const healText = topHealer
    ? `Поддержка держалась на ${topHealer.nick}: ${exactNum(topHealer.heal_out)} лечения, ${topHealer.cleanse} очищений, ${topHealer.dispel} рассеиваний, ${topHealer.save} спасений и ${topHealer.control} контролей.`
    : "Событий лечения и поддержки в записи не найдено.";
  return `<p class="gve-lead">${esc(first)}</p>
    <p>${esc(hero)}</p>
    <p>${esc(clanText)} ${esc(dragonText)}</p>
    <p>${esc(healText)}</p>`;
}

function editorialStatsHtml(kpi: ChronicleKpis, data: ChronicleData): string {
  const stats: [string, string, string][] = [
    ["Урон", exactNum(kpi.damage), `получено ${exactNum(kpi.damageIn)}`],
    ["Лечение", exactNum(kpi.heal), `${exactNum(data.heal.total_events)} событий 602`],
    ["Убийства / смерти", `${kpi.kills} / ${kpi.deaths}`, `${kpi.players} игроков`],
    ["Драконы", String(kpi.dragons), `${data.map.machines?.length ?? 0} машин на карте`],
    ["Скрипт-урон", exactNum(kpi.scripts), "команда 603"],
    ["Машины", `${Math.round(kpi.machineSeconds)} с`, "суммарно за рулём"],
  ];
  return stats
    .map(
      ([label, value, sub]) => `<div class="gve-stat">
        <div class="gve-stat-label">${esc(label)}</div>
        <div class="gve-stat-value">${esc(value)}</div>
        <div class="gve-stat-sub">${esc(sub)}</div>
      </div>`,
    )
    .join("");
}

function editorialClansHtml(data: ChronicleData): string {
  const clans = chronicleClans(data);
  if (!clans.length) return `<div class="gve-empty">Клановых данных нет.</div>`;
  const max = Math.max(1, ...clans.map((c) => c.damage));
  return clans
    .slice(0, 5)
    .map(
      (c) => `<div class="gve-clan-row">
        <span class="gve-clan-name"><i style="background:${c.color}"></i>${esc(c.name)}</span>
        <span class="gve-clan-bar"><i style="width:${((100 * c.damage) / max).toFixed(1)}%;background:${c.color}"></i></span>
        <span class="gve-clan-val">${shortNum(c.damage)} · ${c.share.toFixed(0)}%</span>
      </div>`,
    )
    .join("");
}

function editorialChartSvg(rhythm: ChronicleRhythm): string {
  const W = 760;
  const H = 170;
  const pad = 20;
  const iw = W - pad * 2;
  const ih = H - pad * 2;
  const path = (pick: (p: ChronicleRhythm["points"][number]) => number, max: number) =>
    rhythm.points
      .map((p, i) => `${i === 0 ? "M" : "L"}${(pad + p.u * iw).toFixed(1)},${(pad + (1 - pick(p) / max) * ih).toFixed(1)}`)
      .join(" ");
  const grid = [0, 0.5, 1]
    .map((k) => `<line x1="${pad}" y1="${(pad + k * ih).toFixed(1)}" x2="${W - pad}" y2="${(pad + k * ih).toFixed(1)}" stroke="rgba(27,26,23,.16)" stroke-width="1" stroke-dasharray="2 4"/>`)
    .join("");
  return `<svg class="gve-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Кривая боя">
    ${grid}
    <path d="${path((p) => p.utility, rhythm.maxUtility)}" fill="none" stroke="#b08a3c" stroke-width="1.3"/>
    <path d="${path((p) => p.heal, rhythm.maxHeal)}" fill="none" stroke="#2e7d6b" stroke-width="1.4"/>
    <path d="${path((p) => p.damage, rhythm.maxDamage)}" fill="none" stroke="#9b1c1c" stroke-width="2"/>
    <line id="gve-playhead" x1="${pad}" y1="${pad}" x2="${pad}" y2="${pad + ih}" stroke="#1b1a17" stroke-width="1.2" stroke-dasharray="3 3"/>
  </svg>`;
}

function editorialHeroesHtml(data: ChronicleData): string {
  const players = data.players.players.slice().sort((a, b) => b.damage_out - a.damage_out).slice(0, 4);
  if (!players.length) return `<div class="gve-empty">Игроков с данными нет.</div>`;
  return players
    .map(
      (p, i) => `<article class="gve-hero-card${i === 0 ? " lead" : ""}">
        <div class="gve-hero-num">${String(i + 1).padStart(2, "0")}</div>
        <div class="gve-hero-body">
          <h3>${esc(p.nick || `#${p.id}`)}</h3>
          <div class="gve-hero-meta">${esc(p.class || "класс неизвестен")} · <span style="color:${clanColor(p.guild || "")}">${esc(p.guild || "без клана")}</span></div>
          <div class="gve-hero-dmg">${exactNum(p.damage_out)} <small>урона</small></div>
          <div class="gve-hero-nums">
            <span>получено <b>${shortNum(p.damage_in)}</b></span>
            <span>лечение <b>${shortNum(p.heal_out)}</b></span>
            <span>убил / умер <b>${p.kills} / ${p.deaths}</b></span>
          </div>
        </div>
      </article>`,
    )
    .join("");
}

function editorialDragonsHtml(data: ChronicleData): string {
  const dragons = chronicleDragons(data).slice(0, 6);
  if (!dragons.length) return `<div class="gve-empty">Драконов в этом выпуске нет.</div>`;
  return dragons
    .map((d) => {
      const total = d.clans.reduce((n, c) => n + c.damage, 0) || d.total || 1;
      const segs = d.clans
        .slice(0, 6)
        .map((c) => `<i style="width:${((100 * c.damage) / total).toFixed(2)}%;background:${clanColor(c.name)}"></i>`)
        .join("");
      return `<article class="gve-dragon">
        <div class="gve-dragon-head"><h3>${esc(d.title)}${d.name !== "—" ? ` · <em>${esc(d.name)}</em>` : ""}</h3><span>${shortNum(d.total)}</span></div>
        <div class="gve-dragon-meta">${esc(d.date)} · ${esc(d.event)}${d.killer ? ` · добил ${esc(d.killer)}` : ""}</div>
        <div class="gve-dragon-ribbon">${segs || `<i style="width:100%;background:#b08a3c"></i>`}</div>
        <div class="gve-dragon-clans">${d.clans
          .slice(0, 4)
          .map((c) => `<span><i style="background:${clanColor(c.name)}"></i>${esc(c.name)} ${((100 * c.damage) / total).toFixed(0)}%</span>`)
          .join("")}</div>
      </article>`;
    })
    .join("");
}

function editorialHealersHtml(data: ChronicleData): string {
  const healers = chronicleHealers(data).slice(0, 6);
  if (!healers.length) return `<div class="gve-empty">Лечения и поддержки не зафиксировано.</div>`;
  const max = Math.max(1, ...healers.map((h) => h.heal_out));
  return healers
    .map(
      (h, i) => `<div class="gve-healer">
        <div class="gve-healer-top"><span>${String(i + 1).padStart(2, "0")}</span><b>${esc(h.nick)}</b><em>${esc(h.guild || "—")}</em></div>
        <div class="gve-clan-bar"><i style="width:${((100 * h.heal_out) / max).toFixed(1)}%;background:${h.color}"></i></div>
        <div class="gve-healer-meta">${exactNum(h.heal_out)} вылечил · ${exactNum(h.heal_in)} получил · очищ. ${h.cleanse} · рассеив. ${h.dispel} · спас. ${h.save} · контр. ${h.control}</div>
      </div>`,
    )
    .join("");
}

function editorialBeatsHtml(beats: ChronicleBeat[], range: ChronicleRange): string {
  const list = beats.slice(0, 42);
  if (!list.length) return `<div class="gve-empty">Лента событий пуста.</div>`;
  return list
    .map(
      (b) => `<button class="gve-beat gve-beat-${b.kind}" data-gve-beat="${esc(b.id)}" data-gve-u="${b.u.toFixed(4)}">
        <span class="gve-beat-time">${esc(fmtClock(b.t - range.t0))}</span>
        <span class="gve-beat-mark" style="background:${b.color || "#9b1c1c"}"></span>
        <span class="gve-beat-text"><b>${esc(b.title)}</b><small>${esc(b.sub)}</small></span>
      </button>`,
    )
    .join("");
}

function editorialDeathsHtml(data: ChronicleData, range: ChronicleRange): string {
  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => b.time - a.time).slice(0, 10);
  const kd = (data.deaths?.clan_stats ?? [])
    .slice()
    .sort((a, b) => b.kd - a.kd)
    .slice(0, 3)
    .map((c) => `<span class="gve-kd"><b>${esc(c.name)}</b> ${c.kills}/${c.deaths} · K/D ${c.kd.toFixed(2)}</span>`)
    .join("");
  if (!deaths.length) return `<div class="gve-empty">Потерь нет.</div>`;
  return `<div class="gve-kd-row">${kd}</div>
    <div class="gve-deaths">${deaths
      .map(
        (d) => `<div class="gve-death">
          <span>${esc(fmtClock(d.time - range.t0))}</span>
          <b>${esc(d.killer_nick || `#${d.killer}`)}</b>
          <i>→</i>
          <em>${esc(d.victim_nick || `#${d.victim}`)}</em>
          <small>${esc(d.victim_clan || "")}</small>
        </div>`,
      )
      .join("")}</div>`;
}

function editorialJournalHtml(data: ChronicleData): string {
  const rows = topJournalRows(data.journal).slice(0, 16);
  if (!rows.length) return `<div class="gve-empty">Журнал навыков пуст.</div>`;
  const max = Math.max(1, ...rows.map((r) => (r.amount || 0) || (r.hits || 0)));
  return `<div class="gve-journal-grid">${rows
    .map((r) => {
      const color = journalKindColor(r.kind);
      const value = (r.amount || 0) || (r.hits || 0);
      return `<div class="gve-jrow" style="--c:${color}">
        <span class="gve-jrow-kind">${esc(r.kind)}</span>
        <b>${esc(r.skill_name || `#${r.skill}`)}</b>
        <span class="gve-jrow-bar"><i style="width:${((100 * value) / max).toFixed(1)}%"></i></span>
        <span class="gve-jrow-val">${r.amount ? shortNum(r.amount) : `${r.hits} уд.`}</span>
        <small>${r.actors} игр. · ${r.targets} цел. · ${r.hits} сраб. · ${esc(fmtClock(r.first))}–${esc(fmtClock(r.last))}</small>
      </div>`;
    })
    .join("")}</div>`;
}

const PAPER_HTML = `
<div class="gve-page">
  <header class="gve-masthead">
    <div class="gve-masthead-line"><span>PW WARDEN · ГАЗЕТА ГВГ</span><span data-gve-edition></span></div>
    <div class="gve-masthead-controls">
      <select data-gve-event class="gve-select"></select>
      <div class="gve-actions">
        <button data-gvx-export="pdf">PDF</button>
        <button data-gvx-export="png">PNG</button>
        <button data-gvx-export="md">Markdown</button>
        <button data-gve-reload title="Обновить">↻</button>
      </div>
    </div>
    <h1 class="gve-headline" data-gve-headline>Репортаж с поля боя</h1>
    <div class="gve-deck" data-gve-sub></div>
    <div class="gve-status" data-gve-status></div>
  </header>
  <div class="gve-loading" data-gve-loading><span></span><b>верстаю номер…</b></div>
  <article class="gve-paper" data-gve-body hidden>
    <div class="gve-lead-grid">
      <section class="gve-feature">
        <div class="gve-kicker">ГЛАВНОЕ ЗА БОЙ</div>
        <div class="gve-stats" data-gve-stats></div>
        <div class="gve-story" data-gve-story></div>
        <div class="gve-chart-wrap">
          <div class="gve-chart-cap">Кривая боя <span>урон · лечение · поддержка</span></div>
          <div data-gve-chart></div>
        </div>
        <div class="gve-clans" data-gve-clans></div>
      </section>
      <aside class="gve-map-card">
        <div class="gve-map-head"><span>КАРТА СРАЖЕНИЯ</span><span data-gvx-time>00:00 / 00:00</span></div>
        <div class="gve-map-frame"><canvas data-gve-map width="1280" height="760"></canvas></div>
        <div class="gve-map-transport">
          <button data-gvx-play class="gve-play">▶</button>
          <input data-gvx-seek type="range" min="0" max="1000" value="0" aria-label="Время боя" />
          <select data-gvx-speed class="gve-select gve-select-sm"><option value="1">1×</option><option value="2" selected>2×</option><option value="4">4×</option><option value="8">8×</option></select>
        </div>
        <div class="gve-map-tools">
          <select data-gve-player class="gve-select gve-select-sm"></select>
          <div class="gve-layers">
            <label><input type="checkbox" data-gvx-layer="heat" checked />тепло</label>
            <label><input type="checkbox" data-gvx-layer="tracks" checked />треки</label>
            <label><input type="checkbox" data-gvx-layer="dragons" checked />драконы</label>
            <label><input type="checkbox" data-gvx-layer="machines" checked />машины</label>
            <label><input type="checkbox" data-gvx-layer="deaths" checked />смерти</label>
          </div>
        </div>
        <div class="gve-map-export">
          <button data-gvx-map-png class="gve-text-btn">PNG карты</button>
          <label class="gve-video-label">видео
            <select data-gvx-duration class="gve-select gve-select-sm"><option value="6">6 с</option><option value="10" selected>10 с</option><option value="15">15 с</option><option value="20">20 с</option></select>
          </label>
          <button data-gvx-video class="gve-text-btn gve-text-btn-red">⏺ мини-видео</button>
          <span class="gve-progress"><i data-gvx-progress></i></span>
        </div>
        <div class="gve-map-caption" data-gve-map-caption></div>
      </aside>
    </div>

    <div class="gve-rule"></div>

    <section class="gve-section">
      <div class="gve-section-head"><span>01</span><h2>Герои выпуска</h2><em>топ по урону</em></div>
      <div class="gve-heroes" data-gve-heroes></div>
    </section>

    <div class="gve-two-col">
      <section class="gve-section">
        <div class="gve-section-head"><span>02</span><h2>Драконы</h2></div>
        <div data-gve-dragons></div>
      </section>
      <section class="gve-section">
        <div class="gve-section-head"><span>03</span><h2>Лечение и поддержка</h2></div>
        <div data-gve-healers></div>
      </section>
    </div>

    <div class="gve-two-col">
      <section class="gve-section">
        <div class="gve-section-head"><span>04</span><h2>Хроника боя</h2><em>клик — перемотка</em></div>
        <div class="gve-beats" data-gve-beats></div>
      </section>
      <section class="gve-section">
        <div class="gve-section-head"><span>05</span><h2>Потери</h2></div>
        <div data-gve-deaths></div>
      </section>
    </div>

    <section class="gve-section">
      <div class="gve-section-head"><span>06</span><h2>Журнал навыков</h2></div>
      <div data-gve-journal></div>
    </section>

    <footer class="gve-colophon"><span>PW Warden · ГВГ · Репортаж</span><span>сформировано по данным выбранного события</span></footer>
  </article>
</div>`;

export async function renderGvgEditorial(): Promise<PageResult> {
  const events = await loadGvgEventsSorted();
  if (!events.length) {
    return {
      html: `<div class="gve-page"><div class="gve-empty-page"><b>ГАЗЕТА ГВГ</b><p>Нет событий для выпуска.</p><button class="gve-text-btn" id="gve-go-summary">Открыть разборы</button></div></div>`,
      mount: (root) => {
        root.querySelector("#gve-go-summary")?.addEventListener("click", () => {
          location.hash = "#summary";
        });
      },
    };
  }
  return {
    html: PAPER_HTML,
    mount: (root) => {
      const state: EditorialState = {
        events,
        range: { t0: 0, t1: 1, duration: 1 },
        beats: [],
        layers: defaultLayers(),
        u: 0,
        playing: false,
        raf: 0,
        lastTs: 0,
        lastMapDraw: 0,
        selectedPlayer: null,
        activeBeatId: "",
        recording: false,
      };
      const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
      const canvas = q<HTMLCanvasElement>("[data-gve-map]");
      const body = q<HTMLElement>("[data-gve-body]");
      const loading = q<HTMLElement>("[data-gve-loading]");
      const eventSelect = q<HTMLSelectElement>("[data-gve-event]");
      const status = q<HTMLElement>("[data-gve-status]");
      const seek = q<HTMLInputElement>("[data-gvx-seek]");
      const playBtn = q<HTMLButtonElement>("[data-gvx-play]");
      const speed = q<HTMLSelectElement>("[data-gvx-speed]");
      const timeEl = q<HTMLElement>("[data-gvx-time]");
      const playerSelect = q<HTMLSelectElement>("[data-gve-player]");
      eventSelect.innerHTML = events.map((ev, i) => `<option value="${i}">${esc(eventHeading(ev))}</option>`).join("");

      const stop = () => {
        state.playing = false;
        if (state.raf) cancelAnimationFrame(state.raf);
        state.raf = 0;
        playBtn.textContent = "▶";
      };
      const cutoff = () => state.range.t0 + state.range.duration * state.u;
      const drawMap = () => {
        if (!state.data) return;
        drawChronicleMap(canvas, state.data.map, {
          cutoff: cutoff(),
          range: state.range,
          title: eventHeading(state.data.event),
          selectedPlayer: state.selectedPlayer,
          layers: state.layers,
        });
      };
      const updateBeat = () => {
        if (!state.beats.length) return;
        const t = cutoff();
        let best = state.beats[0];
        let dist = Math.abs(best.t - t);
        for (const b of state.beats) {
          const d = Math.abs(b.t - t);
          if (d < dist) {
            best = b;
            dist = d;
          }
        }
        if (best.id === state.activeBeatId) return;
        state.activeBeatId = best.id;
        root.querySelectorAll<HTMLElement>("[data-gve-beat]").forEach((n) => n.classList.toggle("on", n.dataset.gveBeat === best.id));
      };
      const updateTime = () => {
        seek.value = String(Math.round(state.u * 1000));
        timeEl.textContent = `${fmtClock(state.u * state.range.duration)} / ${fmtClock(state.range.duration)}`;
        const line = root.querySelector<SVGLineElement>("#gve-playhead");
        if (line) {
          const x = 20 + state.u * (760 - 40);
          line.setAttribute("x1", x.toFixed(1));
          line.setAttribute("x2", x.toFixed(1));
        }
        updateBeat();
      };
      const updateAll = () => {
        updateTime();
        drawMap();
      };
      const tick = (ts: number) => {
        if (!state.playing) return;
        if (!state.lastTs) state.lastTs = ts;
        const dt = Math.min(0.12, (ts - state.lastTs) / 1000);
        state.lastTs = ts;
        state.u = Math.min(1, state.u + (dt * (Number(speed.value) || 2)) / 24);
        updateTime();
        if (ts - state.lastMapDraw >= 32) {
          state.lastMapDraw = ts;
          drawMap();
        }
        if (state.u >= 1) {
          stop();
          drawMap();
          return;
        }
        state.raf = requestAnimationFrame(tick);
      };
      const togglePlay = () => {
        if (state.recording || !state.data) return;
        if (state.playing) {
          stop();
          return;
        }
        if (state.u >= 1) state.u = 0;
        state.playing = true;
        state.lastTs = 0;
        state.lastMapDraw = 0;
        playBtn.textContent = "⏸";
        state.raf = requestAnimationFrame(tick);
      };
      const selectPlayer = (id: number | null) => {
        state.selectedPlayer = id;
        playerSelect.value = id == null ? "" : String(id);
        drawMap();
        const caption = q<HTMLElement>("[data-gve-map-caption]");
        if (caption && state.data) {
          const track = state.data.map.tracks.find((t) => t.id === id);
          caption.textContent = track
            ? `На карте подсвечен путь: ${track.nick || `#${track.id}`}${track.guild ? ` · ${track.guild}` : ""}`
            : "Клик по карте/хронике синхронизирован со временем боя; выберите игрока, чтобы подсветить его путь.";
        }
      };

      const applyData = (data: ChronicleData) => {
        state.data = data;
        const range = mapRange(data.map);
        state.range = range;
        state.rhythm = buildChronicleRhythm(data, range);
        state.beats = buildChronicleBeats(data, range);
        state.u = 0;
        state.selectedPlayer = null;
        state.activeBeatId = "";
        stop();
        const kpi = chronicleKpis(data);
        const parts = editorialDateParts(data.event);
        q<HTMLElement>("[data-gve-edition]").textContent = `выпуск · ${parts.date} · ${parts.window}`;
        q<HTMLElement>("[data-gve-headline]").textContent = `${parts.window}: хроника большого боя`;
        q<HTMLElement>("[data-gve-sub]").textContent = `${parts.date} · ${data.event.sessions.length} ${data.event.sessions.length === 1 ? "запись" : "записи"} · ${kpi.players} игроков · ${kpi.dragons} драконов. Что произошло на поле и кто решил исход.`;
        q<HTMLElement>("[data-gve-stats]").innerHTML = editorialStatsHtml(kpi, data);
        q<HTMLElement>("[data-gve-story]").innerHTML = editorialStoryHtml(data, kpi);
        q<HTMLElement>("[data-gve-chart]").innerHTML = editorialChartSvg(state.rhythm);
        q<HTMLElement>("[data-gve-clans]").innerHTML = `<div class="gve-clans-title">Клановый зачёт</div>${editorialClansHtml(data)}`;
        q<HTMLElement>("[data-gve-heroes]").innerHTML = editorialHeroesHtml(data);
        q<HTMLElement>("[data-gve-dragons]").innerHTML = editorialDragonsHtml(data);
        q<HTMLElement>("[data-gve-healers]").innerHTML = editorialHealersHtml(data);
        q<HTMLElement>("[data-gve-beats]").innerHTML = editorialBeatsHtml(state.beats, range);
        q<HTMLElement>("[data-gve-deaths]").innerHTML = editorialDeathsHtml(data, range);
        q<HTMLElement>("[data-gve-journal]").innerHTML = editorialJournalHtml(data);

        const trackPlayers = (data.map.tracks ?? []).slice().sort((a, b) => b.points.length - a.points.length || a.nick.localeCompare(b.nick, "ru"));
        const seen = new Set<number>();
        const opts = [`<option value="">все игроки</option>`];
        for (const t of trackPlayers) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          opts.push(`<option value="${t.id}">${esc(t.nick || `#${t.id}`)}${t.guild ? ` · ${esc(t.guild)}` : ""}</option>`);
        }
        playerSelect.innerHTML = opts.join("");
        playerSelect.value = "";
        selectPlayer(null);
        loading.hidden = true;
        body.hidden = false;
        updateAll();
      };

      const load = async (index: number) => {
        const ev = state.events[index];
        if (!ev) return;
        stop();
        body.hidden = true;
        loading.hidden = false;
        setVariantStatus(status, "готовлю материалы номера…");
        try {
          const data = await loadChronicleData(ev);
          if (!root.isConnected) return;
          applyData(data);
          setVariantStatus(status, `номер готов · ${eventHeading(ev)}`);
        } catch (e) {
          loading.innerHTML = `<b>не удалось собрать номер</b><span>${esc(String(e))}</span>`;
          setVariantStatus(status, String(e), "err");
        }
      };

      playBtn.addEventListener("click", togglePlay);
      seek.addEventListener("input", () => {
        stop();
        state.u = Math.min(1, Math.max(0, Number(seek.value) / 1000));
        updateAll();
      });
      eventSelect.addEventListener("change", () => void load(Number(eventSelect.value) || 0));
      q<HTMLElement>("[data-gve-reload]").addEventListener("click", () => void load(Number(eventSelect.value) || 0));

      const chartBox = q<HTMLElement>("[data-gve-chart]");
      const scrub = (clientX: number) => {
        const rect = chartBox.getBoundingClientRect();
        if (!rect.width) return;
        stop();
        state.u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        updateAll();
      };
      let drag = false;
      chartBox.addEventListener("pointerdown", (e) => {
        drag = true;
        chartBox.setPointerCapture(e.pointerId);
        scrub(e.clientX);
      });
      chartBox.addEventListener("pointermove", (e) => {
        if (drag) scrub(e.clientX);
      });
      chartBox.addEventListener("pointerup", () => {
        drag = false;
      });
      chartBox.addEventListener("pointercancel", () => {
        drag = false;
      });

      q<HTMLElement>("[data-gve-beats]").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-gve-u]");
        if (!btn) return;
        stop();
        state.u = Math.min(1, Math.max(0, Number(btn.dataset.gveU) || 0));
        updateAll();
      });
      playerSelect.addEventListener("change", () => {
        const id = Number(playerSelect.value);
        selectPlayer(Number.isFinite(id) && id > 0 ? id : null);
      });
      root.querySelectorAll<HTMLInputElement>("[data-gvx-layer]").forEach((cb) => {
        cb.addEventListener("change", () => {
          state.layers[cb.dataset.gvxLayer as keyof ChronicleMapLayers] = cb.checked;
          drawMap();
        });
      });

      root.querySelectorAll<HTMLElement>("[data-gvx-export]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!state.data) return;
          const kind = btn.dataset.gvxExport;
          setVariantStatus(status, `экспорт ${kind}…`);
          const task =
            kind === "md"
              ? exportVariantMd(state.data)
              : kind === "pdf"
                ? exportVariantPdf(state.data, canvas)
                : exportVariantPng(state.data, canvas);
          void task
            .then((path) => setVariantStatus(status, path ? `${kind}: ${path}` : "сохранение отменено", path ? "ok" : ""))
            .catch((e) => setVariantStatus(status, String(e), "err"));
        });
      });
      q<HTMLElement>("[data-gvx-map-png]").addEventListener("click", () => {
        if (!state.data) return;
        void exportVariantMapPng(state.data, canvas)
          .then((p) => setVariantStatus(status, p ? `PNG карты: ${p}` : "отменено"))
          .catch((e) => setVariantStatus(status, String(e), "err"));
      });
      const videoBtn = q<HTMLButtonElement>("[data-gvx-video]");
      const progress = q<HTMLElement>("[data-gvx-progress]");
      const duration = q<HTMLSelectElement>("[data-gvx-duration]");
      videoBtn.addEventListener("click", () => {
        if (!state.data || state.recording) return;
        stop();
        state.recording = true;
        videoBtn.disabled = true;
        setVariantStatus(status, "запись мини-видео…");
        void exportVariantVideo(
          state.data,
          canvas,
          { range: state.range, selectedPlayer: state.selectedPlayer, layers: state.layers },
          Number(duration.value) || 10,
          24,
          (ratio) => {
            progress.style.width = `${Math.round(ratio * 100)}%`;
            setVariantStatus(status, `запись видео ${Math.round(ratio * 100)}%`);
          },
        )
          .then((p) => setVariantStatus(status, p ? `видео: ${p}` : "видео отменено", p ? "ok" : ""))
          .catch((e) => setVariantStatus(status, String(e), "err"))
          .finally(() => {
            state.recording = false;
            videoBtn.disabled = false;
            progress.style.width = "0%";
            updateAll();
          });
      });

      const guard = window.setInterval(() => {
        if (!root.isConnected) {
          stop();
          window.clearInterval(guard);
        }
      }, 700);
      void load(0);
    },
  };
}
