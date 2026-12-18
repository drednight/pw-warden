/** «ГВГ · Истории» — вертикальная лента карточек: яркий сторис-подход к разбору боя. */
import "./gvg-stories.css";
import { gvgFocus } from "../api";
import type { GvgEventRef, GvgFocus, PageResult } from "../types";
import { esc } from "../util";
import { skillIconHtml } from "../skill-icons";
import {
  buildChronicleBeats,
  buildChronicleRhythm,
  chronicleDragons,
  chronicleHealers,
  chronicleKpis,
  clanColor,
  constellationPlayers,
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

interface StoriesState {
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
  focus?: GvgFocus;
  focusLoadingId: number | null;
  activeBeatId: string;
  recording: boolean;
}

const STORIES_HTML = `
<div class="gvst-page">
  <div class="gvst-phone">
    <header class="gvst-header">
      <div class="gvst-topline">
        <span class="gvst-live"><i></i>GVC STORIES</span>
        <select data-gvst-event class="gvst-select"></select>
        <button data-gvst-reload class="gvst-icon-btn" title="Обновить">↻</button>
      </div>
      <h1 data-gvst-title>Хроника боя</h1>
      <div class="gvst-chips" data-gvst-chips></div>
      <div class="gvst-export">
        <button data-gvx-export="pdf" class="gvst-pill">PDF</button>
        <button data-gvx-export="png" class="gvst-pill gvst-pill-hot">PNG</button>
        <button data-gvx-export="md" class="gvst-pill">Markdown</button>
      </div>
      <div class="gvst-status" data-gvst-status></div>
    </header>

    <div class="gvst-player-strip">
      <button data-gvx-play class="gvst-play">▶</button>
      <div class="gvst-time" data-gvx-time>00:00 / 00:00</div>
      <input data-gvx-seek type="range" min="0" max="1000" value="0" aria-label="Время боя" />
      <select data-gvx-speed class="gvst-select gvst-select-sm"><option value="1">1×</option><option value="2" selected>2×</option><option value="4">4×</option><option value="8">8×</option></select>
    </div>

    <div class="gvst-loading" data-gvst-loading><span></span><b>собираю сторис боя…</b></div>

    <main class="gvst-feed" data-gvst-body hidden>
      <section class="gvst-card gvst-map-card">
        <div class="gvst-card-head"><span>Карта боя</span><em data-gvst-map-time>00:00</em></div>
        <div class="gvst-map-frame"><canvas data-gvst-map width="1280" height="760"></canvas></div>
        <div class="gvst-map-tools">
          <select data-gvst-player class="gvst-select gvst-select-sm"></select>
          <div class="gvst-layer-chips">
            <label><input type="checkbox" data-gvx-layer="heat" checked /><span>тепло</span></label>
            <label><input type="checkbox" data-gvx-layer="tracks" checked /><span>треки</span></label>
            <label><input type="checkbox" data-gvx-layer="dragons" checked /><span>драконы</span></label>
            <label><input type="checkbox" data-gvx-layer="machines" checked /><span>машины</span></label>
            <label><input type="checkbox" data-gvx-layer="deaths" checked /><span>смерти</span></label>
          </div>
        </div>
        <div class="gvst-map-actions">
          <button data-gvx-map-png class="gvst-pill">PNG карты</button>
          <select data-gvx-duration class="gvst-select gvst-select-sm"><option value="6">6 сек</option><option value="10" selected>10 сек</option><option value="15">15 сек</option><option value="20">20 сек</option></select>
          <button data-gvx-video class="gvst-pill gvst-pill-gold">⏺ мини-видео</button>
        </div>
        <div class="gvst-progress"><i data-gvx-progress></i></div>
      </section>

      <section class="gvst-kpis" data-gvst-kpis></section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Звёзды боя</span><small>листай вбок →</small></div>
        <div class="gvst-carousel" data-gvst-players></div>
        <div class="gvst-dossier" data-gvst-dossier></div>
      </section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Драконы</span><small>дуэли за урон</small></div>
        <div class="gvst-carousel" data-gvst-dragons></div>
      </section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Лечение и поддержка</span><small data-gvst-heal-total></small></div>
        <div class="gvst-healers" data-gvst-healers></div>
      </section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Как шёл бой</span><small>клик — перемотка</small></div>
        <div class="gvst-beats" data-gvst-beats></div>
      </section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Навыки</span><select data-gvst-kind class="gvst-select gvst-select-sm"></select></div>
        <div class="gvst-journal" data-gvst-journal></div>
      </section>

      <section class="gvst-card">
        <div class="gvst-card-head"><span>Кто выбыл</span><small>последние смерти</small></div>
        <div class="gvst-deaths" data-gvst-deaths></div>
      </section>

      <footer class="gvst-footer">PW Warden · ГВГ · Истории <span>листай вниз</span></footer>
    </main>
  </div>
</div>`;

function storiesKpisHtml(kpi: ChronicleKpis, data: ChronicleData): string {
  const cards: [string, string, string, string][] = [
    ["урон", shortNum(kpi.damage), `получено ${shortNum(kpi.damageIn)}`, "#fb7185"],
    ["лечение", shortNum(kpi.heal), `${exactNum(data.heal.total_events)} событий`, "#2dd4bf"],
    ["счёт", `${kpi.kills}:${kpi.deaths}`, "убил : умер", "#fbbf24"],
    ["драконы", String(kpi.dragons), `${kpi.players} игроков`, "#a78bfa"],
    ["скрипт", shortNum(kpi.scripts), "урон 603", "#f472b6"],
    ["машины", `${Math.round(kpi.machineSeconds)}с`, "за рулём", "#60a5fa"],
  ];
  return cards
    .map(
      ([label, value, sub, color]) => `<div class="gvst-kpi" style="--c:${color}">
        <span>${esc(label)}</span>
        <b>${esc(value)}</b>
        <small>${esc(sub)}</small>
      </div>`,
    )
    .join("");
}

function storiesPlayersHtml(data: ChronicleData, selectedId: number | null): string {
  const players = constellationPlayers(data).slice(0, 14);
  if (!players.length) return `<div class="gvst-empty">Игроков с активностью нет.</div>`;
  const max = Math.max(1, ...players.map((p) => p.damage_out || 0));
  return players
    .map((p, i) => {
      const color = clanColor(p.guild || "");
      const cls = p.heal_out > p.damage_out ? "healer" : "damage";
      return `<button class="gvst-player${p.id === selectedId ? " on" : ""}" data-gvst-player="${p.id}" style="--c:${color}">
        <div class="gvst-player-rank">${String(i + 1).padStart(2, "0")}</div>
        <div class="gvst-player-avatar">${esc((p.nick || "?").slice(0, 1).toUpperCase())}</div>
        <div class="gvst-player-name">${esc(p.nick || `#${p.id}`)}</div>
        <div class="gvst-player-meta">${esc(p.class || "—")} · ${esc(p.guild || "—")}</div>
        <div class="gvst-player-val">${shortNum(p.damage_out)}</div>
        <div class="gvst-player-sub">${cls === "healer" ? `лечение ${shortNum(p.heal_out)}` : `лечение ${shortNum(p.heal_out)}`}</div>
        <div class="gvst-player-bar"><i style="width:${((100 * (p.damage_out || 0)) / max).toFixed(1)}%"></i></div>
      </button>`;
    })
    .join("");
}

function storiesDossierHtml(data: ChronicleData, id: number | null, focus?: GvgFocus, loading = false): string {
  if (id == null) {
    return `<div class="gvst-dossier-empty">нажми карточку игрока — покажу его досье и подсвечу путь на карте</div>`;
  }
  const p = data.players.players.find((x) => x.id === id);
  const track = data.map.tracks.find((t) => t.id === id);
  const nick = p?.nick || track?.nick || `#${id}`;
  const guild = p?.guild || track?.guild || "—";
  const color = clanColor(guild);
  const skills = focus ? [...(focus.outgoing_skills ?? []).slice(0, 3), ...(focus.incoming_skills ?? []).slice(0, 2)] : [];
  const max = Math.max(1, ...skills.map((s) => s.damage || 0));
  return `<div class="gvst-dossier-card" style="--c:${color}">
    <div class="gvst-dossier-name"><span>${esc(nick)}</span><em>${esc(p?.class || track?.class || "—")} · ${esc(guild)}</em></div>
    <div class="gvst-dossier-grid">
      <div><span>урон</span><b>${shortNum(p?.damage_out ?? 0)}</b></div>
      <div><span>получено</span><b>${shortNum(p?.damage_in ?? 0)}</b></div>
      <div><span>лечение</span><b>${shortNum(p?.heal_out ?? 0)}</b></div>
      <div><span>убил / умер</span><b>${p?.kills ?? 0} / ${p?.deaths ?? 0}</b></div>
    </div>
    ${
      focus
        ? `<div class="gvst-dossier-skills">${skills
            .map(
              (s) => `<div class="gvst-dskill"><span>${skillIconHtml(s.id)}</span><b>${esc(s.name || `#${s.id}`)}</b><i><em style="width:${Math.max(4, (100 * (s.damage || 0)) / max).toFixed(1)}%"></em></i><strong>${shortNum(s.damage)}</strong></div>`,
            )
            .join("")}</div>`
        : loading
          ? `<div class="gvst-dossier-loading">загружаю навыки…</div>`
          : ""
    }
  </div>`;
}

function storiesDragonsHtml(data: ChronicleData): string {
  const dragons = chronicleDragons(data).slice(0, 6);
  if (!dragons.length) return `<div class="gvst-empty">Драконов не было.</div>`;
  return dragons
    .map((d) => {
      const total = d.clans.reduce((n, c) => n + c.damage, 0) || d.total || 1;
      const segs = d.clans
        .slice(0, 5)
        .map((c) => `<i style="width:${((100 * c.damage) / total).toFixed(1)}%;background:${clanColor(c.name)}"></i>`)
        .join("");
      const top = d.topPlayers[0];
      return `<article class="gvst-dragon">
        <div class="gvst-dragon-orb">✦</div>
        <div class="gvst-dragon-title">${esc(d.title)}${d.name !== "—" && d.name !== d.title ? `<em>${esc(d.name)}</em>` : ""}</div>
        <div class="gvst-dragon-total">${shortNum(d.total)}</div>
        <div class="gvst-dragon-ribbon">${segs || `<i style="width:100%;background:#fbbf24"></i>`}</div>
        <div class="gvst-dragon-meta">${esc(d.killer ? `добил ${d.killer}` : d.event)}${top ? ` · топ ${esc(top.nick)}` : ""}</div>
      </article>`;
    })
    .join("");
}

function storiesHealersHtml(data: ChronicleData): string {
  const healers = chronicleHealers(data).slice(0, 7);
  if (!healers.length) return `<div class="gvst-empty">Поддержки не было.</div>`;
  const max = Math.max(1, ...healers.map((h) => h.heal_out));
  return healers
    .map(
      (h) => `<div class="gvst-healer" style="--c:${h.color}">
        <div class="gvst-healer-head"><span>${esc(h.nick)}</span><b>${shortNum(h.heal_out)}</b></div>
        <div class="gvst-healer-bar"><i style="width:${((100 * h.heal_out) / max).toFixed(1)}%"></i></div>
        <div class="gvst-healer-meta">${esc(h.guild || "—")} · очищ ${h.cleanse} · рассеив ${h.dispel} · спас ${h.save} · контр ${h.control}</div>
      </div>`,
    )
    .join("");
}

function storiesBeatsHtml(beats: ChronicleBeat[], range: ChronicleRange): string {
  const list = beats.slice(0, 48);
  if (!list.length) return `<div class="gvst-empty">Лента событий пуста.</div>`;
  return list
    .map(
      (b) => `<button class="gvst-beat gvst-beat-${b.kind}" data-gvst-beat="${esc(b.id)}" data-gvst-u="${b.u.toFixed(4)}">
        <span class="gvst-beat-time">${esc(fmtClock(b.t - range.t0))}</span>
        <span class="gvst-beat-dot" style="background:${b.color || "#a78bfa"}"></span>
        <span class="gvst-beat-main"><b>${esc(b.title)}</b><small>${esc(b.sub)}</small></span>
      </button>`,
    )
    .join("");
}

function storiesJournalHtml(data: ChronicleData, kind: string): string {
  const rows = topJournalRows(data.journal, kind).slice(0, 16);
  if (!rows.length) return `<div class="gvst-empty">Событий нет.</div>`;
  const max = Math.max(1, ...rows.map((r) => (r.amount || 0) || (r.hits || 0)));
  return rows
    .map((r) => {
      const color = journalKindColor(r.kind);
      const value = (r.amount || 0) || (r.hits || 0);
      return `<div class="gvst-jrow" style="--c:${color}">
        <span class="gvst-jrow-ico">${skillIconHtml(r.skill)}</span>
        <div class="gvst-jrow-main"><b>${esc(r.skill_name || `#${r.skill}`)}</b><small>${esc(r.kind)} · ${r.actors} игр. · ${r.hits} сраб. · ${esc(fmtClock(r.first))}–${esc(fmtClock(r.last))}</small></div>
        <span class="gvst-jrow-val">${r.amount ? shortNum(r.amount) : `${r.hits} уд.`}</span>
        <span class="gvst-jrow-bar"><i style="width:${((100 * value) / max).toFixed(1)}%"></i></span>
      </div>`;
    })
    .join("");
}

function storiesDeathsHtml(data: ChronicleData, range: ChronicleRange): string {
  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => b.time - a.time).slice(0, 10);
  if (!deaths.length) return `<div class="gvst-empty">Смертей нет.</div>`;
  return deaths
    .map(
      (d) => `<div class="gvst-death">
        <span>${esc(fmtClock(d.time - range.t0))}</span>
        <b>${esc(d.killer_nick || `#${d.killer}`)}</b>
        <i>→</i>
        <em>${esc(d.victim_nick || `#${d.victim}`)}</em>
      </div>`,
    )
    .join("");
}

export async function renderGvgStories(): Promise<PageResult> {
  const events = await loadGvgEventsSorted();
  if (!events.length) {
    return {
      html: `<div class="gvst-page"><div class="gvst-phone"><div class="gvst-empty-page"><b>GVC STORIES</b><p>Нет ГВГ-событий для историй.</p><button class="gvst-pill" id="gvst-go-summary">Открыть разборы</button></div></div></div>`,
      mount: (root) => {
        root.querySelector("#gvst-go-summary")?.addEventListener("click", () => {
          location.hash = "#summary";
        });
      },
    };
  }
  return {
    html: STORIES_HTML,
    mount: (root) => {
      const state: StoriesState = {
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
        focusLoadingId: null,
        activeBeatId: "",
        recording: false,
      };
      const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
      const canvas = q<HTMLCanvasElement>("[data-gvst-map]");
      const body = q<HTMLElement>("[data-gvst-body]");
      const loading = q<HTMLElement>("[data-gvst-loading]");
      const eventSelect = q<HTMLSelectElement>("[data-gvst-event]");
      const status = q<HTMLElement>("[data-gvst-status]");
      const seek = q<HTMLInputElement>("[data-gvx-seek]");
      const playBtn = q<HTMLButtonElement>("[data-gvx-play]");
      const speed = q<HTMLSelectElement>("[data-gvx-speed]");
      const timeEl = q<HTMLElement>("[data-gvx-time]");
      const mapTime = q<HTMLElement>("[data-gvst-map-time]");
      const playerSelect = q<HTMLSelectElement>("[data-gvst-player]");
      const kindSelect = q<HTMLSelectElement>("[data-gvst-kind]");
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
        root.querySelectorAll<HTMLElement>("[data-gvst-beat]").forEach((n) => n.classList.toggle("on", n.dataset.gvstBeat === best.id));
      };
      const updateTime = () => {
        seek.value = String(Math.round(state.u * 1000));
        const text = fmtClock(state.u * state.range.duration);
        timeEl.textContent = `${text} / ${fmtClock(state.range.duration)}`;
        mapTime.textContent = text;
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

      const renderPlayers = () => {
        if (!state.data) return;
        q<HTMLElement>("[data-gvst-players]").innerHTML = storiesPlayersHtml(state.data, state.selectedPlayer);
      };
      const renderDossier = () => {
        if (!state.data) return;
        q<HTMLElement>("[data-gvst-dossier]").innerHTML = storiesDossierHtml(
          state.data,
          state.selectedPlayer,
          state.focus,
          state.focusLoadingId === state.selectedPlayer,
        );
      };
      const selectPlayer = (id: number | null) => {
        if (!state.data) return;
        if (state.selectedPlayer === id) return;
        state.selectedPlayer = id;
        state.focus = undefined;
        state.focusLoadingId = null;
        playerSelect.value = id == null ? "" : String(id);
        renderPlayers();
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
      const renderJournal = () => {
        if (!state.data) return;
        q<HTMLElement>("[data-gvst-journal]").innerHTML = storiesJournalHtml(state.data, kindSelect.value);
      };

      const applyData = (data: ChronicleData) => {
        state.data = data;
        const range = mapRange(data.map);
        state.range = range;
        state.rhythm = buildChronicleRhythm(data, range);
        state.beats = buildChronicleBeats(data, range);
        state.u = 0;
        state.selectedPlayer = null;
        state.focus = undefined;
        state.focusLoadingId = null;
        state.activeBeatId = "";
        stop();
        const kpi = chronicleKpis(data);
        q<HTMLElement>("[data-gvst-title]").textContent = `${data.event.date || "ГВГ"} · ${data.event.event || "бой"}`;
        q<HTMLElement>("[data-gvst-chips]").innerHTML = [
          `<span class="gvst-chip">${data.event.sessions.length} ${data.event.sessions.length === 1 ? "запись" : "записи"}</span>`,
          `<span class="gvst-chip">${kpi.players} игроков</span>`,
          `<span class="gvst-chip">${kpi.dragons} драконов</span>`,
          `<span class="gvst-chip">${fmtClock(range.duration)} боя</span>`,
        ].join("");
        q<HTMLElement>("[data-gvst-kpis]").innerHTML = storiesKpisHtml(kpi, data);
        q<HTMLElement>("[data-gvst-players]").innerHTML = storiesPlayersHtml(data, null);
        q<HTMLElement>("[data-gvst-dossier]").innerHTML = storiesDossierHtml(data, null);
        q<HTMLElement>("[data-gvst-dragons]").innerHTML = storiesDragonsHtml(data);
        q<HTMLElement>("[data-gvst-healers]").innerHTML = storiesHealersHtml(data);
        q<HTMLElement>("[data-gvst-heal-total]").textContent = `всего ${shortNum(data.heal.total_heal)}`;
        q<HTMLElement>("[data-gvst-beats]").innerHTML = storiesBeatsHtml(state.beats, range);
        q<HTMLElement>("[data-gvst-deaths]").innerHTML = storiesDeathsHtml(data, range);

        const kinds = data.journal.kinds ?? [];
        kindSelect.innerHTML = [`<option value="">все навыки</option>`]
          .concat(kinds.map((k) => `<option value="${esc(k)}">${esc(k)}</option>`))
          .join("");
        kindSelect.value = "";
        renderJournal();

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
        setVariantStatus(status, "собираю историю…");
        try {
          const data = await loadChronicleData(ev);
          if (!root.isConnected) return;
          applyData(data);
          setVariantStatus(status, `история готова · ${eventHeading(ev)}`);
        } catch (e) {
          loading.innerHTML = `<b>не удалось собрать историю</b><span>${esc(String(e))}</span>`;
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
      q<HTMLElement>("[data-gvst-reload]").addEventListener("click", () => void load(Number(eventSelect.value) || 0));

      const mapFrame = q<HTMLElement>(".gvst-map-frame");
      let drag = false;
      const scrub = (clientX: number) => {
        const rect = mapFrame.getBoundingClientRect();
        if (!rect.width) return;
        stop();
        state.u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        updateAll();
      };
      mapFrame.style.cursor = "crosshair";
      mapFrame.addEventListener("pointerdown", (e) => {
        drag = true;
        mapFrame.setPointerCapture(e.pointerId);
        scrub(e.clientX);
      });
      mapFrame.addEventListener("pointermove", (e) => {
        if (drag) scrub(e.clientX);
      });
      mapFrame.addEventListener("pointerup", () => {
        drag = false;
      });
      mapFrame.addEventListener("pointercancel", () => {
        drag = false;
      });

      q<HTMLElement>("[data-gvst-players]").addEventListener("click", (e) => {
        const card = (e.target as HTMLElement).closest<HTMLElement>("[data-gvst-player]");
        if (card) selectPlayer(Number(card.dataset.gvstPlayer) || null);
      });
      playerSelect.addEventListener("change", () => {
        const id = Number(playerSelect.value);
        selectPlayer(Number.isFinite(id) && id > 0 ? id : null);
      });
      q<HTMLElement>("[data-gvst-beats]").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-gvst-u]");
        if (!btn) return;
        stop();
        state.u = Math.min(1, Math.max(0, Number(btn.dataset.gvstU) || 0));
        updateAll();
      });
      kindSelect.addEventListener("change", renderJournal);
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
