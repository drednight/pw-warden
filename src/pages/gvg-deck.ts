/** «ГВГ · Пульт» — концепт командного монитора: телеметрия, карта, сканер игроков. */
import "./gvg-deck.css";
import { gvgFocus } from "../api";
import type { GvgEventRef, GvgFocus, PageResult } from "../types";
import { esc } from "../util";
import { skillIconHtml } from "../skill-icons";
import {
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

interface DeckState {
  events: GvgEventRef[];
  data?: ChronicleData;
  range: ChronicleRange;
  rhythm?: ChronicleRhythm;
  kpis?: ChronicleKpis;
  layers: ChronicleMapLayers;
  u: number;
  playing: boolean;
  raf: number;
  lastTs: number;
  lastMapDraw: number;
  selectedPlayer: number | null;
  focus?: GvgFocus;
  focusLoadingId: number | null;
  recording: boolean;
}

function deckKpisHtml(kpi: ChronicleKpis, data: ChronicleData): string {
  const rows: [string, string, string, string][] = [
    ["DMG", shortNum(kpi.damage), "урон", "#ff7a70"],
    ["HEAL", shortNum(kpi.heal), `${exactNum(data.heal.total_events)} событий`, "#6ee7d0"],
    ["K/D", `${kpi.kills}:${kpi.deaths}`, "убийства/смерти", "#f0ba62"],
    ["DRG", String(kpi.dragons), "драконов", "#f0ba62"],
    ["SCR", shortNum(kpi.scripts), "скрипт 603", "#c79cff"],
    ["MACH", `${Math.round(kpi.machineSeconds)}с`, "машины", "#5aa9ff"],
    ["LOG", exactNum(kpi.journalRows), "строк журнала", "#f48fb1"],
    ["PLR", String(kpi.players), "игроков", "#a3e635"],
  ];
  return rows
    .map(
      ([code, value, label, color]) => `<div class="gvd-readout" style="--c:${color}">
        <div class="gvd-readout-code">${code}</div>
        <div class="gvd-readout-value">${esc(value)}</div>
        <div class="gvd-readout-label">${esc(label)}</div>
      </div>`,
    )
    .join("");
}

function deckClansHtml(data: ChronicleData): string {
  const clans = chronicleClans(data);
  if (!clans.length) return `<div class="gvd-empty">нет данных о кланах</div>`;
  const max = Math.max(1, ...clans.map((c) => c.damage));
  return clans
    .slice(0, 6)
    .map(
      (c) => `<div class="gvd-clan">
        <div class="gvd-clan-row"><span style="color:${c.color}">■</span><b>${esc(c.name)}</b><span>${shortNum(c.damage)}</span><em>${c.share.toFixed(0)}%</em></div>
        <div class="gvd-clan-bar"><i style="width:${((100 * c.damage) / max).toFixed(1)}%;background:${c.color}"></i></div>
      </div>`,
    )
    .join("");
}

function deckHealersHtml(data: ChronicleData): string {
  const healers = chronicleHealers(data).slice(0, 5);
  if (!healers.length) return `<div class="gvd-empty">лечения не зафиксировано</div>`;
  const max = Math.max(1, ...healers.map((h) => h.heal_out));
  return healers
    .map(
      (h) => `<div class="gvd-healer">
        <div class="gvd-healer-row"><b>${esc(h.nick)}</b><span style="color:${h.color}">${esc(h.guild || "—")}</span><em>${shortNum(h.heal_out)}</em></div>
        <div class="gvd-clan-bar"><i style="width:${((100 * h.heal_out) / max).toFixed(1)}%;background:${h.color}"></i></div>
        <div class="gvd-healer-meta">очищ ${h.cleanse} · расс ${h.dispel} · сп ${h.save} · ктр ${h.control}</div>
      </div>`,
    )
    .join("");
}

function deckOscilloscopeSvg(rhythm: ChronicleRhythm): string {
  const W = 840;
  const H = 150;
  const padX = 26;
  const padT = 12;
  const padB = 16;
  const plotW = W - padX * 2;
  const plotH = H - padT - padB;
  const xOf = (u: number) => padX + u * plotW;
  const path = (pick: (p: ChronicleRhythm["points"][number]) => number, max: number) =>
    rhythm.points
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.u).toFixed(1)},${(padT + (1 - pick(p) / max) * plotH).toFixed(1)}`)
      .join(" ");
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((k) => `<line x1="${padX}" y1="${(padT + k * plotH).toFixed(1)}" x2="${W - padX}" y2="${(padT + k * plotH).toFixed(1)}" stroke="rgba(110,231,208,.12)" stroke-width="1"/>`)
    .join("");
  const marks = rhythm.points
    .filter((p) => p.deaths > 0)
    .map((p) => `<line x1="${xOf(p.u).toFixed(1)}" y1="${padT}" x2="${xOf(p.u).toFixed(1)}" y2="${padT + plotH}" stroke="rgba(255,122,128,.45)" stroke-width="1.5"/>`)
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="gvd-osc-svg" aria-label="Осциллограмма боя">
    ${grid}${marks}
    <path d="${path((p) => p.utility, rhythm.maxUtility)}" fill="none" stroke="#f0ba62" stroke-width="1.2" stroke-opacity=".8"/>
    <path d="${path((p) => p.heal, rhythm.maxHeal)}" fill="none" stroke="#6ee7d0" stroke-width="1.6"/>
    <path d="${path((p) => p.damage, rhythm.maxDamage)}" fill="none" stroke="#ff8a80" stroke-width="2" filter="drop-shadow(0 0 4px rgba(255,122,128,.45))"/>
    <line id="gvd-playhead" x1="${padX}" y1="${padT}" x2="${padX}" y2="${padT + plotH}" stroke="#fff" stroke-width="1.5" filter="drop-shadow(0 0 5px rgba(255,255,255,.6))"/>
  </svg>`;
}

