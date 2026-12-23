/** «ГВГ · Хроника»: новый концепт просмотра всего ГВГ как живой истории боя. */
import {
  gvgChronicle,
  gvgDeaths,
  gvgEvents,
  gvgFocus,
  gvgHeal,
  gvgJournal,
  gvgJournalPairs,
  gvgMapMany,
  gvgPlayersMany,
  gvgReportMany,
  gvgReportManyPeriod,
  gvgStructuresMany,
  saveHtmlPdf,
  saveMapPng,
  saveMedia,
  saveTextFile,
} from "../api";
import type {
  GvgDeaths,
  GvgEventRef,
  GvgFocus,
  GvgHealReport,
  GvgJournal,
  GvgJournalPairs,
  GvgMap,
  GvgReport,
  PageResult,
  PlayerSummary,
  PlayersReport,
  StructuresReport,
  GvgWindowSpan,
} from "../types";
import { esc } from "../util";
import { skillIconHtml } from "../skill-icons";
import {
  buildChronicleBeats,
  buildChronicleRhythm,
  chronicleDragons,
  chronicleHealers,
  chronicleKpis,
  chronicleStem,
  clanColor,
  constellationPlayers,
  eventDateKey,
  eventHeading,
  exactNum,
  fmtClock,
  journalKindColor,
  chronicleRange,
  mapRange,
  shortNum,
  timeAtU,
  topJournalRows,
} from "./gvg-chronicle-core";
import type {
  ChronicleBeat,
  ChronicleData,
  ChronicleHealer,
  ChronicleKpis,
  ChronicleRange,
  ChronicleRhythm,
} from "./gvg-chronicle-core";
import {
  blobToBase64,
  drawChronicleMap,
  mapBackgroundReady,
  recordChronicleMapVideo,
} from "./gvg-chronicle-map";
import type { ChronicleMapLayers } from "./gvg-chronicle-map";
import {
  buildChronicleMarkdown,
  buildChroniclePrintHtml,
  buildTablePrintHtml,
  CHRONICLE_SECTIONS,
  renderChroniclePosterPng,
} from "./gvg-chronicle-export";
import type { ChronicleSection } from "./gvg-chronicle-export";
import {
  drillMeta,
  renderDrill,
} from "./gvg-chronicle-details";
import type {
  ChronicleDrillKind,
  ChronicleDrillContext,
  ChronicleJournalPairsState,
} from "./gvg-chronicle-details";
import { virtualizeTable } from "../components/vtable";
import type { VTable } from "../components/vtable";

const RHYTHM_W = 1000;
const RHYTHM_H = 170;
const RHYTHM_PAD_L = 46;
const RHYTHM_PAD_R = 18;
const RHYTHM_PAD_T = 14;
const RHYTHM_PAD_B = 22;

interface ChronicleState {
  events: GvgEventRef[];
  /** Выбранное окно дня (`20:00`/`22:00`) или пусто для всего дня. */
  period?: string;
  data?: ChronicleData;
  range: ChronicleRange;
  /** Показывать всю запись, а не только боевой отрезок. */
  rangeFull?: boolean;
  /** Окно выбранного ГВГ-события (если было). */
  span?: GvgWindowSpan;
  rhythm?: ChronicleRhythm;
  beats: ChronicleBeat[];
  kpis?: ChronicleKpis;
  layers: ChronicleMapLayers;
  u: number;
  speed: number;
  playing: boolean;
  raf: number;
  lastTs: number;
  lastMapDraw: number;
  selectedPlayer: number | null;
  /** Фильтр по классу: пусто — все классы. */
  classFilter: string;
  /** Приближение карты и сдвиг (в пикселях канвы). */
  mapZoom: number;
  mapPanX: number;
  mapPanY: number;
  focus?: GvgFocus;
  focusLoadingId: number | null;
  journalKind: string;
  activeBeatId: string;
  recording: boolean;
  structures?: StructuresReport;
  structuresLoading: boolean;
  structuresPromise?: Promise<StructuresReport | undefined>;
  modalKind: ChronicleDrillKind | null;
  modalJournalPairs?: ChronicleJournalPairsState;
  /** Фильтр массовых навыков в «Дракон подробно». */
  modalMassFilter?: { dragonOnly: boolean; clan: string; class: string };
}

const chronicleCache = new Map<string, ChronicleData>();
const chroniclePending = new Map<string, Promise<ChronicleData>>();
const structuresCache = new Map<string, Promise<StructuresReport>>();
const focusCache = new Map<string, GvgFocus>();
const focusPending = new Map<string, Promise<GvgFocus>>();
const journalPairsCache = new Map<string, GvgJournalPairs>();

function eventCacheKey(ev: GvgEventRef, period?: string): string {
  return `${(ev.sessions ?? []).join("|")}::${ev.date || ""}::${period || ev.event || ""}`;
}

function focusCacheKey(ev: GvgEventRef, id: number): string {
  return `${eventCacheKey(ev)}::${id}`;
}

function emptyStructures(): StructuresReport {
  return {
    series: [],
    map_series: [],
    usage: [],
    machines: [],
    controls: [],
    losses: [],
    periods: [],
    intervals: [],
    machine_totals: [],
    note: "",
  };
}

async function loadChronicleData(ev: GvgEventRef, force = false, period?: string): Promise<ChronicleData> {
  const key = eventCacheKey(ev, period);
  if (!force) {
    const cached = chronicleCache.get(key);
    if (cached) return cached;
    const pending = chroniclePending.get(key);
    if (pending) return pending;
  } else {
    chronicleCache.delete(key);
    structuresCache.delete(key);
  }
  const task = (async () => {
    try {
      const bundle = await gvgChronicle(ev.sessions, period || ev.event || undefined, ev.date || undefined);
      const data: ChronicleData = { event: ev, ...bundle };
      chronicleCache.set(key, data);
      return data;
    } catch (e) {
      // Резерв, если команда объединённой загрузки недоступна (старая сборка).
      const [report, players, heal, journal, deaths, map] = await Promise.all([
        safeLoad(
          ev.event ? gvgReportManyPeriod(ev.sessions, ev.event, ev.date) : gvgReportMany(ev.sessions),
          () => emptyReport(ev),
        ),
        safeLoad(gvgPlayersMany(ev.sessions, ev.event || undefined, ev.date), () => emptyPlayers()),
        safeLoad(gvgHeal(ev.sessions, ev.event || undefined, ev.date), () => emptyHeal(ev)),
        safeLoad(gvgJournal(ev.sessions, ev.event || undefined, ev.date), () => emptyJournal()),
        safeLoad(gvgDeaths(ev.sessions, ev.event || undefined, ev.date), () => emptyDeaths(ev)),
        safeLoad(gvgMapMany(ev.sessions, ev.event || undefined, ev.date), () => emptyMap()),
      ]);
      const data: ChronicleData = { event: ev, report, players, heal, journal, deaths, map };
      if (report.events?.length || players.players.length) {
        chronicleCache.set(key, data);
      }
      return data;
    } finally {
      chroniclePending.delete(key);
    }
  })();
  chroniclePending.set(key, task);
  return task;
}

function emptyReport(ev: GvgEventRef): GvgReport {
  return { session: ev.sessions.join(" | "), events: [], summary: { dragons: [], clans: [] }, note: "" };
}

function emptyPlayers(): PlayersReport {
  return { periods: [], players: [], note: "" };
}

function emptyHeal(ev: GvgEventRef): GvgHealReport {
  return {
    session: ev.sessions.join(" | "),
    period: ev.event,
    note: "",
    periods: [],
    total_heal: 0,
    total_events: 0,
    total_casts: 0,
    total_effects: 0,
    players: [],
    pairs: [],
  };
}

function emptyJournal(): GvgJournal {
  return { rows: [], kinds: [], periods: [], note: "" };
}

function emptyDeaths(ev: GvgEventRef): GvgDeaths {
  return {
    session: ev.sessions.join(" | "),
    period: ev.event,
    note: "",
    periods: [],
    deaths: [],
    players: [],
    clan_stats: [],
    other_kills: 0,
    classes: [],
    clans: [],
  };
}

function emptyMap(): GvgMap {
  return {
    min_x: 0,
    max_x: 1,
    min_z: 0,
    max_z: 1,
    heat: [],
    tracks: [],
    dragons: [],
    machines: [],
    deaths: [],
    intervals: [],
    players: 0,
    points: 0,
    recorder_id: null,
    recorder_nick: "",
    self_tracks: [],
    observers: [],
    periods: [],
    note: "",
  };
}

async function safeLoad<T>(promise: Promise<T>, fallback: () => T): Promise<T> {
  try {
    return await promise;
  } catch {
    return fallback();
  }
}

function sortedEvents(events: GvgEventRef[]): GvgEventRef[] {
  return events
    .slice()
    .sort((a, b) => eventDateKey(b.date) - eventDateKey(a.date) || (b.event || "").localeCompare(a.event || "", "ru"))
    .map((e) => ({ ...e, sessions: e.sessions ?? [], sessions_names: e.sessions_names ?? [] }));
}

function eventChipsHtml(data: ChronicleData): string {
  const ev = data.event;
  const kpi = chronicleKpis(data);
  const cov = data.report.events[0]?.coverage;
  const chips = [
    `<span class="chr-chip chr-chip-live">● ${esc(ev.event || "ГВГ")}</span>`,
    `<span class="chr-chip">${ev.sessions.length} ${ev.sessions.length === 1 ? "запись" : "записи"}</span>`,
    `<span class="chr-chip">игроков ${kpi.players}</span>`,
    `<span class="chr-chip">драконов ${kpi.dragons}</span>`,
    cov ? `<span class="chr-chip">в зоне замечено ${cov.players}</span>` : "",
    ev.deaths ? `<span class="chr-chip">смертей ${ev.deaths}</span>` : "",
  ].filter(Boolean);
  return chips.join("");
}

function kpiCardsHtml(kpi: ChronicleKpis, data: ChronicleData): string {
  const cards: { label: string; value: string; sub: string; accent: string }[] = [
    {
      label: "Урон по игрокам",
      value: shortNum(kpi.damage),
      sub: `получено ${shortNum(kpi.damageIn)}`,
      accent: "#ff7a70",
    },
    {
      label: "Лечение",
      value: shortNum(kpi.heal),
      sub: `${exactNum(data.heal.total_events)} событий 602`,
      accent: "#6ee7d0",
    },
    {
      label: "Убийства / смерти",
      value: `${kpi.kills} / ${kpi.deaths}`,
      sub: data.deaths.other_kills ? `прочих смертей ${data.deaths.other_kills}` : "по PLAYER_DEAD",
      accent: "#f0ba62",
    },
    {
      label: "Скриптовый урон",
      value: shortNum(kpi.scripts),
      sub: "команда 603",
      accent: "#c79cff",
    },
    {
      label: "Осадные машины",
      value: `${Math.round(kpi.machineSeconds)} с`,
      sub: "суммарное время за рулём",
      accent: "#5aa9ff",
    },
    {
      label: "Журнал событий",
      value: exactNum(kpi.journalRows),
      sub: `драконов ${kpi.dragons} · игроков ${kpi.players}`,
      accent: "#f48fb1",
    },
  ];
  return cards
    .map(
      (c) => `<div class="chr-kpi" data-chr-open="overview" title="Открыть подробную сводку" style="--a:${c.accent}">
        <div class="chr-kpi-label">${esc(c.label)}</div>
        <div class="chr-kpi-value">${esc(c.value)}</div>
        <div class="chr-kpi-sub">${esc(c.sub)}</div>
      </div>`,
    )
    .join("");
}