function deckScannerHtml(data: ChronicleData, selectedId: number | null): string {
  const players = data.players.players.slice().sort((a, b) => b.damage_out - a.damage_out).slice(0, 12);
  if (!players.length) return `<div class="gvd-empty">сканировать некого — нет игроков</div>`;
  const max = Math.max(1, ...players.map((p) => p.damage_out));
  return players
    .map(
      (p, i) => `<button class="gvd-target${p.id === selectedId ? " on" : ""}" data-gvd-player="${p.id}">
        <span class="gvd-target-idx">${String(i + 1).padStart(2, "0")}</span>
        <span class="gvd-target-dot" style="background:${clanColor(p.guild || "")}"></span>
        <span class="gvd-target-main"><b>${esc(p.nick || `#${p.id}`)}</b><small>${esc(p.class || "—")} · ${esc(p.guild || "—")}</small></span>
        <span class="gvd-target-val">${shortNum(p.damage_out)}</span>
        <span class="gvd-target-bar"><i style="width:${((100 * p.damage_out) / max).toFixed(1)}%"></i></span>
      </button>`,
    )
    .join("");
}

function deckDossierHtml(data: ChronicleData, id: number | null, focus?: GvgFocus, loading = false): string {
  if (id == null) {
    return `<div class="gvd-dossier-empty">выбери цель в сканере → подсветится маршрут и откроется досье</div>`;
  }
  const p = data.players.players.find((x) => x.id === id);
  const track = data.map.tracks.find((t) => t.id === id);
  const nick = p?.nick || track?.nick || `#${id}`;
  const guild = p?.guild || track?.guild || "—";
  const cls = p?.class || track?.class || "—";
  const skills = focus ? [...(focus.outgoing_skills ?? []).slice(0, 4), ...(focus.incoming_skills ?? []).slice(0, 2)] : [];
  const max = Math.max(1, ...skills.map((s) => s.damage || 0));
  return `<div class="gvd-dossier">
    <div class="gvd-dossier-title"><span style="color:${clanColor(guild)}">●</span> ${esc(nick)} <em>${esc(cls)} · ${esc(guild)}</em></div>
    <div class="gvd-dossier-grid">
      <div><span>УРОН</span><b>${shortNum(p?.damage_out ?? 0)}</b></div>
      <div><span>ПОЛУЧЕНО</span><b>${shortNum(p?.damage_in ?? 0)}</b></div>
      <div><span>ЛЕЧЕНИЕ</span><b>${shortNum(p?.heal_out ?? 0)}</b></div>
      <div><span>УБИЛ / УМЕР</span><b>${p?.kills ?? 0} / ${p?.deaths ?? 0}</b></div>
      <div><span>МАШИНЫ</span><b>${Math.round(p?.machine_seconds ?? 0)}с</b></div>
      <div><span>СКРИПТ</span><b>${shortNum(p?.script_damage ?? 0)}</b></div>
    </div>
    ${
      focus
        ? `<div class="gvd-dossier-skills">${skills
            .map(
              (s) => `<div class="gvd-dskill"><span>${skillIconHtml(s.id)}</span><b>${esc(s.name || `#${s.id}`)}</b><i><em style="width:${Math.max(4, (100 * (s.damage || 0)) / max).toFixed(1)}%"></em></i><strong>${shortNum(s.damage)}</strong></div>`,
            )
            .join("")}</div>`
        : loading
          ? `<div class="gvd-dossier-loading">запрос телеметрии навыков…</div>`
          : ""
    }
  </div>`;
}

function deckDragonsHtml(data: ChronicleData): string {
  const dragons = chronicleDragons(data).slice(0, 4);
  if (!dragons.length) return `<div class="gvd-empty">драконов нет</div>`;
  return dragons
    .map((d) => {
      const total = d.clans.reduce((n, c) => n + c.damage, 0) || d.total || 1;
      const seg = d.clans
        .slice(0, 5)
        .map((c) => `<i style="width:${((100 * c.damage) / total).toFixed(1)}%;background:${clanColor(c.name)}"></i>`)
        .join("");
      return `<div class="gvd-dragon">
        <div class="gvd-dragon-head"><b>${esc(d.title)}</b><span>${esc(d.event)} · ${shortNum(d.total)}</span></div>
        <div class="gvd-dragon-ribbon">${seg || `<i style="width:100%;background:#f0ba62"></i>`}</div>
        <div class="gvd-dragon-sub">${esc(d.killer ? `добил: ${d.killer}` : d.name)}</div>
      </div>`;
    })
    .join("");
}

function deckDeathsHtml(data: ChronicleData, range: ChronicleRange): string {
  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => b.time - a.time).slice(0, 8);
  if (!deaths.length) return `<div class="gvd-empty">потерь нет</div>`;
  return deaths
    .map(
      (d) => `<div class="gvd-death">
        <span>${esc(fmtClock(d.time - range.t0))}</span>
        <b>${esc(d.killer_nick || `#${d.killer}`)}</b>
        <i>▸</i>
        <em>${esc(d.victim_nick || `#${d.victim}`)}</em>
      </div>`,
    )
    .join("");
}

function deckFeedHtml(data: ChronicleData): string {
  const rows = topJournalRows(data.journal).slice(0, 20);
  if (!rows.length) return `<div class="gvd-empty">журнал пуст</div>`;
  const max = Math.max(1, ...rows.map((r) => (r.amount || 0) || (r.hits || 0)));
  return rows
    .map((r) => {
      const color = journalKindColor(r.kind);
      const value = (r.amount || 0) || (r.hits || 0);
      return `<div class="gvd-log" style="--c:${color}">
        <span class="gvd-log-kind">${esc(r.kind)}</span>
        <span class="gvd-log-name">${skillIconHtml(r.skill)}${esc(r.skill_name || `#${r.skill}`)}</span>
        <span class="gvd-log-bar"><i style="width:${((100 * value) / max).toFixed(1)}%"></i></span>
        <span class="gvd-log-val">${r.amount ? shortNum(r.amount) : `${r.hits} уд.`}</span>
      </div>`;
    })
    .join("");
}

const DECK_HTML = `
<div class="gvd-page">
  <header class="gvd-topbar">
    <div class="gvd-brand"><span class="gvd-led"></span><b>GVG // OPERATIONS DECK</b><small>боевой монитор</small></div>
    <div class="gvd-event-box"><label>СЕАНС</label><select data-gvd-event class="gvd-select"></select></div>
    <div class="gvd-actions">
      <button class="gvd-btn" data-gvx-export="pdf">PDF</button>
      <button class="gvd-btn gvd-btn-teal" data-gvx-export="png">PNG</button>
      <button class="gvd-btn" data-gvx-export="md">MD</button>
      <button class="gvd-btn gvd-btn-ghost" data-gvd-reload title="Перечитать данные">↻</button>
    </div>
  </header>
  <div class="gvd-statusbar"><span data-gvd-status>система готова</span><span class="gvd-cursor">_</span></div>
  <div class="gvd-loading" data-gvd-loading><span></span><b>подключение к телеметрии боя…</b></div>
  <div class="gvd-grid" data-gvd-body hidden>
    <aside class="gvd-left">
      <section class="gvd-module"><div class="gvd-mod-head"><span>01</span><h3>ТЕЛЕМЕТРИЯ</h3></div><div class="gvd-readouts" data-gvd-kpis></div></section>
      <section class="gvd-module"><div class="gvd-mod-head"><span>02</span><h3>КЛАНЫ</h3></div><div data-gvd-clans></div></section>
      <section class="gvd-module"><div class="gvd-mod-head"><span>03</span><h3>ПОДДЕРЖКА</h3></div><div data-gvd-healers></div></section>
    </aside>
    <main class="gvd-center">
      <section class="gvd-map-module">
        <div class="gvd-map-head">
          <div><div class="gvd-overline">ТАКТИЧЕСКАЯ КАРТА</div><h2 data-gvd-title>—</h2></div>
          <div class="gvd-timecode"><span data-gvx-time>00:00 / 00:00</span><small data-gvd-phase>ФАЗА 01</small></div>
        </div>
        <div class="gvd-map-screen"><canvas data-gvd-map width="1280" height="760"></canvas></div>
        <div class="gvd-transport">
          <button class="gvd-play" data-gvx-play title="Пуск/пауза">▶</button>
          <input class="gvd-seek" type="range" data-gvx-seek min="0" max="1000" value="0" aria-label="Время боя" />
          <label class="gvd-speed">СКОРОСТЬ <select data-gvx-speed class="gvd-select gvd-select-sm"><option value="1">1×</option><option value="2" selected>2×</option><option value="4">4×</option><option value="8">8×</option></select></label>
        </div>
        <div class="gvd-map-tools">
          <div class="gvd-layers">
            <label><input type="checkbox" data-gvx-layer="heat" checked />тепло</label>
            <label><input type="checkbox" data-gvx-layer="tracks" checked />треки</label>
            <label><input type="checkbox" data-gvx-layer="dragons" checked />драконы</label>
            <label><input type="checkbox" data-gvx-layer="machines" checked />машины</label>
            <label><input type="checkbox" data-gvx-layer="deaths" checked />смерти</label>
          </div>
          <div class="gvd-map-btns">
            <button class="gvd-btn gvd-btn-ghost" data-gvx-map-png>PNG карты</button>
            <label class="gvd-speed">ВИДЕО <select data-gvx-duration class="gvd-select gvd-select-sm"><option value="6">6с</option><option value="10" selected>10с</option><option value="15">15с</option><option value="20">20с</option></select></label>
            <button class="gvd-btn gvd-btn-gold" data-gvx-video>⏺ Записать</button>
          </div>
        </div>
        <div class="gvd-progress"><i data-gvx-progress></i></div>
      </section>
      <div class="gvd-lower">
        <section class="gvd-module gvd-osc"><div class="gvd-mod-head"><span>05</span><h3>ОСЦИЛЛОГРАММА БОЯ</h3><span class="gvd-legend"><i style="background:#ff8a80"></i>урон <i style="background:#6ee7d0"></i>лечение <i style="background:#f0ba62"></i>поддержка</span></div><div data-gvd-rhythm></div></section>
        <section class="gvd-module gvd-feed"><div class="gvd-mod-head"><span>06</span><h3>ПОТОК НАВЫКОВ</h3></div><div data-gvd-feed></div></section>
      </div>
    </main>
    <aside class="gvd-right">
      <section class="gvd-module gvd-scanner"><div class="gvd-mod-head"><span>07</span><h3>СКАНЕР ЦЕЛЕЙ</h3></div><div data-gvd-players></div><div class="gvd-dossier-box" data-gvd-dossier></div></section>
      <section class="gvd-module"><div class="gvd-mod-head"><span>08</span><h3>ДРАКОНЫ</h3></div><div data-gvd-dragons></div></section>
      <section class="gvd-module"><div class="gvd-mod-head"><span>09</span><h3>ПОТЕРИ</h3></div><div data-gvd-deaths></div></section>
    </aside>
  </div>
</div>`;

export async function renderGvgDeck(): Promise<PageResult> {
  const events = await loadGvgEventsSorted();
  if (!events.length) {
    return {
      html: `<div class="gvd-page"><div class="gvd-empty-page"><b>GVG // OPERATIONS DECK</b><p>Нет ГВГ-событий для мониторинга.</p><button class="gvd-btn" id="gvd-go-summary">Открыть разборы</button></div></div>`,
      mount: (root) => {
        root.querySelector("#gvd-go-summary")?.addEventListener("click", () => {
          location.hash = "#summary";
        });
      },
    };
  }
  return {
    html: DECK_HTML,
    mount: (root) => {
      const state: DeckState = {
        events,
        range: { t0: 0, t1: 1, duration: 1 },
        layers: defaultLayers(),
        u: 0,
        playing: false,
        raf: 0,
        lastTs: 0,
        lastMapDraw: 0,
        selectedPlayer: null,
        focusLoadingId: null,
        recording: false,
      };
      const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
      const canvas = q<HTMLCanvasElement>("[data-gvd-map]");
      const body = q<HTMLElement>("[data-gvd-body]");
      const loading = q<HTMLElement>("[data-gvd-loading]");
      const eventSelect = q<HTMLSelectElement>("[data-gvd-event]");
      const status = q<HTMLElement>("[data-gvd-status]");
      const seek = q<HTMLInputElement>("[data-gvx-seek]");
      const playBtn = q<HTMLButtonElement>("[data-gvx-play]");
      const speed = q<HTMLSelectElement>("[data-gvx-speed]");
      const timeEl = q<HTMLElement>("[data-gvx-time]");
      const phaseEl = q<HTMLElement>("[data-gvd-phase]");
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
      const updateTime = () => {
        seek.value = String(Math.round(state.u * 1000));
        timeEl.textContent = `${fmtClock(state.u * state.range.duration)} / ${fmtClock(state.range.duration)}`;
        const line = root.querySelector<SVGLineElement>("#gvd-playhead");
        if (line) {
          const x = 26 + state.u * (840 - 52);
          line.setAttribute("x1", x.toFixed(1));
          line.setAttribute("x2", x.toFixed(1));
        }
        const phase = Math.min(10, Math.floor(state.u * 10) + 1);
        phaseEl.textContent = `ФАЗА ${String(phase).padStart(2, "0")}`;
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

      const renderDossier = () => {
        if (!state.data) return;
        q<HTMLElement>("[data-gvd-dossier]").innerHTML = deckDossierHtml(
          state.data,
          state.selectedPlayer,
          state.focus,
          state.focusLoadingId === state.selectedPlayer,
        );
      };
      const renderScanner = () => {
        if (!state.data) return;
        q<HTMLElement>("[data-gvd-players]").innerHTML = deckScannerHtml(state.data, state.selectedPlayer);
      };
      const selectPlayer = (id: number | null) => {
        if (!state.data) return;
        if (state.selectedPlayer === id) return;
        state.selectedPlayer = id;
        state.focus = undefined;
        state.focusLoadingId = null;
        renderScanner();
        renderDossier();
        drawMap();
        if (id != null) {
          state.focusLoadingId = id;
          renderDossier();
          const ev = state.data.event;
          void gvgFocus(ev.sessions, id, ev.event || undefined, ev.date || undefined)
            .then((f) => {
              if (state.selectedPlayer === id) {
                state.focus = f;
                state.focusLoadingId = null;
                renderDossier();
              }
            })
            .catch(() => {
              if (state.selectedPlayer === id) {
                state.focusLoadingId = null;
                renderDossier();
              }
            });
        }
      };

      const applyData = (data: ChronicleData) => {
        state.data = data;
        const r = mapRange(data.map);
        state.range = r;
        state.rhythm = buildChronicleRhythm(data, r);
        state.kpis = chronicleKpis(data);
        state.u = 0;
        state.selectedPlayer = null;
        state.focus = undefined;
        state.focusLoadingId = null;
        stop();

        q<HTMLElement>("[data-gvd-title]").textContent = eventHeading(data.event);
        q<HTMLElement>("[data-gvd-kpis]").innerHTML = deckKpisHtml(state.kpis, data);
        q<HTMLElement>("[data-gvd-clans]").innerHTML = deckClansHtml(data);
        q<HTMLElement>("[data-gvd-healers]").innerHTML = deckHealersHtml(data);
        q<HTMLElement>("[data-gvd-rhythm]").innerHTML = deckOscilloscopeSvg(state.rhythm);
        q<HTMLElement>("[data-gvd-feed]").innerHTML = deckFeedHtml(data);
        q<HTMLElement>("[data-gvd-dragons]").innerHTML = deckDragonsHtml(data);
        q<HTMLElement>("[data-gvd-deaths]").innerHTML = deckDeathsHtml(data, r);
        renderScanner();
        renderDossier();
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
        loading.innerHTML = `<span></span><b>подключение: ${esc(eventHeading(ev))}…</b>`;
        setVariantStatus(status, "загрузка телеметрии…");
        try {
          const data = await loadChronicleData(ev);
          if (!root.isConnected) return;
          applyData(data);
          setVariantStatus(status, `канал активен · ${eventHeading(ev)}`);
        } catch (e) {
          loading.innerHTML = `<b>ошибка канала</b><span>${esc(String(e))}</span>`;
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
      q<HTMLElement>("[data-gvd-reload]").addEventListener("click", () => void load(Number(eventSelect.value) || 0));

      const rhythmBox = q<HTMLElement>("[data-gvd-rhythm]");
      const scrub = (clientX: number) => {
        const rect = rhythmBox.getBoundingClientRect();
        if (!rect.width) return;
        stop();
        state.u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        updateAll();
      };
      let drag = false;
      rhythmBox.addEventListener("pointerdown", (e) => {
        drag = true;
        rhythmBox.setPointerCapture(e.pointerId);
        scrub(e.clientX);
      });
      rhythmBox.addEventListener("pointermove", (e) => {
        if (drag) scrub(e.clientX);
      });
      rhythmBox.addEventListener("pointerup", () => {
        drag = false;
      });
      rhythmBox.addEventListener("pointercancel", () => {
        drag = false;
      });

      root.querySelectorAll<HTMLInputElement>("[data-gvx-layer]").forEach((cb) => {
        cb.addEventListener("change", () => {
          state.layers[cb.dataset.gvxLayer as keyof ChronicleMapLayers] = cb.checked;
          drawMap();
        });
      });
      q<HTMLElement>("[data-gvd-players]").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-gvd-player]");
        if (btn) selectPlayer(Number(btn.dataset.gvdPlayer) || null);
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