function rhythmSvg(rhythm: ChronicleRhythm): string {
  const plotW = RHYTHM_W - RHYTHM_PAD_L - RHYTHM_PAD_R;
  const plotH = RHYTHM_H - RHYTHM_PAD_T - RHYTHM_PAD_B;
  const xOf = (u: number) => RHYTHM_PAD_L + u * plotW;
  const yOf = (value: number, max: number) => RHYTHM_PAD_T + (1 - value / max) * plotH;
  const linePath = (pick: (p: ChronicleRhythm["points"][number]) => number, max: number) =>
    rhythm.points
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.u).toFixed(1)},${yOf(pick(p), max).toFixed(1)}`)
      .join(" ");
  const areaPath = (pick: (p: ChronicleRhythm["points"][number]) => number, max: number) => {
    const line = linePath(pick, max);
    return `${line} L${xOf(1).toFixed(1)},${(RHYTHM_PAD_T + plotH).toFixed(1)} L${xOf(0).toFixed(1)},${(RHYTHM_PAD_T + plotH).toFixed(1)} Z`;
  };
  const grid = [0, 0.5, 1]
    .map((k) => {
      const y = RHYTHM_PAD_T + k * plotH;
      return `<line x1="${RHYTHM_PAD_L}" y1="${y.toFixed(1)}" x2="${RHYTHM_W - RHYTHM_PAD_R}" y2="${y.toFixed(1)}" stroke="rgba(148,175,220,.12)" stroke-width="1"/>`;
    })
    .join("");
  const deaths = rhythm.points
    .filter((p) => p.deaths > 0)
    .map((p) => {
      const x = xOf(p.u);
      const len = 7 + Math.min(26, p.deaths * 4);
      const alpha = 0.35 + 0.5 * (p.deaths / rhythm.maxDeaths);
      return `<line x1="${x.toFixed(1)}" y1="${RHYTHM_PAD_T}" x2="${x.toFixed(1)}" y2="${(RHYTHM_PAD_T + len).toFixed(1)}" stroke="#ff7a80" stroke-width="2" stroke-linecap="round" opacity="${alpha.toFixed(2)}"/>`;
    })
    .join("");
  const xPlay = xOf(0);
  return `<svg class="chr-rhythm-svg" viewBox="0 0 ${RHYTHM_W} ${RHYTHM_H}" preserveAspectRatio="none" role="img" aria-label="Ритм боя">
    <defs>
      <linearGradient id="chrRhythmDmg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff7a70" stop-opacity=".34"/><stop offset="1" stop-color="#ff7a70" stop-opacity="0"/></linearGradient>
      <linearGradient id="chrRhythmHeal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6ee7d0" stop-opacity=".3"/><stop offset="1" stop-color="#6ee7d0" stop-opacity="0"/></linearGradient>
      <linearGradient id="chrRhythmUtil" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0ba62" stop-opacity=".28"/><stop offset="1" stop-color="#f0ba62" stop-opacity="0"/></linearGradient>
    </defs>
    ${grid}
    <path d="${areaPath((p) => p.damage, rhythm.maxDamage)}" fill="url(#chrRhythmDmg)"/>
    <path d="${areaPath((p) => p.heal, rhythm.maxHeal)}" fill="url(#chrRhythmHeal)"/>
    <path d="${areaPath((p) => p.utility, rhythm.maxUtility)}" fill="url(#chrRhythmUtil)"/>
    <path d="${linePath((p) => p.damage, rhythm.maxDamage)}" fill="none" stroke="#ff8a80" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="${linePath((p) => p.heal, rhythm.maxHeal)}" fill="none" stroke="#6ee7d0" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="${linePath((p) => p.utility, rhythm.maxUtility)}" fill="none" stroke="#f0ba62" stroke-width="1.4" stroke-linejoin="round" stroke-dasharray="4 4"/>
    ${deaths}
    <line id="chr-rhythm-playhead" x1="${xPlay}" y1="8" x2="${xPlay}" y2="${RHYTHM_H - 10}" stroke="#f8fafc" stroke-width="2" stroke-linecap="round" filter="drop-shadow(0 0 6px rgba(255,255,255,.55))"/>
  </svg>`;
}

function beatIcon(kind: ChronicleBeat["kind"]): string {
  if (kind === "death") return "☠";
  if (kind === "dragon") return "✦";
  if (kind === "interval") return "◈";
  return "·";
}

function beatsHtml(beats: ChronicleBeat[], range: ChronicleRange): string {
  if (!beats.length) return `<div class="chr-empty-mini">Событий для ленты пока нет.</div>`;
  return beats
    .map(
      (b) => `<button class="chr-beat chr-beat-${b.kind}" data-chr-beat="${esc(b.id)}" data-chr-u="${b.u.toFixed(4)}" title="${esc(b.title)} · ${esc(b.sub)}">
        <span class="chr-beat-time">${esc(fmtClock(b.t - range.t0))}</span>
        <span class="chr-beat-ic" style="color:${b.color || "#9fb3d9"}">${beatIcon(b.kind)}</span>
        <span class="chr-beat-main"><b>${esc(b.title)}</b><small>${esc(b.sub)}</small></span>
      </button>`,
    )
    .join("");
}

function constellationSvg(players: PlayerSummary[], selectedId: number | null): string {
  const W = 760;
  const H = 540;
  const cx = W / 2;
  const cy = H / 2;
  if (!players.length) {
    return `<div class="chr-empty-mini">Нет игроков с уроном или лечением.</div>`;
  }
  const groups = new Map<string, PlayerSummary[]>();
  for (const p of players) {
    const key = p.guild || "Без клана";
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }
  const maxImpact = Math.max(
    1,
    ...players.map((p) => (p.damage_out || 0) + (p.heal_out || 0) * 3 + (p.kills || 0) * 12000),
  );
  const arcs: string[] = [];
  const nodes: string[] = [];
  let angle = -Math.PI / 2;
  const total = players.length;
  for (const [clan, group] of groups) {
    const span = (Math.PI * 2 * Math.max(1, group.length)) / (total + groups.size * 0.35);
    const color = clanColor(clan);
    const a0 = angle;
    const a1 = angle + span;
    const rArc = 246;
    const x0 = cx + Math.cos(a0) * rArc;
    const y0 = cy + Math.sin(a0) * rArc;
    const x1 = cx + Math.cos(a1) * rArc;
    const y1 = cy + Math.sin(a1) * rArc;
    const large = span > Math.PI ? 1 : 0;
    arcs.push(
      `<path d="M${x0.toFixed(1)},${y0.toFixed(1)} A${rArc},${rArc} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)}" fill="none" stroke="${color}" stroke-opacity=".36" stroke-width="3" stroke-linecap="round"/>`,
    );
    const mid = (a0 + a1) / 2;
    const lx = cx + Math.cos(mid) * 268;
    const ly = cy + Math.sin(mid) * 268;
    arcs.push(
      `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" fill="${color}" font-size="11" font-weight="700" text-anchor="${Math.cos(mid) >= 0 ? "start" : "end"}" dominant-baseline="middle">${esc(clan)}</text>`,
    );
    group.forEach((p, i) => {
      const t = group.length === 1 ? 0.5 : (i + 0.5) / group.length;
      const a = a0 + span * t;
      const impact = (p.damage_out || 0) + (p.heal_out || 0) * 3 + (p.kills || 0) * 12000;
      const radius = 112 + (Math.sqrt(impact / maxImpact) * 80) + ((i % 2) * 18);
      const x = cx + Math.cos(a) * radius;
      const y = cy + Math.sin(a) * radius;
      const r = 7 + Math.sqrt(impact / maxImpact) * 18;
      const selected = p.id === selectedId;
      const label = selected || players.indexOf(p) < 8 ? p.nick : "";
      nodes.push(
        `<g class="chr-star${selected ? " on" : ""}" data-chr-player="${p.id}" tabindex="0" role="button" aria-label="${esc(p.nick)}">
          <title>${esc(`${p.nick} · ${p.class || "класс неизвестен"} · ${p.guild || "без клана"} · урон ${exactNum(p.damage_out)} · лечение ${exactNum(p.heal_out)}`)}</title>
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r + 7).toFixed(1)}" fill="${color}" opacity="${selected ? ".22" : ".08"}"/>
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" opacity=".9" stroke="${selected ? "#ffffff" : "rgba(255,255,255,.28)"}" stroke-width="${selected ? 2.4 : 1}"/>
          ${p.kills > 0 ? `<circle cx="${(x + r * 0.62).toFixed(1)}" cy="${(y - r * 0.62).toFixed(1)}" r="${Math.min(4, 1.6 + p.kills * 0.25).toFixed(1)}" fill="#f0ba62"/>` : ""}
          ${label ? `<text x="${x.toFixed(1)}" y="${(y + r + 13).toFixed(1)}" fill="${selected ? "#ffffff" : "#b9c8e2"}" font-size="${selected ? 11 : 9.5}" font-weight="${selected ? 700 : 600}" text-anchor="middle">${esc(label.length > 12 ? label.slice(0, 11) + "…" : label)}</text>` : ""}
        </g>`,
      );
    });
    angle = a1;
  }
  return `<svg class="chr-constellation-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Созвездие игроков">
    <defs>
      <radialGradient id="chrCoreGlow"><stop offset="0" stop-color="#6ee7d0" stop-opacity=".45"/><stop offset="1" stop-color="#6ee7d0" stop-opacity="0"/></radialGradient>
      <radialGradient id="chrCore"><stop offset="0" stop-color="#10284a"/><stop offset="1" stop-color="#0a1428"/></radialGradient>
    </defs>
    <circle cx="${cx}" cy="${cy}" r="238" fill="none" stroke="rgba(126,231,208,.12)" stroke-dasharray="2 9"/>
    <circle cx="${cx}" cy="${cy}" r="176" fill="none" stroke="rgba(106,160,240,.12)" stroke-dasharray="4 10"/>
    <circle cx="${cx}" cy="${cy}" r="105" fill="none" stroke="rgba(199,156,255,.1)" stroke-dasharray="3 8"/>
    <circle cx="${cx}" cy="${cy}" r="88" fill="url(#chrCoreGlow)"/>
    <circle cx="${cx}" cy="${cy}" r="50" fill="url(#chrCore)" stroke="rgba(126,231,208,.42)" stroke-width="1.4"/>
    <text x="${cx}" y="${cy - 2}" text-anchor="middle" fill="#dff8f3" font-size="10" font-weight="700" letter-spacing="2">ГВГ</text>
    <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="#7e9ec6" font-size="10">${players.length} звёзд</text>
    ${arcs.join("")}
    ${nodes.join("")}
  </svg>`;
}

function healerCardsHtml(healers: ChronicleHealer[], totalHeal: number): string {
  const list = healers.slice(0, 8);
  if (!list.length) return `<div class="chr-empty-mini">Нет событий лечения и поддержки.</div>`;
  const maxHeal = Math.max(1, ...list.map((h) => h.heal_out));
  const circumference = 2 * Math.PI * 28;
  return list
    .map((h) => {
      const share = Math.min(1, h.heal_out / maxHeal);
      const dash = share * circumference;
      const pct = totalHeal ? (100 * h.heal_out) / totalHeal : 0;
      return `<article class="chr-healer" style="--c:${h.color}">
        <div class="chr-healer-ring">
          <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true">
            <circle cx="36" cy="36" r="28" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="7"/>
            <circle cx="36" cy="36" r="28" fill="none" stroke="${h.color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${(circumference - dash).toFixed(1)}" transform="rotate(-90 36 36)"/>
          </svg>
          <span>${pct.toFixed(0)}%</span>
        </div>
        <div class="chr-healer-info">
          <div class="chr-healer-name">${esc(h.nick || `#${h.id}`)}<span class="chr-healer-class">${esc(h.class || "—")}</span></div>
          <div class="chr-healer-guild">${esc(h.guild || "без клана")}</div>
          <div class="chr-healer-nums"><b>${shortNum(h.heal_out)}</b> вылечил <span>·</span> ${shortNum(h.heal_in)} получил</div>
          <div class="chr-healer-tags">
            <span class="chr-mini-tag" title="Очищение">очищ. ${h.cleanse}</span>
            <span class="chr-mini-tag" title="Рассеивание">рассеив. ${h.dispel}</span>
            <span class="chr-mini-tag" title="Спасение">спас. ${h.save}</span>
            <span class="chr-mini-tag" title="Контроль">контр. ${h.control}</span>
          </div>
          ${h.topTarget ? `<div class="chr-healer-target">чаще всего → ${esc(h.topTarget)} <b>${shortNum(h.topTargetAmount)}</b></div>` : ""}
        </div>
      </article>`;
    })
    .join("");
}

function dragonsHtml(data: ChronicleData): string {
  const dragons = chronicleDragons(data);
  if (!dragons.length) return `<div class="chr-empty-mini">Данных по драконам в выбранном событии нет.</div>`;
  return dragons
    .slice(0, 6)
    .map((d) => {
      const total = d.clans.reduce((n, c) => n + c.damage, 0) || d.total || 1;
      const segs = d.clans
        .slice(0, 7)
        .map(
          (c) =>
            `<i style="width:${((100 * c.damage) / total).toFixed(2)}%;background:${clanColor(c.name)}" title="${esc(c.name)}: ${esc(exactNum(c.damage))}"></i>`,
        )
        .join("");
      const topPlayers = d.topPlayers
        .map(
          (p) =>
            `<span class="chr-dragon-p"><i style="background:${clanColor(p.clan || "")}"></i>${esc(p.nick || `#${p.id}`)} <b>${shortNum(p.damage)}</b></span>`,
        )
        .join("");
      return `<article class="chr-dragon" style="--c:${d.color}">
        <div class="chr-dragon-head">
          <div class="chr-dragon-orb">✦</div>
          <div class="chr-dragon-title"><b>${esc(d.title)}${d.name !== "—" && d.name !== d.title ? ` · ${esc(d.name)}` : ""}</b>
            <span>${esc(d.event || "окно")} · ${esc(d.date || "дата")}${d.duration ? ` · ${d.duration.toFixed(0)} с` : ""}</span>
          </div>
          <div class="chr-dragon-total">${shortNum(d.total)}<small>урон</small></div>
        </div>
        <div class="chr-dragon-ribbon">${segs || `<i style="width:100%;background:#f0ba62"></i>`}</div>
        <div class="chr-dragon-clans">
          ${d.clans
            .slice(0, 4)
            .map(
              (c) =>
                `<span><i style="background:${clanColor(c.name)}"></i>${esc(c.name)} <b>${((100 * c.damage) / total).toFixed(0)}%</b></span>`,
            )
            .join("")}
        </div>
        ${topPlayers ? `<div class="chr-dragon-players">${topPlayers}</div>` : ""}
        ${d.killer ? `<div class="chr-dragon-killer">добил: <b>${esc(d.killer)}</b></div>` : ""}
      </article>`;
    })
    .join("");
}

function journalRowsHtml(rows: ChronicleData["journal"]["rows"], kind: string): string {
  const list = topJournalRows({ rows, kinds: [], periods: [], note: "" }, kind).slice(0, 18);
  if (!list.length) return `<div class="chr-empty-mini">Событий журнала нет.</div>`;
  const maxValue = Math.max(
    1,
    ...list.map((r) => (r.amount || 0) || (r.hits || 0)),
  );
  return list
    .map((r) => {
      const color = journalKindColor(r.kind);
      const value = (r.amount || 0) || (r.hits || 0);
      const width = Math.max(3, (100 * value) / maxValue);
      return `<article class="chr-jrow" style="--c:${color}">
        <div class="chr-jrow-main">
          <span class="chr-jrow-ico">${skillIconHtml(r.skill)}</span>
          <div class="chr-jrow-name"><b>${esc(r.skill_name || `#${r.skill}`)}</b><span class="chr-mini-tag" style="color:${color};border-color:${color}55">${esc(r.kind)}</span></div>
          <div class="chr-jrow-val">${r.amount ? shortNum(r.amount) : `${r.hits} уд.`}</div>
        </div>
        <div class="chr-jrow-bar"><i style="width:${width.toFixed(1)}%"></i></div>
        <div class="chr-jrow-meta">игроков ${r.actors} · целей ${r.targets} · срабатываний ${r.hits} · ${esc(fmtClock(r.first))}–${esc(fmtClock(r.last))}</div>
      </article>`;
    })
    .join("");
}

function deathsHtml(data: ChronicleData, range: ChronicleRange): string {
  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => b.time - a.time);
  const clans = (data.deaths?.clan_stats ?? []).slice().sort((a, b) => b.kd - a.kd);
  const max = Math.max(1, ...clans.map((c) => Math.max(c.kills, c.deaths)));
  const clanBars = clans
    .slice(0, 4)
    .map(
      (c) => `<div class="chr-kd-row">
        <span class="chr-kd-name">${esc(c.name)}</span>
        <span class="chr-kd-track"><i style="width:${((100 * c.kills) / max).toFixed(1)}%;background:#6ee7d0"></i><i style="width:${((100 * c.deaths) / max).toFixed(1)}%;background:#ff7a80"></i></span>
        <span class="chr-kd-val">${c.kills} / ${c.deaths} · ${c.kd.toFixed(2)}</span>
      </div>`,
    )
    .join("");
  const list = deaths.length
    ? deaths
        .slice(0, 14)
        .map(
          (d) => `<div class="chr-death">
            <span class="chr-death-time">${esc(fmtClock(d.time - range.t0))}</span>
            <span class="chr-death-killer">${esc(d.killer_nick || `#${d.killer}`)}</span>
            <span class="chr-death-arrow">→</span>
            <span class="chr-death-victim">${esc(d.victim_nick || `#${d.victim}`)}</span>
            <span class="chr-death-clan">${esc(d.victim_clan || "")}</span>
            ${(d.assists?.length ?? 0) > 0 ? `<span class="chr-death-assist" title="${esc((d.assists ?? []).map((a) => a.nick).join(", "))}">+${d.assists!.length}</span>` : ""}
          </div>`,
        )
        .join("")
    : `<div class="chr-empty-mini">Смертей в выбранном событии нет.</div>`;
  return `<div class="chr-deaths-top">
      <div class="chr-deaths-kpi"><b>${deaths.length}</b><span>смертей</span></div>
      <div class="chr-deaths-kpi"><b>${data.deaths?.other_kills ?? 0}</b><span>прочих смертей</span></div>
      <div class="chr-deaths-kpi"><b>${clans.length ? clans[0].name : "—"}</b><span>лучший K/D</span></div>
    </div>
    ${clanBars ? `<div class="chr-kd-list">${clanBars}</div>` : ""}
    <div class="chr-death-list">${list}</div>`;
}

function dossierHtml(data: ChronicleData, id: number | null, focus?: GvgFocus, loading = false): string {
  if (id == null) {
    return `<div class="chr-dossier-empty">
      <div class="chr-dossier-orbit">✦</div>
      <b>Выберите звезду</b>
      <span>Нажмите на игрока в созвездии — здесь появится его досье, а карта подсветит его путь.</span>
    </div>`;
  }
  const p = data.players.players.find((x) => x.id === id);
  const track = data.map.tracks.find((t) => t.id === id);
  const nick = p?.nick || track?.nick || `#${id}`;
  const cls = p?.class || track?.class || "—";
  const guild = p?.guild || track?.guild || "без клана";
  const color = clanColor(guild);
  const skills = focus
    ? [...(focus.outgoing_skills ?? []).slice(0, 3), ...(focus.incoming_skills ?? []).slice(0, 2)]
    : [];
  const maxSkill = Math.max(1, ...skills.map((s) => s.damage || 0));
  return `<div class="chr-dossier">
    <div class="chr-dossier-head">
      <div class="chr-dossier-avatar" style="background:${color}">${esc((nick || "?").slice(0, 1).toUpperCase())}</div>
      <div>
        <div class="chr-dossier-name">${esc(nick)}</div>
        <div class="chr-dossier-sub">${esc(cls)} · <span style="color:${color}">${esc(guild)}</span></div>
      </div>
      <button class="chr-dossier-close" data-chr-clear-player title="Снять выбор">✕</button>
    </div>
    <div class="chr-dossier-stats">
      <div><span>Урон</span><b>${shortNum(p?.damage_out ?? 0)}</b></div>
      <div><span>Получено</span><b>${shortNum(p?.damage_in ?? 0)}</b></div>
      <div><span>Лечение</span><b>${shortNum(p?.heal_out ?? 0)}</b></div>
      <div><span>Убил / умер</span><b>${p?.kills ?? 0} / ${p?.deaths ?? 0}</b></div>
      <div><span>Машины</span><b>${Math.round(p?.machine_seconds ?? 0)} с</b></div>
      <div><span>Скрипт-урон</span><b>${shortNum(p?.script_damage ?? 0)}</b></div>
    </div>
    ${
      focus
        ? `<div class="chr-dossier-title">Навыки в бою</div>
           <div class="chr-dossier-skills">
             ${skills
               .map(
                 (s) => `<div class="chr-dskill">
                   <span class="chr-dskill-ico">${skillIconHtml(s.id)}</span>
                   <span class="chr-dskill-name">${esc(s.name || `#${s.id}`)}</span>
                   <span class="chr-dskill-bar"><i style="width:${Math.max(4, (100 * (s.damage || 0)) / maxSkill).toFixed(1)}%"></i></span>
                   <b>${shortNum(s.damage)}</b>
                 </div>`,
               )
               .join("")}
           </div>`
        : loading
          ? `<div class="chr-dossier-loading">загружаю навыки…</div>`
          : ""
    }
    <div class="chr-dossier-hint">Путь игрока подсвечен на карте · время синхронизировано с хроникой.</div>
    <button class="chr-btn chr-btn-ghost chr-dossier-full" data-chr-open="player">Полная таблица игрока →</button>
  </div>`;
}

function downloadStatus(root: HTMLElement, text: string, tone: "ok" | "err" | "" = ""): void {
  const el = root.querySelector<HTMLElement>("#chr-export-status");
  if (!el) return;
  el.textContent = text;
  el.className = `chr-status${tone ? ` ${tone}` : ""}`;
}

interface EventChoice {
  ev: GvgEventRef;
  /** Пусто — весь день, иначе конкретное окно `20:00`/`22:00`. */
  period?: string;
  /** Границы окна по HP строений. */
  span?: GvgWindowSpan;
}

function eventChoices(events: GvgEventRef[]): EventChoice[] {
  return events.flatMap((ev) => {
    const spans = ev.spans?.length
      ? ev.spans
      : (ev.windows?.length ? ev.windows : ev.event ? [ev.event] : []).map((window) => ({
          window,
          start: 0,
          end: 0,
          dragons: 0,
        }));
    return [{ ev }, ...spans.map((span) => ({ ev, period: span.window, span }))];
  });
}

const LAST_CHOICE_KEY = "pwan:chronicle:last-choice";

function readLastChoice(): { date?: string; period?: string } {
  try {
    return JSON.parse(localStorage.getItem(LAST_CHOICE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveLastChoice(c: EventChoice): void {
  try {
    localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify({ date: c.ev.date, period: c.period ?? "" }));
  } catch {
    /* приватный режим — не критично */
  }
}

function choiceHeading(c: EventChoice): string {
  const base = eventHeading(c.ev);
  return c.period ? `${base} · окно ${c.period}` : `${base} · весь день`;
}

export async function renderGvgChronicle(): Promise<PageResult> {
  const events = sortedEvents(await gvgEvents().catch(() => []));
  const choices = eventChoices(events);

  const shell = (content: string): string => `
    <div class="chr-page">
      <header class="chr-hero">
        <div class="chr-hero-main">
          <div class="chr-kicker">PW WARDEN · НОВЫЙ ВЗГЛЯД НА ГВГ</div>
          <h1>Хроника сражения</h1>
          <p class="chr-hero-sub">Живая лента боя: тактическая карта, ритм урона, созвездие игроков и потоки поддержки — синхронно на одном времени.</p>
          <div class="chr-hero-chips" id="chr-head-chips"></div>
        </div>
        <div class="chr-hero-actions">
          <label class="chr-select-label">Событие
            <select id="chr-event" class="chr-select">
              ${choices.map((c, i) => `<option value="${i}">${esc(choiceHeading(c))}${c.ev.dragons ? ` · ${c.ev.dragons} др.` : ""} · ${c.ev.sessions.length} ${c.ev.sessions.length === 1 ? "запись" : "записи"}</option>`).join("")}
            </select>
          </label>
          <div class="chr-export-row">
            <div class="chr-pdf-wrap">
              <button class="chr-btn chr-btn-gold" id="chr-pdf" title="Скачать отчёт в PDF">PDF</button>
              <button class="chr-btn chr-btn-gold chr-pdf-caret" id="chr-pdf-select" title="Выбрать разделы для PDF" aria-expanded="false">▾</button>
              <div class="chr-pdf-panel" id="chr-pdf-panel" hidden>
                <div class="chr-pdf-panel-head">Разделы в PDF</div>
                ${CHRONICLE_SECTIONS.map((s) => `<label class="chr-pdf-opt"><input type="checkbox" data-chr-sec="${s.id}" checked /> ${esc(s.label)}</label>`).join("")}
                <div class="chr-pdf-panel-foot">
                  <button class="chr-btn chr-btn-ghost" id="chr-pdf-all">все</button>
                  <button class="chr-btn chr-btn-ghost" id="chr-pdf-none">ничего</button>
                </div>
              </div>
            </div>
            <button class="chr-btn chr-btn-teal" id="chr-png" title="Скачать постер текущей хроники в PNG">PNG</button>
            <button class="chr-btn chr-btn-ghost" id="chr-md" title="Скачать полный отчёт в Markdown">Markdown</button>
            <button class="chr-btn chr-btn-ghost" id="chr-reload" title="Перечитать данные выбранного события">↻</button>
          </div>
          <div class="chr-status" id="chr-export-status"></div>
        </div>
      </header>
      ${content}
    </div>`;

  const emptyHtml = `<div class="chr-empty-page">
      <div class="chr-empty-art">✦</div>
      <h2>Хроника пока пуста</h2>
      <p>В базе нет ГВГ-событий. Запишите бой или расшифруйте запись — и здесь появится живая история сражения с картой, ритмом и созвездием игроков.</p>
      <button class="chr-btn chr-btn-teal" id="chr-go-summary">Открыть разборы</button>
    </div>`;

  const mainHtml = shell(`
      <div class="chr-transport" id="chr-transport">
        <button class="chr-play" id="chr-play" title="Проиграть хронику">▶</button>
        <div class="chr-transport-time" id="chr-time">00:00 / 00:00</div>
        <div class="chr-transport-line">
          <input type="range" id="chr-seek" min="0" max="1000" step="1" value="0" aria-label="Время боя" />
        </div>
        <label class="chr-speed-label">темп
          <select id="chr-speed" class="chr-select chr-select-sm">
            <option value="1">1×</option>
            <option value="2" selected>2×</option>
            <option value="4">4×</option>
            <option value="8">8×</option>
          </select>
        </label>
        <button class="chr-btn chr-btn-ghost" id="chr-range" title="Диапазон хроники: только бой или вся запись">диапазон: бой</button>
      </div>
      <div id="chr-loading" class="chr-loading"><span></span><b>Собираю хронику боя…</b></div>
      <div id="chr-body" class="chr-body" hidden>
        <div class="chr-drillbar">
          <span class="chr-drillbar-label">ДЕТАЛИЗАЦИЯ</span>
          <div class="chr-drillbar-items">
            <button class="chr-drill-chip" data-chr-open="overview">сводка</button>
            <button class="chr-drill-chip" data-chr-open="players">игроки</button>
            <button class="chr-drill-chip" data-chr-open="clans">кланы</button>
            <button class="chr-drill-chip" data-chr-open="dragons">драконы</button>
            <button class="chr-drill-chip" data-chr-open="heal">лечение</button>
            <button class="chr-drill-chip" data-chr-open="journal">журнал</button>
            <button class="chr-drill-chip" data-chr-open="deaths">смерти</button>
            <button class="chr-drill-chip" data-chr-open="map">карта</button>
            <button class="chr-drill-chip" data-chr-open="structures">строения и машины</button>
          </div>
        </div>
        <section class="chr-kpis-head">
          <div><div class="chr-eyebrow">КЛЮЧЕВЫЕ ПОКАЗАТЕЛИ</div><h2>Сводка боя</h2></div>
          <button class="chr-drill-btn" data-chr-open="overview">Полная таблица →</button>
        </section>
        <section class="chr-kpis" id="chr-kpis"></section>

        <section class="chr-panel chr-rhythm-panel">
          <div class="chr-panel-head">
            <div><div class="chr-eyebrow">БОЕВОЙ ПУЛЬС</div><h2>Ритм урона, лечения и поддержки</h2></div>
            <div class="chr-panel-right">
              <div class="chr-legend">
                <span><i style="background:#ff8a80"></i>урон</span>
                <span><i style="background:#6ee7d0"></i>лечение</span>
                <span><i style="background:#f0ba62"></i>поддержка</span>
                <span><i style="background:#ff7a80;width:2px"></i>смерти</span>
              </div>
              <button class="chr-drill-btn" data-chr-open="rhythm">Таблица ритма →</button>
            </div>
          </div>
          <div class="chr-rhythm-chart" id="chr-rhythm-chart"></div>
          <div class="chr-panel-foot">Кликните или протяните по графику, чтобы перемотать всю хронику — карту, события и таймлайн.</div>
        </section>

        <section class="chr-stage-grid">
          <div class="chr-panel chr-map-panel">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">ТАКТИЧЕСКАЯ СЦЕНА</div><h2>Карта боя</h2></div>
              <div class="chr-map-tools">
                <select id="chr-class" class="chr-select chr-select-sm" title="Показать только один класс"></select>
                <select id="chr-map-player" class="chr-select chr-select-sm" title="Подсветить игрока на карте"></select>
                <label class="chr-check"><input type="checkbox" data-chr-layer="heat" checked /> тепло</label>
                <label class="chr-check"><input type="checkbox" data-chr-layer="tracks" checked /> треки</label>
                <label class="chr-check"><input type="checkbox" data-chr-layer="dragons" checked /> драконы</label>
                <label class="chr-check"><input type="checkbox" data-chr-layer="machines" checked /> машины</label>
                <label class="chr-check"><input type="checkbox" data-chr-layer="deaths" checked /> смерти</label>
              </div>
            </div>
            <div class="chr-drill-row">
              <button class="chr-drill-btn" data-chr-open="map">Таблица карты и треков →</button>
              <button class="chr-drill-btn" data-chr-open="structures">Строения и машины →</button>
            </div>
            <div class="chr-map-stage">
              <canvas id="chr-map" width="1200" height="840"></canvas>
            </div>
            <div class="chr-map-footer">
              <div class="chr-map-status" id="chr-map-status">колесо не требуется: карта уже живёт по времени хроники</div>
              <div class="chr-map-actions">
                <label class="chr-speed-label">мини-видео
                  <select id="chr-video-duration" class="chr-select chr-select-sm">
                    <option value="6">6 с</option>
                    <option value="10" selected>10 с</option>
                    <option value="15">15 с</option>
                    <option value="20">20 с</option>
                  </select>
                </label>
                <button class="chr-btn chr-btn-ghost" id="chr-map-png" title="Сохранить текущий кадр карты в PNG">PNG карты</button>
                <button class="chr-btn chr-btn-gold" id="chr-map-video" title="Записать мини-видео карты в WebM">⏺ Записать видео</button>
              </div>
            </div>
            <div class="chr-class-monitor" id="chr-class-monitor"></div>
            <div class="chr-video-progress"><i id="chr-video-progress"></i></div>
          </div>

          <aside class="chr-panel chr-chronicle-panel">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">ЛЕНТА СОБЫТИЙ</div><h2>Хроника</h2></div>
              <div class="chr-panel-right">
                <span class="chr-chip" id="chr-beats-count">0</span>
                <button class="chr-drill-btn" data-chr-open="beats">Вся лента →</button>
              </div>
            </div>
            <div class="chr-beats" id="chr-beats"></div>
          </aside>
        </section>

        <section class="chr-bottom-grid">
          <div class="chr-panel chr-constellation-panel">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">СОЗВЕЗДИЕ СИЛЫ</div><h2>Игроки как звёзды</h2></div>
              <div class="chr-panel-right">
                <span class="chr-panel-hint">размер звезды — вклад · клик — досье</span>
                <button class="chr-drill-btn" data-chr-open="players">Все игроки →</button>
              </div>
            </div>
            <div class="chr-constellation-wrap">
              <div class="chr-constellation" id="chr-constellation"></div>
              <aside class="chr-dossier-box" id="chr-dossier"></aside>
            </div>
          </div>

          <div class="chr-panel chr-heal-panel">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">ПОТОКИ ПОДДЕРЖКИ</div><h2>Кто держит союзников</h2></div>
              <div class="chr-panel-right">
                <span class="chr-panel-hint" id="chr-heal-total"></span>
                <button class="chr-drill-btn" data-chr-open="heal">Лечение и пары →</button>
              </div>
            </div>
            <div class="chr-healers" id="chr-healers"></div>
          </div>
        </section>

        <section class="chr-panel chr-dragons-panel">
          <div class="chr-panel-head">
            <div><div class="chr-eyebrow">ДРАКОНЬИ ДУЭЛИ</div><h2>За кого сражались</h2></div>
            <div class="chr-panel-right">
              <span class="chr-panel-hint">вклад кланов и главные охотники</span>
              <button class="chr-drill-btn" data-chr-open="dragons">Все драконы →</button>
            </div>
          </div>
          <div class="chr-dragons" id="chr-dragons"></div>
        </section>

        <section class="chr-bottom-grid chr-bottom-grid-last">
          <div class="chr-panel chr-journal-panel" id="chr-journal">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">ПОТОК НАВЫКОВ</div><h2>Журнал как спектр</h2></div>
              <div class="chr-panel-right">
                <span class="chr-panel-hint">топ по сумме и частоте</span>
                <button class="chr-drill-btn" data-chr-open="journal">Весь журнал →</button>
              </div>
            </div>
            <div class="chr-kind-chips" id="chr-kind-chips"></div>
            <div class="chr-journal-list" id="chr-journal-list"></div>
          </div>

          <div class="chr-panel chr-deaths-panel">
            <div class="chr-panel-head">
              <div><div class="chr-eyebrow">ЛЕНТА ПАДЕНИЙ</div><h2>Кто кого выбил</h2></div>
              <div class="chr-panel-right">
                <span class="chr-panel-hint">K/D кланов и последние смерти</span>
                <button class="chr-drill-btn" data-chr-open="deaths">Все смерти →</button>
              </div>
            </div>
            <div id="chr-deaths"></div>
          </div>
        </section>
      </div>
      <div class="chr-modal" id="chr-modal" hidden>
        <div class="chr-modal-backdrop" data-chr-modal-close></div>
        <section class="chr-modal-card" role="dialog" aria-modal="true" aria-labelledby="chr-modal-title">
          <header class="chr-modal-head">
            <div class="chr-modal-titles">
              <div class="chr-eyebrow" id="chr-modal-eyebrow"></div>
              <h2 id="chr-modal-title"></h2>
              <p id="chr-modal-sub"></p>
            </div>
            <div class="chr-modal-tools">
              <input id="chr-modal-search" class="chr-modal-search" type="search" placeholder="Фильтр по строкам…" aria-label="Фильтр по таблицам" />
              <button class="chr-btn chr-btn-ghost" id="chr-modal-csv" title="Сохранить таблицы в CSV">CSV</button>
              <button class="chr-btn chr-btn-ghost" id="chr-modal-md" title="Сохранить таблицы в Markdown">MD</button>
              <button class="chr-btn chr-btn-ghost" id="chr-modal-pdf" title="Сохранить все таблицы раздела в PDF">PDF раздела</button>
              <button class="chr-btn chr-btn-ghost" id="chr-modal-pdf-pick" title="Сохранить только отмеченные таблицы в PDF">PDF выбранных</button>
              <button class="chr-modal-close" data-chr-modal-close title="Закрыть (Esc)">✕</button>
            </div>
          </header>
          <div class="chr-modal-body" id="chr-modal-body"></div>
          <footer class="chr-modal-foot"><span id="chr-modal-count"></span><span>Клик по заголовку столбца сортирует таблицу</span></footer>
        </section>
      </div>`);

  if (!events.length) {
    return {
      html: shell(emptyHtml),
      mount: (root) => {
        root.querySelector<HTMLElement>("#chr-go-summary")?.addEventListener("click", () => {
          location.hash = "#summary";
        });
      },
    };
  }

  return {
    html: mainHtml,
    mount: (root) => {
      const state: ChronicleState = {
        events,
        range: { t0: 0, t1: 1, duration: 1 },
        rangeFull: (() => {
          try {
            return localStorage.getItem("pw-chronicle-range") === "full";
          } catch {
            return false;
          }
        })(),
        beats: [],
        layers: { heat: true, tracks: true, dragons: true, deaths: true, machines: true },
        u: 0,
        speed: 2,
        playing: false,
        raf: 0,
        lastTs: 0,
        lastMapDraw: 0,
        selectedPlayer: null,
        classFilter: "",
        mapZoom: 1,
        mapPanX: 0,
        mapPanY: 0,
        focusLoadingId: null,
        journalKind: "",
        activeBeatId: "",
        recording: false,
        structures: undefined,
        structuresLoading: false,
        structuresPromise: undefined,
        modalKind: null,
        modalJournalPairs: undefined,
        modalMassFilter: undefined,
      };

      const el = <T extends Element>(sel: string): T => root.querySelector<T>(sel)!;
      const mapCanvas = el<HTMLCanvasElement>("#chr-map");
      const body = el<HTMLElement>("#chr-body");
      const loading = el<HTMLElement>("#chr-loading");
      const seek = el<HTMLInputElement>("#chr-seek");
      const playBtn = el<HTMLButtonElement>("#chr-play");
      const timeLabel = el<HTMLElement>("#chr-time");
      const speedSelect = el<HTMLSelectElement>("#chr-speed");
      const eventSelect = el<HTMLSelectElement>("#chr-event");
      const journalRoot = el<HTMLElement>("#chr-journal");
      const constellationRoot = el<HTMLElement>("#chr-constellation");
      const dossierRoot = el<HTMLElement>("#chr-dossier");
      const playerSelect = el<HTMLSelectElement>("#chr-map-player");
      const classSelect = el<HTMLSelectElement>("#chr-class");
      const classMonitor = el<HTMLElement>("#chr-class-monitor");
      const mapStatus = el<HTMLElement>("#chr-map-status");
      const videoBtn = el<HTMLButtonElement>("#chr-map-video");
      const videoDuration = el<HTMLSelectElement>("#chr-video-duration");
      const videoProgress = el<HTMLElement>("#chr-video-progress");
      const modalRoot = el<HTMLElement>("#chr-modal");
      const modalEyebrow = el<HTMLElement>("#chr-modal-eyebrow");
      const modalTitle = el<HTMLElement>("#chr-modal-title");
      const modalSub = el<HTMLElement>("#chr-modal-sub");
      const modalBody = el<HTMLElement>("#chr-modal-body");
      const modalSearch = el<HTMLInputElement>("#chr-modal-search");
      const modalCount = el<HTMLElement>("#chr-modal-count");
      /** Длинные таблицы модального окна с оконной отрисовкой. */
      const vTables = new Map<HTMLTableElement, VTable>();
      const modalCsv = el<HTMLButtonElement>("#chr-modal-csv");
      const modalMd = el<HTMLButtonElement>("#chr-modal-md");
      const modalPdf = el<HTMLButtonElement>("#chr-modal-pdf");
      const modalPdfPick = el<HTMLButtonElement>("#chr-modal-pdf-pick");

      const stopPlayback = () => {
        state.playing = false;
        if (state.raf) cancelAnimationFrame(state.raf);
        state.raf = 0;
        playBtn.textContent = "▶";
      };

      const cutoffNow = (): number => timeAtU(state.range, state.u);

      const updateRhythmPlayhead = () => {
        const line = root.querySelector<SVGLineElement>("#chr-rhythm-playhead");
        if (!line) return;
        const x = RHYTHM_PAD_L + state.u * (RHYTHM_W - RHYTHM_PAD_L - RHYTHM_PAD_R);
        line.setAttribute("x1", x.toFixed(1));
        line.setAttribute("x2", x.toFixed(1));
      };

      const updateActiveBeat = () => {
        if (!state.beats.length) return;
        const t = cutoffNow();
        let best = state.beats[0];
        let bestDist = Math.abs(best.t - t);
        for (const b of state.beats) {
          const d = Math.abs(b.t - t);
          if (d < bestDist) {
            best = b;
            bestDist = d;
          }
        }
        if (best.id === state.activeBeatId) return;
        state.activeBeatId = best.id;
        root.querySelectorAll<HTMLElement>("[data-chr-beat]").forEach((node) => {
          const on = node.dataset.chrBeat === best.id;
          node.classList.toggle("on", on);
          if (on) {
            const box = el<HTMLElement>("#chr-beats");
            const nb = node.getBoundingClientRect();
            const bb = box.getBoundingClientRect();
            if (nb.top < bb.top || nb.bottom > bb.bottom) {
              box.scrollTop += nb.top - bb.top - bb.height / 2 + nb.height / 2;
            }
          }
        });
      };

      const drawMapNow = () => {
        if (!state.data) return;
        const map = mapForClass();
        if (!map) return;
        drawChronicleMap(mapCanvas, map, {
          cutoff: cutoffNow(),
          range: state.range,
          title: eventHeading(state.data.event),
          selectedPlayer: state.selectedPlayer,
          layers: state.layers,
          zoom: state.mapZoom,
          panX: state.mapPanX,
          panY: state.mapPanY,
        });
      };
      const onBgReady = () => drawMapNow();
      window.addEventListener("chr-map-bg-ready", onBgReady);
      // Картинка могла загрузиться ещё до монтирования страницы — тогда события не будет.
      if (mapBackgroundReady()) drawMapNow();

      // Карта: колесо приближает, перетаскивание сдвигает, двойной клик сбрасывает.
      mapCanvas.addEventListener(
        "wheel",
        (e) => {
          if (!state.data) return;
          e.preventDefault();
          const next = state.mapZoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2);
          state.mapZoom = Math.max(1, Math.min(6, next));
          if (state.mapZoom === 1) {
            state.mapPanX = 0;
            state.mapPanY = 0;
          }
          drawMapNow();
        },
        { passive: false },
      );
      let mapDrag: { x: number; y: number; px: number; py: number } | null = null;
      mapCanvas.addEventListener("pointerdown", (e) => {
        if (state.mapZoom <= 1) return;
        mapDrag = { x: e.clientX, y: e.clientY, px: state.mapPanX, py: state.mapPanY };
        mapCanvas.setPointerCapture(e.pointerId);
      });
      mapCanvas.addEventListener("pointermove", (e) => {
        if (!mapDrag) return;
        const rect = mapCanvas.getBoundingClientRect();
        const k = rect.width ? mapCanvas.width / rect.width : 1;
        state.mapPanX = mapDrag.px + (e.clientX - mapDrag.x) * k;
        state.mapPanY = mapDrag.py + (e.clientY - mapDrag.y) * k;
        drawMapNow();
      });
      const endMapDrag = () => {
        mapDrag = null;
      };
      mapCanvas.addEventListener("pointerup", endMapDrag);
      mapCanvas.addEventListener("pointercancel", endMapDrag);
      mapCanvas.addEventListener("dblclick", () => {
        state.mapZoom = 1;
        state.mapPanX = 0;
        state.mapPanY = 0;
        drawMapNow();
      });

      const updateTimeUi = () => {
        seek.value = String(Math.round(state.u * 1000));
        const cur = state.u * state.range.duration;
        timeLabel.textContent = `${fmtClock(cur)} / ${fmtClock(state.range.duration)}`;
        updateRhythmPlayhead();
        updateActiveBeat();
      };

      const updateAllTimeUi = () => {
        updateTimeUi();
        drawMapNow();
        updateMapMeta();
      };

      const updateMapMeta = () => {
        if (!state.data) return;
        const selected = state.data.map.tracks.find((t) => t.id === state.selectedPlayer);
        const parts = [
          selected ? `в фокусе: ${selected.nick || `#${selected.id}`}` : "все игроки на карте",
          state.classFilter ? `класс: ${state.classFilter}` : "",
          `точек ${state.data.map.points ?? 0}`,
          `драконов ${state.data.map.dragons?.length ?? 0}`,
        ].filter(Boolean);
        mapStatus.textContent = parts.join(" · ");
      };

      const tick = (ts: number) => {
        if (!state.playing) return;
        if (!state.lastTs) state.lastTs = ts;
        const dt = Math.min(0.12, (ts - state.lastTs) / 1000);
        state.lastTs = ts;
        // ×1 — реальное время боя; ×2/×4/×8 ускоряют его.
        const baseSec = Math.max(1, state.range.duration);
        state.u = Math.min(1, state.u + (dt * state.speed) / baseSec);
        updateTimeUi();
        if (ts - state.lastMapDraw >= 32) {
          state.lastMapDraw = ts;
          drawMapNow();
        }
        if (state.u >= 1) {
          stopPlayback();
          drawMapNow();
          return;
        }
        state.raf = requestAnimationFrame(tick);
      };

      const startPlayback = () => {
        if (!state.data) return;
        if (state.u >= 1) state.u = 0;
        state.playing = true;
        state.lastTs = 0;
        state.lastMapDraw = 0;
        playBtn.textContent = "⏸";
        state.raf = requestAnimationFrame(tick);
      };

      const togglePlayback = () => {
        if (state.recording) return;
        if (state.playing) {
          stopPlayback();
        } else {
          startPlayback();
        }
      };

      /** Классы, встречающиеся в событии. */
      function classesOf(data: ChronicleData): string[] {
        const set = new Set<string>();
        for (const p of data.players.players) if (p.class) set.add(p.class);
        for (const t of data.map.tracks) if (t.class) set.add(t.class);
        return [...set].sort((a, b) => a.localeCompare(b, "ru"));
      }

      /** Карта только с треками выбранного класса. */
      let filteredMap: { src: GvgMap; cls: string; map: GvgMap } | undefined;
      function mapForClass(): GvgMap | undefined {
        if (!state.data) return undefined;
        if (!state.classFilter) return state.data.map;
        if (filteredMap && filteredMap.src === state.data.map && filteredMap.cls === state.classFilter) {
          return filteredMap.map;
        }
        const map: GvgMap = {
          ...state.data.map,
          tracks: state.data.map.tracks.filter((t) => t.class === state.classFilter),
        };
        filteredMap = { src: state.data.map, cls: state.classFilter, map };
        return map;
      }

      function renderClassSelect(): void {
        if (!state.data) return;
        const classes = classesOf(state.data);
        if (state.classFilter && !classes.includes(state.classFilter)) state.classFilter = "";
        classSelect.innerHTML =
          `<option value="">все классы</option>` +
          classes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
        classSelect.value = state.classFilter;
      }

      function renderPlayerSelect(): void {
        if (!state.data) return;
        const trackPlayers = (mapForClass()?.tracks ?? [])
          .slice()
          .sort((a, b) => b.points.length - a.points.length || a.nick.localeCompare(b.nick, "ru"));
        const seen = new Set<number>();
        const opts = [`<option value="">все игроки</option>`];
        for (const t of trackPlayers) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          opts.push(
            `<option value="${t.id}">${esc(t.nick || `#${t.id}`)}${t.guild ? ` · ${esc(t.guild)}` : ""}</option>`,
          );
        }
        playerSelect.innerHTML = opts.join("");
        playerSelect.value = state.selectedPlayer == null ? "" : String(state.selectedPlayer);
      }

      /** Сводка по выбранному классу: игроки, урон, лечение, K/D и топ-5. */
      function renderClassMonitor(): void {
        if (!state.data) return;
        const list = state.classFilter
          ? state.data.players.players.filter((p) => p.class === state.classFilter)
          : state.data.players.players;
        const sum = (f: (p: PlayerSummary) => number) =>
          list.reduce((n, p) => n + (Number(f(p)) || 0), 0);
        const top = list
          .slice()
          .sort((a, b) => b.damage_out - a.damage_out)
          .slice(0, 5);
        const chip = (k: string, v: string) =>
          `<span class="chr-cm-chip"><span>${k}</span><b>${v}</b></span>`;
        classMonitor.innerHTML = [
          chip("класс", state.classFilter ? esc(state.classFilter) : "все"),
          chip("игроков", String(list.length)),
          chip("урон", shortNum(sum((p) => p.damage_out))),
          chip("лечение", shortNum(sum((p) => p.heal_out))),
          chip("убил / умер", `${sum((p) => p.kills)} / ${sum((p) => p.deaths)}`),
          top.length
            ? `<span class="chr-cm-top">${top
                .map(
                  (p) =>
                    `<span class="chr-cm-chip">${esc(p.nick || `#${p.id}`)}<b>${shortNum(p.damage_out)}</b></span>`,
                )
                .join("")}</span>`
            : "",
        ].join("");
      }

      const renderConstellation = () => {
        if (!state.data) return;
        const list = constellationPlayers(state.data, state.classFilter);
        constellationRoot.innerHTML = constellationSvg(list, state.selectedPlayer);
      };

      const renderDossier = () => {
        if (!state.data) return;
        dossierRoot.innerHTML = dossierHtml(
          state.data,
          state.selectedPlayer,
          state.focus,
          state.focusLoadingId === state.selectedPlayer,
        );
      };

      const ensureFocus = (id: number) => {
        if (!state.data) return;
        const ev = state.data.event;
        const key = focusCacheKey(ev, id);
        const cached = focusCache.get(key);
        if (cached) {
          if (state.selectedPlayer === id) state.focus = cached;
          if (state.modalKind === "player" && state.selectedPlayer === id) {
            state.focus = cached;
            state.focusLoadingId = null;
            renderModal();
          }
          return;
        }
        let task = focusPending.get(key);
        if (!task) {
          task = gvgFocus(ev.sessions, id, ev.event || undefined, ev.date || undefined)
            .then((f) => {
              focusCache.set(key, f);
              return f;
            })
            .finally(() => {
              focusPending.delete(key);
            });
          focusPending.set(key, task);
        }
        if (state.selectedPlayer === id) {
          state.focusLoadingId = id;
          renderDossier();
        }
        if (state.modalKind === "player" && state.selectedPlayer === id) {
          state.focusLoadingId = id;
          renderModal();
        }
        void task
          .then((f) => {
            if (state.selectedPlayer === id) {
              state.focus = f;
              state.focusLoadingId = null;
              renderDossier();
            }
            if (state.modalKind === "player" && state.selectedPlayer === id) {
              state.focus = f;
              state.focusLoadingId = null;
              renderModal();
            }
          })
          .catch(() => {
            if (state.selectedPlayer === id) {
              state.focusLoadingId = null;
              renderDossier();
            }
            if (state.modalKind === "player" && state.selectedPlayer === id) {
              state.focusLoadingId = null;
              renderModal();
            }
          });
      };

      const selectPlayer = (id: number | null) => {
        if (!state.data) return;
        if (state.selectedPlayer === id) return;
        state.selectedPlayer = id;
        state.focus = undefined;
        state.focusLoadingId = null;
        playerSelect.value = id == null ? "" : String(id);
        if (id != null) {
          const cached = focusCache.get(focusCacheKey(state.data.event, id));
          if (cached) state.focus = cached;
        }
        renderConstellation();
        renderDossier();
        drawMapNow();
        updateMapMeta();
        if (id != null) {
          if (state.focus) {
            renderDossier();
          } else {
            state.focusLoadingId = id;
            renderDossier();
            ensureFocus(id);
          }
        }
      };

      const drillContext = (): ChronicleDrillContext => ({
        data: state.data!,
        range: state.range,
        rhythm: state.rhythm,
        beats: state.beats,
        structures: state.structures,
        structuresLoading: state.structuresLoading,
        selectedPlayer: state.selectedPlayer,
        focus: state.focus,
        focusLoading: state.focusLoadingId === state.selectedPlayer,
        journalPairs: state.modalJournalPairs,
        massFilter: state.modalMassFilter,
      });

      /** Включить оконную отрисовку в длинных таблицах модального окна. */
      const setupModalTables = () => {
        vTables.clear();
        modalBody.querySelectorAll<HTMLTableElement>("table.chr-table").forEach((table) => {
          const wrap = table.closest<HTMLElement>(".chr-table-wrap");
          if (!wrap) return;
          const v = virtualizeTable(table, wrap);
          if (v) vTables.set(table, v);
        });
      };

      const applyModalFilter = () => {
        const q = modalSearch.value.trim().toLowerCase();
        let visible = 0;
        let totalRows = 0;
        modalBody.querySelectorAll<HTMLTableElement>("table.chr-table").forEach((table) => {
          const v = vTables.get(table);
          if (v) {
            v.filter(q);
            visible += v.shown;
            totalRows += v.total;
            return;
          }
          table.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((tr) => {
            const hit = !q || (tr.textContent || "").toLowerCase().includes(q);
            tr.hidden = !hit;
            if (hit) visible++;
            totalRows++;
          });
        });
        modalCount.textContent = q
          ? `Показано строк: ${visible} из ${totalRows}`
          : `Строк в таблицах: ${totalRows}`;
      };

      const renderModal = () => {
        if (!state.data || !state.modalKind) return;
        const ctx = drillContext();
        const meta = drillMeta(state.modalKind, ctx);
        modalEyebrow.textContent = meta.eyebrow;
        modalTitle.textContent = meta.title;
        modalSub.textContent = meta.sub;
        modalBody.innerHTML = renderDrill(state.modalKind, ctx);
        setupModalTables();
        applyModalFilter();
      };

      const closeModal = () => {
        if (modalRoot.hidden) return;
        modalRoot.hidden = true;
        state.modalKind = null;
        state.modalJournalPairs = undefined;
        state.modalMassFilter = undefined;
        state.structuresLoading = false;
        document.body.classList.remove("chr-modal-open");
      };

      const ensureStructures = (): Promise<StructuresReport | undefined> => {
        if (!state.data) return Promise.resolve(undefined);
        if (state.structures) return Promise.resolve(state.structures);
        const data = state.data;
        const key = eventCacheKey(data.event, state.period);
        let task = structuresCache.get(key);
        if (!task) {
          task = gvgStructuresMany(data.event.sessions, state.period || undefined, data.event.date || undefined)
            .catch(() => emptyStructures());
          structuresCache.set(key, task);
        }
        if (!state.structuresPromise || state.structuresPromise !== task) {
          state.structuresPromise = task;
          state.structuresLoading = true;
          void task
            .then((report) => {
              if (state.data === data) {
                state.structures = report;
                state.structuresLoading = false;
                if (state.modalKind === "structures") renderModal();
              }
            })
            .catch(() => {
              if (state.data === data) {
                state.structuresLoading = false;
                if (state.modalKind === "structures") renderModal();
              }
            });
        }
        return task;
      };

      const loadJournalPairs = (kind: string, skill: number, label: string) => {
        if (!state.data) return;
        const key = `${eventCacheKey(state.data.event)}::${kind}::${skill}`;
        const cached = journalPairsCache.get(key);
        if (cached) {
          state.modalJournalPairs = { kind, skill, label, data: cached };
          renderModal();
          return;
        }
        state.modalJournalPairs = { kind, skill, label, loading: true };
        renderModal();
        void gvgJournalPairs(state.data.event.sessions, kind, skill, state.data.event.event || undefined, state.data.event.date || undefined)
          .then((res) => {
            journalPairsCache.set(key, res);
            if (state.modalJournalPairs?.kind === kind && state.modalJournalPairs.skill === skill) {
              state.modalJournalPairs = { kind, skill, label, data: res };
              renderModal();
            }
          })
          .catch((e) => {
            if (state.modalJournalPairs?.kind === kind && state.modalJournalPairs.skill === skill) {
              state.modalJournalPairs = { kind, skill, label, error: String(e) };
              renderModal();
            }
          });
      };

      const exportModalCsv = () => {
        if (!state.data || !state.modalKind) return;
        const lines: string[] = [];
        const quote = (s: string) => `"${s.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
        modalBody.querySelectorAll<HTMLTableElement>("table.chr-table").forEach((table, ti) => {
          if (ti) lines.push("");
          const vt = vTables.get(table);
          if (vt) {
            const head = table.querySelector("thead tr");
            if (head) {
              lines.push(
                Array.from(head.querySelectorAll("th"))
                  .map((th) => quote((th.textContent || "").replace("⇅", "").replace(/\s+/g, " ").trim()))
                  .join(";"),
              );
            }
            for (const row of vt.rows()) {
              if (row.cells.length) lines.push(row.cells.map(quote).join(";"));
            }
            return;
          }
          table.querySelectorAll("tr").forEach((tr) => {
            const cells = Array.from(tr.querySelectorAll("th,td"))
              .filter((cell) => !(cell as HTMLElement).hidden && (cell as HTMLElement).style.display !== "none")
              .map((cell) => quote((cell.textContent || "").replace(/\s+/g, " ").trim()));
            if (cells.length) lines.push(cells.join(";"));
          });
        });
        if (!lines.length) return;
        const name = `${chronicleStem(state.data.event)}_${state.modalKind}`;
        void saveTextFile("\uFEFF" + lines.join("\n"), name, "csv")
          .then((path) => {
            modalCsv.textContent = path ? "CSV ✓" : "CSV";
          })
          .catch(() => {
            modalCsv.textContent = "CSV";
          });
      };

      const modalStem = () => `${chronicleStem(state.data!.event)}_${state.modalKind}`;

      /** Содержимое модального окна как Markdown: заголовки секций и таблицы. */
      const modalMarkdown = (): string => {
        const lines: string[] = [`# ${modalTitle.textContent || "Таблица"}`, ""];
        const sub = modalSub.textContent?.trim();
        if (sub) lines.push(`_${sub}_`, "");
        modalBody.querySelectorAll<HTMLElement>(".chr-table-title, table.chr-table").forEach((node) => {
          if (node.matches(".chr-table-title")) {
            lines.push(`## ${(node.textContent || "").replace(/\s+/g, " ").trim()}`, "");
            return;
          }
          const table = node as HTMLTableElement;
          const vt = vTables.get(table);
          if (vt) {
            if (!vt.shown) return;
            const headTr = table.querySelector<HTMLTableRowElement>("thead tr");
            const head = headTr
              ? Array.from(headTr.cells).map((c) =>
                  (c.textContent || "").replace("⇅", "").replace(/\s+/g, " ").trim(),
                )
              : [];
            if (head.length) {
              lines.push(`| ${head.join(" | ")} |`);
              lines.push(`| ${head.map(() => "---").join(" | ")} |`);
            }
            for (const row of vt.rows()) {
              if (row.cells.length) lines.push(`| ${row.cells.join(" | ")} |`);
            }
            lines.push("");
            return;
          }
          const rows = Array.from(table.rows).filter((tr) => !tr.hidden);
          if (!rows.length) return;
          const cells = (tr: HTMLTableRowElement) =>
            Array.from(tr.cells)
              .filter((c) => !c.hidden)
              .map((c) => (c.textContent || "").replace(/\s+/g, " ").trim());
          const head = cells(rows[0]);
          if (head.length) {
            lines.push(`| ${head.join(" | ")} |`);
            lines.push(`| ${head.map(() => "---").join(" | ")} |`);
          }
          for (const tr of rows.slice(1)) {
            const cs = cells(tr);
            if (cs.length) lines.push(`| ${cs.join(" | ")} |`);
          }
          lines.push("");
        });
        return lines.join("\n");
      };

      const exportModalMd = () => {
        if (!state.data || !state.modalKind) return;
        void saveTextFile(modalMarkdown(), modalStem(), "md")
          .then((path) => {
            modalMd.textContent = path ? "MD ✓" : "MD";
          })
          .catch(() => {
            modalMd.textContent = "MD";
          });
      };

      const exportModalPdf = () => {
        if (!state.data || !state.modalKind) return;
        const title = modalTitle.textContent || "Таблица";
        // В PDF должны попасть все строки, а не только окно прокрутки.
        const expandedNow: VTable[] = [];
        vTables.forEach((v) => {
          if (!v.expanded) {
            v.expand();
            expandedNow.push(v);
          }
        });
        // Кнопки «PDF» у таблиц в отчёт не попадают.
        const clone = modalBody.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".chr-table-tools").forEach((x) => x.remove());
        const body = clone.innerHTML.replace(/ hidden/g, ' style="display:none"');
        expandedNow.forEach((v) => v.collapse());
        void saveHtmlPdf(
          buildTablePrintHtml(title, modalSub.textContent || "", body, "Сформировано PW Warden"),
          modalStem(),
        )
          .then((path) => {
            modalPdf.textContent = path ? "PDF ✓" : "PDF";
          })
          .catch(() => {
            modalPdf.textContent = "PDF";
          });
      };

      // PDF по нескольким отмеченным таблицам одним файлом.
      modalPdfPick.addEventListener("click", () => {
        if (!state.data || !state.modalKind) return;
        const blocks = Array.from(modalBody.querySelectorAll<HTMLElement>(".chr-table-block")).filter(
          (b) => b.querySelector<HTMLInputElement>("[data-chr-table-pick]")?.checked,
        );
        if (!blocks.length) {
          modalPdfPick.textContent = "выбери таблицы";
          window.setTimeout(() => (modalPdfPick.textContent = "PDF выбранных"), 1500);
          return;
        }
        const expandedNow: VTable[] = [];
        const parts: string[] = [];
        blocks.forEach((block, i) => {
          const table = block.querySelector<HTMLTableElement>("table.chr-table");
          if (!table) return;
          const vt = vTables.get(table);
          if (vt && !vt.expanded) {
            vt.expand();
            expandedNow.push(vt);
          }
          const title =
            block.closest(".chr-drill-section")?.querySelector(".chr-table-title b")?.textContent?.trim() ||
            `Таблица ${i + 1}`;
          parts.push(`<div class="chr-table-title"><b>${esc(title)}</b></div>${table.outerHTML}`);
        });
        expandedNow.forEach((v) => v.collapse());
        void saveHtmlPdf(
          buildTablePrintHtml(
            modalTitle.textContent || "Таблица",
            modalSub.textContent || "",
            parts.join(""),
            "Сформировано PW Warden",
          ),
          `${modalStem()}_выбранные`,
        )
          .then((path) => {
            modalPdfPick.textContent = path ? "PDF ✓" : "PDF выбранных";
          })
          .catch(() => {
            modalPdfPick.textContent = "PDF выбранных";
          });
      });

      // PDF по одной таблице: кнопка в блоке каждой таблицы.
      modalBody.addEventListener("click", (ev) => {
        const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-chr-table-pdf]");
        if (!btn) return;
        const block = btn.closest(".chr-table-block");
        const table = block?.querySelector<HTMLTableElement>("table.chr-table");
        if (!block || !table) return;
        const vt = vTables.get(table);
        const wasExpanded = vt?.expanded;
        if (vt && !vt.expanded) vt.expand();
        // Подпись — заголовок раздела, а если таблиц несколько, то с номером.
        const section = block.closest(".chr-drill-section");
        const sectionTitle = section?.querySelector(".chr-table-title b")?.textContent?.trim() || "";
        const inSection: Element[] = section ? Array.from(section.querySelectorAll(".chr-table-block")) : [];
        const n = inSection.indexOf(block as HTMLElement) + 1;
        const title = sectionTitle
          ? `${sectionTitle}${inSection.length > 1 ? ` · таблица ${n}` : ""}`
          : modalTitle.textContent || "Таблица";
        const html = buildTablePrintHtml(title, modalSub.textContent || "", table.outerHTML, "Сформировано PW Warden");
        if (vt && !wasExpanded) vt.collapse();
        const idx = Array.from(modalBody.querySelectorAll(".chr-table-block")).indexOf(block as HTMLElement) + 1;
        void saveHtmlPdf(html, `${modalStem()}_таблица_${idx}`);
      });

      const openModal = (kind: ChronicleDrillKind) => {
        if (!state.data) return;
        state.modalKind = kind;
        state.modalJournalPairs = undefined;
        modalSearch.value = "";
        modalCsv.textContent = "CSV";
        modalMd.textContent = "MD";
        modalPdf.textContent = "PDF раздела";
        modalPdfPick.textContent = "PDF выбранных";
        modalRoot.hidden = false;
        document.body.classList.add("chr-modal-open");
        if (kind === "structures") {
          void ensureStructures();
        }
        if (kind === "player" && state.selectedPlayer != null && !state.focus) {
          ensureFocus(state.selectedPlayer);
        }
        renderModal();
      };

      const renderJournal = () => {
        if (!state.data) return;
        const kinds = state.data.journal.kinds ?? [];
        const chips = [`<button class="chr-kind-chip${state.journalKind === "" ? " on" : ""}" data-chr-kind="">все</button>`]
          .concat(
            kinds.map(
              (k) =>
                `<button class="chr-kind-chip${state.journalKind === k ? " on" : ""}" data-chr-kind="${esc(k)}" style="--c:${journalKindColor(k)}">${esc(k)}</button>`,
            ),
          )
          .join("");
        el<HTMLElement>("#chr-kind-chips").innerHTML = chips;
        el<HTMLElement>("#chr-journal-list").innerHTML = journalRowsHtml(
          state.data.journal.rows ?? [],
          state.journalKind,
        );
      };

      const applyData = (data: ChronicleData, span?: GvgWindowSpan) => {
        closeModal();
        state.data = data;
        state.span = span;
        const r = chronicleRange(data);
        const full = state.rangeFull === true;
        const base = span && span.end > span.start
          ? { t0: span.start, t1: span.end, duration: span.end - span.start }
          : full
            ? mapRange(data.map)
            : r;
        // Окно события тоже обрезаем по последнему боевому событию.
        const end = !full && r.t1 > base.t0 + 5 ? Math.min(base.t1, r.t1) : base.t1;
        state.range = { t0: base.t0, t1: end, duration: end - base.t0 };
        state.rhythm = buildChronicleRhythm(data, state.range);
        state.beats = buildChronicleBeats(data, state.range);
        state.kpis = chronicleKpis(data);
        state.u = 0;
        state.selectedPlayer = null;
        state.mapZoom = 1;
        state.mapPanX = 0;
        state.mapPanY = 0;
        state.focus = undefined;
        state.focusLoadingId = null;
        state.journalKind = "";
        state.activeBeatId = "";
        state.structures = undefined;
        state.structuresPromise = undefined;
        state.structuresLoading = false;
        state.modalKind = null;
        state.modalJournalPairs = undefined;
        stopPlayback();

        el<HTMLElement>("#chr-head-chips").innerHTML = eventChipsHtml(data);
        el<HTMLElement>("#chr-kpis").innerHTML = kpiCardsHtml(state.kpis, data);
        el<HTMLElement>("#chr-rhythm-chart").innerHTML = rhythmSvg(state.rhythm);
        el<HTMLElement>("#chr-beats").innerHTML = beatsHtml(state.beats, state.range);
        el<HTMLElement>("#chr-beats-count").textContent = String(state.beats.length);
        el<HTMLElement>("#chr-heal-total").textContent = `всего лечения ${shortNum(data.heal.total_heal)} · применений 85: ${exactNum(data.heal.total_casts)}`;
        el<HTMLElement>("#chr-healers").innerHTML = healerCardsHtml(
          chronicleHealers(data),
          data.heal.total_heal || 0,
        );
        el<HTMLElement>("#chr-dragons").innerHTML = dragonsHtml(data);
        el<HTMLElement>("#chr-deaths").innerHTML = deathsHtml(data, state.range);
        renderJournal();

        // Игроки в селекте карты: сначала заметные, затем остальные треки.
        renderClassSelect();
        renderPlayerSelect();
        renderClassMonitor();

        renderConstellation();
        renderDossier();

        loading.hidden = true;
        body.hidden = false;
        updateAllTimeUi();
        // Строения и машины догружаем в фоне, чтобы не задерживать первый экран.
        const dataRef = data;
        window.setTimeout(() => {
          if (!root.isConnected || state.data !== dataRef || state.modalKind === "structures") return;
          void ensureStructures();
        }, 900);
      };

      const loadEvent = async (index: number, force = false) => {
        const choice = choices[index];
        const ev = choice?.ev;
        if (!ev) return;
        saveLastChoice(choice);
        state.period = choice.period;
        stopPlayback();
        closeModal();
        if (!force) {
          // Уже собранное показываем сразу, без «пересборки» и спиннера.
          const cached = chronicleCache.get(eventCacheKey(ev, choice.period));
          if (cached) {
            applyData(cached, choice.span);
            return;
          }
        }
        state.structures = undefined;
        state.structuresPromise = undefined;
        state.structuresLoading = false;
        body.hidden = true;
        loading.hidden = false;
        loading.innerHTML = `<span></span><b>Собираю хронику: ${esc(choiceHeading(choice))}…</b>`;
        downloadStatus(root, "");
        mapStatus.textContent = "";
        try {
          const data = await loadChronicleData(ev, force, choice.period);
          if (!root.isConnected) return;
          applyData(data, choice.span);
        } catch (e) {
          loading.innerHTML = `<b>Не удалось собрать хронику</b><span>${esc(String(e))}</span>`;
        }
      };

      // Детализация: кнопки-таблицы в панелях и модальное окно.
      // PDF делается только внутри открытого раздела (кнопка в окне).
      root.addEventListener("click", (e) => {
        const opener = (e.target as HTMLElement).closest<HTMLElement>("[data-chr-open]");
        if (!opener || !state.data) return;
        e.preventDefault();
        openModal(opener.dataset.chrOpen as ChronicleDrillKind);
      });
      const sortTableByColumn = (th: HTMLElement) => {
        const table = th.closest<HTMLTableElement>("table.chr-table");
        const tbody = table?.tBodies[0];
        if (!table || !tbody) return;
        const idx = Number(th.dataset.chrSort);
        if (!Number.isFinite(idx)) return;
        const dir = th.dataset.dir === "asc" ? "desc" : "asc";
        table.querySelectorAll<HTMLElement>("th[data-chr-sort]").forEach((node) => {
          if (node !== th) delete node.dataset.dir;
        });
        th.dataset.dir = dir;
        const vt = vTables.get(table);
        if (vt) {
          vt.sort(idx, dir === "asc" ? 1 : -1);
          return;
        }
        const rows = Array.from(tbody.rows);
        const valueOf = (tr: HTMLTableRowElement) => (tr.cells[idx]?.textContent || "").replace(/\s+/g, " ").trim();
        const numeric = rows.every((tr) => /^-?[\d\s\u00a0]+([.,]\d+)?%?$/.test(valueOf(tr)));
        const parse = (s: string) => Number(s.replace(/[\s\u00a0%]/g, "").replace(",", "."));
        rows.sort((a, b) => {
          const av = valueOf(a);
          const bv = valueOf(b);
          const cmp = numeric ? parse(av) - parse(bv) : av.localeCompare(bv, "ru");
          return dir === "asc" ? cmp : -cmp;
        });
        rows.forEach((tr) => tbody.appendChild(tr));
        applyModalFilter();
      };
      modalRoot.addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        if (target.closest("[data-chr-modal-close]")) {
          closeModal();
          return;
        }
        const th = target.closest<HTMLElement>("th[data-chr-sort]");
        if (th) {
          sortTableByColumn(th);
          return;
        }
        const pick = target.closest<HTMLElement>("[data-chr-pick-player]");
        if (pick) {
          const id = Number(pick.dataset.chrPickPlayer);
          if (Number.isFinite(id) && id > 0) {
            // Остаёмся в модальном окне и открываем полное досье игрока:
            // закрытие окна выглядело так, будто ничего не произошло.
            if (state.selectedPlayer !== id) selectPlayer(id);
            state.modalKind = "player";
            if (!state.focus) ensureFocus(id);
            renderModal();
          }
          return;
        }
        const pairBtn = target.closest<HTMLElement>("[data-chr-journal-pair]");
        if (pairBtn && state.data) {
          const [kind, skillRaw] = (pairBtn.dataset.chrJournalPair || "").split("|");
          const skill = Number(skillRaw);
          if (kind && Number.isFinite(skill)) {
            const row = state.data.journal.rows.find((r) => r.kind === kind && r.skill === skill);
            loadJournalPairs(kind, skill, row?.skill_name || `Навык #${skill}`);
          }
        }
      });
      modalSearch.addEventListener("input", applyModalFilter);
      // Фильтры таблиц массовых навыков: перерисовываем детализацию.
      modalRoot.addEventListener("change", (e) => {
        const target = e.target as HTMLElement;
        if (!target.closest("[data-chr-mass-filter]")) return;
        const dragon = modalBody.querySelector<HTMLInputElement>("[data-chr-mass-dragon]");
        const clan = modalBody.querySelector<HTMLSelectElement>("[data-chr-mass-clan]");
        const cls = modalBody.querySelector<HTMLSelectElement>("[data-chr-mass-class]");
        state.modalMassFilter = {
          dragonOnly: dragon?.checked ?? false,
          clan: clan?.value ?? "",
          class: cls?.value ?? "",
        };
        renderModal();
      });
      modalCsv.addEventListener("click", exportModalCsv);
      modalMd.addEventListener("click", exportModalMd);
      modalPdf.addEventListener("click", exportModalPdf);
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !modalRoot.hidden) {
          closeModal();
          return;
        }
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName ?? "";
        if (["INPUT", "SELECT", "TEXTAREA"].includes(tag) || target?.isContentEditable) return;
        // Пробел — играть/пауза, стрелки — ±5 секунд боя.
        if (e.code === "Space") {
          e.preventDefault();
          togglePlayback();
        } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const step = 5 / Math.max(1, state.range.duration);
          state.u = Math.min(1, Math.max(0, state.u + (e.key === "ArrowLeft" ? -step : step)));
          updateAllTimeUi();
        }
      };
      document.addEventListener("keydown", onKey);

      // Транспорт.
      playBtn.addEventListener("click", togglePlayback);
      seek.addEventListener("input", () => {
        stopPlayback();
        state.u = Math.min(1, Math.max(0, Number(seek.value) / 1000));
        updateAllTimeUi();
      });
      speedSelect.addEventListener("change", () => {
        state.speed = Number(speedSelect.value) || 1;
      });
      state.speed = Number(speedSelect.value) || 2;

      // Диапазон: только бой (по последнему боевому событию) или вся запись.
      const rangeBtn = el<HTMLButtonElement>("#chr-range");
      const syncRangeBtn = () => {
        rangeBtn.textContent = state.rangeFull ? "диапазон: вся запись" : "диапазон: бой";
      };
      syncRangeBtn();
      rangeBtn.addEventListener("click", () => {
        state.rangeFull = !state.rangeFull;
        try {
          localStorage.setItem("pw-chronicle-range", state.rangeFull ? "full" : "fight");
        } catch {
          /* приватный режим — не критично */
        }
        syncRangeBtn();
        if (state.data) applyData(state.data, state.span);
      });

      // Перемотка по графику ритма.
      const rhythmChart = el<HTMLElement>("#chr-rhythm-chart");
      const seekFromPointer = (clientX: number) => {
        const rect = rhythmChart.getBoundingClientRect();
        if (!rect.width) return;
        stopPlayback();
        state.u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        updateAllTimeUi();
      };
      let rhythmDrag = false;
      rhythmChart.addEventListener("pointerdown", (e) => {
        rhythmDrag = true;
        rhythmChart.setPointerCapture(e.pointerId);
        seekFromPointer(e.clientX);
      });
      rhythmChart.addEventListener("pointermove", (e) => {
        if (rhythmDrag) seekFromPointer(e.clientX);
      });
      const endRhythmDrag = () => {
        rhythmDrag = false;
      };
      rhythmChart.addEventListener("pointerup", endRhythmDrag);
      rhythmChart.addEventListener("pointercancel", endRhythmDrag);

      // Лента событий.
      el<HTMLElement>("#chr-beats").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-chr-u]");
        if (!btn) return;
        stopPlayback();
        state.u = Math.min(1, Math.max(0, Number(btn.dataset.chrU) || 0));
        updateAllTimeUi();
      });

      // Карта: слои и выбор игрока.
      root.querySelectorAll<HTMLInputElement>("[data-chr-layer]").forEach((cb) => {
        cb.checked = state.layers[cb.dataset.chrLayer as keyof ChronicleMapLayers];
        cb.addEventListener("change", () => {
          state.layers[cb.dataset.chrLayer as keyof ChronicleMapLayers] = cb.checked;
          drawMapNow();
        });
      });
      playerSelect.addEventListener("change", () => {
        const id = Number(playerSelect.value);
        selectPlayer(Number.isFinite(id) && id > 0 ? id : null);
      });
      classSelect.addEventListener("change", () => {
        state.classFilter = classSelect.value;
        // Фокус мог остаться на игроке другого класса.
        const focused = state.data?.map.tracks.find((t) => t.id === state.selectedPlayer);
        if (focused && state.classFilter && focused.class !== state.classFilter) {
          selectPlayer(null);
        }
        renderPlayerSelect();
        renderConstellation();
        renderClassMonitor();
        updateMapMeta();
        drawMapNow();
      });

      // Созвездие и досье.
      constellationRoot.addEventListener("click", (e) => {
        const node = (e.target as HTMLElement).closest<SVGElement>("[data-chr-player]");
        if (node) selectPlayer(Number(node.dataset.chrPlayer) || null);
      });
      constellationRoot.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const node = (e.target as Element).closest<SVGElement>("[data-chr-player]");
        if (node) {
          e.preventDefault();
          selectPlayer(Number(node.dataset.chrPlayer) || null);
        }
      });
      dossierRoot.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-chr-clear-player]")) selectPlayer(null);
      });

      // Журнал: фильтр по типу.
      journalRoot.addEventListener("click", (e) => {
        const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-chr-kind]");
        if (!chip) return;
        state.journalKind = chip.dataset.chrKind || "";
        renderJournal();
      });

      // Смена события и перезагрузка.
      eventSelect.addEventListener("change", () => {
        void loadEvent(Number(eventSelect.value) || 0);
      });
      el<HTMLElement>("#chr-reload").addEventListener("click", () => {
        void loadEvent(Number(eventSelect.value) || 0, true);
      });

      // Карта: PNG и мини-видео.
      el<HTMLElement>("#chr-map-png").addEventListener("click", () => {
        if (!state.data || state.recording) return;
        try {
          const b64 = mapCanvas.toDataURL("image/png").split(",")[1] ?? "";
          void saveMapPng(b64, `${chronicleStem(state.data.event)}_карта.png`)
            .then((path) => {
              mapStatus.textContent = path ? `PNG карты: ${path}` : "сохранение отменено";
            })
            .catch((e) => {
              mapStatus.textContent = String(e);
            });
        } catch (e) {
          mapStatus.textContent = String(e);
        }
      });
      videoBtn.addEventListener("click", () => {
        if (!state.data || state.recording) return;
        const data = state.data;
        const duration = Number(videoDuration.value) || 10;
        stopPlayback();
        state.recording = true;
        videoBtn.disabled = true;
        videoProgress.style.width = "0%";
        mapStatus.textContent = "запись мини-видео…";
        void recordChronicleMapVideo(
          mapCanvas,
          data.map,
          {
            range: state.range,
            title: eventHeading(data.event),
            selectedPlayer: state.selectedPlayer,
            layers: state.layers,
          },
          duration,
          24,
          (ratio) => {
            videoProgress.style.width = `${Math.round(ratio * 100)}%`;
            mapStatus.textContent = `запись мини-видео… ${Math.round(ratio * 100)}%`;
          },
        )
          .then(async (blob) => {
            const b64 = await blobToBase64(blob);
            const path = await saveMedia(b64, `${chronicleStem(data.event)}_карта.webm`, "webm");
            mapStatus.textContent = path ? `видео сохранено: ${path}` : "сохранение видео отменено";
          })
          .catch((e) => {
            mapStatus.textContent = `видео: ${String(e)}`;
          })
          .finally(() => {
            state.recording = false;
            videoBtn.disabled = false;
            videoProgress.style.width = "0%";
            updateAllTimeUi();
          });
      });

      // Выбор разделов для PDF: запоминается между запусками.
      const PDF_SECTIONS_KEY = "pw-chronicle-pdf-sections";
      const pdfPanel = el<HTMLElement>("#chr-pdf-panel");
      const pdfSelect = el<HTMLButtonElement>("#chr-pdf-select");
      const pdfChecks = Array.from(root.querySelectorAll<HTMLInputElement>("[data-chr-sec]"));
      const pdfSections = (): ChronicleSection[] | undefined => {
        const on = pdfChecks.filter((c) => c.checked).map((c) => c.dataset.chrSec as ChronicleSection);
        return on.length === pdfChecks.length ? undefined : on;
      };
      const savePdfSections = () => {
        try {
          localStorage.setItem(
            PDF_SECTIONS_KEY,
            JSON.stringify(pdfChecks.filter((c) => c.checked).map((c) => c.dataset.chrSec)),
          );
        } catch {
          /* приватный режим — не критично */
        }
      };
      try {
        const raw = localStorage.getItem(PDF_SECTIONS_KEY);
        if (raw) {
          const saved: string[] = JSON.parse(raw);
          for (const c of pdfChecks) c.checked = saved.includes(c.dataset.chrSec ?? "");
        }
      } catch {
        /* повреждённое значение — оставляем все разделы */
      }
      pdfSelect.addEventListener("click", () => {
        pdfPanel.hidden = !pdfPanel.hidden;
        pdfSelect.setAttribute("aria-expanded", String(!pdfPanel.hidden));
      });
      pdfChecks.forEach((c) => c.addEventListener("change", savePdfSections));
      el<HTMLElement>("#chr-pdf-all").addEventListener("click", () => {
        pdfChecks.forEach((c) => (c.checked = true));
        savePdfSections();
      });
      el<HTMLElement>("#chr-pdf-none").addEventListener("click", () => {
        pdfChecks.forEach((c) => (c.checked = false));
        savePdfSections();
      });

      // Экспорт всей хроники.
      el<HTMLElement>("#chr-md").addEventListener("click", () => {
        if (!state.data) return;
        try {
          const md = buildChronicleMarkdown(state.data);
          downloadStatus(root, "сохраняю Markdown…");
          void saveTextFile(md, chronicleStem(state.data.event), "md")
            .then((path) => {
              downloadStatus(root, path ? `Markdown сохранён: ${path}` : "сохранение отменено", path ? "ok" : "");
            })
            .catch((e) => downloadStatus(root, String(e), "err"));
        } catch (e) {
          downloadStatus(root, String(e), "err");
        }
      });
      el<HTMLElement>("#chr-pdf").addEventListener("click", () => {
        if (!state.data) return;
        try {
          const sel = pdfSections();
          if (sel && sel.length === 0) {
            downloadStatus(root, "выбери хотя бы один раздел для PDF", "err");
            return;
          }
          const mapPng = mapCanvas.toDataURL("image/png").split(",")[1] ?? "";
          const html = buildChroniclePrintHtml(state.data, mapPng, sel);
          downloadStatus(root, "готовлю PDF…");
          void saveHtmlPdf(html, chronicleStem(state.data.event))
            .then((path) => {
              downloadStatus(root, path ? `PDF готов: ${path}` : "PDF доступен только в приложении PW Warden", path ? "ok" : "");
            })
            .catch((e) => downloadStatus(root, String(e), "err"));
        } catch (e) {
          downloadStatus(root, String(e), "err");
        }
      });
      el<HTMLElement>("#chr-png").addEventListener("click", () => {
        if (!state.data) return;
        try {
          const b64 = renderChroniclePosterPng(state.data, mapCanvas);
          if (!b64) {
            downloadStatus(root, "не удалось нарисовать PNG", "err");
            return;
          }
          downloadStatus(root, "рисую PNG-постер…");
          void saveMedia(b64, `${chronicleStem(state.data.event)}.png`, "png")
            .then((path) => {
              downloadStatus(root, path ? `PNG сохранён: ${path}` : "сохранение отменено", path ? "ok" : "");
            })
            .catch((e) => downloadStatus(root, String(e), "err"));
        } catch (e) {
          downloadStatus(root, String(e), "err");
        }
      });

      // Останавливаем анимацию при уходе со страницы.
      const guard = window.setInterval(() => {
        if (!root.isConnected) {
          stopPlayback();
          document.removeEventListener("keydown", onKey);
          window.removeEventListener("chr-map-bg-ready", onBgReady);
          document.body.classList.remove("chr-modal-open");
          window.clearInterval(guard);
        }
      }, 700);

      const last = readLastChoice();
      let startIdx = choices.findIndex(
        (c) => c.ev.date === last.date && (c.period ?? "") === (last.period ?? ""),
      );
      if (startIdx < 0) startIdx = 0;
      eventSelect.value = String(startIdx);
      void loadEvent(startIdx);
    },
  };
}
