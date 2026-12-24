/** «Разборы»: у каждой страницы свой список слева, содержимое и карточка справа. */
import { captureStatus, chat, chatMany, character as dbCharacter, dbAnomalies, dbCompare, dbCompareNew, dbDamage, dbDiplomacy, dbEvents, dbGuildEvents, deleteRecording, exportRecordingBundle, pickFolder, gvgAssist, gvgDeaths, gvgExport, gvgExportMany, gvgCoverage, gvgEvents, invalidateGvgEvents, gvgMarks, gvgMark, gvgEffects, gvgHeal, gvgHistoryMany, gvgHistoryPdf, gvgMap, gvgMapMany, gvgPeriodPdf, gvgStructures, gvgStructuresMany, saveMapPng, saveTextFile, saveMedia, saveHtmlPdf, gvgPdf, gvgPdfCheck, gvgReport, gvgFocus, gvgFocusExport, gvgPlayers, gvgPlayersMany, gvgDuel, gvgReportMany, gvgReportManyPeriod, liveStart, liveStop, liveStatus, liveTargets, newInfo, newInfoExport, openFolder, recordings, recordingCheck, decodePending, reparseStale, reparseAll, cancelDecode, cancelDecodeJob, decodeProgress, inTauri, onDecodeDone, onIncomingChanged, onDecodeProgress, reparseRecording, saveChat, saveTable, searchDb, setRecordingExcluded, settingsGet, shareData, shareMode, table, tableMany, zoneExport, zoneReport, pickFiles, importIncomingZip, gvgJournal, gvgJournalPairs } from "../api";
import liveClient from "../share/live-client.js?raw";
import type { DecodeProgress, MapBgCal, SharePayload } from "../api";
import type { PageResult, Recording, TableData, FocusDuel, FocusPoint, FocusPeer, FocusSkill, GvgAssist, GvgDeath, GvgDeaths, GvgDragon, GvgEffectEvent, GvgEffects, GvgEvent, GvgEventRef, GvgFocus, GvgHealPair, GvgHealReport, GvgHistory, GvgMap, GvgMapCell, GvgMapTrack, GvgReport, GvgSupportSkill, GvgSummary, GvgSummaryClan, GvgCoverageUnion, MachineTotal, NewInfo, PlayersReport, StructuresReport, Zone, ZoneReport, FocusSupportEvent, FocusSupportSkill, GvgJournal, GvgJournalPairs, GvgJournalRow } from "../types";
import { mountGrid } from "../components/grid";
import { virtualizeTable } from "../components/vtable";
import { deathStateAt, fmtRemain, isGap, MACHINE_LIFE_MAX, MACHINE_LIFE_RATE, machineStatus, pointAt, prepareTrack, stillSeconds } from "./map-track";
import type { MachineStatus } from "./map-track";
import type { DeadState } from "./map-track";
import { bytes, esc, mskTime, num, weekLabel, weekStartOf } from "../util";
import { skillIconHtml } from "../skill-icons";
import { stateIconsHtml } from "../state-icons";
import { activeEffectsAt } from "./effect-timeline";
import { skillKindTag } from "./arena-logic";
import { eventHeading } from "./gvg-chronicle-core";
import { groupRecordingsByDay } from "./rec-groups";
import type { RecDayGroup, RecItem } from "./rec-groups";

function skillTagHtml(id: number, name: string): string {
  const tag = skillKindTag(id, name);
  return tag ? ` <span class="tag">${tag}</span>` : "";
}

/** Секунды от начала записи → ЧЧ:ММ:СС (или ММ:СС). */
function clockSec(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Вкладка модального окна с подробностями. */
interface InfoTab {
  id: string;
  label: string;
  html: string;
}

interface InfoHandle {
  close: () => void;
  /** Заменить содержимое вкладки (в т.ч. после асинхронной загрузки). */
  setTab: (id: string, html: string) => void;
}

/** Что можно выгрузить из модалки подробностей. */
interface InfoExport {
  name: string;
  /** Готовый PNG в base64 (без префикса data URL). */
  png?: () => string | null;
}

function infoExportHtml(title: string, tabs: InfoTab[]): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{background:#14161a;color:#d6dbe2;font:13px/1.45 "Segoe UI",Inter,system-ui,sans-serif;padding:18px}
    h1{font-size:20px;color:#f0f2f5;margin:0 0 12px}
    h2{font-size:14px;color:#6aa0f0;margin:18px 0 6px}
    table{border-collapse:collapse;width:100%;font-size:11px}
    th{background:#1b1e23;color:#6aa0f0;text-align:right;padding:4px 6px;border-bottom:1px solid #3a3f47}
    th:first-child,td.nm,td.cl{text-align:left}
    td{padding:3px 6px;border-bottom:1px solid rgba(255,255,255,.06);text-align:right}
    td.nm,td.cl{text-align:left}
    .info-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 12px}
    .info-kv .k{color:#9ea6b0}
    .muted{color:#9ea6b0}
    @page{size:A4 landscape;margin:10mm}
  </style></head><body><h1>${esc(title)}</h1>${tabs
    .map((t) => `<h2>${esc(t.label)}</h2>${t.html}`)
    .join("")}</body></html>`;
}

/** Небольшое модальное окно с вкладками. */
function openInfoModal(title: string, tabs: InfoTab[], exportInfo?: InfoExport): InfoHandle {
  const list = tabs.length ? tabs : [{ id: "empty", label: "Нет данных", html: "" }];
  const overlay = document.createElement("div");
  overlay.className = "grid-modal";
  overlay.innerHTML = `<div class="grid-modal-panel">
    <div class="grid-modal-head"><b>${esc(title)}</b><span style="display:flex;gap:4px;align-items:center">
      ${exportInfo
        ? `<button class="btn sm" data-info-html title="Сохранить подробности в HTML">⇩ HTML</button>
           <button class="btn sm" data-info-pdf title="Сохранить подробности в PDF">⇩ PDF</button>
           ${exportInfo.png ? `<button class="btn sm" data-info-png title="Сохранить картинку PNG">⇩ PNG</button>` : ""}`
        : ""}
      <button class="btn sm" data-info-close>Закрыть</button></span></div>
    <div style="padding:10px 12px;overflow:auto">
      <div class="info-tabs">${list
        .map((t, i) => `<button class="info-tab${i === 0 ? " on" : ""}" data-info-tab="${esc(t.id)}">${esc(t.label)}</button>`)
        .join("")}</div>
      <div data-info-body>${list[0].html}</div>
    </div>
  </div>`;
  document.body.append(overlay);
  const body = overlay.querySelector<HTMLElement>("[data-info-body]")!;
  overlay.querySelectorAll<HTMLElement>("[data-info-tab]").forEach((b) => {
    b.onclick = () => {
      overlay.querySelectorAll<HTMLElement>("[data-info-tab]").forEach((x) => x.classList.toggle("on", x === b));
      const tab = list.find((t) => t.id === b.dataset.infoTab);
      if (tab) body.innerHTML = tab.html;
    };
  });
  if (exportInfo) {
    overlay.querySelector<HTMLElement>("[data-info-html]")?.addEventListener("click", () => {
      void saveTextFile(infoExportHtml(title, list), exportInfo.name, "html")
        .then((p) => p && alert("Сохранено:\n" + p))
        .catch((e) => alert(String(e)));
    });
    overlay.querySelector<HTMLElement>("[data-info-pdf]")?.addEventListener("click", () => {
      void saveHtmlPdf(infoExportHtml(title, list), exportInfo.name)
        .then((p) => p && alert("PDF готов:\n" + p))
        .catch((e) => alert(String(e)));
    });
    const pngBtn = overlay.querySelector<HTMLElement>("[data-info-png]");
    if (pngBtn && exportInfo.png) {
      pngBtn.addEventListener("click", () => {
        const base64 = exportInfo.png?.();
        if (!base64) return;
        void saveMapPng(base64, exportInfo.name)
          .then((p) => p && alert("PNG сохранён:\n" + p))
          .catch((e) => alert(String(e)));
      });
    }
  }
  const close = () => overlay.remove();
  overlay.querySelector<HTMLElement>("[data-info-close]")?.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    close();
    document.removeEventListener("keydown", onKey);
  };
  document.addEventListener("keydown", onKey);
  const setTab = (id: string, html: string) => {
    const tab = list.find((t) => t.id === id);
    if (tab) tab.html = html;
    const btn = overlay.querySelector<HTMLElement>(`[data-info-tab="${id}"]`);
    if (btn?.classList.contains("on")) body.innerHTML = html;
  };
  return { close, setTab };
}

/** Таблица событий одного навыка: время, направление, цель и сумма. */
function supportEventsHtml(events: FocusSupportEvent[]): string {
  if (!events.length) return `<div class="muted" style="font-size:12px">Событий нет.</div>`;
  const rows = events
    .map(
      (e) => `<tr>
        <td class="num">${clockSec(e.t)}</td>
        <td>${e.outgoing ? "применил" : "получил"}</td>
        <td>${esc(e.kind)}</td>
        <td>${esc(e.peer_name || "#" + e.peer)}</td>
        <td class="num">${e.amount ? num(e.amount) : "—"}</td>
      </tr>`,
    )
    .join("");
  return `<table class="gvg-table"><thead><tr><th>Время</th><th>Направление</th><th>Тип</th><th>Игрок</th><th>Сумма</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Сводка по игрокам для одного навыка. */
function supportTargetsHtml(events: FocusSupportEvent[]): string {
  const by = new Map<string, { out: number; inc: number; amount: number; kinds: Set<string> }>();
  for (const e of events) {
    const key = e.peer_name || `#${e.peer}`;
    const x = by.get(key) ?? { out: 0, inc: 0, amount: 0, kinds: new Set<string>() };
    if (e.outgoing) x.out += 1;
    else x.inc += 1;
    x.amount += e.amount;
    x.kinds.add(e.kind);
    by.set(key, x);
  }
  const rows = [...by.entries()]
    .sort((a, b) => b[1].out + b[1].inc - (a[1].out + a[1].inc) || a[0].localeCompare(b[0], "ru"))
    .map(
      ([name, x]) => `<tr>
        <td class="nm">${esc(name)}</td>
        <td class="num">${x.out || "—"}</td>
        <td class="num">${x.inc || "—"}</td>
        <td class="num">${x.amount ? num(x.amount) : "—"}</td>
        <td class="cl">${[...x.kinds].map(esc).join(", ")}</td>
      </tr>`,
    )
    .join("");
  return `<table class="gvg-table"><thead><tr><th>Игрок</th><th>Применил</th><th>Получил</th><th>Сумма лечения</th><th>Тип</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Короткая сводка по одному навыку. */
function supportSummaryHtml(events: FocusSupportEvent[]): string {
  const amount = events.reduce((s, e) => s + e.amount, 0);
  const out = events.filter((e) => e.outgoing).length;
  const inc = events.length - out;
  const targets = new Set(events.map((e) => e.peer)).size;
  const first = events[0]?.t;
  const last = events[events.length - 1]?.t;
  return `<div class="info-kv">
    <span class="k">Событий</span><span>${events.length}</span>
    <span class="k">Применил / получил</span><span>${out} / ${inc}</span>
    <span class="k">Целей</span><span>${targets}</span>
    <span class="k">Сумма лечения</span><span>${amount ? num(amount) : "—"}</span>
    <span class="k">Первое / последнее</span><span>${first != null ? clockSec(first) : "—"} – ${last != null ? clockSec(last) : "—"}</span>
  </div>`;
}

const VIEWS = [  ["summary", "◈", "Сводка"],
  ["tables", "▦", "Таблицы"],
  ["newinfo", "✚", "Новая информация"],
  ["chat", "✉", "Чат"],
  ["damage", "⚔", "Бой"],
  ["gvg", "♞", "Драконы ГВГ"],
  ["gvg_structures", "▥", "Строения ГВГ"],
  ["gvg_map", "⌖", "Карта ГВГ"],
  ["gvg_focus", "☄", "ГВГ · по игроку"],
  ["gvg_heal", "♨", "ГВГ · лечение"],
  ["gvg_assist", "⚑", "ГВГ · ассист"],
  ["gvg_deaths", "☠", "ГВГ · смерти"],
  ["journal", "▤", "Журнал ГВГ"],
  ["players", "★", "Итоги игроков"],
  ["zone", "◎", "Монитор зоны"],
  ["history", "♜", "История гильдии"],
  ["events", "≡", "События"],
  ["anomalies", "!", "Стоит посмотреть"],
  ["compare", "⇄", "Сравнение"],
  ["cats", "◇", "Владение катами"],
  ["search", "⌕", "Поиск"],
] as const;
type ViewId = (typeof VIEWS)[number][0];

const GVG_VIEW_IDS: ViewId[] = [
  "gvg",
  "gvg_structures",
  "gvg_map",
  "gvg_focus",
  "gvg_heal",
  "gvg_assist",
  "gvg_deaths",
  "journal",
  "players",
];

interface State {
  view: ViewId;
  /** Задачи расшифровки: текущая и ожидающие. */
  decodeItems?: { path: string; name: string; running: boolean }[];
  recs: Recording[];
  rec: number;
  gvgPick?: string[];
  /** Страница «ГВГ»: слева события (дата + окно), а не папки записей. */
  eventMode?: boolean;
  gvgEvents?: GvgEventRef[];
  /** Ручные пометки «это ГВГ» по дням. */
  gvgMarks?: Record<string, boolean>;
  /** Фильтр списка записей: только ГВГ-дни или только не-ГВГ. */
  gvgDayFilter?: "gvg" | "nogvg";
  /** Список событий ещё читается из базы (страница уже открыта). */
  gvgEventsLoading?: boolean;
  /** Поиск по списку событий: дата, окно, ник. */
  gvgEventQuery?: string;
  gvgEventKey?: string;
  gvgEventDate?: string;
  gvgEventPeriod?: string;
  tableFile?: string;
  grid?: TableData;
  chatRows?: TableData;
  tableMergeAll?: boolean;
  tablePick?: string[];
  tablePickOpen?: boolean;
  tableEditTarget?: string;
  chatMergeAll?: boolean;
  chatPick?: string[];
  chatPickOpen?: boolean;
  channel: string;
  row?: number;
  focus: boolean;
  query: string;
  searchRows?: TableData;
  eventsRows?: TableData;
  anomaliesRows?: TableData;
  historyRows?: TableData;
  diplomacyRows?: TableData;
  damageRows?: TableData;
  compareA?: number;
  compareB?: number;
  compareRows?: TableData;
  compareNewRows?: TableData;
  myNick: string;
  gvg?: GvgReport;
  gvgRec?: string;
  gvgCoverage?: GvgCoverageUnion;
  gvgCoverageKey?: string;
  structures?: StructuresReport;
  structuresKey?: string;
  structuresPeriod?: string;
  mapData?: GvgMap;
  mapKey?: string;
  mapPeriod?: string;
  mapPlayer?: number;
  mapGuild?: string;
  mapDragon?: number;
  mapMachines?: boolean;
  /** Машины атакующих (Aura) и защитников (Eternals) на карте. */
  mapMachineAttack?: boolean;
  mapMachineDefend?: boolean;
  mapDeaths?: boolean;
  mapDeathsHide?: boolean;
  mapKillers?: boolean;
  /** Ключевые таргеты (ники) для подсветки на карте. */
  mapWatch?: string[];
  mapNickSize?: number;
  mapTime?: number;
  mapTimer?: number;
  mapZoom?: number;
  mapPanX?: number;
  mapPanY?: number;
  mapHidden?: Set<number>;
  mapTrail?: string;
  mapSpeed?: number;
  mapLabels?: boolean;
  mapPlayersOpen?: boolean;
  mapPanelScroll?: number;
  mapStandSec?: number;
  mapHp?: boolean;
  mapTowers?: boolean;
  mapBg?: MapBgCal;
  mapStructPos?: Record<string, [number, number]>;
  mapOnlyDeaths?: boolean;
  mapDeathKey?: string;
  /** Таймер живого обновления карты во время записи. */
  mapLiveTimer?: number;
  /** Слушатель таргетов из живой ссылки (снимается при перерисовке). */
  mapTargetsListener?: (e: Event) => void;
  liveScope?: "all" | "one";
  liveViews?: ViewId[];
  mapStructures?: StructuresReport;
  mapStructuresKey?: string;
  mapQuery?: string;
  mapClasses?: Set<string>;
  stView?: [number, number];
  stClan?: string;
  redraw?: () => Promise<void>;
  gvgAll?: GvgHistory;
  gvgAllKey?: string;
  focusData?: GvgFocus;
  focusRec?: string;
  focusId?: number;
  focusPeriod?: string;
  focusQuery?: string;
  journal?: GvgJournal;
  journalKey?: string;
  playersReport?: PlayersReport;
  playersKey?: string;
  playersPeriod?: string;
  focusDuel?: FocusDuel;
  focusDuelKey?: string;
  focusEffects?: GvgEffects;
  focusEffectsKey?: string;
  focusPeerEffects?: GvgEffects;
  focusPeerEffectsKey?: string;
  healData?: GvgHealReport;
  healKey?: string;
  healQuery?: string;
  assistData?: GvgAssist;
  assistKey?: string;
  assistQuery?: string;
  assistId?: number;
  assistFocus?: boolean;
  assistClass?: string;
  assistClan?: string;
  deathsData?: GvgDeaths;
  deathsKey?: string;
  deathsPeriod?: string;
  deathsClass?: string;
  deathsClan?: string;
  deathsPlayer?: number;
  newInfo?: NewInfo;
  newInfoRec?: string;
  newTab?: string;
  newFilters?: Record<string, Record<number, string>>;
  newCompareRows?: TableData;
  newCompareKey?: string;
  newCompareWith?: string;
  recFilter: "all" | "mine" | "incoming";
  recQuery?: string;
  /** Развёрнутые дни в списке записей. */
  openDays?: string[];
  recWeek?: string;
  autoRefresh?: boolean;
  decoding?: boolean;
  decodeText?: string;
  zone?: ZoneReport;
  zoneRec?: string;
}

let decodeUnlisten: (() => void)[] = [];

/** Настройки интерфейса переживают перезапуск; в file:// localStorage может быть запрещён. */
function prefGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function prefSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* автономная ссылка может быть открыта без localStorage */
  }
}

const MAP_BG_DEFAULT: MapBgCal = { dx: 0, dy: 0, sx: 100, sy: 100 };

/**
 * Постоянная привязка мира к подложке 600×450 (мир → пиксели картинки).
 * Одни и те же коэффициенты для 20:00 и 22:00; окно 22:00 сдвинуто по Z
 * на 2048 (карта ГВГ повторяется с этим шагом).
 */
const MAP_BG_AX = 0.4122958299;
const MAP_BG_BX = 300.1453891;
const MAP_BG_AY = -0.3958833598;
const MAP_BG_BY = -179.4740546;
const MAP_BG_X0 = (0 - MAP_BG_BX) / MAP_BG_AX;
const MAP_BG_X1 = (600 - MAP_BG_BX) / MAP_BG_AX;
const MAP_BG_ZTOP0 = (0 - MAP_BG_BY) / MAP_BG_AY;
const MAP_BG_ZBOT0 = (450 - MAP_BG_BY) / MAP_BG_AY;
const MAP_BG_CX = (MAP_BG_X0 + MAP_BG_X1) / 2;
const MAP_BG_CZ = (MAP_BG_ZTOP0 + MAP_BG_ZBOT0) / 2;
const MAP_BG_ZSTEP = 2048;

/**
 * Постоянная рамка карты: один и тот же масштаб для первого (20:00) и
 * второго (22:00) ГВГ и для любых записей. Центр — центр подложки, размер
 * 1250×1250 мировых единиц (с запасом вокруг всех точек и драконов).
 */
const MAP_VIEW_HALF = 625;

function fixedMapView(m: GvgMap): GvgMap {
  if (!m.points) return m;
  const cz = (m.min_z + m.max_z) / 2;
  const shift = Number.isFinite(cz)
    ? Math.round((cz - MAP_BG_CZ) / MAP_BG_ZSTEP) * MAP_BG_ZSTEP
    : 0;
  const zc = MAP_BG_CZ + shift;
  return {
    ...m,
    min_x: MAP_BG_CX - MAP_VIEW_HALF,
    max_x: MAP_BG_CX + MAP_VIEW_HALF,
    min_z: zc - MAP_VIEW_HALF,
    max_z: zc + MAP_VIEW_HALF,
  };
}

function loadMapBgCal(): MapBgCal | undefined {
  try {
    const raw = prefGet("pwmap:bg2");
    if (!raw) return undefined;
    const v = JSON.parse(raw) as Partial<MapBgCal>;
    return {
      dx: Number(v.dx) || 0,
      dy: Number(v.dy) || 0,
      sx: Number(v.sx) || 100,
      sy: Number(v.sy) || 100,
    };
  } catch {
    return undefined;
  }
}

function loadMapStructPos(): Record<string, [number, number]> | undefined {
  try {
    const raw = prefGet("pwmap:structpos");
    if (!raw) return undefined;
    const v = JSON.parse(raw) as Record<string, [number, number]>;
    const out: Record<string, [number, number]> = {};
    for (const [k, p] of Object.entries(v)) {
      if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) out[k] = [p[0], p[1]];
    }
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Человеческая подпись этапа очереди разбора. */
function decodeProgressText(p: DecodeProgress): string {
  const stages: Record<string, string> = {
    keys: "ключи",
    decode: "расшифровка",
    tables: "таблицы",
    db: "база",
  };
  const queued = p.queued ? ` · в очереди ${p.queued}` : "";
  if (p.status === "start") return p.total ? `очередь: 0/${p.total}${queued}` : "новых записей нет";
  if (p.status === "done") return `готово: ${p.done}/${p.total}`;
  if (p.status === "cancelled") return `остановлено: ${p.done}/${p.total}`;
  if (p.status === "error") {
    const err = p.error ? `: ${p.error}` : "";
    return `ошибка · ${p.name}${err}`;
  }
  const pct = p.percent != null ? ` ${p.percent}%` : "";
  return `${p.done}/${p.total}${queued} · ${p.name} · ${stages[p.status] ?? p.status}${pct}`;
}

/** Текст прогресса плюс очередь с отменой каждой записи. */
function decodeStatusHtml(p: DecodeProgress): string {
  return esc(decodeProgressText(p));
}

/** Постоянный блок очереди расшифровки под шапкой списка. */
function decodeQueueHtml(s: State): string {
  const items = s.decodeItems ?? [];
  return `<div class="decode-queue" id="decode-queue" style="display:${items.length ? "flex" : "none"}">${decodeQueueItemsHtml(items)}</div>`;
}

function decodeQueueItemsHtml(items: { path: string; name: string; running: boolean }[]): string {
  return items
    .map(
      (it) =>
        `<span class="decode-q${it.running ? " run" : ""}"><button class="decode-q-x" data-cancel-job="${esc(it.path)}" title="${it.running ? "Остановить текущую запись" : "Убрать из очереди"}">×</button><b>${esc(it.name)}</b><span>${it.running ? "идёт" : "ждёт"}</span></span>`,
    )
    .join("");
}

/** Обновить блок очереди, не перерисовывая весь список записей. */
function updateDecodeQueue(s: State): void {
  const box = document.getElementById("decode-queue");
  if (!box) return;
  const items = s.decodeItems ?? [];
  box.innerHTML = decodeQueueItemsHtml(items);
  box.style.display = items.length ? "" : "none";
}

/** Есть ли у записи данные для этой вкладки. */
function viewAvailable(rec: Recording, view: ViewId): boolean {
  const t = new Set([...rec.tables, ...(rec.files ?? [])]);
  const has = (...names: string[]) => names.some((n) => t.has(n));
  const hasStruct = [...t].some((n) => n.startsWith("structure") || n.startsWith("machine"));
  switch (view) {
    case "tables":
    case "newinfo":
      return rec.tables.length > 0;
    case "chat":
      return rec.has_chat;
    case "gvg":
    case "gvg_focus":
    case "gvg_heal":
    case "players":
      return has("damage.csv", "heal_events.csv", "skill_casts.csv", "effect_events.csv");
    case "gvg_structures":
      return hasStruct;
    case "gvg_map":
    case "zone":
      return has("positions.csv");
    case "gvg_assist":
      return has("structure_targets.csv");
    case "gvg_deaths":
      return has("deaths.csv");
    default:
      return true;
  }
}

export async function renderAnalysis(opts?: { gvgOnly?: boolean }): Promise<PageResult> {
  decodeUnlisten.forEach((un) => un());
  decodeUnlisten = [];
  const recs = await recordings();
  const settings = await settingsGet();
  const share = shareData();
  // Страница «ГВГ» показывает события (дата + окно), а не папки записей.
  // Список событий читаем уже после отрисовки страницы, чтобы вкладка
  // открывалась мгновенно даже на холодной базе.
  const gvgEventRows = share ? share.gvgEvents : opts?.gvgOnly ? [] : undefined;
  const gvgIds = new Set<ViewId>([
    "gvg",
    "gvg_structures",
    "gvg_map",
    "gvg_focus",
    "gvg_heal",
    "gvg_assist",
    "gvg_deaths",
    "journal",
    "players",
  ]);
  let views = opts?.gvgOnly ? VIEWS.filter(([id]) => gvgIds.has(id as ViewId)) : VIEWS;
  // В ссылке показываем только разрешённые вкладки: весь раздел ГВГ или одну.
  if (share) {
    const allowed = share.views?.length ? share.views : [share.view ?? "gvg_map"];
    views = views.filter(([id]) => allowed.includes(id));
  }
  const viewPrefKey = opts?.gvgOnly ? "pwan:view:gvg" : "pwan:view:main";
  const savedView = share || !opts?.gvgOnly ? null : prefGet(viewPrefKey);
  const restoredView =
    savedView && views.some(([id]) => id === savedView) ? (savedView as ViewId) : undefined;
  let initialView: ViewId =
    (share?.view && VIEWS.some(([id]) => id === share.view) ? (share.view as ViewId) : undefined) ??
    restoredView ??
    (opts?.gvgOnly ? "gvg" : "summary");
  const savedFilter = share ? null : prefGet("pwan:recfilter");
  const initialRecFilter: State["recFilter"] =
    savedFilter === "mine" || savedFilter === "incoming" ? savedFilter : "all";
  const savedWeek = share ? null : prefGet("pwan:recweek");
  const initialRecWeek =
    savedWeek && recs.some((r) => weekStartOf(r.started ?? 0) === savedWeek) ? savedWeek : undefined;
  return {
    html: `
      <div class="title-row"><h1>${opts?.gvgOnly ? "ГВГ" : "Разборы"}</h1><span class="sub">${
        opts?.gvgOnly ? "драконы, строения, карта, игроки, ассист и выгрузка отчётов" : "записи, таблицы, чат и отчёты"
      }</span><span style="flex:1"></span><button data-focus title="Скрыть боковые панели">⇔ во всю ширину</button></div>
      <div class="tabs" id="an-tabs">${views.map(
        ([id, ic, title]) =>
          `<button data-view="${id}" class="${id === initialView ? "on" : ""}">${ic} ${title}</button>`,
      ).join("")}</div>
      <div class="ws">
        <aside class="list" id="an-list"></aside>
        <div class="pane" id="an-pane"></div>
        <aside class="inspector" id="an-insp"></aside>
      </div>`,
    mount: (root) => {
      // Ничего не выбрано заранее: тяжёлые отчёты считаются только после
      // явного выбора записи, а вход в раздел остаётся мгновенным.
      const shareIdx = share ? recs.findIndex((r) => r.path === share.sessions[0]) : -1;
      const state: State = {
        view: initialView,
        recs,
        rec: share ? (shareIdx >= 0 ? shareIdx : -1) : -1,
        eventMode: share ? true : !!opts?.gvgOnly,
        gvgEvents: share ? share.gvgEvents : gvgEventRows,
        gvgEventsLoading: !!opts?.gvgOnly && !share,
        gvgPick: share ? share.sessions : opts?.gvgOnly ? [] : undefined,
        ...(share
          ? {
              gvgEventKey: share.date && share.event ? `${share.date}|${share.event}` : undefined,
              gvgEventDate: share.date,
              gvgEventPeriod: share.event,
              mapPeriod: share.event,
              deathsPeriod: share.event,
              playersPeriod: share.event,
              focusPeriod: share.event,
              structuresPeriod: share.event,
            }
          : {}),
        channel: "все",
        focus: false,
        query: "",
        myNick: settings.my_nick,
        mapStandSec: settings.map_stand_sec || 60,
        mapTowers: share ? share.settings.map_towers !== false : settings.map_towers !== false,
        mapBg: share?.map_bg ? { ...MAP_BG_DEFAULT, ...share.map_bg } : share ? undefined : loadMapBgCal(),
        mapStructPos: share?.map_struct_pos
          ? { ...share.map_struct_pos }
          : share
            ? undefined
            : loadMapStructPos(),
        mapOnlyDeaths: prefGet("pwmap:deathsonly") === "1",
        mapNickSize: Number(prefGet("pwmap:nick") ?? 11) || 11,
        mapTrail: prefGet("pwmap:trail") ?? "",
        mapSpeed: Number(prefGet("pwmap:speed") ?? 8) || 8,
        mapMachineAttack: prefGet("pwmap:machineatk") !== "0",
        mapMachineDefend: prefGet("pwmap:machinedef") !== "0",
        mapDeathsHide: prefGet("pwmap:deathhide") !== "0",
        mapDeaths: prefGet("pwmap:deaths") !== "0",
        mapKillers: prefGet("pwmap:killers") !== "0",
        mapWatch: (() => {
          try {
            const v: unknown = JSON.parse(prefGet("pwmap:watch") || "[]");
            return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
          } catch {
            return [];
          }
        })(),
        recFilter: initialRecFilter,
        recQuery: share ? undefined : (prefGet("pwan:recquery") || undefined),
        recWeek: initialRecWeek,
      };
      const draw = async () => {
        const cur = state.recs[state.rec];
        // Вкладки без данных у выбранной записи не показываем.
        if (!state.eventMode && cur && !viewAvailable(cur, state.view)) {
          state.view = "summary";
          if (!share) prefSet(viewPrefKey, state.view);
        }
        root.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => {
          const v = b.dataset.view as ViewId;
          b.style.display = !state.eventMode && cur && !viewAvailable(cur, v) ? "none" : "";
          b.classList.toggle("on", v === state.view);
        });
        await drawView(root, state);
        attachPaneExport(root, state);
      };
      state.redraw = draw;
      let autoTimer: number | undefined;
      const stopAuto = () => {
        if (autoTimer !== undefined) {
          clearTimeout(autoTimer);
          autoTimer = undefined;
        }
      };
      // Записи, которые авто-режим уже пытался расшифровать.
      const autoTried = new Set<string>();
      const autoTick = async (list: HTMLElement) => {
        if (!state.autoRefresh || !list.isConnected) {
          autoTimer = undefined;
          return;
        }
        try {
          const fresh = await recordings(true);
          const changed =
            fresh.length !== state.recs.length ||
            fresh.some((r, i) => r.path !== state.recs[i]?.path || r.decoded !== state.recs[i]?.decoded);
          if (changed) {
            const cur = state.recs[state.rec]?.path;
            state.recs.splice(0, state.recs.length, ...fresh);
            const i = fresh.findIndex((r) => r.path === cur);
            state.rec = i;
            state.gvgPick = undefined;
            dropGvgCaches(state);
            await draw();
          }
          // Новая присланная запись с pcap и ключами расшифровывается сама.
          const next = fresh.find(
            (r) =>
              r.incoming &&
              !r.decoded &&
              !r.busy &&
              r.has_pcap &&
              r.has_keys !== false &&
              !autoTried.has(r.path),
          );
          if (next && !state.decoding) {
            autoTried.add(next.path);
            state.decoding = true;
            state.decodeText = "авто: подготовка…";
            void draw();
            // Состояние «идёт» снимется событием decode-done: задачи идут
            // в очереди, а команда возвращается сразу.
            void decodePending().catch(() => {
              state.decoding = false;
              void draw();
            });
          }
        } catch {
          /* следующая попытка через 10 секунд */
        }
        if (state.autoRefresh && list.isConnected) {
          autoTimer = window.setTimeout(() => void autoTick(list), 10_000);
        }
      };
      void decodeProgress().then((p) => {
        state.decoding = p.running;
        state.decodeItems = p.items ?? [];
        if (p.running || p.total > 0) {
          state.decodeText = decodeProgressText(p);
          const el = document.getElementById("decode-status");
          if (el) el.innerHTML = decodeStatusHtml(p);
        }
        updateDecodeQueue(state);
        if (p.running) void draw();
      });
      void onDecodeProgress((p) => {
        state.decodeText = decodeProgressText(p);
        state.decodeItems = p.items ?? [];
        const el = document.getElementById("decode-status");
        if (el) el.innerHTML = decodeStatusHtml(p);
        updateDecodeQueue(state);
      }).then((un) => decodeUnlisten.push(un));
      void onDecodeDone((msg) => {
        state.decoding = false;
        state.decodeItems = [];
        state.decodeText = msg.split("\n")[0];
        void recordings(true)
          .then(async (fresh) => {
            state.recs.splice(0, state.recs.length, ...fresh);
            state.gvgPick = undefined;
            dropGvgCaches(state);
            await draw();
            alert(msg);
          })
          .catch((e) => alert(String(e)));
      }).then((un) => decodeUnlisten.push(un));
      // Watcher «Присланных»: не ждём очередного опроса, а сразу проверяем
      // новую папку. Опрос остаётся запасным вариантом. События watcher'а
      // приходят пачками на каждый файл, поэтому склеиваем их с задержкой.
      let incomingTimer: number | undefined;
      void onIncomingChanged(() => {
        if (!state.autoRefresh) return;
        const list = root.querySelector<HTMLElement>("#an-list");
        if (!list || !list.isConnected) return;
        window.clearTimeout(incomingTimer);
        incomingTimer = window.setTimeout(() => {
          if (!state.autoRefresh || !list.isConnected) return;
          stopAuto();
          void autoTick(list);
        }, 900);
      }).then((un) => decodeUnlisten.push(un));
      root.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest("input[data-pick]")) return;
        const day = t.closest<HTMLElement>("[data-day-toggle]");
        if (day) {
          const key = day.dataset.dayToggle ?? "";
          const set = new Set(state.openDays ?? []);
          if (set.has(key)) set.delete(key);
          else set.add(key);
          state.openDays = [...set];
          void draw();
          return;
        }
        const pickAll = t.closest<HTMLElement>("[data-pick-all]");
        if (pickAll) {
          state.gvgPick = visibleRecs(state).filter(({ r }) => !r.excluded).map(({ r }) => r.path);
          dropGvgCaches(state);
          void draw();
          return;
        }
        if (t.closest("[data-pick-none]")) {
          state.gvgPick = [];
          dropGvgCaches(state);
          void draw();
          return;
        }
        if (t.closest("[data-pick-show]")) {
          dropGvgCaches(state);
          void draw();
          return;
        }
        if (t.closest("[data-auto-recs]")) {
          state.autoRefresh = !state.autoRefresh;
          stopAuto();
          if (state.autoRefresh) {
            const list = root.querySelector<HTMLElement>("#an-list");
            if (list) void autoTick(list);
          }
          void draw();
          return;
        }
        if (t.closest("[data-decode-pending]")) {
          if (!inTauri()) {
            alert("расшифровка доступна только в приложении PW Warden");
            return;
          }
          state.decoding = true;
          state.decodeText = "подготовка…";
          void draw();
          void decodePending()
            .then((msg) => {
              state.decodeText = msg.split("\n")[0];
              const el = document.getElementById("decode-status");
              if (el) el.textContent = state.decodeText;
            })
            .catch((e) => {
              state.decoding = false;
              state.decodeText = `ошибка: ${e}`;
              void draw();
              alert(String(e));
            });
          return;
        }
        if (t.closest("[data-reparse-stale]")) {
          if (!inTauri()) {
            alert("переразбор доступен только в приложении PW Warden");
            return;
          }
          state.decoding = true;
          state.decodeText = "переразбор старых…";
          void draw();
          void reparseStale()
            .then((msg) => {
              state.decodeText = msg.split("\n")[0];
              const el = document.getElementById("decode-status");
              if (el) el.textContent = state.decodeText;
            })
            .catch((e) => {
              state.decoding = false;
              state.decodeText = `ошибка: ${e}`;
              void draw();
              alert(String(e));
            });
          return;
        }
        if (t.closest("[data-reparse-all]")) {
          if (!inTauri()) {
            alert("переразбор доступен только в приложении PW Warden");
            return;
          }
          if (!confirm("Переразобрать все записи заново текущим парсером?\nЭто может занять время; очередь пойдёт в фоне.")) return;
          state.decoding = true;
          state.decodeText = "переразбор всех…";
          void draw();
          void reparseAll()
            .then((msg) => {
              state.decodeText = msg.split("\n")[0];
              const el = document.getElementById("decode-status");
              if (el) el.textContent = state.decodeText;
            })
            .catch((e) => {
              state.decoding = false;
              state.decodeText = `ошибка: ${e}`;
              void draw();
              alert(String(e));
            });
          return;
        }
        if (t.closest("[data-import-zip]")) {
          void pickFiles(["zip"])
            .then(async (files) => {
              if (!files.length) return;
              const dir = await importIncomingZip(files[0]);
              const fresh = await recordings(true);
              state.recs.splice(0, state.recs.length, ...fresh);
              // ZIP может содержать папку человека с записями внутри.
              const base = dir.replace(/[\\/]+$/, "");
              const i = fresh.findIndex(
                (r) =>
                  r.path === base ||
                  r.path.startsWith(base + "\\") ||
                  r.path.startsWith(base + "/"),
              );
              state.rec = i;
              state.gvgPick = undefined;
              dropGvgCaches(state);
              await draw();
              alert("ZIP распакован: " + dir);
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-export-pcap]")) {
          void (async () => {
            const dir = await pickFolder();
            if (!dir) return;
            const sessions = visibleRecs(state)
              .filter(({ r }) => !r.excluded && r.has_pcap !== false)
              .map(({ r }) => r.path);
            if (!sessions.length) {
              alert("Нет видимых записей с pcap.");
              return;
            }
            state.decodeText = `собираю pcap: ${sessions.length} записей…`;
            const st = document.getElementById("decode-status");
            if (st) st.textContent = state.decodeText;
            try {
              const out = await exportRecordingBundle(sessions, dir);
              state.decodeText = `готово: ${out}`;
              if (st) st.textContent = state.decodeText;
              alert("Собрано:\n" + out + "\n\nВнутри pcap и ключи.txt.");
            } catch (e) {
              state.decodeText = `ошибка экспорта: ${e}`;
              if (st) st.textContent = state.decodeText;
              alert(String(e));
            }
          })();
          return;
        }
        const cancelJob = t.closest<HTMLElement>("[data-cancel-job]");
        if (cancelJob) {
          const path = cancelJob.dataset.cancelJob ?? "";
          void cancelDecodeJob(path)
            .then(() =>
              decodeProgress().then((p) => {
                state.decodeText = decodeProgressText(p);
                state.decodeItems = p.items ?? [];
                const el = document.getElementById("decode-status");
                if (el) el.innerHTML = decodeStatusHtml(p);
                updateDecodeQueue(state);
              }),
            )
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-cancel-decode]")) {
          void cancelDecode()
            .then(() => {
              state.decodeText = "останавливаю…";
              const el = document.getElementById("decode-status");
              if (el) el.textContent = state.decodeText;
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-gvg-live-open]")) {
          openGvgLiveDialog(state);
          return;
        }
        if (t.closest("[data-gvg-events-reload]")) {
          state.gvgEventsLoading = true;
          void draw();
          invalidateGvgEvents();
          void gvgEvents(true)
            .then((list) => {
              state.gvgEvents = list;
              state.gvgEventsLoading = false;
              void draw();
            })
            .catch((e) => {
              state.gvgEventsLoading = false;
              void draw();
              alert(String(e));
            });
          return;
        }
        if (t.closest("[data-reload-recs]")) {
          invalidateGvgEvents();
          void recordings(true)
            .then(async (fresh) => {
              state.recs.splice(0, state.recs.length, ...fresh);
              const vis = visibleRecs(state);
              if (!vis.some((x) => x.i === state.rec)) state.rec = -1;
              state.gvgPick = undefined;
              dropGvgCaches(state);
              await draw();
            })
            .catch((e) => alert(String(e)));
          return;
        }
        const rf = t.closest<HTMLElement>("[data-recfilter]");
        if (rf) {
          state.recFilter = rf.dataset.recfilter as State["recFilter"];
          if (!share) prefSet("pwan:recfilter", state.recFilter);
          const vis = visibleRecs(state);
          if (!vis.some((x) => x.i === state.rec)) state.rec = -1;
          state.gvgPick = undefined;
          dropGvgCaches(state);
          void draw();
          return;
        }
        const focus = t.closest<HTMLElement>("[data-focus]");
        if (focus) {
          state.focus = !state.focus;
          void draw();
          return;
        }
        if (t.closest("[data-check-rec]")) {
          const cur = state.recs[state.rec];
          const pane = root.querySelector<HTMLElement>("#an-pane");
          if (!cur || !pane) return;
          void recordingCheck(cur.path)
            .then((t) => {
              document.getElementById("rec-check")?.remove();
              const card = document.createElement("div");
              card.id = "rec-check";
              card.className = "card";
              card.style.margin = "0 0 8px";
              card.innerHTML = `<div class="hd"><span class="t">Проверка папки</span><span class="right"><button class="btn sm" data-close-check>Закрыть</button></span></div>
                <div class="bd"><table class="grid firstcol">
                  <thead><tr>${t.header.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
                  <tbody>${t.rows
                    .map(
                      (r) =>
                        `<tr>${r.map((c) => `<td title="${esc(c)}">${esc(c)}</td>`).join("")}</tr>`,
                    )
                    .join("")}</tbody>
                </table></div>`;
              pane.prepend(card);
              card
                .querySelector("[data-close-check]")
                ?.addEventListener("click", () => card.remove());
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-open-rec]")) {
          const cur = state.recs[state.rec];
          if (cur) void openFolder(cur.path).catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-export-one]")) {
          const cur = state.recs[state.rec];
          if (!cur) return;
          void (async () => {
            const dir = await pickFolder();
            if (!dir) return;
            try {
              const out = await exportRecordingBundle([cur.path], dir);
              alert("Собрано:\n" + out + "\n\nВнутри pcap и ключи.txt.");
            } catch (e) {
              alert(String(e));
            }
          })();
          return;
        }
        if (t.closest("[data-reparse]")) {
          const cur = state.recs[state.rec];
          if (!cur) return;
          state.decoding = true;
          state.decodeText = `переразбор · ${cur.name}`;
          void draw();
          // Итог и обновление списка придут событием `decode-done`.
          void reparseRecording(cur.path)
            .then((msg) => {
              state.decodeText = msg;
              const el = document.getElementById("decode-status");
              if (el) el.textContent = msg;
            })
            .catch((e) => {
              state.decoding = false;
              state.decodeText = `ошибка: ${e}`;
              void draw();
              alert(String(e));
            });
          return;
        }
        if (t.closest("[data-exclude-rec]")) {
          const cur = state.recs[state.rec];
          if (!cur) return;
          const want = !cur.excluded;
          if (
            want &&
            !confirm(
              "Убрать данные этой записи из Базы?\n\nЗапись останется на диске и в Разборах, но её персонажи, гильдии, чат и бои перестанут учитываться в базе.",
            )
          ) {
            return;
          }
          void setRecordingExcluded(cur.path, want)
            .then(async (msg) => {
              const fresh = await recordings(true);
              state.recs.splice(0, state.recs.length, ...fresh);
              const i = state.recs.findIndex((r) => r.path === cur.path);
              state.rec = i;
              await draw();
              alert(msg);
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-delete-rec]")) {
          const cur = state.recs[state.rec];
          if (!cur) return;
          if (
            !confirm(
              `Удалить запись «${cur.name}»?\n\nПапка переедет в «_Удалённые» и пропадёт из разборов. Вернуть её можно на странице «Расшифровка».`,
            )
          ) {
            return;
          }
          void deleteRecording(cur.path)
            .then(async (msg) => {
              const fresh = await recordings(true);
              state.recs.splice(0, state.recs.length, ...fresh);
              state.rec = -1;
              state.gvgPick = undefined;
              dropGvgCaches(state);
              await draw();
              alert(msg);
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-newinfo-export]")) {
          const cur = state.recs[state.rec];
          if (!cur) return;
          const out = document.getElementById("newinfo-export-status");
          if (out) out.textContent = "выгружаю…";
          void newInfoExport(cur.path)
            .then((files) => {
              const el = document.getElementById("newinfo-export-status");
              if (el) {
                el.textContent = files.length
                  ? `готово: ${files.find((f) => f.endsWith(".md")) ?? files[0]}`
                  : "нечего выгружать";
              }
            })
            .catch((e) => {
              const el = document.getElementById("newinfo-export-status");
              if (el) el.textContent = `ошибка: ${e}`;
            });
          return;
        }
        if (t.closest("[data-newinfo-compare]")) {
          const cur = state.recs[state.rec];
          const withPath = (
            document.getElementById("newinfo-compare-with") as HTMLSelectElement | null
          )?.value;
          const out = document.getElementById("newinfo-compare-status");
          if (!cur || !withPath) return;
          state.newCompareWith = withPath;
          if (out) out.textContent = "сравниваю…";
          void dbCompareNew(cur.path, withPath)
            .then((rows) => {
              if (state.recs[state.rec]?.path !== cur.path) return;
              state.newCompareRows = rows;
              state.newCompareKey = `${cur.path}|${withPath}`;
              void draw();
            })
            .catch((e) => {
              if (out) out.textContent = `ошибка: ${e}`;
            });
          return;
        }
        if (t.closest("[data-focus-export]")) {
          const cur = state.recs[state.rec];
          const id = state.focusData?.id ?? 0;
          const sessions = state.gvgPick?.length ? state.gvgPick : cur ? [cur.path] : [];
          if (!cur || !id || !sessions.length) return;
          const out = document.getElementById("focus-export-status");
          if (out) out.textContent = "выгружаю…";
          void gvgFocusExport(sessions, id, state.eventMode ? state.gvgEventPeriod : undefined, gvgDate(state))
            .then((files) => {
              const el = document.getElementById("focus-export-status");
              if (el) {
                el.textContent = files.length
                  ? `готово: ${files.find((x) => x.endsWith(".md")) ?? files[0]}`
                  : "нечего выгружать";
              }
            })
            .catch((e) => {
              const el = document.getElementById("focus-export-status");
              if (el) el.textContent = `ошибка: ${e}`;
            });
          return;
        }
        const nt = t.closest<HTMLElement>("[data-newtab]");
        if (nt) {
          state.newTab = nt.dataset.newtab;
          void draw();
          return;
        }
        const tab = t.closest<HTMLElement>("[data-view]");
        if (tab) {
          state.view = tab.dataset.view as ViewId;
          if (!share) prefSet(viewPrefKey, state.view);
          state.row = undefined;
          state.eventsRows = undefined;
          state.anomaliesRows = undefined;
          state.historyRows = undefined;
          state.diplomacyRows = undefined;
          state.damageRows = undefined;
          state.compareRows = undefined;
          state.compareNewRows = undefined;
          void draw();
          return;
        }
        const mk = t.closest<HTMLElement>("[data-gvg-mark]");
        if (mk) {
          const date = mk.dataset.gvgMark ?? "";
          const cur = state.gvgMarks?.[date];
          // Цикл: нет пометки → ГВГ → не ГВГ → снять.
          const next = cur === true ? false : cur === false ? null : true;
          void gvgMark(date, next)
            .then(() => gvgMarks())
            .then((m) => {
              state.gvgMarks = m;
              return gvgEvents(true);
            })
            .then((list) => {
              state.gvgEvents = list;
              void draw();
            })
            .catch((e) => alert(String(e)));
          return;
        }
        const gev = t.closest<HTMLElement>("[data-gvg-event]");
        if (gev) {
          const date = (gev.dataset.gvgEvent ?? "").split("|")[0];
          const e = state.gvgEvents?.find((x) => x.date === date);
          if (!e) return;
          const winBtn = t.closest<HTMLElement>("[data-gvg-window]");
          const period = winBtn ? winBtn.dataset.gvgWindow || undefined : undefined;
          state.gvgEventKey = `${date}|${period ?? ""}`;
          state.gvgEventDate = date;
          state.gvgEventPeriod = period;
          state.gvgPick = e.sessions;
          state.rec = state.recs.findIndex((r) => r.path === e.sessions[0]);
          // Все вкладки смотрят на это же окно.
          state.mapPeriod = period || undefined;
          state.deathsPeriod = period || undefined;
          state.playersPeriod = period || undefined;
          state.focusPeriod = period || undefined;
          state.structuresPeriod = period || undefined;
          dropGvgCaches(state);
          state.mapData = undefined;
          state.mapKey = undefined;
          state.structures = undefined;
          state.structuresKey = undefined;
          state.deathsData = undefined;
          state.deathsKey = undefined;
          state.playersReport = undefined;
          state.playersKey = undefined;
          state.focusData = undefined;
          state.focusRec = undefined;
          state.assistData = undefined;
          state.assistKey = undefined;
          void draw();
          return;
        }
        const rec = t.closest<HTMLElement>("[data-rec]");
        if (rec) {
          state.rec = Number(rec.dataset.rec);
          if (state.view === "gvg" || state.view === "gvg_map" || state.view === "gvg_structures" || state.view === "gvg_focus" || state.view === "gvg_heal" || state.view === "gvg_assist" || state.view === "gvg_deaths" || state.view === "players") {
            const cur = state.recs[state.rec];
            state.gvgPick = cur ? [cur.path] : [];
            dropGvgCaches(state);
          }
          state.grid = undefined;
          state.chatRows = undefined;
          state.tableFile = undefined;
          state.row = undefined;
          state.newFilters = undefined;
          state.newCompareRows = undefined;
          state.newCompareKey = undefined;
          state.newCompareWith = undefined;
          void draw();
          return;
        }
        if (t.closest("[data-table-merge]")) {
          if (!state.tableMergeAll) {
            state.tableMergeAll = true;
            state.tablePick = mergeCandidates(state, "table").map((r) => r.path);
          } else {
            state.tableMergeAll = false;
            state.tablePick = undefined;
            state.tableEditTarget = undefined;
          }
          state.tablePickOpen = false;
          state.grid = undefined;
          state.tableFile = undefined;
          state.row = undefined;
          void draw();
          return;
        }
        if (t.closest("[data-table-pick-open]")) {
          state.tablePickOpen = !state.tablePickOpen;
          void draw();
          return;
        }
        if (t.closest("[data-table-pick-all]")) {
          state.tablePick = mergeCandidates(state, "table").map((r) => r.path);
          state.grid = undefined;
          void draw();
          return;
        }
        if (t.closest("[data-table-pick-none]")) {
          state.tablePick = [];
          void draw();
          return;
        }
        if (t.closest("[data-table-pick-apply]")) {
          if (!state.tablePick?.length) {
            alert("Выберите хотя бы одну запись");
            return;
          }
          state.tablePickOpen = false;
          state.grid = undefined;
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
        const exp = t.closest<HTMLElement>("[data-gvg-export]");
        if (exp) {
          const cur = state.recs[state.rec];
          const picked = gvgSelected(state, cur, false);
          if (picked.length) {
            const box = document.getElementById("gvg-export-status");
            if (box) box.textContent = "сохраняю…";
            const job = picked.length > 1 ? gvgExportMany(picked) : gvgExport(picked[0]);
            void job
              .then((files) => {
                const out = document.getElementById("gvg-export-status");
                if (!out) return;
                out.innerHTML = files.length
                  ? "готово:<br>" + files.map((f) => `<code>${esc(f)}</code>`).join("<br>")
                  : "нечего выгружать";
              })
              .catch((e) => {
                const out = document.getElementById("gvg-export-status");
                if (out) out.textContent = "не удалось: " + String(e);
              });
          }
          return;
        }
        const pdfBtn = t.closest<HTMLElement>("[data-gvg-pdf]");
        if (pdfBtn) {
          const cur = state.recs[state.rec];
          if (cur) {
            const box = document.getElementById("gvg-export-status");
            if (box) box.textContent = "собираю PDF…";
            void gvgPdf(cur.path)
              .then((res) => {
                const out = document.getElementById("gvg-export-status");
                if (!out) return;
                const engine = res.engine === "script" ? "точный скрипт" : "HTML-резерв";
                out.innerHTML =
                  `PDF готов (${engine}):<br><code>${esc(res.path)}</code>` +
                  (res.warning ? `<div class="warn-text">${esc(res.warning)}</div>` : "");
              })
              .catch((e) => {
                const out = document.getElementById("gvg-export-status");
                if (out) out.textContent = "PDF не собран: " + String(e);
              });
          }
          return;
        }
        const periodPdfBtn = t.closest<HTMLElement>("[data-gvg-period-pdf]");
        if (periodPdfBtn) {
          const cur = state.recs[state.rec];
          const picked = gvgSelected(state, cur, false);
          const period = periodPdfBtn.dataset.gvgPeriodPdf || "";
          if (picked.length && period) {
            const box = document.getElementById("gvg-export-status");
            if (box) box.textContent = `собираю полный PDF за ${period}…`;
            void gvgPeriodPdf(picked, period, gvgDate(state))
              .then((res) => {
                const out = document.getElementById("gvg-export-status");
                if (!out) return;
                out.innerHTML = `Полный PDF за ${esc(period)} готов:<br><code>${esc(res.path)}</code>`;
              })
              .catch((e) => {
                const out = document.getElementById("gvg-export-status");
                if (out) out.textContent = `PDF за ${period} не собран: ` + String(e);
              });
          }
          return;
        }
        const zex = t.closest<HTMLElement>("[data-zone-export]");
        if (zex) {
          const cur = state.recs[state.rec];
          if (cur) {
            const box = document.getElementById("zone-export-status");
            if (box) box.textContent = "сохраняю…";
            void zoneExport(cur.path)
              .then((files) => {
                const out = document.getElementById("zone-export-status");
                if (!out) return;
                out.innerHTML = files.length
                  ? "готово:<br>" + files.map((f) => `<code>${esc(f)}</code>`).join("<br>")
                  : "нечего выгружать";
              })
              .catch((e) => {
                const out = document.getElementById("zone-export-status");
                if (out) out.textContent = "не удалось: " + String(e);
              });
          }
          return;
        }
        const ghx = t.closest<HTMLElement>("[data-gvg-history-export]");
        if (ghx) {
          const cur = state.recs[state.rec];
          const picked = gvgSelected(state, cur, true);
          const box = document.getElementById("gvg-history-status");
          if (!picked.length) {
            if (box) box.textContent = "выберите записи";
            return;
          }
          if (box) box.textContent = "сохраняю…";
          void gvgExportMany(picked)
            .then((files) => {
              const out = document.getElementById("gvg-history-status");
              if (!out) return;
              out.innerHTML = files.length
                ? "готово:<br>" + files.map((f) => `<code>${esc(f)}</code>`).join("<br>")
                : "нечего выгружать";
            })
            .catch((e) => {
              const out = document.getElementById("gvg-history-status");
              if (out) out.textContent = "не удалось: " + String(e);
            });
          return;
        }
        const ghp = t.closest<HTMLElement>("[data-gvg-history-pdf]");
        if (ghp) {
          const cur = state.recs[state.rec];
          const picked = gvgSelected(state, cur, true);
          const box = document.getElementById("gvg-history-status");
          if (!picked.length) {
            if (box) box.textContent = "выберите записи";
            return;
          }
          if (box) box.textContent = "собираю PDF…";
          void gvgHistoryPdf(picked)
            .then((file) => {
              const out = document.getElementById("gvg-history-status");
              if (out) out.innerHTML = `PDF готов:<br><code>${esc(file)}</code>`;
            })
            .catch((e) => {
              const out = document.getElementById("gvg-history-status");
              if (out) out.textContent = "PDF не собран: " + String(e);
            });
          return;
        }
        if (t.closest("[data-chat-merge]")) {
          if (!state.chatMergeAll) {
            state.chatMergeAll = true;
            state.chatPick = mergeCandidates(state, "chat").map((r) => r.path);
          } else {
            state.chatMergeAll = false;
            state.chatPick = undefined;
          }
          state.chatPickOpen = false;
          state.chatRows = undefined;
          state.channel = "все";
          state.row = undefined;
          void draw();
          return;
        }
        if (t.closest("[data-chat-pick-open]")) {
          state.chatPickOpen = !state.chatPickOpen;
          void draw();
          return;
        }
        if (t.closest("[data-chat-pick-all]")) {
          state.chatPick = mergeCandidates(state, "chat").map((r) => r.path);
          state.chatRows = undefined;
          void draw();
          return;
        }
        if (t.closest("[data-chat-pick-none]")) {
          state.chatPick = [];
          void draw();
          return;
        }
        if (t.closest("[data-chat-pick-apply]")) {
          if (!state.chatPick?.length) {
            alert("Выберите хотя бы одну запись");
            return;
          }
          state.chatPickOpen = false;
          state.chatRows = undefined;
          state.channel = "все";
          state.row = undefined;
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
      root.addEventListener("change", (e) => {
        const rq = (e.target as HTMLElement).closest<HTMLInputElement>("[data-rec-query]");
        if (rq) {
          state.recQuery = rq.value;
          if (!share) prefSet("pwan:recquery", rq.value);
          state.rec = -1;
          state.gvgPick = undefined;
          dropGvgCaches(state);
          void draw();
          return;
        }
        const eq = (e.target as HTMLElement).closest<HTMLInputElement>("[data-gvg-event-query]");
        if (eq) {
          state.gvgEventQuery = eq.value;
          void draw();
          return;
        }
        const rg = (e.target as HTMLElement).closest<HTMLSelectElement>("[data-rec-gvg]");
        if (rg) {
          state.gvgDayFilter = rg.value === "gvg" ? "gvg" : rg.value === "nogvg" ? "nogvg" : undefined;
          if (state.gvgDayFilter && !state.gvgEvents) {
            // Список событий нужен, чтобы знать, какие дни ГВГ.
            void gvgEvents()
              .then((list) => {
                state.gvgEvents = list;
                void draw();
              })
              .catch(() => void draw());
            return;
          }
          void draw();
          return;
        }
        const rw = (e.target as HTMLElement).closest<HTMLSelectElement>("[data-rec-week]");
        if (rw) {
          state.recWeek = rw.value || undefined;
          if (!share) prefSet("pwan:recweek", rw.value);
          state.rec = -1;
          state.gvgPick = undefined;
          dropGvgCaches(state);
          void draw();
          return;
        }
        const cmpSel = (e.target as HTMLElement).closest<HTMLSelectElement>(
          "#newinfo-compare-with",
        );
        if (cmpSel) {
          state.newCompareWith = cmpSel.value;
          return;
        }
        const editTarget = (e.target as HTMLElement).closest<HTMLSelectElement>(
          "#table-edit-target",
        );
        if (editTarget) {
          state.tableEditTarget = editTarget.value;
          return;
        }
        const tableCb = (e.target as HTMLElement).closest<HTMLInputElement>(
          "input[data-table-pick]",
        );
        if (tableCb) {
          const all = mergeCandidates(state, "table").map((r) => r.path);
          const set = new Set(state.tablePick ?? all);
          if (tableCb.checked) set.add(tableCb.dataset.tablePick!);
          else set.delete(tableCb.dataset.tablePick!);
          state.tablePick = [...set];
          return;
        }
        const chatCb = (e.target as HTMLElement).closest<HTMLInputElement>(
          "input[data-chat-pick]",
        );
        if (chatCb) {
          const all = mergeCandidates(state, "chat").map((r) => r.path);
          const set = new Set(state.chatPick ?? all);
          if (chatCb.checked) set.add(chatCb.dataset.chatPick!);
          else set.delete(chatCb.dataset.chatPick!);
          state.chatPick = [...set];
          return;
        }
        const cb = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-pick]");
        if (!cb) return;
        const r = state.recs[Number(cb.dataset.pick)];
        if (!r) return;
        const set = new Set(state.gvgPick ?? []);
        if (cb.checked) set.add(r.path);
        else set.delete(r.path);
        state.gvgPick = [...set];
        dropGvgCaches(state);
        const count = document.getElementById("pick-count");
        if (count) count.textContent = String(set.size);
      });
      void draw();
      if (opts?.gvgOnly && !share) {
        // События и пометки догружаются после отрисовки: вкладка не ждёт базу.
        void gvgMarks()
          .then((m) => {
            state.gvgMarks = m;
            void draw();
          })
          .catch(() => {});
        void gvgEvents()
          .then((list) => {
            state.gvgEvents = list;
            state.gvgEventsLoading = false;
            void draw();
          })
          .catch(() => {
            state.gvgEventsLoading = false;
            void draw();
          });
      }
    },
  };
}

async function drawView(root: HTMLElement, s: State): Promise<void> {
  if (s.view !== "gvg_map" && s.mapTimer) {
    window.clearInterval(s.mapTimer);
    s.mapTimer = undefined;
  }
  root.querySelector(".ws")?.classList.toggle("focus", s.focus);
  const list = root.querySelector<HTMLElement>("#an-list")!;
  const pane = root.querySelector<HTMLElement>("#an-pane")!;
  const insp = root.querySelector<HTMLElement>("#an-insp")!;
  insp.style.display = "";
  const rec = s.recs[s.rec];
  if (!s.recs.length) {
    list.innerHTML = `<div class="empty">записей нет</div>`;
    pane.innerHTML = "";
    insp.innerHTML = "";
    return;
  }
  // Драконы ГВГ умеют работать по отмеченным записям даже без выделенной.
  if (s.view === "gvg") {
    await drawGvg(s, rec, list, pane, insp);
    return;
  }
  if (rec) {
    if (s.view === "tables") {
      await drawTables(s, rec, list, pane, insp);
    } else if (s.view === "newinfo") {
      await drawNewInfo(s, rec, list, pane, insp);
    } else if (s.view === "chat") {
      await drawChat(s, rec, list, pane, insp);
    } else if (s.view === "gvg_structures") {
      await drawStructures(s, rec, list, pane, insp);
    } else if (s.view === "gvg_map") {
      await drawMap(s, rec, list, pane, insp);
    } else if (s.view === "gvg_focus") {
      await drawGvgFocus(root, s, rec, list, pane, insp);
    } else if (s.view === "gvg_heal") {
      await drawGvgHeal(s, rec, list, pane, insp);
    } else if (s.view === "gvg_assist") {
      await drawGvgAssist(s, rec, list, pane, insp);
    } else if (s.view === "gvg_deaths") {
      await drawGvgDeaths(s, rec, list, pane, insp);
    } else if (s.view === "journal") {
      await drawGvgJournal(s, rec, list, pane, insp);
    } else if (s.view === "players") {
      await drawPlayers(s, rec, list, pane, insp);
    } else if (s.view === "cats") {
      await drawCats(s, rec, list, pane, insp);
    } else if (s.view === "zone") {
      await drawZone(s, rec, list, pane, insp);
    } else if (s.view === "summary") {
      drawSummary(s, rec, list, pane, insp);
    } else {
      drawSimple(s, rec, list, pane, insp);
    }
    return;
  }
  if (s.view === "damage") {
    await drawDamage(s, list, pane, insp);
  } else if ((s.view as string) === "gvg_all") {
    await drawGvgAll(s, list, pane, insp);
  } else if (s.view === "search") {
    await drawSearch(root, s, list, pane, insp);
  } else if (s.view === "events") {
    await drawEvents(s, list, pane, insp);
  } else if (s.view === "history") {
    await drawHistory(s, list, pane, insp);
  } else if (s.view === "anomalies") {
    await drawAnomalies(s, list, pane, insp);
  } else if (s.view === "compare") {
    await drawCompare(root, s, list, pane, insp);
  } else {
    // Без выбранной записи тяжёлые отчёты не считаются.
    list.innerHTML = recList(s);
    pane.innerHTML = `<div class="empty"><b>Запись не выбрана</b>Выберите запись слева.</div>`;
    insp.innerHTML = "";
  }
}

/** Текст элемента в одну строку. */
function mdText(el: Element): string {
  const lines = el.querySelectorAll(".skill-line");
  if (lines.length > 1) {
    return Array.from(lines)
      .map((x) => (x.textContent ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(", ");
  }
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

function mdCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** HTML-таблица → Markdown-таблица. */
function mdTable(t: HTMLTableElement): string {
  const rows = Array.from(t.querySelectorAll("tr")).map((tr) =>
    Array.from(tr.children).map((c) => mdCell(mdText(c))),
  );
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
  const head = norm[0];
  const out = [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
  ];
  for (const r of norm.slice(1)) out.push(`| ${r.join(" | ")} |`);
  return out.join("\n");
}

/** Markdown из готовой панели: заголовки, таблицы и текстовые блоки. */
function paneMarkdown(root: HTMLElement): string {
  const out: string[] = [];
  const push = (s: string) => {
    if (s) out.push(s);
  };
  const walk = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    if (el.hasAttribute("data-pane-export")) return;
    if (["script", "style", "button", "select", "input", "option", "svg", "canvas"].includes(tag)) {
      return;
    }
    if (tag === "table") {
      push(mdTable(el as HTMLTableElement));
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      push(`${"#".repeat(Number(tag[1]))} ${mdText(el)}`);
      return;
    }
    if (tag === "summary") {
      push(`**${mdText(el)}**`);
      return;
    }
    if (tag === "li") {
      push(`- ${mdText(el)}`);
      return;
    }
    const hasBlock = el.querySelector("table, div, section, details, h1, h2, h3, h4, h5, h6, ul, ol");
    if (hasBlock) {
      for (const child of Array.from(el.children)) walk(child);
      return;
    }
    const text = mdText(el);
    if (text) push(text);
  };
  walk(root);
  return out.filter((line, i) => line !== out[i - 1]).join("\n\n");
}

/** Автономный HTML для печати панели в PDF. */
function panePrintHtml(pane: HTMLElement, title: string): string {
  // Canvas в HTML не печатается: заменяем его снимком.
  const clone = pane.cloneNode(true) as HTMLElement;
  const src = Array.from(pane.querySelectorAll("canvas"));
  Array.from(clone.querySelectorAll("canvas")).forEach((dst, i) => {
    const canvas = src[i];
    if (!canvas) return;
    const img = document.createElement("img");
    try {
      img.src = canvas.toDataURL("image/png");
    } catch {
      return;
    }
    img.style.maxWidth = "100%";
    dst.replaceWith(img);
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>
    :root{--bg:#fff;--text:#111;--border:#bbb;--muted:#555;--card:#fff}
    body{font:13px/1.45 "Segoe UI",Arial,sans-serif;color:#111;background:#fff;margin:20px}
    h1{font-size:20px;margin:0 0 10px}
    h2{font-size:17px}h3{font-size:15px;margin:14px 0 6px}
    table{border-collapse:collapse;width:100%;margin:6px 0 12px}
    th,td{border:1px solid #bbb;padding:3px 5px;text-align:left;vertical-align:top;font-size:11.5px}
    th{background:#eee}
    .muted{color:#555}
    .card,.gvg-event,.gvg-dragon,.gvg-sum,.zone-card{border:1px solid #ccc;border-radius:6px;padding:8px;margin:8px 0}
    .gvg-bar{height:10px;background:#eee;margin:4px 0}
    .gvg-seg{height:10px;display:inline-block}
    .gvg-row,.gvg-stat,.tile{display:inline-block;margin:2px 10px 2px 0}
    .tile{border:1px solid #ccc;border-radius:6px;padding:6px 8px}
    .tile .k{font-size:10px;color:#555}.tile .v{font-weight:600}
    .gvg-list{max-height:none}
    button,select,input,[data-pane-export]{display:none}
  </style></head><body><h1>${esc(title)}</h1>${clone.innerHTML}</body></html>`;
}

/** Кнопки «Markdown / PDF» под содержимым любой вкладки разбора. */
function attachPaneExport(root: HTMLElement, s: State): void {
  if (shareMode()) return;
  const pane = root.querySelector<HTMLElement>("#an-pane");
  if (!pane) return;
  pane.querySelector("[data-pane-export]")?.remove();
  if (!pane.textContent?.trim() && !pane.querySelector("table, svg, canvas, [data-gridbox]")) return;
  const rec = s.recs[s.rec];
  const viewTitle = VIEWS.find(([id]) => id === s.view)?.[2] ?? "Разбор";
  const stamp = rec?.started ? mskTime(rec.started) : "";
  const title = `${viewTitle}${rec ? " · " + rec.name : ""}${stamp ? " · " + stamp + " МСК" : ""}`;
  const name = `PW_${viewTitle}_${stamp ? stamp.replace(/[: ]/g, "_") : "без_даты"}`;
  const bar = document.createElement("div");
  bar.className = "head";
  bar.setAttribute("data-pane-export", "");
  bar.style.cssText = "margin-top:10px;flex-wrap:wrap;gap:4px";
  bar.innerHTML = `<span class="t">Экспорт страницы</span><span class="right">
    <button class="btn sm" data-pane-md title="Сохранить видимое содержимое в Markdown">⇩ Markdown</button>
    <button class="btn sm" data-pane-pdf title="Напечатать видимое содержимое в PDF">⇩ PDF</button></span>`;
  bar.querySelector("[data-pane-md]")?.addEventListener("click", () => {
    const text = `# ${title}\n\n${paneMarkdown(pane)}`;
    void saveTextFile(text, name, "md")
      .then((p) => {
        if (p) alert("Сохранено:\n" + p);
      })
      .catch((e) => alert(String(e)));
  });
  bar.querySelector("[data-pane-pdf]")?.addEventListener("click", () => {
    void saveHtmlPdf(panePrintHtml(pane, title), name)
      .then((p) => {
        if (p) alert("PDF готов:\n" + p);
      })
      .catch((e) => alert(String(e)));
  });
  pane.append(bar);
}

/** Дата выбранного события для фильтра ГВГ (только в режиме событий). */
function gvgDate(s: State): string | undefined {
  return s.eventMode ? s.gvgEventDate : undefined;
}

/** Подпись выбранного события: дата · окна · ники. */
function gvgEventLabel(s: State): string {
  const ev = s.gvgEvents?.find((e) => e.date === s.gvgEventDate);
  if (ev) return eventHeading(ev);
  return [s.gvgEventDate, s.gvgEventPeriod].filter(Boolean).join(" · ");
}

/**
 * Событие, к которому относится запись, если пользователь не выбирал его
 * явно (например, карта открыта из «Разборов»). Берём самое свежее событие,
 * где встречается выбранная запись: без даты и окна карта смешивает 20:00 и
 * 22:00 и растягивается на две копии локации.
 */
async function defaultMapEvent(
  s: State,
  picked: string[],
): Promise<{ date?: string; event?: string }> {
  if (s.eventMode && s.gvgEventDate) {
    return { date: s.gvgEventDate, event: s.gvgEventPeriod };
  }
  if (!s.gvgEvents) s.gvgEvents = await gvgEvents().catch(() => []);
  const events = s.gvgEvents ?? [];
  const match = events.find((e) => e.sessions.some((p) => picked.includes(p)));
  const chosen = match ?? events[0];
  if (!chosen) return {};
  return { date: chosen.date, event: chosen.event };
}

function visibleRecs(s: State): { r: Recording; i: number }[] {
  const q = (s.recQuery ?? "").trim().toLowerCase();
  const gvgDates = s.gvgDayFilter ? new Set((s.gvgEvents ?? []).map((e) => e.date)) : null;
  return s.recs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      if (q && !r.name.toLowerCase().includes(q)) return false;
      if (s.recWeek && weekStartOf(r.started ?? 0) !== s.recWeek) return false;
      if (s.recFilter === "mine") return !r.incoming;
      if (s.recFilter === "incoming") return !!r.incoming;
      return true;
    })
    .filter(({ r }) => {
      if (!gvgDates || !s.gvgDayFilter) return true;
      const day = r.started ? mskTime(r.started).split(" ")[0] : "";
      const isGvg = !!day && gvgDates.has(day);
      return s.gvgDayFilter === "gvg" ? isGvg : !isGvg;
    });
}

/** Недели, по которым есть записи, свежие сверху. */
function recWeeks(s: State): string[] {
  return [...new Set(s.recs.map((r) => weekStartOf(r.started ?? 0)).filter(Boolean))].sort().reverse();
}

/** Фильтр записей по дням: ГВГ / не ГВГ. */
function recGvgFilter(s: State): string {
  return `<select data-rec-gvg title="Показать только дни ГВГ или только обычные" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px;font-size:12px">
    <option value="">все дни</option>
    <option value="gvg" ${s.gvgDayFilter === "gvg" ? "selected" : ""}>ГВГ</option>
    <option value="nogvg" ${s.gvgDayFilter === "nogvg" ? "selected" : ""}>не ГВГ</option>
  </select>`;
}

const gvgLiveBtn = (): string =>
  shareMode()
    ? ""
    : `<button class="btn sm pri" data-gvg-live-open title="Создать живую ссылку на выбранные разделы ГВГ">◉ Живая ссылка</button>`;

/** Список ГВГ-событий для страницы «ГВГ»: одна папка на день + выбор окна. */
function gvgEventList(s: State): string {
  const all = s.gvgEvents ?? [];
  const q = (s.gvgEventQuery ?? "").trim().toLowerCase();
  const events = q
    ? all.filter(
        (e) =>
          eventHeading(e).toLowerCase().includes(q) ||
          e.date.includes(q) ||
          (e.windows ?? []).some((w) => w.includes(q)) ||
          (e.recorders ?? []).some((n) => n.toLowerCase().includes(q)) ||
          e.sessions_names.some((n) => n.toLowerCase().includes(q)),
      )
    : all;
  const head = `<div class="head" style="flex-wrap:wrap;gap:4px">
    <span class="t">ГВГ · ${events.length}${q ? ` из ${all.length}` : ""}</span>
    <input data-gvg-event-query placeholder="поиск: дата, окно, ник" value="${esc(s.gvgEventQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:160px" />
    <span style="flex:1"></span>
    ${gvgLiveBtn()}
    <button class="btn sm" data-gvg-events-reload title="Перечитать события из базы">Обновить</button>
  </div>`;
  if (!events.length) {
    return `${head}<div class="empty">${s.gvgEventsLoading ? "Загружаю события…" : q ? "Ничего не найдено" : "ГВГ в базе нет"}</div>`;
  }
  return (
    head +
    events
      .map((e) => {
        const key = `${e.date}|${e.event}`;
        const on = s.gvgEventDate === e.date;
        const windows = e.windows?.length ? e.windows : e.event ? [e.event] : [];
        const mark = s.gvgMarks?.[e.date];
        const markBtn = `<button class="btn sm ${mark === true ? "pri" : ""}" data-gvg-mark="${esc(e.date)}" title="Вручную пометить день как ГВГ / не ГВГ / снять пометку">${mark === true ? "✓ ГВГ" : mark === false ? "✕ не ГВГ" : "ГВГ?"}</button>`;
        const chips = windows.length
          ? `<div class="l2" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">
              <button class="btn sm ${on && !s.gvgEventPeriod ? "pri" : ""}" data-gvg-window="" title="Весь день">весь день</button>
              ${windows.map((w) => `<button class="btn sm ${on && s.gvgEventPeriod === w ? "pri" : ""}" data-gvg-window="${esc(w)}" title="Только окно ${esc(w)}">${esc(w)}</button>`).join("")}
              ${markBtn}
            </div>`
          : `<div class="l2" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">${markBtn}</div>`;
        return `<div class="row ${on ? "on" : ""}" data-gvg-event="${esc(key)}">
          <div class="l1">${esc(eventHeading(e))}</div>
          <div class="l2"><span>${e.sessions.length} источн. · ${e.deaths} записей смертей${e.dragons ? ` · ${e.dragons} др.` : ""}</span></div>
          ${chips}
        </div>`;
      })
      .join("")
  );
}

function recWeekSelect(s: State): string {  const weeks = recWeeks(s);
  if (!weeks.length) return "";
  return `<select data-rec-week title="Переключение по неделям" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px;font-size:12px">
    <option value="">все недели</option>
    ${weeks
      .map((w) => `<option value="${w}" ${s.recWeek === w ? "selected" : ""}>${weekLabel(w)}</option>`)
      .join("")}
  </select>`;
}

function recFilterButtons(s: State): string {
  const b = (id: "all" | "mine" | "incoming", label: string) =>
    `<button class="btn sm ${s.recFilter === id ? "pri" : ""}" data-recfilter="${id}">${label}</button>`;
  return b("all", "Все") + b("mine", "Мои") + b("incoming", "Чужие");
}

type MergeKind = "table" | "chat";

function mergeCandidates(s: State, kind: MergeKind): Recording[] {
  return s.recs.filter((r) => !r.excluded && (kind === "chat" ? r.has_chat : r.tables.length > 0));
}

function mergePicked(s: State, kind: MergeKind, all: Recording[]): Set<string> {
  const pick = kind === "table" ? s.tablePick : s.chatPick;
  return new Set(pick ?? all.map((r) => r.path));
}

function mergePool(s: State, kind: MergeKind): Recording[] {
  const all = mergeCandidates(s, kind);
  const pick = kind === "table" ? s.tablePick : s.chatPick;
  if (!pick) return all;
  return all.filter((r) => pick.includes(r.path));
}

/** Колонка-ключ строки: ID, иначе первая. */
function tableKeyIndex(header: string[]): number {
  const i = header.findIndex((h) => h.trim().toLowerCase() === "id");
  return i >= 0 ? i : 0;
}

function mergePickerHtml(kind: MergeKind, all: Recording[], picked: Set<string>): string {
  const attr = kind === "table" ? "table" : "chat";
  return `<div class="card" style="margin:0 0 8px">
    <div class="hd"><span class="t">Записи для объединения · ${picked.size}</span><span class="right">
      <button class="btn sm" data-${attr}-pick-all>Все</button>
      <button class="btn sm pri" data-${attr}-pick-apply>Применить</button>
    </span></div>
    <div class="bd" style="max-height:190px;overflow:auto">
      ${all
        .map(
          (r) => `<label style="display:flex;align-items:center;gap:8px;padding:3px 0;font-size:12px;cursor:pointer">
            <input type="checkbox" data-${attr}-pick="${esc(r.path)}" ${picked.has(r.path) ? "checked" : ""} />
            <span>${esc(r.name)}</span>
            <span class="muted" style="margin-left:auto">${r.started ? mskTime(r.started) : ""}</span>
          </label>`,
        )
        .join("")}
    </div>
  </div>`;
}

function recStatusText(r: Recording): string {
  if (r.excluded) return "не в базе";
  if (r.has_pcap === false) return "нет pcap";
  if (r.busy && !r.decoded) return "копируется";
  if (r.in_db) return "в базе";
  if (r.decoded) return "расшифрована";
  return r.incoming ? "новая" : "исходная";
}

function recStatus(r: Recording): string {
  const text = recStatusText(r);
  const cls = text === "в базе" || text === "расшифрована" ? "ok-text" : "warn-text";
  const keys = r.incoming && !r.decoded && !r.busy && r.has_keys === false ? " · нет ключей" : "";
  return `<span class="${cls}">${text}${keys}</span>`;
}

/** Заголовок дня в списке записей: одна «папка» с общим названием. */
function recDayHeader(g: RecDayGroup, open: boolean): string {
  return `<div class="row" data-day-toggle="${esc(g.key)}" style="background:rgba(120,150,220,.07)">
    <div class="l1">📁 ${esc(g.label)}</div>
    <div class="l2"><span>${g.items.length} записей</span><span class="muted">${open ? "свернуть" : "развернуть"}</span></div>
  </div>`;
}

function recList(s: State): string {
  if (s.eventMode) return gvgEventList(s);
  const vis = visibleRecs(s);
  const row = ({ r, i }: RecItem, grouped = false) => `<div class="row ${i === s.rec ? "on" : ""}" data-rec="${i}"${grouped ? ` style="margin-left:10px;border-left:3px solid rgba(120,150,220,.55);background:rgba(120,150,220,.05)"` : ""}>
      <div class="l1">${esc(r.name)}</div>
      <div class="l2">${recStatus(r)}<span>${bytes(r.size)}</span></div>
      ${r.started ? `<div class="l2"><span>${mskTime(r.started)} МСК</span></div>` : ""}
      ${r.error ? `<div class="l2"><span class="warn-text" title="${esc(r.error)}">${esc(r.error.length > 90 ? r.error.slice(0, 90) + "…" : r.error)}</span></div>` : ""}
    </div>`;
  const groups = groupRecordingsByDay(vis);
  return `<div class="head" style="flex-wrap:wrap;gap:4px"><span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<input data-rec-query placeholder="фильтр по имени" value="${esc(s.recQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:140px" />${recWeekSelect(s)}${recGvgFilter(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button><button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button><button class="btn sm" data-reparse-all title="Переразобрать все записи текущим парсером">Обновить все</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span></div>` + decodeQueueHtml(s) +
    groups.map((g) => {
      if (g.items.length === 1) return row(g.items[0]);
      const open = (s.openDays ?? []).includes(g.key) || g.items.some((x) => x.i === s.rec);
      return recDayHeader(g, open) + (open ? g.items.map((it) => row(it, true)).join("") : "");
    }).join("");
}

function gvgSelected(s: State, rec: Recording | undefined, all: boolean): string[] {
  if (s.gvgPick) return s.gvgPick;
  if (all) return visibleRecs(s).filter(({ r }) => !r.excluded).map(({ r }) => r.path);
  return rec ? [rec.path] : [];
}

function dropGvgCaches(s: State): void {
  s.gvg = undefined;
  s.gvgRec = undefined;
  s.gvgAll = undefined;
  s.gvgAllKey = undefined;
  s.healData = undefined;
  s.healKey = undefined;
  s.focusData = undefined;
  s.focusRec = undefined;
  s.focusEffects = undefined;
  s.focusEffectsKey = undefined;
  s.focusPeerEffects = undefined;
  s.focusPeerEffectsKey = undefined;
  s.journal = undefined;
  s.journalKey = undefined;
}

function recListPick(s: State, picked: Set<string>): string {
  if (s.eventMode) return gvgEventList(s);
  const vis = visibleRecs(s);
  const row = ({ r, i }: RecItem, grouped = false) => `<div class="row ${i === s.rec ? "on" : ""}" data-rec="${i}"${grouped ? ` style="margin-left:10px;border-left:3px solid rgba(120,150,220,.55);background:rgba(120,150,220,.05)"` : ""}>
      <div class="l1"><input type="checkbox" data-pick="${i}" ${picked.has(r.path) ? "checked" : ""} /> ${esc(r.name)}</div>
      <div class="l2">${recStatus(r)}<span>${bytes(r.size)}</span></div>
      ${r.started ? `<div class="l2"><span>${mskTime(r.started)} МСК</span></div>` : ""}
      ${r.error ? `<div class="l2"><span class="warn-text" title="${esc(r.error)}">${esc(r.error.length > 90 ? r.error.slice(0, 90) + "…" : r.error)}</span></div>` : ""}
    </div>`;
  const groups = groupRecordingsByDay(vis);
  return `<div class="head" style="flex-wrap:wrap;gap:4px">
      <span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<input data-rec-query placeholder="фильтр по имени" value="${esc(s.recQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:140px" />${recWeekSelect(s)}${recGvgFilter(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button>${gvgLiveBtn()}<button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button><button class="btn sm" data-reparse-all title="Переразобрать все записи текущим парсером">Обновить все</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span>
    </div>
    ${decodeQueueHtml(s)}
    <div class="head" style="flex-wrap:wrap;gap:4px">
      <span class="chip" id="pick-count">${picked.size}</span>
      <button class="btn sm" data-pick-all>Все</button>
      <button class="btn sm" data-pick-none>Снять</button>
      <button class="btn sm pri" data-pick-show>Показать</button>
    </div>` +
    groups.map((g) => {
      if (g.items.length === 1) return row(g.items[0]);
      const open = (s.openDays ?? []).includes(g.key) || g.items.some((x) => picked.has(x.r.path));
      return recDayHeader(g, open) + (open ? g.items.map((it) => row(it, true)).join("") : "");
    }).join("");
}

function drawSummary(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): void {
  list.innerHTML = recList(s);
  pane.innerHTML = `
    <div class="tiles">
      <div class="tile ${rec.excluded || !rec.decoded ? "w" : "g"}"><div class="k">Состояние</div><div class="v ${rec.excluded || !rec.decoded ? "warn-text" : "ok-text"}">${esc(recStatusText(rec))}</div><div class="s">${rec.excluded ? "разбор только локальный" : rec.decoded ? "потоки непустые" : rec.has_pcap === false ? "папка без pcap" : "ключ не найден"}</div></div>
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
    <div class="card"><div class="hd"><span class="t">Файлы записи</span><span class="right"><button class="btn sm" data-check-rec title="Проверить pcap, ключи и прошлый разбор">Проверить</button><button class="btn sm" data-reparse title="Заново расшифровать pcap и обновить базу" ${rec.has_pcap === false ? "disabled" : ""}>Переразобрать</button><button class="btn sm" data-open-rec title="Открыть папку этой записи">Открыть папку</button><button class="btn sm" data-export-one title="Скопировать pcap и ключи этой записи">pcap+ключи</button><button class="btn sm ${rec.excluded ? "pri" : "danger"}" data-exclude-rec title="Данные записи не будут учитываться в базе">${rec.excluded ? "Вернуть в базу" : "Не учитывать в базе"}</button><span class="chip">${rec.tables.length + 1} файлов</span></span></div>
      <div class="bd"><div class="filelist">
        ${rec.tables.map((t) => `<div class="file"><span>▤</span><span class="nm">таблицы\\${esc(t)}</span><span class="sz">таблица</span></div>`).join("")}
        ${rec.has_chat ? `<div class="file"><span>▤</span><span class="nm">чат_весь.csv</span><span class="sz">чат</span></div>` : ""}
        <div class="file"><span>▣</span><span class="nm">s2c.bin / c2s.bin</span><span class="sz">расшифрованные потоки</span></div>
      </div></div></div>`;
  insp.innerHTML = `
    <h3>Запись</h3>
    <div class="kv"><span class="k">Имя</span><span class="v">${esc(rec.name)}</span>
      <span class="k">Начало</span><span class="v">${rec.started ? mskTime(rec.started) + " МСК" : "неизвестно"}</span>
      <span class="k">Размер</span><span class="v">${bytes(rec.size)}</span>
      <span class="k">Расшифровка</span><span class="v">${rec.decoded ? "есть" : "нет"}</span>
      <span class="k">В базе</span><span class="v">${rec.in_db ? "да" : "нет"}</span>
      ${rec.error ? `<span class="k">Ошибка</span><span class="v warn-text">${esc(rec.error)}</span>` : ""}
      <span class="k">Таблиц</span><span class="v">${rec.tables.length}</span></div>
    <button class="btn danger" data-delete-rec style="width:100%;margin-top:10px" title="Перенести запись в _Удалённые и убрать из базы">Удалить разбор…</button>`;
}

async function drawTables(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  const allMerge = mergeCandidates(s, "table");
  let pool = s.tableMergeAll ? mergePool(s, "table") : [rec];
  if (s.tableMergeAll && !pool.length && allMerge.length) pool = allMerge;
  const names = s.tableMergeAll
    ? Array.from(new Set(pool.flatMap((r) => r.tables))).sort()
    : rec.tables;
  if (!names.length) {
    list.innerHTML = `<div class="head"><span class="t">Таблицы</span></div><div class="empty">таблиц нет</div>`;
    pane.innerHTML = `<div class="empty"><b>Таблицы не собраны</b>Разберите запись или откройте другую.</div>`;
    insp.innerHTML = "";
    return;
  }
  if (!s.tableFile || !names.includes(s.tableFile)) s.tableFile = names[0];
  const able = pool.filter((r) => r.tables.includes(s.tableFile!));
  if (s.tableMergeAll && (!s.tableEditTarget || !able.some((r) => r.path === s.tableEditTarget))) {
    s.tableEditTarget = able[0]?.path ?? pool[0]?.path;
  }
  const count = (name: string) => pool.filter((r) => r.tables.includes(name)).length;
  const pickedCount = s.tablePick?.length ?? allMerge.length;
  list.innerHTML = `<div class="head" style="flex-wrap:wrap;gap:4px"><span class="t">Таблицы · ${names.length}</span>
      <button class="btn sm ${s.tableMergeAll ? "pri" : ""}" data-table-merge title="Показать таблицу из нескольких записей">Все записи</button>
      ${s.tableMergeAll ? `<button class="btn sm ${s.tablePickOpen ? "pri" : ""}" data-table-pick-open title="Выбрать записи">Записи · ${pickedCount}</button>` : ""}</div>` +
    names.map((t) => `<div class="row ${t === s.tableFile ? "on" : ""}" data-table="${esc(t)}">
      <div class="l1">${esc(t)}</div><div class="l2"><span>${s.tableMergeAll ? `${count(t)} записей` : "CSV из потока"}</span></div></div>`).join("");
  if (!s.grid) {
    s.grid = s.tableMergeAll
      ? await tableMany(pool.map((r) => r.path), s.tableFile)
      : await table(rec.path, s.tableFile);
  }
  const g = s.grid;
  const save = () => saveTable(rec.path, s.tableFile!, g.header, g.rows);
  const saveMergedCell = async (ri: number, ci: number, value: string) => {
    const targetPath = s.tableEditTarget;
    if (!targetPath || !s.tableFile) return;
    const colName = g.header[ci] ?? "";
    let target: TableData;
    try {
      target = await table(targetPath, s.tableFile);
    } catch {
      target = { header: [...g.header], rows: [] };
    }
    const keyIdx = tableKeyIndex(g.header);
    const key = g.rows[ri]?.[keyIdx] ?? "";
    const tKeyIdx = tableKeyIndex(target.header);
    let tRow = key ? target.rows.find((r) => (r[tKeyIdx] ?? "") === key) : undefined;
    let tCol = target.header.indexOf(colName);
    if (!tRow) {
      tRow = target.header.map((h) => {
        const gi = g.header.indexOf(h);
        return gi >= 0 ? (g.rows[ri]?.[gi] ?? "") : "";
      });
      target.rows.push(tRow);
      if (tCol < 0) {
        target.header.push(colName);
        target.rows.forEach((r) => r.push(""));
        tCol = target.header.length - 1;
      }
      tRow[tCol] = value;
    } else {
      if (tCol < 0) {
        target.header.push(colName);
        target.rows.forEach((r) => r.push(""));
        tCol = target.header.length - 1;
      }
      tRow[tCol] = value;
    }
    await saveTable(targetPath, s.tableFile, target.header, target.rows);
  };
  let personaHtml = "";
  const drawInsp = () => {
    insp.innerHTML = `
      <h3>Таблица</h3>
      <div class="kv"><span class="k">Файл</span><span class="v">${esc(s.tableFile ?? "")}</span>
        <span class="k">Строк</span><span class="v">${g.rows.length}</span>
        <span class="k">Колонок</span><span class="v">${g.header.length}</span>
        <span class="k">Режим</span><span class="v">${s.tableMergeAll ? `все записи (${pool.length})` : "одна запись"}</span></div>
      ${s.row !== undefined && g.rows[s.row] ? `
        <div class="mini"><div class="t">Строка ${s.row + 1}</div>
          ${g.header.map((h, i) => `<div class="row"><span>${esc(h)}</span><b>${esc(g.rows[s.row!][i] ?? "")}</b></div>`).join("")}
        </div>` : ""}
      <div data-persona>${personaHtml}</div>`;
  };
  const loadPersona = async (rowIndex: number) => {
    if (rowIndex !== s.row) return;
    const row = g.rows[rowIndex];
    if (!row) return;
    const file = (s.tableFile ?? "").toLowerCase();
    let idIdx = g.header.findIndex((h) => h === "id" || h === "ID" || h === "Персонаж");
    if (file.includes("guilds")) idIdx = g.header.indexOf("Мастер");
    if (idIdx < 0) return;
    const id = Number(row[idIdx]);
    if (!id) return;
    personaHtml = `<div class="muted" style="font-size:12px">ищу персонажа в базе…</div>`;
    drawInsp();
    const c = await dbCharacter(id);
    if (rowIndex !== s.row) return;
    personaHtml = c
      ? `<div class="mini"><div class="t">Персонаж из базы</div>
          <div class="row"><span>Ник</span><b>${esc(c.nick)}</b></div>
          <div class="row"><span>Класс</span><b>${esc(c.cls) || "—"}</b></div>
          <div class="row"><span>Уровень</span><b>${esc(c.level) || "—"}</b></div>
          <div class="row"><span>Клан</span><b>${esc(c.guild) || "—"} ${c.guild_id ? "(" + c.guild_id + ")" : ""}</b></div>
          <div class="row"><span>Должность</span><b>${esc(c.post) || "—"}</b></div>
          <div class="row"><span>Доблесть</span><b>${esc(c.merit) || "—"}</b></div>
          ${c.prev_nicks.length ? `<div class="row"><span>Бывшие ники</span><b>${c.prev_nicks.map(esc).join(", ")}</b></div>` : ""}
          ${c.clan_history.length ? `<div class="row"><span>Гильдии</span><b>${c.clan_history.map(esc).join(", ")}</b></div>` : ""}
        </div>`
      : `<div class="muted" style="font-size:12px">Персонаж ${id} в базе не найден.</div>`;
    drawInsp();
  };
  const picker =
    s.tableMergeAll && s.tablePickOpen
      ? mergePickerHtml("table", allMerge, mergePicked(s, "table", allMerge))
      : "";
  const targetSelect =
    s.tableMergeAll && able.length
      ? `<label class="muted" style="font-size:11px;display:flex;align-items:center;gap:6px">Правки в:
          <select id="table-edit-target" style="max-width:220px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:3px 6px">
            ${able
              .map(
                (r) =>
                  `<option value="${esc(r.path)}"${r.path === s.tableEditTarget ? " selected" : ""}>${esc(r.name)}</option>`,
              )
              .join("")}
          </select></label>`
      : "";
  pane.innerHTML = `${picker}<div class="card" style="margin:0"><div data-gridbox="tables"></div>
    <div class="foot"><span>${esc(s.tableFile ?? "")}</span>${targetSelect}<span class="grow"></span><span>${s.tableMergeAll ? `объединено записей: ${pool.length}` : "строка: подробности справа"}</span></div></div>`;
  mountGrid(pane, "tables", g.header, g.rows, {
    selected: s.row ?? -1,
    onSelect: (i) => { s.row = i; personaHtml = ""; drawInsp(); void loadPersona(i); },
    onEditCell: async (ri, ci, value) => {
      if (s.tableMergeAll) await saveMergedCell(ri, ci, value);
      else await save();
    },
    ...(s.tableMergeAll
      ? {}
      : {
          onDeleteRow: async (i: number) => {
            g.rows.splice(i, 1);
            s.row = undefined;
            personaHtml = "";
            await save();
            await drawTables(s, rec, list, pane, insp);
          },
        }),
  });
  drawInsp();
}

async function drawNewInfo(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.newInfo || s.newInfoRec !== rec.path) {
    s.newInfo = await newInfo(rec.path);
    s.newInfoRec = rec.path;
  }
  const r = s.newInfo;
  const sections = [
    ["characters", "Персонажи", r.characters],
    ["guilds", "Гильдии", r.guilds],
    ["names", "Ники", r.names],
    ["classes", "Классы", r.classes],
    ["clans", "Кланы", r.clans],
    ["changes", "Изменения", r.changes],
  ] as const;
  const current = sections.find((x) => x[0] === (s.newTab ?? "characters")) ?? sections[0];
  const data = current[2];
  const others = s.recs.filter((x) => x.path !== rec.path);
  if (!s.newCompareWith || !others.some((x) => x.path === s.newCompareWith)) {
    s.newCompareWith = (s.recs[s.rec + 1] ?? others[0])?.path ?? "";
  }
  const other = others.find((x) => x.path === s.newCompareWith);
  const cmpKey = `${rec.path}|${s.newCompareWith ?? ""}`;
  const cmp = s.newCompareRows && s.newCompareKey === cmpKey ? s.newCompareRows : undefined;
  const cmpCard = cmp
    ? `<div class="card" style="margin-top:10px"><div class="hd"><span class="t">Изменения относительно ${esc(other?.name ?? "")}</span><span class="right"><span class="chip">${cmp.rows.length}</span></span></div>
        ${cmp.rows.length ? `<div data-gridbox="newinfo-compare"></div>` : `<div class="empty">Новых объектов и изменений полей нет.</div>`}</div>`
    : "";
  pane.innerHTML = `
    <div class="tabs">${sections
      .map(
        ([id, title, t]) =>
          `<button data-newtab="${id}" class="${id === current[0] ? "on" : ""}">${title} · ${t.rows.length}</button>`,
      )
      .join("")}</div>
    <div data-gridbox="newinfo"></div>${cmpCard}`;
  if (data.rows.length) {
    mountGrid(pane, `newinfo-${current[0]}`, data.header, data.rows, {
      defaultWrap: true,
      initialFilters: s.newFilters?.[current[0]],
      onFilterChange: (f) => {
        (s.newFilters ??= {})[current[0]] = f;
      },
    });
  } else {
    pane.querySelector<HTMLElement>('[data-gridbox="newinfo"]')!.innerHTML =
      `<div class="empty"><b>Новой информации нет</b>В этой записи не появилось новых объектов или значений.</div>`;
  }
  if (cmp?.rows.length) {
    mountGrid(pane, "newinfo-compare", cmp.header, cmp.rows, { defaultWrap: true });
  }
  const started = r.started ?? rec.started ?? 0;
  const options = others
    .map(
      (x) =>
        `<option value="${esc(x.path)}"${x.path === s.newCompareWith ? " selected" : ""}>${esc(x.name)}</option>`,
    )
    .join("");
  insp.innerHTML = `
    <h3>Новая информация</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${esc(r.source || rec.name)}</span>
      <span class="k">Начало</span><span class="v">${started ? mskTime(started) + " МСК" : "неизвестно"}</span>
      <span class="k">Персонажи</span><span class="v">${r.characters.rows.length}</span>
      <span class="k">Гильдии</span><span class="v">${r.guilds.rows.length}</span>
      <span class="k">Ники</span><span class="v">${r.names.rows.length}</span>
      <span class="k">Классы</span><span class="v">${r.classes.rows.length}</span>
      <span class="k">Кланы</span><span class="v">${r.clans.rows.length}</span>
      <span class="k">Изменения</span><span class="v">${r.changes.rows.length}</span>
    </div>
    <button class="btn" data-newinfo-export style="width:100%;margin-top:10px">⇩ Выгрузить все разделы</button>
    <div id="newinfo-export-status" class="muted" style="font-size:11px;margin-top:8px;word-break:break-all"></div>
    <div class="mini" style="margin-top:10px"><div class="t">Сравнить с записью</div>
      ${others.length
        ? `<select id="newinfo-compare-with" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${options}</select>
           <button class="btn" data-newinfo-compare style="width:100%;margin-top:6px">⇄ Сравнить</button>
           <div id="newinfo-compare-status" class="muted" style="font-size:11px;margin-top:6px"></div>`
        : `<div class="muted" style="font-size:12px">Других записей нет.</div>`}
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>`;
}

async function drawChat(s: State, rec: Recording, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  const allMerge = mergeCandidates(s, "chat");
  let pool = s.chatMergeAll ? mergePool(s, "chat") : [rec];
  if (s.chatMergeAll && !pool.length && allMerge.length) pool = allMerge;
  if (!s.chatRows) {
    s.chatRows = s.chatMergeAll ? await chatMany(pool.map((r) => r.path)) : await chat(rec.path);
  }
  const c = s.chatRows;
  await loadSmileys();
  const channels = [...new Set(c.rows.map((r) => r[3]).filter(Boolean))];
  const pickedCount = s.chatPick?.length ?? allMerge.length;
  list.innerHTML = `<div class="head" style="flex-wrap:wrap;gap:4px"><span class="t">${s.chatMergeAll ? "Чат · несколько записей" : "Каналы"}</span>
      <button class="btn sm ${s.chatMergeAll ? "pri" : ""}" data-chat-merge title="Собрать чат из нескольких записей">Все записи</button>
      ${s.chatMergeAll ? `<button class="btn sm ${s.chatPickOpen ? "pri" : ""}" data-chat-pick-open title="Выбрать записи">Записи · ${pickedCount}</button>` : ""}</div>
    <div class="row ${s.channel === "все" ? "on" : ""}" data-channel="все"><div class="l1">Все каналы</div></div>` +
    channels.map((ch) => `<div class="row ${s.channel === ch ? "on" : ""}" data-channel="${esc(ch)}">
      <div class="l1">Канал ${esc(ch)}</div><div class="l2"><span>${c.rows.filter((r) => r[3] === ch).length} сообщений</span></div></div>`).join("");
  const indexes = c.rows.map((_, i) => i).filter((i) => s.channel === "все" || c.rows[i][3] === s.channel);
  const rows = indexes.map((i) => c.rows[i]);
  let chatPersona = "";
  const drawInsp = () => {
    const msg = s.row !== undefined ? (rows[s.row]?.[7] ?? "") : "";
    const smileys = smileyList(msg);
    insp.innerHTML = `<h3>Сообщение${
      s.row !== undefined && s.myNick && (rows[s.row]?.[6] ?? "").toLowerCase() === s.myNick.toLowerCase()
        ? ' <span class="chip">это вы</span>'
        : ""
    }</h3>` + (s.row !== undefined && rows[s.row]
      ? `<div class="kv">${c.header.map((h, i) => `<span class="k">${esc(h)}</span><span class="v">${esc(rows[s.row!][i] ?? "")}</span>`).join("")}</div>
         <div class="chatmsg">${renderChat(msg)}</div>
         ${smileys ? `<div class="mini"><div class="t">Смайлы</div><div class="row"><span>Набор</span><b>${esc(rows[s.row!][4] ?? "")}</b></div><div class="row"><span>Использованы</span><b>${esc(smileys)}</b></div></div>` : ""}
         <div data-chat-persona>${chatPersona}</div>`
      : `<div class="muted" style="font-size:12px">Выберите сообщение в таблице.</div>`);
  };
  const loadChatPersona = async (rowIndex: number) => {
    if (rowIndex !== s.row) return;
    const id = Number(rows[rowIndex]?.[5] ?? 0);
    if (!id) { chatPersona = ""; drawInsp(); return; }
    chatPersona = `<div class="muted" style="font-size:12px">ищу автора в базе…</div>`;
    drawInsp();
    const p = await dbCharacter(id);
    if (rowIndex !== s.row) return;
    chatPersona = p
      ? `<div class="mini"><div class="t">Автор</div>
          <div class="row"><span>Ник</span><b>${esc(p.nick)}</b></div>
          <div class="row"><span>Класс</span><b>${esc(p.cls) || "—"}</b></div>
          <div class="row"><span>Клан</span><b>${esc(p.guild) || "—"} ${p.guild_id ? "(" + p.guild_id + ")" : ""}</b></div>
          <div class="row"><span>Должность</span><b>${esc(p.post) || "—"}</b></div></div>`
      : `<div class="muted" style="font-size:12px">Автор ${id} в базе не найден.</div>`;
    drawInsp();
  };
  const editable = !s.chatMergeAll;
  const picker =
    s.chatMergeAll && s.chatPickOpen
      ? mergePickerHtml("chat", allMerge, mergePicked(s, "chat", allMerge))
      : "";
  pane.innerHTML = `${picker}
    <div class="card" style="margin:0"><div class="hd"><span class="t">Чат${s.chatMergeAll ? " · несколько записей" : ""}</span><span class="right"><span class="chip">${rows.length}</span></span></div>
      <div data-gridbox="chat"></div></div>`;
  mountGrid(pane, "chat", c.header, rows, {
    selected: s.row ?? -1,
    rowClass: (_i, r) =>
      s.myNick && (r[6] ?? "").toLowerCase() === s.myNick.toLowerCase() ? "mine" : "",
    onSelect: (i) => { s.row = i; chatPersona = ""; drawInsp(); void loadChatPersona(i); },
    ...(editable
      ? {
          onEditCell: async () => { await saveChat(rec.path, c.header, c.rows); },
          onDeleteRow: async (i: number) => {
            c.rows.splice(indexes[i], 1);
            s.row = undefined;
            await saveChat(rec.path, c.header, c.rows);
            await drawChat(s, rec, list, pane, insp);
          },
        }
      : {}),
  });
  drawInsp();
}

async function drawDamage(s: State, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.damageRows) s.damageRows = await dbDamage();
  const d = s.damageRows;
  const total = d.rows.reduce((n, r) => n + (Number(r[5]) || 0), 0);
  const attackers = new Set(d.rows.map((r) => r[2])).size;
  const bySkill = new Map<string, number>();
  for (const r of d.rows) {
    const k = r[4] || "авто";
    bySkill.set(k, (bySkill.get(k) ?? 0) + (Number(r[5]) || 0));
  }
  const topSkill = [...bySkill.entries()].sort((a, b) => b[1] - a[1])[0];
  pane.innerHTML = `
    <div class="tiles" style="margin-bottom:10px">
      <div class="tile g"><div class="k">Удары</div><div class="v">${d.rows.length}</div><div class="s">всего в базе</div></div>
      <div class="tile t"><div class="k">Урон</div><div class="v">${total.toLocaleString("ru-RU")}</div><div class="s">сумма</div></div>
      <div class="tile w"><div class="k">Атакующие</div><div class="v">${attackers}</div><div class="s">уникальных ID</div></div>
      <div class="tile"><div class="k">Топ навык</div><div class="v">${topSkill ? esc(topSkill[0]) : "—"}</div><div class="s">${topSkill ? topSkill[1].toLocaleString("ru-RU") : ""}</div></div>
    </div>
    <div class="card" style="margin:0"><div class="hd"><span class="t">Удары</span>
    <span class="right"><span class="chip">${d.rows.length}</span><span class="chip">сумма ${total.toLocaleString("ru-RU")}</span></span></div>
    ${d.rows.length ? `<div data-gridbox="damage"></div>` : `<div class="empty"><b>Ударов нет</b>Пакет 34 в записях не разобран или отсутствует.</div>`}</div>`;
  if (d.rows.length) {
    mountGrid(pane, "damage", d.header, d.rows, {
      onSelect: (i) => {
        const r = d.rows[i];
        insp.innerHTML = r
          ? `<h3>Удар</h3><div class="kv">${d.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>
             <div class="muted" style="font-size:11px">Цель — runtime-WID; имя появится после снимка клиента.</div>`
          : "";
      },
    });
  }
  insp.innerHTML = `<h3>Бой</h3><div class="muted" style="font-size:12px">Урон из пакета 34. Направление: 0 — исходящий, 1 — входящий, 2 — неизвестно.</div>`;
}

async function drawGvg(
  s: State,
  rec: Recording | undefined,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick;
  list.innerHTML = recListPick(s, new Set(picked));
  if (!picked.length) {
    pane.innerHTML = `<div class="empty"><b>Записи не выбраны</b>Отметьте записи слева и нажмите «Показать».</div>`;
    insp.innerHTML = `<h3>Драконы ГВГ</h3><div class="muted" style="font-size:12px">Выберите одну или несколько записей.</div>`;
    return;
  }
  const key = `${picked.join("|")}|${s.eventMode ? s.gvgEventPeriod ?? "" : ""}|${gvgDate(s) ?? ""}`;
  if (!s.gvg || s.gvgRec !== key) {
    s.gvg =
      s.eventMode && s.gvgEventPeriod
        ? await gvgReportManyPeriod(picked, s.gvgEventPeriod, gvgDate(s))
        : picked.length === 1
          ? await gvgReport(picked[0])
          : await gvgReportMany(picked);
    s.gvgRec = key;
  }
  const r = s.gvg;
  // В режиме событий показываем только выбранную дату и окно.
  const shownEvents =
    s.eventMode && s.gvgEventDate
      ? r.events.filter(
          (ev) => ev.date === s.gvgEventDate && (!s.gvgEventPeriod || ev.event === s.gvgEventPeriod),
        )
      : r.events;
  if (!s.gvgCoverage || s.gvgCoverageKey !== picked.join("|")) {
    s.gvgCoverage = await gvgCoverage(picked);
    s.gvgCoverageKey = picked.join("|");
  }
  const cov = s.gvgCoverage;
  const singleRec = picked.length === 1 ? s.recs.find((x) => x.path === picked[0]) : undefined;
  const dragons = shownEvents.reduce((n, e) => n + e.dragons.length, 0);
  const players = r.summary.clans.reduce((n, c) => n + c.rows.length, 0);
  // Папка отчётов: дата события в виде ГГГГ-ММ-ДД, как её создаёт сервер.
  const dayFolder = shownEvents[0]?.date
    ? shownEvents[0].date.split(".").reverse().join("-")
    : "ГГГГ-ММ-ДД";
  pane.innerHTML = dragons
    ? `<div class="gvg">${shownEvents.map(gvgEventHtml).join("")}${cov ? gvgCoverageHtml(cov) : ""}${s.eventMode && s.gvgEventDate ? "" : gvgSummaryHtml(r.summary)}</div>`
    : `<div class="empty"><b>ГВГ в выбранных записях нет</b>Дракон определяется по потолочному урону 100 000 по одной цели. Если урон не разобран, проверьте экран «Бой».</div>`;
  virtualizeGvgSummary(pane);
  insp.innerHTML = `
    <h3>Драконы ГВГ</h3>
    <div class="kv">
      ${s.gvgEventKey ? `<span class="k">Событие</span><span class="v">${esc(gvgEventLabel(s))}</span>` : ""}
      <span class="k">Записей</span><span class="v">${picked.length}</span>
      <span class="k">Драконов</span><span class="v">${dragons}</span>
      <span class="k">Событий</span><span class="v">${shownEvents.length}</span>
      <span class="k">Игроков</span><span class="v">${players}</span>
      ${cov ? `<span class="k">Видно игроков</span><span class="v">${cov.players}</span>
      <span class="k">Гильдий</span><span class="v">${cov.guilds}</span>
      <span class="k">Машин</span><span class="v">${cov.machines}</span>
      <span class="k">Строений</span><span class="v">${cov.structures}</span>` : ""}
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>
    <div class="muted" style="font-size:12px;margin:10px 0 6px">Составы — только те, кто нанёс урон драконам; урон разложен по каждому дракону. При нескольких записях у игрока берётся максимальный урон, без двойного счёта.</div>
    <button class="btn no-share" data-gvg-export style="width:100%">⇩ Выгрузить CSV + Markdown</button>
    ${picked.length === 1 ? `<button class="btn no-share" data-gvg-pdf style="width:100%;margin-top:6px">⇩ Собрать PDF-разбор</button>` : ""}
    ${shownEvents
      .map(
        (ev) =>
          `<button class="btn no-share" data-gvg-period-pdf="${esc(ev.event)}" style="width:100%;margin-top:6px">⇩ Полный PDF · ГВГ ${esc(ev.event)}</button>`,
      )
      .join("")}
    <div id="gvg-pdf-check" class="muted" style="font-size:11px;margin-top:4px"></div>
    <div id="gvg-export-status" class="muted" style="font-size:11px;margin-top:8px;word-break:break-all"></div>
    <div class="muted" style="font-size:11px;margin-top:8px">Папка: <code>Данные\\отчёты\\ГВГ\\${esc(dayFolder)}\\${picked.length === 1 ? esc(singleRec?.name ?? "") : "объединённый"}</code></div>`;
  if (picked.length === 1 && !shareMode()) {
    void gvgPdfCheck().then((st) => {
      const el = document.getElementById("gvg-pdf-check");
      if (!el) return;
      el.textContent = st.ready ? "PDF: точный скрипт готов" : "PDF: HTML-резерв — " + st.detail;
      el.className = st.ready ? "ok-text" : "warn-text";
    });
  }
}

const GVG_COLORS: Record<string, string> = {
  Eternals: "#5aa9ff",
  Aura: "#ff7a70",
  "Не игрок": "#4a5568",
};

const gvgColor = (name: string): string => GVG_COLORS[name] ?? "#7c8ba3";

const kk = (n: number): string => `${(n / 1e6).toFixed(2)}кк`;

const numRu = (n: number): string => Math.round(n).toLocaleString("ru-RU");

function gvgCoverageHtml(c: GvgCoverageUnion): string {
  const rows = c.sessions
    .map(
      (s) =>
        `<div class="file"><span>▤</span><span class="nm">${esc(s.name)}</span><span class="sz">${s.players} игроков${s.new_players ? ` (+${s.new_players})` : ""} · ${s.machines} машин${s.new_machines ? ` (+${s.new_machines})` : ""} · ${s.controls} чертежей</span></div>`,
    )
    .join("");
  return `<div class="card" style="margin:0 0 10px">
    <div class="hd"><span class="t">Покрытие</span><span class="right"><span class="chip">${c.sessions.length} записей</span></span></div>
    <div class="bd">
      <div class="tiles" style="margin-bottom:8px">
        <div class="tile"><div class="k">Игроков</div><div class="v">${c.players}</div><div class="s">объединение</div></div>
        <div class="tile"><div class="k">Гильдий</div><div class="v">${c.guilds}</div><div class="s">видно в записях</div></div>
        <div class="tile"><div class="k">Машин</div><div class="v">${c.machines}</div><div class="s">по WID</div></div>
        <div class="tile"><div class="k">Строений</div><div class="v">${c.structures}</div><div class="s">по HP</div></div>
        <div class="tile"><div class="k">Чертежей</div><div class="v">${c.controls}</div><div class="s">использований</div></div>
      </div>
      ${rows}
      <div class="muted" style="font-size:11px;margin-top:6px">${esc(c.note)}</div>
    </div>
  </div>`;
}

function gvgEventHtml(ev: GvgEvent): string {
  const cov = ev.coverage
    ? `<div class="gvg-cov">В зоне замечено <b>${numRu(ev.coverage.players)}</b> игроков
        <span class="muted">· урон ${numRu(ev.coverage.damage)} · появления ${numRu(ev.coverage.seen)} · авторов чата ${numRu(ev.coverage.chat)} (мир)</span></div>`
    : "";
  return `
    <div class="gvg-event">
      <div class="gvg-ehead">
        <span class="gvg-badge">ГВГ ${esc(ev.event)}</span>
        <span class="gvg-edate">${esc(ev.date)} МСК</span>
        <span class="gvg-ecount">драконов: ${ev.dragons.length}</span>
      </div>
      ${cov}
      ${ev.dragons.map(gvgDragonHtml).join("")}
    </div>`;
}

function dragonTimeLabel(t?: number | null): string {
  if (t == null) return "—";
  const sign = t < 0 ? "-" : "+";
  return `${sign}${Math.abs(t).toFixed(3).padStart(6, "0")}`;
}

function gvgDragonHtml(d: GvgDragon): string {
  const total = d.clans.reduce((n, c) => n + c.damage, 0) || 1;
  const loc = d.location
    ? ` · Локация: ${esc(d.location.label)}`
    : " · Локация: неизвестна";
  const segments = d.clans
    .map((c) => {
      const pct = (c.damage / total) * 100;
      return `<div class="gvg-seg" style="width:${pct.toFixed(2)}%;background:${gvgColor(c.name)}"
        title="${esc(c.name)}: ${numRu(c.damage)} (${pct.toFixed(1)}%)">${pct >= 8 ? pct.toFixed(0) + "%" : ""}</div>`;
    })
    .join("");
  const legend = d.clans
    .map(
      (c) => `<span class="gvg-clan"><i style="background:${gvgColor(c.name)}"></i>
        ${esc(c.name)} <b>${kk(c.damage)}</b> <span class="muted">${c.players} игр.</span></span>`,
    )
    .join("");
  const players = (d.all_players ?? d.top_players)
    .map(
      (p) => `<div class="gvg-row">
        <span class="gvg-rank">${p.rank}</span>
        <span class="gvg-dot" style="background:${gvgColor(p.clan)}"></span>
        <span class="nm">${esc(p.nick) || "id " + p.id}${p.class ? ` <span class="muted">${esc(p.class)}</span>` : ""}</span>
        <span class="val">${kk(p.damage)}</span>
        <span class="gvg-share">${p.share.toFixed(1)}%</span>
      </div>`,
    )
    .join("");
  const skills = d.skills
    .map(
      (sk) => `<div class="gvg-row">
        <span class="gvg-rank">${sk.id ? sk.id : "а"}</span>
        <span class="nm">${skillIconHtml(sk.id)}${esc(sk.name)}${skillTagHtml(sk.id, sk.name)}</span>
        <span class="val">${kk(sk.damage)}</span>
        <span class="gvg-share">${sk.share.toFixed(1)}%</span>
      </div>`,
    )
    .join("");
  const chips = [
    ["длительность", `${d.duration.toFixed(1)} с`],
    ["урон", kk(d.total)],
    ["удары", numRu(d.pos)],
    ["игроков", String(d.players)],
    ["×100 000", numRu(d.caps)],
    ["нулевых", numRu(d.zero)],
  ]
    .map(([k, v]) => `<div class="gvg-stat"><span>${k}</span><b>${v}</b></div>`)
    .join("");
  const gods = d.gods?.length
    ? `<div class="gvg-gods">Боги: ${d.gods.map((g) => `${esc(g.clan)} — ${g.players} персонажей`).join(" · ")}</div>`
    : "";
  const byClass = new Map<string, { players: number; damage: number }>();
  for (const p of d.all_players ?? d.top_players) {
    if (!p.class) continue;
    const e = byClass.get(p.class) ?? { players: 0, damage: 0 };
    e.players += 1;
    e.damage += p.damage;
    byClass.set(p.class, e);
  }
  const classes = [...byClass.entries()]
    .sort((a, b) => b[1].players - a[1].players || b[1].damage - a[1].damage)
    .map(([cls, e]) => `${esc(cls)} ${e.players} · ${kk(e.damage)}`)
    .join(" · ");
  const classLine = classes ? `<div class="gvg-classes">Классы: ${classes}</div>` : "";
  const byGuild = new Map<string, { players: number; damage: number }>();
  for (const p of d.all_players ?? d.top_players) {
    if (!p.clan) continue;
    const e = byGuild.get(p.clan) ?? { players: 0, damage: 0 };
    e.players += 1;
    e.damage += p.damage;
    byGuild.set(p.clan, e);
  }
  const guilds = [...byGuild.entries()]
    .sort((a, b) => b[1].players - a[1].players || b[1].damage - a[1].damage)
    .map(([name, e]) => `<span style="color:${gvgColor(name)}">${esc(name)}</span> ${e.players} · ${kk(e.damage)}`)
    .join(" · ");
  const guildLine = guilds ? `<div class="gvg-guilds">Гильдии: ${guilds}</div>` : "";
  const fallen = (d.casualties ?? [])
    .map(
      (x) => `<div class="gvg-row">
        <span class="gvg-rank">☠</span>
        <span class="gvg-dot" style="background:${gvgColor(x.clan)}"></span>
        <span class="nm">${esc(x.nick) || `id ${x.id}`} <span class="muted">${esc([x.class, x.clan].filter(Boolean).join(" · "))}</span></span>
        <span class="val">${esc(dragonTimeLabel(x.t))}</span>
        <span class="gvg-share">${x.damage ? numRu(x.damage) : x.controlled ? "контроль" : "—"}</span>
      </div>`,
    )
    .join("");
  const controls = (d.controls ?? [])
    .map(
      (c) => `<div class="gvg-row">
        <span class="gvg-rank">✖</span>
        <span class="gvg-dot" style="background:${gvgColor(c.source_clan)}"></span>
        <span class="nm">${esc(c.source_nick)} → ${esc(c.target_nick)} · ${esc(c.control)}</span>
        <span class="val">${esc(dragonTimeLabel(c.from))} … ${esc(dragonTimeLabel(c.to))}</span>
        <span class="gvg-share">${c.duration.toFixed(1)} с</span>
      </div>`,
    )
    .join("");
  const mass = (d.mass ?? [])
    .map(
      (x) => `<div class="gvg-row">
        <span class="gvg-rank">${skillIconHtml(x.skill)}</span>
        <span class="nm">${esc(x.nick) || `id ${x.id}`} · ${esc(x.skill_name || `#${x.skill}`)}${x.deadly ? ` <span class="muted">связь</span>` : ""}</span>
        <span class="val">${x.targets} цел.</span>
        <span class="gvg-share">${x.on_dragon ? "по дракону" : esc(x.source)}</span>
      </div>`,
    )
    .join("");
  return `
    <div class="gvg-dragon">
      <div class="gvg-dhead">
        <span class="gvg-dtitle">${esc(d.title)}</span>
        <span class="gvg-dsub">начало ${esc(d.start)}${d.spawn ? ` · появление ${esc(d.spawn)}` : ""}${d.win ? ` · победа ${esc(d.win)}` : ""}${loc}</span>
      </div>
      <div class="gvg-bar">${segments}</div>
      <div class="gvg-legend">${legend}</div>
      <div class="gvg-stats">${chips}</div>
      ${gods}
      ${classLine}
      ${guildLine}
      <div class="gvg-cols">
        <div>
          <div class="gvg-colhead">Игроки · все</div>
          <div class="gvg-list">${players}</div>
        </div>
        <div>
          <div class="gvg-colhead">Навыки · все</div>
          <div class="gvg-list">${skills}</div>
          <div class="gvg-killer">последний удар: <b>${esc(d.killer)}</b></div>
        </div>
      </div>
      ${fallen ? `<div class="gvg-colhead">Не смогли бить дракона · ${d.casualties!.length}</div><div class="gvg-list">${fallen}</div>` : ""}
      ${controls ? `<div class="gvg-colhead">Контроль · ${d.controls!.length}</div><div class="gvg-list">${controls}</div>` : ""}
      ${mass ? `<div class="gvg-colhead">Массовые навыки · ${d.mass!.length}</div><div class="gvg-list">${mass}</div>` : ""}
    </div>`;
}

function gvgSummaryHtml(s: GvgSummary): string {
  if (!s.dragons.length) return "";
  const total = s.clans.reduce((n, c) => n + c.damage, 0) || 1;
  const legend = s.dragons
    .map((d) => `<b>Д${d.n}</b> ${esc(d.name)} <span class="muted">${esc(d.event)}</span>`)
    .join(" · ");
  const side = (c: GvgSummaryClan | undefined): string => {
    if (!c) return `<div class="gvg-sum"><div class="gvg-sum-sub">нет данных</div></div>`;
    const head = s.dragons.map((d) => `<th title="${esc(d.name)} · ${esc(d.event)}">Д${d.n}</th>`).join("");
    const rows = c.rows
      .map(
        (p) => `<tr>
          <td>${p.rank}</td>
          <td class="nm">${esc(p.nick) || "id " + p.id}</td>
          <td class="cl">${esc(p.class)}</td>
          ${p.by_dragon.map((v) => `<td class="${v ? "" : "zero"}">${v ? numRu(v) : "—"}</td>`).join("")}
          <td>${p.dragons}</td>
          <td class="tot">${numRu(p.damage)}</td>
          <td>${p.share.toFixed(1)}%</td>
        </tr>`,
      )
      .join("");
    return `<div class="gvg-sum">
      <div class="gvg-sum-head">
        <span class="gvg-sum-title" style="color:${gvgColor(c.name)}">${esc(c.name)}</span>
        <span class="gvg-sum-sub">${c.players} игроков · ${kk(c.damage)} · ${((100 * c.damage) / total).toFixed(1)}%</span>
      </div>
      <div class="gvg-sum-scroll" style="overflow:auto;max-height:420px">
        <table class="gvg-table">
          <thead><tr><th>№</th><th>Игрок</th><th>Класс</th>${head}<th>Драк.</th><th>Всего</th><th>Доля</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
  };
  return `<div class="gvg-sum-wrap">
    <div class="gvg-colhead">Урон по драконам за все ГВГ · место внутри клана</div>
    <div class="gvg-sum-legend">${legend}</div>
    <div class="gvg-sum-pair">${side(s.clans[0])}${side(s.clans[1])}</div>
    <div class="gvg-sum-note">Только те, кто нанёс урон хотя бы одному дракону: нулевые удары и не бившие убраны.</div>
  </div>`;
}

/** Оконная отрисовка длинных таблиц сводки ГВГ: в DOM только строки у прокрутки. */
function virtualizeGvgSummary(pane: HTMLElement): void {
  pane.querySelectorAll<HTMLTableElement>(".gvg-sum-scroll table.gvg-table").forEach((table) => {
    const wrap = table.closest<HTMLElement>(".gvg-sum-scroll");
    if (wrap) virtualizeTable(table, wrap);
  });
}

/** Подпись времени на графике: мм:сс от начала записи. */
function chartTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Две серии столбиков: входящий и исходящий урон по 30 секундам. */
function focusChart(points: FocusPoint[]): string {
  if (!points.length) {
    return `<div class="muted" style="font-size:12px">Нет времени удара: график построить нельзя.</div>`;
  }
  const w = 680;
  const h = 150;
  const pad = 30;
  const max = Math.max(1, ...points.map((p) => Math.max(p.incoming, p.outgoing)));
  const bw = (w - pad * 2) / points.length;
  const half = Math.max(1, bw / 2 - 0.5);
  const zero = points[0].t;
  const bars = points
    .map((p, i) => {
      const x = pad + i * bw;
      const hi = (h - pad * 2) * (p.incoming / max);
      const ho = (h - pad * 2) * (p.outgoing / max);
      return (
        `<rect x="${x.toFixed(1)}" y="${(h - pad - hi).toFixed(1)}" width="${half.toFixed(1)}" height="${hi.toFixed(1)}" fill="#f87171" opacity="0.85"/>` +
        `<rect x="${(x + half).toFixed(1)}" y="${(h - pad - ho).toFixed(1)}" width="${half.toFixed(1)}" height="${ho.toFixed(1)}" fill="#6aa0f0" opacity="0.85"/>`
      );
    })
    .join("");
  const step = Math.max(1, Math.ceil(points.length / 8));
  const labels = points
    .map((p, i) =>
      i % step === 0
        ? `<text x="${(pad + i * bw).toFixed(1)}" y="${h - 8}" fill="#9ea6b0" font-size="9">${chartTime(p.t - zero)}</text>`
        : "",
    )
    .join("");
  const fmtDamage = (v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)} кк` : String(Math.round(v)));
  const yTicks = [0, max / 2, max]
    .map((v) => {
      const y = h - pad - (h - pad * 2) * (v / max);
      return `<line x1="${pad}" y1="${y.toFixed(1)}" x2="${w - pad}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.08)"/><text x="2" y="${(y + 3).toFixed(1)}" fill="#9ea6b0" font-size="8">${fmtDamage(v)}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${w} ${h}" class="focuschart" preserveAspectRatio="none">
    ${yTicks}${bars}<line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#3a3f47"/>${labels}
    <text x="${w - pad}" y="${h - 1}" text-anchor="end" fill="#7f8790" font-size="8">время от начала боя</text>
    <text x="2" y="9" fill="#7f8790" font-size="8">урон</text>
  </svg>`;
}

function gvgClock(t: number): string {
  const s = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function gvgEffectCardHtml(title: string, effects: GvgEffects, ownerKey: string): string {
  const events = effects.events ?? [];
  if (!events.length) {
    return `<div class="card effect-timeline-card"><div class="hd"><span class="t">${esc(title)}</span><span class="right"><span class="chip">событий 0</span></span></div>
      <div class="bd muted arena-matrix-note">Событий эффектов (команда 139) по этому персонажу в записи нет. Активного списка статусов сервер не присылает — показаны только подтверждённые применения эффектов.</div></div>`;
  }
  const maxT = Math.max(0.1, effects.span || 0, ...events.map((e) => e.t));
  return `<div class="card effect-timeline-card" data-gvg-effect-card="${esc(ownerKey)}">
    <div class="hd"><span class="t">${esc(title)}</span>
      <span class="right"><span class="chip">событий 139: ${events.length}</span><span class="chip" data-gvg-effect-clock>${gvgClock(maxT)}</span></span></div>
    <div class="bd">
      <div class="effect-slider-row"><span class="muted">Время:</span><input type="range" min="0" max="${maxT.toFixed(2)}" step="0.5" value="${maxT.toFixed(2)}" data-gvg-effect-slider /></div>
      <div class="effect-status" data-gvg-effect-status></div>
      <div class="muted arena-matrix-note">События — команда 139. Длительность взята из описания навыка; если длительность неизвестна, эффект остаётся в последнем состоянии (в том числе когда персонаж пропал из обзора наблюдателя). Очищение/рассеивание/лечение показаны в журнале событий.</div>
      <details class="arena-details"><summary>Все полученные эффекты до выбранного времени</summary><div class="effect-log" data-gvg-effect-log></div></details>
    </div>
  </div>`;
}

function renderGvgEffectStatus(
  card: HTMLElement,
  events: GvgEffectEvent[],
  t: number,
  deaths: number[] = [],
): void {
  const status = card.querySelector<HTMLElement>("[data-gvg-effect-status]");
  const log = card.querySelector<HTMLElement>("[data-gvg-effect-log]");
  const clock = card.querySelector<HTMLElement>("[data-gvg-effect-clock]");
  if (clock) clock.textContent = gvgClock(t);
  const upTo = events.filter((e) => e.t <= t + 0.001);
  const active = activeEffectsAt(events, t, deaths);
  if (status) {
    const buffs = active.filter((x) => x.e.kind === "бафф" || x.e.kind === "спасение");
    const debuffs = active.filter((x) => x.e.kind === "дебафф" || x.e.kind === "контроль");
    const line = (x: { e: GvgEffectEvent; since: number }) => {
      const until = x.e.duration > 0 ? ` · до ${gvgClock(x.since + x.e.duration)}` : " · до конца (длительность неизвестна)";
      return `<div class="effect-line"><span class="skill-tag">${esc(x.e.kind)}</span> ${stateIconsHtml(x.e.skill) || skillIconHtml(x.e.skill)}<b>${esc(x.e.name)}</b> <span class="muted">${x.e.source_nick ? `от ${esc(x.e.source_nick)} · ` : ""}${gvgClock(x.since)}${until}</span></div>`;
    };
    const list = (items: { e: GvgEffectEvent; since: number }[]) =>
      items.slice().sort((a, b) => b.since - a.since).slice(0, 60).map(line).join("") +
      (items.length > 60 ? `<div class="muted">… ещё ${items.length - 60}</div>` : "");
    status.innerHTML = active.length
      ? `<div class="effect-group"><div class="effect-group-title">Баффы / спасение · ${buffs.length}</div>${list(buffs) || `<div class="muted">нет</div>`}</div>
         <div class="effect-group"><div class="effect-group-title">Дебаффы / контроль · ${debuffs.length}</div>${list(debuffs) || `<div class="muted">нет</div>`}</div>`
      : `<div class="muted">На это время активных бафов/дебафов нет.</div>`;
  }
  if (log) {
    const rows = upTo
      .slice()
      .sort((a, b) => a.t - b.t)
      .slice(-500)
      .map(
        (e) => `<tr><td class="num">${gvgClock(e.t)}</td><td>${stateIconsHtml(e.skill) || skillIconHtml(e.skill)}${esc(e.name)}</td><td>${esc(e.kind)}</td><td>${esc(e.source_nick || "—")}</td><td>${e.duration > 0 ? `${e.duration.toFixed(1)} с` : "—"}</td></tr>`,
      )
      .join("");
    log.innerHTML = rows
      ? `<table class="gvg-table arena-table"><thead><tr><th>Время</th><th>Эффект</th><th>Тип</th><th>Источник</th><th>Длит.</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="muted">Событий до этого времени нет.</div>`;
  }
}

function bindGvgEffectCards(root: HTMLElement, data: Record<string, GvgEffects | undefined>): void {
  root.querySelectorAll<HTMLElement>("[data-gvg-effect-card]").forEach((card) => {
    const key = card.dataset.gvgEffectCard || "";
    const effects = data[key];
    const slider = card.querySelector<HTMLInputElement>("[data-gvg-effect-slider]");
    if (!effects || !slider) return;
    const apply = () =>
      renderGvgEffectStatus(card, effects.events ?? [], Number(slider.value) || 0, effects.deaths ?? []);
    slider.oninput = apply;
    apply();
  });
}

function gvgHealSkillLines(skills: GvgSupportSkill[]): string {
  if (!skills.length) return "—";
  return `<div class="skill-lines">${skills
    .map((s) => {
      const bits: string[] = [];
      if (s.amount) bits.push(num(s.amount));
      if (s.events) bits.push(`${s.events} событ.`);
      if (s.casts) bits.push(`${s.casts} прим.`);
      if (s.effects) bits.push(`${s.effects} эфф.`);
      return `<div class="skill-line">${skillIconHtml(s.id)}${esc(s.name)} <span class="skill-tag">${esc(s.kind)}</span>${s.targets > 1 ? ` <span class="muted">· ${s.targets} целей</span>` : ""} — ${bits.join(" · ") || "—"}</div>`;
    })
    .join("")}</div>`;
}

/** Разбор ГВГ вокруг выбранного персонажа. */
async function drawGvgFocus(
  root: HTMLElement,
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const focusKey = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (s.focusRec !== focusKey) {
    s.focusData = undefined;
    s.focusId = 0;
    s.focusRec = focusKey;
    s.focusDuel = undefined;
    s.focusDuelKey = undefined;
    s.focusEffects = undefined;
    s.focusEffectsKey = undefined;
    s.focusPeerEffects = undefined;
    s.focusPeerEffectsKey = undefined;
  }
  if (!s.focusData) s.focusData = await gvgFocus(picked, s.focusId ?? 0, period || undefined, gvgDate(s));
  const f = s.focusData;
  if (f.id) {
    const effKey = `${focusKey}|${f.id}`;
    if (s.focusEffectsKey !== effKey) {
      s.focusEffects = await gvgEffects(picked, f.id, period || undefined, gvgDate(s)).catch(() => undefined);
      s.focusEffectsKey = effKey;
    }
  } else {
    s.focusEffects = undefined;
    s.focusEffectsKey = undefined;
  }
  const peersList = () => {
    const q = (s.focusQuery ?? "").trim().toLowerCase();
    return f.players.filter(
      (p) =>
        p.id === f.id ||
        !q ||
        `${p.nick} ${p.class} ${p.guild} #${p.id}`.toLowerCase().includes(q),
    );
  };
  const optionHtml = (p: FocusPeer) =>
    `<option value="${p.id}"${p.id === f.id ? " selected" : ""}>${esc(p.nick || "#" + p.id)}${
      p.class ? " · " + esc(p.class) : ""
    }${p.guild ? " · " + esc(p.guild) : ""}</option>`;
  const options = peersList().map(optionHtml).join("");
  // Общий список: по каждому игроку урон в обе стороны.
  const merged = new Map<
    number,
    { peer: FocusPeer; out: number; inc: number }
  >();
  const take = (p: FocusPeer, dir: "out" | "inc") => {
    const e = merged.get(p.id) ?? { peer: p, out: 0, inc: 0 };
    e[dir] += p.damage;
    if (!e.peer.nick && p.nick) e.peer = p;
    merged.set(p.id, e);
  };
  for (const p of f.outgoing) take(p, "out");
  for (const p of f.incoming) take(p, "inc");
  const peers = [...merged.values()].sort((a, b) => b.out + b.inc - (a.out + a.inc));
  const support: FocusSupportSkill[] = f.support_skills ?? [];
  const supportOut = support
    .filter((x) => x.outgoing && x.kind !== "лечение")
    .reduce((n, x) => n + x.hits, 0);
  const peerGridRows = peers.map((x) => [
    x.peer.nick || "#" + x.peer.id,
    x.peer.class,
    x.peer.guild,
    num(x.out),
    num(x.inc),
    x.peer.machine_seconds ? spanDur(x.peer.machine_seconds) : "—",
    String(x.peer.kills ?? 0),
    String(x.peer.deaths ?? 0),
    x.peer.top_skill,
  ]);
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Фокус ГВГ</span><span class="right"><span class="chip" id="focus-count">${peersList().length}${
        peersList().length === f.players.length ? "" : ` из ${f.players.length}`
      } участников</span></span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="muted" style="font-size:11px">Смотреть от лица:</span>
          <input id="focus-filter" value="${esc(s.focusQuery ?? "")}" placeholder="фильтр: ник, гильдия, класс" style="flex:1;min-width:180px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px" />
          <select id="focus-select" style="flex:1;min-width:220px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">
            <option value="0">— выберите персонажа —</option>${options}
          </select>
          <button class="btn sm no-share" data-focus-export ${f.id ? "" : "disabled"} title="Сохранить разбор в CSV и Markdown">⇩ Выгрузить</button>
          <span class="muted" style="font-size:11px;max-width:320px">${esc(f.note)}</span>
        </div>
        <div id="focus-export-status" class="muted" style="font-size:11px;word-break:break-all"></div>
      </div>
    </div>
    ${
      f.id
        ? `<div class="tiles">
             <div class="tile w"><div class="k">Умер</div><div class="v">${f.deaths ?? 0}</div><div class="s">смертей (PLAYER_DEAD)</div></div>
             <div class="tile t"><div class="k">Убил</div><div class="v">${f.kills ?? 0}</div><div class="s">убийств (PLAYER_DEAD)</div></div>
             <div class="tile w"><div class="k">Урон по нему</div><div class="v">${num(f.total_in)}</div><div class="s">${f.hits_in} ударов${(f.script_in ?? 0) > 0 ? ` · скрипт ${num(f.script_in ?? 0)} (${f.script_hits_in ?? 0})` : ""}</div></div>
             <div class="tile t"><div class="k">Урон от него</div><div class="v">${num(f.total_out)}</div><div class="s">${f.hits_out} ударов${(f.script_out ?? 0) > 0 ? ` · скрипт ${num(f.script_out ?? 0)} (${f.script_hits_out ?? 0})` : ""}</div></div>
             <div class="tile t"><div class="k">Вылечил</div><div class="v">${num(f.heal_out ?? 0)}</div><div class="s">${f.heal_hits_out ?? 0} срабатываний</div></div>
             <div class="tile w"><div class="k">Получено лечения</div><div class="v">${num(f.heal_in ?? 0)}</div><div class="s">${f.heal_hits_in ?? 0} срабатываний</div></div>
             <div class="tile"><div class="k">Осадная машина</div><div class="v">${spanDur(f.machine_seconds ?? 0)}</div><div class="s">окон владения: ${f.machine_count ?? 0} · время</div></div>
             <div class="tile"><div class="k">Бафы / дебафы</div><div class="v">${s.focusEffects?.events?.length ?? 0}</div><div class="s">событий 139 · таймлайн ниже</div></div>
             ${((f.script_out ?? 0) + (f.script_in ?? 0)) > 0 ? `<div class="tile"><div class="k">Скрипт-урон</div><div class="v">${num((f.script_out ?? 0) + (f.script_in ?? 0))}</div><div class="s">нанесено ${num(f.script_out ?? 0)} · получено ${num(f.script_in ?? 0)}</div></div>` : ""}
             <div class="tile"><div class="k">Поддержка</div><div class="v">${supportOut || "—"}</div><div class="s">очищение/рассеивание/баффы; активные бафы не видны</div></div>
           </div>
           <div class="card"><div class="hd"><span class="t">Урон по времени · ${esc(f.nick || "#" + f.id)}</span>
             <span class="right"><span class="chip" style="color:#f87171">■ били его</span><span class="chip" style="color:#6aa0f0">■ бил он</span></span></div>
             <div class="bd">${focusChart(f.timeline)}</div></div>
           ${s.focusEffects ? gvgEffectCardHtml(`Бафы и дебафы · ${f.nick || "#" + f.id}`, s.focusEffects, "hero") : ""}
           <div class="card"><div class="hd"><span class="t">Игроки · ${peers.length}</span>
             <span class="right"><span class="chip" style="color:#6aa0f0">■ мой урон</span><span class="chip" style="color:#f87171">■ его урон</span></span></div>
             <div data-gridbox="focus-peers"></div>
             <div class="foot"><span>Клик по игроку — его удары по времени. «Убил меня / Умер от меня» — парный счёт по журналу смертей; подробный лог — во вкладке «ГВГ · смерти».</span></div></div>
           ${
             s.focusDuel
               ? `<div class="card"><div class="hd"><span class="t">Обмен ударами · ${esc(s.focusDuel.a_nick || "#" + s.focusDuel.a)} против ${esc(s.focusDuel.b_nick || "#" + s.focusDuel.b)}</span>
                    <span class="right"><span class="chip" style="color:#6aa0f0">мой ${num(s.focusDuel.a_damage)}</span><span class="chip" style="color:#f87171">его ${num(s.focusDuel.b_damage)}</span></span></div>
                  <div data-gridbox="focus-duel"></div>
                  ${s.focusDuel.note ? `<div class="foot"><span>${esc(s.focusDuel.note)}</span></div>` : ""}
                  <div class="foot"><span>Записанная автоатака может являться уроном от шипов, а не обычным ударом.</span></div></div>`
               : ""
           }
           ${s.focusPeerEffects ? gvgEffectCardHtml(`Бафы и дебафы · ${s.focusPeerEffects.nick || "#" + s.focusPeerEffects.id}`, s.focusPeerEffects, "peer") : ""}
           <div style="display:flex;flex-direction:column;gap:10px">
             <div class="card"><div class="hd"><span class="t">Навыки по нему</span></div><div data-gridbox="focus-in-skills"></div></div>
             <div class="card"><div class="hd"><span class="t">Его навыки</span></div><div data-gridbox="focus-out-skills"></div></div>
             <div class="card"><div class="hd"><span class="t">Лечение и положительные навыки</span><span class="right"><span class="chip">602 + 139</span></span></div>
               ${support.length
                 ? `<div data-gridbox="focus-support"></div>`
                 : `<div class="muted" style="font-size:12px;padding:8px">Нет событий лечения или положительных навыков за период.</div>`}
               <div class="foot"><span>Лечение — сумма из команды 602; очищение/рассеивание/контроль/баффы — применения из команды 139. Активный список бафов и конкретный снятый эффект в трафике не видны.</span></div>
             </div>
           </div>`
        : `<div class="empty"><b>Персонаж не выбран</b>Выберите участника записи в списке выше.</div>`
    }`;
  const sel = pane.querySelector<HTMLSelectElement>("#focus-select");
  if (sel) {
    sel.onchange = () => {
      s.focusId = Number(sel.value) || 0;
      s.focusData = undefined;
      s.focusDuel = undefined;
      s.focusDuelKey = undefined;
      s.focusPeerEffects = undefined;
      s.focusPeerEffectsKey = undefined;
      s.focusEffects = undefined;
      s.focusEffectsKey = undefined;
      void drawView(root, s);
    };
  }
  const filter = pane.querySelector<HTMLInputElement>("#focus-filter");
  if (filter) {
    filter.oninput = () => {
      s.focusQuery = filter.value;
      const list = peersList();
      if (sel) {
        sel.innerHTML = `<option value="0">— выберите персонажа —</option>` +
          list.map(optionHtml).join("");
      }
      const count = pane.querySelector<HTMLElement>("#focus-count");
      if (count) {
        count.textContent = `${list.length}${
          list.length === f.players.length ? "" : ` из ${f.players.length}`
        } участников`;
      }
    };
  }
  if (f.id) {
    const who = f.nick || "#" + f.id;
    const per = period || "всё ГВГ";
    mountGrid(pane, "focus-peers", ["Персонаж", "Класс", "Гильдия", "Мой урон", "Его урон", "В машине", "Убил меня", "Умер от меня", "Топ навык"], peerGridRows, {
      title: `Фокус ГВГ · ${who} · ${per} · игроки`,
      cellPrefix: (ri, ci) => (ci === 8 ? skillIconHtml(peers[ri]?.peer.top_skill_id ?? 0) : ""),
      onSelect: (i) => {
        const peer = peers[i];
        if (!peer) return;
        const key = `${picked.join("|")}|${f.id}|${peer.peer.id}|${period}|${gvgDate(s) ?? ""}`;
        if (s.focusDuelKey === key) {
          s.focusDuelKey = undefined;
          s.focusDuel = undefined;
          s.focusPeerEffects = undefined;
          s.focusPeerEffectsKey = undefined;
          void drawView(root, s);
          return;
        }
        void Promise.all([
          gvgDuel(picked, f.id, peer.peer.id, period || undefined, gvgDate(s)),
          gvgEffects(picked, peer.peer.id, period || undefined, gvgDate(s)).catch(() => undefined),
        ])
          .then(([d, eff]) => {
            s.focusDuel = d;
            s.focusDuelKey = key;
            s.focusPeerEffects = eff;
            s.focusPeerEffectsKey = key;
            void drawView(root, s);
          })
          .catch((e) => alert(String(e)));
      },
      sortColumns: {
        3: (r) => Number((r[3] || "").replace(/\s/g, "")) || 0,
        4: (r) => Number((r[4] || "").replace(/\s/g, "")) || 0,
        6: (r) => Number((r[6] || "").replace(/\s/g, "")) || 0,
        7: (r) => Number((r[7] || "").replace(/\s/g, "")) || 0,
      },
    });
    if (s.focusDuel) {
      const duel = s.focusDuel;
      const rows = duel.hits.map((h) => [
        h.time,
        h.skill,
        num(h.damage),
        h.outgoing ? "я → он" : "он → я",
      ]);
      mountGrid(pane, "focus-duel", ["Время", "Навык", "Урон", "Кто"], rows, {
        title: `Обмен ударами · ${who} · ${per}`,
        cellPrefix: (ri, ci) => (ci === 1 ? skillIconHtml(duel.hits[ri]?.skill_id ?? 0) : ""),
        rowClass: (i) => (duel.hits[i]?.outgoing ? "hit-out" : "hit-in"),
      });
    }
    const skillRows = (list: FocusSkill[]) =>
      list.map((k) => {
        const tag = skillKindTag(k.id, k.name);
        const bits = [k.name];
        if (tag) bits.push(tag);
        if ((k.script_hits ?? 0) > 0) bits.push(`скрипт ×${k.script_hits}`);
        return [bits.join(" · "), String(k.hits), num(k.damage), k.share.toFixed(1) + "%"];
      });
    mountGrid(pane, "focus-in-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.incoming_skills), {
      title: `Фокус ГВГ · ${who} · ${per} · входящие навыки`,
      cellPrefix: (ri, ci) => (ci === 0 ? skillIconHtml(f.incoming_skills[ri]?.id ?? 0) : ""),
    });
    mountGrid(pane, "focus-out-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.outgoing_skills), {
      title: `Фокус ГВГ · ${who} · ${per} · исходящие навыки`,
      cellPrefix: (ri, ci) => (ci === 0 ? skillIconHtml(f.outgoing_skills[ri]?.id ?? 0) : ""),
    });
    bindGvgEffectCards(pane, { hero: s.focusEffects, peer: s.focusPeerEffects });
    if (support.length) {
      const supportRows = support.map((x) => [
        x.outgoing ? "применил" : "получил",
        x.name,
        x.kind,
        String(x.hits),
        x.amount ? num(x.amount) : "—",
        String(x.targets),
      ]);
      const openSupportDetails = (sid: number, outgoing?: boolean) => {
        const events = (f.support_events ?? []).filter(
          (x) => x.skill === sid && (outgoing === undefined || x.outgoing === outgoing),
        );
        const name = events[0]?.name ?? support.find((x) => x.id === sid)?.name ?? `#${sid}`;
        const dir = outgoing === undefined ? "" : outgoing ? " · применил" : " · получил";
        openInfoModal(`${name}${dir} · событий ${events.length}`, [
          { id: "events", label: "События", html: supportEventsHtml(events) },
          { id: "targets", label: "Цели", html: supportTargetsHtml(events) },
          { id: "summary", label: "Сводка", html: supportSummaryHtml(events) },
        ], { name: `Поддержка · ${name}${dir}` });
      };
      mountGrid(
        pane,
        "focus-support",
        ["Направление", "Навык", "Тип", "Срабатываний", "Сумма лечения", "Целей"],
        supportRows,
        {
          title: `Фокус ГВГ · ${who} · ${per} · лечение и поддержка`,
          cellHtml: (ri, ci, cell) => {
            if (ci !== 1) return undefined;
            const x = support[ri];
            if (!x) return undefined;
            return `<span data-support-skill="${x.id}" title="${esc(`${x.hits} срабатываний${x.amount ? ` · ${num(x.amount)} лечения` : ""} · целей ${x.targets}. Клик — подробности`)}" style="cursor:pointer;text-decoration:underline dotted">${skillIconHtml(x.id)}${esc(cell)}</span>`;
          },
          onSelect: (ri) => {
            const x = support[ri];
            if (x) openSupportDetails(x.id, x.outgoing);
          },
          sortColumns: {
            3: (r) => Number(r[3]) || 0,
            4: (r) => Number((r[4] || "").replace(/\s/g, "")) || 0,
            5: (r) => Number(r[5]) || 0,
          },
        },
      );
      pane.querySelectorAll<HTMLElement>("[data-support-skill]").forEach((el) => {
        el.onclick = (ev) => {
          ev.stopPropagation();
          openSupportDetails(Number(el.dataset.supportSkill) || 0);
        };
      });
    }
  }
  insp.innerHTML = `
    <h3>${f.id ? esc(f.nick || "#" + f.id) : "Фокус ГВГ"}</h3>
    ${
      f.id
        ? `<div class="kv">
             <span class="k">ID</span><span class="v">${f.id}</span>
             <span class="k">Класс</span><span class="v">${esc(f.class) || "—"}</span>
             <span class="k">Гильдия</span><span class="v">${esc(f.guild) || "—"}</span>
             <span class="k">Запись</span><span class="v">${esc(rec.name)}</span>
           </div>`
        : `<div class="muted" style="font-size:12px">Выберите персонажа, чтобы увидеть, кто его бил и кого бил он.</div>`
    }
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(f.note)}</div>`;
}

function gvgHealPlayerDetailHtml(r: GvgHealReport, id: number): string {
  const p = r.players.find((x) => x.id === id);
  if (!p) return "";
  const out = r.pairs.filter((x) => x.healer === id);
  const inc = r.pairs.filter((x) => x.target === id);
  const pairTable = (title: string, list: GvgHealPair[], targetMode: "out" | "in") => {
    const total = list.reduce((s, x) => s + x.amount, 0);
    const rows = list
      .map((x) => {
        const otherNick = targetMode === "out" ? x.target_nick : x.healer_nick;
        const otherClass = targetMode === "out" ? x.target_class : x.healer_class;
        const otherGuild = targetMode === "out" ? x.target_guild : x.healer_guild;
        return `<tr>
          <td class="nm">${esc(otherNick || "—")}</td>
          <td class="cl">${esc(otherClass || "—")}</td>
          <td class="cl">${esc(otherGuild || "—")}</td>
          <td class="num">${x.amount ? num(x.amount) : "—"}</td>
          <td class="num">${x.events || "—"}</td>
          <td class="num">${x.casts || "—"}</td>
          <td class="num">${x.effects || "—"}</td>
          <td class="cl">${gvgHealSkillLines(x.skills)}</td>
        </tr>`;
      })
      .join("");
    if (!list.length) return "";
    return `<div class="card" style="margin:0 0 8px"><div class="hd"><span class="t">${esc(title)}</span><span class="right"><span class="chip">пар: ${list.length}</span><span class="chip">лечение: ${num(total)}</span></span></div>
      <div class="gvg-sum-scroll"><table class="gvg-table">
        <thead><tr><th>Игрок</th><th>Класс</th><th>Клан</th><th>Лечение</th><th>Событий (602)</th><th>Применений (85)</th><th>Эффектов (139)</th><th>Навыки</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div></div>`;
  };
  return `
    <div class="card" style="margin:8px 0" data-heal-detail-card="${p.id}">
      <div class="hd"><span class="t">${esc(p.nick)} · лечение и поддержка</span>
        <span class="right"><span class="chip">вылечил: ${num(p.heal_out)}</span><span class="chip">получено: ${num(p.heal_in)}</span><span class="chip">целей: ${p.targets}</span></span></div>
      <div class="bd">
        <div class="muted" style="font-size:11px;margin-bottom:6px">Применений 85: ${p.casts_out} · эффектов 139: ${p.effects_out} · очищение: ${p.cleanse} · рассеивание: ${p.dispel} · спасение: ${p.save} · контроль: ${p.control}</div>
        ${pairTable(`${p.nick} лечил и поддерживал цели`, out, "out") || `<div class="muted" style="font-size:12px">Исходящих пар нет.</div>`}
        ${pairTable(`Кто лечил и поддерживал ${p.nick}`, inc, "in")}
      </div>
    </div>`;
}

/** ГВГ · лечение и поддержка: точный разбор по персонажам и целям. */
async function drawGvgHeal(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (!s.healData || s.healKey !== key) {
    s.healData = await gvgHeal(picked, period || undefined, gvgDate(s));
    s.healKey = key;
  }
  const r = s.healData;
  if (!r.players.length && !r.pairs.length) {
    pane.innerHTML = `<div class="empty"><b>Данных лечения и поддержки нет</b>Если запись старая — переразберите её текущим парсером: нужны heal_events.csv, skill_casts.csv и effect_events.csv. ${esc(r.note ?? "")}</div>`;
    insp.innerHTML = `<h3>ГВГ · лечение</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
  const query = (s.healQuery ?? "").trim().toLowerCase();
  const visiblePlayers = r.players.filter((p) =>
    !query ||
    `${p.nick} ${p.class} ${p.guild} ${p.skills.map((k) => k.name).join(" ")}`.toLowerCase().includes(query),
  );
  const playerRows = r.players
    .map((p) => {
      const search = `${p.nick} ${p.class} ${p.guild} ${p.skills.map((k) => k.name).join(" ")}`.toLowerCase();
      return `<tr class="gvg-heal-pick" data-heal-player="${p.id}" data-heal-search="${esc(search)}" title="Нажмите, чтобы увидеть лечение и поддержку по целям">
        <td class="nm">${esc(p.nick)}</td>
        <td class="cl">${esc(p.class || "—")}</td>
        <td class="cl">${esc(p.guild || "—")}</td>
        <td class="num">${num(p.heal_out)}</td>
        <td class="num">${num(p.heal_in)}</td>
        <td class="num">${p.heal_events_out}</td>
        <td class="num">${p.casts_out}</td>
        <td class="num">${p.effects_out}</td>
        <td class="num">${p.cleanse || "—"}</td>
        <td class="num">${p.dispel || "—"}</td>
        <td class="num">${p.save || "—"}</td>
        <td class="num">${p.control || "—"}</td>
        <td class="num">${p.targets}</td>
        <td class="cl">${gvgHealSkillLines(p.skills)}</td>
      </tr>`;
    })
    .join("");
  const topPairs = r.pairs.slice(0, 500);
  pane.innerHTML = `
    <div class="tiles">
      <div class="tile t"><div class="k">Вылечено</div><div class="v">${num(r.total_heal)}</div><div class="s">событий 602: ${num(r.total_events)}</div></div>
      <div class="tile"><div class="k">Применений 85</div><div class="v">${num(r.total_casts)}</div><div class="s">лечение, очищение, рассеивание, спасение, контроль</div></div>
      <div class="tile"><div class="k">Эффектов 139</div><div class="v">${num(r.total_effects)}</div><div class="s">подтверждённые применения на целях</div></div>
      <div class="tile"><div class="k">Персонажей</div><div class="v">${r.players.length}</div><div class="s">лечили или поддерживали · пар: ${r.pairs.length}</div></div>
    </div>
    <div class="card" style="margin:0 0 10px"><div class="hd"><span class="t">Лечение и поддержка · персонажи</span>
      <span class="right"><span class="chip" id="heal-count">${visiblePlayers.length} из ${r.players.length}</span>
      <button class="btn sm" data-heal-csv title="Выгрузить таблицу лечения и пар в CSV">⇩ CSV</button></span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:7px">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input id="heal-filter" value="${esc(s.healQuery ?? "")}" placeholder="фильтр: ник, класс, клан, навык" style="flex:1;min-width:200px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px" />
          <span class="muted" style="font-size:11px">Нажмите на персонажа, чтобы увидеть, кого он лечил и кому применял очищение/рассеивание/спасение.</span>
        </div>
        <div class="gvg-sum-scroll"><table class="gvg-table" id="gvg-heal-players">
          <thead><tr><th>Персонаж</th><th>Класс</th><th>Клан</th><th>Вылечил</th><th>Получено лечения</th><th>Событий (602)</th><th>Применений (85)</th><th>Эффектов (139)</th><th>Очищение</th><th>Рассеивание</th><th>Спасение</th><th>Контроль</th><th>Целей</th><th>Навыки</th></tr></thead>
          <tbody>${playerRows}</tbody>
        </table></div>
        <div class="muted" style="font-size:11px">Сумма лечения — команда 602 (фактические срабатывания, включая тики); применения — 85; эффекты на цели — 139. Вид поддержки определяется по навыку (skill_meta.json).</div>
      </div>
    </div>
    <div data-heal-detail></div>
    <details class="arena-details"><summary>Пары «кто → кого» · показаны первые ${Math.min(500, r.pairs.length)} из ${r.pairs.length}</summary>
      <div class="gvg-sum-scroll" style="max-height:420px;overflow:auto"><table class="gvg-table">
        <thead><tr><th>Лекарь / поддержка</th><th>Цель</th><th>Лечение</th><th>Событий (602)</th><th>Применений (85)</th><th>Эффектов (139)</th><th>Навыки</th></tr></thead>
        <tbody>${topPairs
          .map(
            (x) => `<tr><td class="nm">${esc(x.healer_nick)} <span class="muted">${esc(x.healer_class || "")}${x.healer_guild ? ` · ${esc(x.healer_guild)}` : ""}</span></td>
              <td class="nm">${esc(x.target_nick)} <span class="muted">${esc(x.target_class || "")}${x.target_guild ? ` · ${esc(x.target_guild)}` : ""}</span></td>
              <td class="num">${x.amount ? num(x.amount) : "—"}</td>
              <td class="num">${x.events || "—"}</td>
              <td class="num">${x.casts || "—"}</td>
              <td class="num">${x.effects || "—"}</td>
              <td class="cl">${gvgHealSkillLines(x.skills)}</td></tr>`,
          )
          .join("")}</tbody>
      </table></div>
    </details>
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
  insp.innerHTML = `
    <h3>ГВГ · лечение и поддержка</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Период</span><span class="v">${esc(period || "всё ГВГ")}</span>
      <span class="k">Персонажей</span><span class="v">${r.players.length}</span>
      <span class="k">Пар</span><span class="v">${r.pairs.length}</span>
      <span class="k">Периоды</span><span class="v">${esc(r.periods.join(", ") || "—")}</span>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>`;
  const filter = pane.querySelector<HTMLInputElement>("#heal-filter");
  if (filter) {
    filter.oninput = () => {
      s.healQuery = filter.value;
      const q = filter.value.trim().toLowerCase();
      let shown = 0;
      pane.querySelectorAll<HTMLElement>("#gvg-heal-players tbody tr[data-heal-player]").forEach((tr) => {
        const ok = !q || (tr.dataset.healSearch ?? "").includes(q);
        tr.style.display = ok ? "" : "none";
        if (ok) shown += 1;
      });
      const count = pane.querySelector("#heal-count");
      if (count) count.textContent = `${shown} из ${r.players.length}`;
    };
  }
  const detail = pane.querySelector<HTMLElement>("[data-heal-detail]");
  pane.querySelectorAll<HTMLElement>("#gvg-heal-players tbody tr[data-heal-player]").forEach((tr) => {
    tr.onclick = () => {
      const id = Number(tr.dataset.healPlayer) || 0;
      pane.querySelectorAll<HTMLElement>("#gvg-heal-players tr.sel").forEach((x) => x.classList.remove("sel"));
      tr.classList.add("sel");
      if (detail) {
        detail.innerHTML = gvgHealPlayerDetailHtml(r, id);
        detail.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
  });
  const csvBtn = pane.querySelector<HTMLElement>("[data-heal-csv]");
  if (csvBtn) {
    csvBtn.onclick = async () => {
      const escCsv = (v: string | number) => {
        const s = String(v ?? "");
        return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const line = (cells: (string | number)[]) => cells.map(escCsv).join(";");
      const lines: string[] = [];
      lines.push(line(["ПЕРСОНАЖИ"]));
      lines.push(line(["Персонаж", "Класс", "Клан", "Вылечил", "Получено лечения", "Событий 602", "Применений 85", "Эффектов 139", "Очищение", "Рассеивание", "Спасение", "Контроль", "Целей", "Навыки"]));
      for (const p of r.players) {
        lines.push(line([p.nick, p.class, p.guild, p.heal_out, p.heal_in, p.heal_events_out, p.casts_out, p.effects_out, p.cleanse, p.dispel, p.save, p.control, p.targets, p.skills.map((k) => `${k.name} [${k.kind}]`).join("; ")]));
      }
      lines.push("");
      lines.push(line(["ПАРЫ"]));
      lines.push(line(["Лекарь", "Цель", "Лечение", "Событий 602", "Применений 85", "Эффектов 139", "Навыки"]));
      for (const x of r.pairs) {
        lines.push(line([x.healer_nick, x.target_nick, x.amount, x.events, x.casts, x.effects, x.skills.map((k) => `${k.name} [${k.kind}]`).join("; ")]));
      }
      try {
        const path = await saveTextFile("\uFEFF" + lines.join("\r\n") + "\r\n", `ГВГ_лечение_${period || "всё"}`, "csv");
        if (path) alert("Сохранено:\n" + path);
      } catch (e) {
        alert(String(e));
      }
    };
  }
}

/** «Владение катами»: раздел зарезервирован, данных пока нет. */
function journalSourceHtml(r: GvgJournalRow, sessions: string[], period: string): string {
  const table =
    r.kind === "урон"
      ? "damage_hits (маркеры урона)"
      : r.kind === "лечение"
        ? "heal_events (cmd 602)"
        : r.kind === "смерть"
          ? "deaths (PLAYER_DEAD)"
          : "effect_events (cmd 139)";
  return `<div class="info-kv">
    <span class="k">Записи</span><span>${sessions.map((x) => esc(x)).join("<br>") || "—"}</span>
    <span class="k">Период</span><span>${esc(period || "всё ГВГ")}</span>
    <span class="k">Тип</span><span>${esc(r.kind)}</span>
    <span class="k">Таблица</span><span>${esc(table)}</span>
    <span class="k">Навык</span><span>${esc(r.skill_name)} <span class="muted">#${r.skill}</span></span>
    <span class="k">Время</span><span>${clockSec(r.first)} – ${clockSec(r.last)}</span>
    <span class="k">Поток</span><span>${r.stream ?? "—"}</span>
    <span class="k">Смещение пакета</span><span>${r.first_offset != null ? `${r.first_offset} – ${r.last_offset ?? r.first_offset}` : "—"}</span>
  </div>
  <div class="muted" style="font-size:11px;margin-top:6px">Смещение — позиция пакета в расшифрованном потоке записи (${r.stream != null ? `поток ${r.stream}` : "поток неизвестен"}); по нему можно найти место в s2c-файле.</div>`;
}

function journalPairsHtml(x: GvgJournalPairs): string {  if (!x.pairs.length) return `<div class="muted" style="font-size:12px">Пар нет.</div>`;
  const rows = x.pairs
    .map(
      (p) => `<tr>
        <td class="nm">${esc(p.actor_name || "#" + p.actor)}</td>
        <td class="nm">${esc(p.target_name || "#" + p.target)}</td>
        <td class="num">${p.hits}</td>
        <td class="num">${p.amount ? num(p.amount) : "—"}</td>
        <td class="num">${clockSec(p.first)}</td>
        <td class="num">${clockSec(p.last)}</td>
      </tr>`,
    )
    .join("");
  return `${x.note ? `<div class="muted" style="font-size:11px;margin-bottom:5px">${esc(x.note)}</div>` : ""}
    <table class="gvg-table"><thead><tr><th>Кто</th><th>Кого</th><th>Срабатываний</th><th>Сумма</th><th>Первое</th><th>Последнее</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Картинка PNG по строке журнала: сводка и корзины по времени. */
function journalRowPng(r: GvgJournalRow): string | null {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const scale = 2;
  const W = 980;
  const summary: [string, string][] = [
    ["Тип", r.kind],
    ["Навык", `${r.skill_name} · #${r.skill}`],
    ["Игроков / целей", `${r.actors} / ${r.targets}`],
    ["Срабатываний", String(r.hits)],
    ["Сумма", r.amount ? num(r.amount) : "—"],
    ["Первое / последнее", `${clockSec(r.first)} – ${clockSec(r.last)}`],
  ];
  const buckets = r.buckets.slice(0, 40);
  const H = 110 + summary.length * 26 + (buckets.length ? 46 + buckets.length * 22 : 0) + 24;
  canvas.width = W * scale;
  canvas.height = H * scale;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#14161a";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#1b1e23";
  ctx.fillRect(0, 0, W, 72);
  ctx.fillStyle = "#f0f2f5";
  ctx.font = "700 20px 'Segoe UI', sans-serif";
  ctx.fillText(`Журнал ГВГ · ${r.kind}`, 24, 34);
  ctx.fillStyle = "#9ea6b0";
  ctx.font = "12px 'Segoe UI', sans-serif";
  ctx.fillText(`${r.skill_name} · #${r.skill}`, 24, 54);
  let y = 102;
  for (const [k, v] of summary) {
    ctx.fillStyle = "#9ea6b0";
    ctx.font = "12px 'Segoe UI', sans-serif";
    ctx.fillText(k, 24, y);
    ctx.fillStyle = "#d6dbe2";
    ctx.font = "600 12px 'Segoe UI', sans-serif";
    ctx.fillText(v, 190, y);
    y += 26;
  }
  if (buckets.length) {
    y += 6;
    ctx.fillStyle = "#6aa0f0";
    ctx.font = "600 12px 'Segoe UI', sans-serif";
    ctx.fillText("По времени", 24, y);
    y += 20;
    ctx.fillStyle = "#9ea6b0";
    ctx.font = "11px 'Segoe UI', sans-serif";
    ctx.fillText("Время", 24, y);
    ctx.fillText("Срабатываний", 190, y);
    ctx.fillText("Сумма", 330, y);
    y += 18;
    for (const b of buckets) {
      ctx.fillStyle = "#d6dbe2";
      ctx.font = "11px 'Segoe UI', sans-serif";
      ctx.fillText(clockSec(b.t), 24, y);
      ctx.fillText(String(b.hits), 190, y);
      ctx.fillText(b.amount ? num(b.amount) : "—", 330, y);
      y += 22;
    }
    if (r.buckets.length > buckets.length) {
      ctx.fillStyle = "#9ea6b0";
      ctx.fillText(`… ещё ${r.buckets.length - buckets.length}`, 24, y);
    }
  }
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}

/** Модалка строки журнала: сводка, корзины по времени и пары «кто → кого». */
function journalRowDetails(r: GvgJournalRow, sessions: string[], period: string, date?: string): void {
  const bucketRows = r.buckets
    .map(
      (b) => `<tr>
        <td class="num">${clockSec(b.t)}</td>
        <td class="num">${b.hits}</td>
        <td class="num">${b.amount ? num(b.amount) : "—"}</td>
      </tr>`,
    )
    .join("");
  const dlg = openInfoModal(`${r.kind} · ${r.skill_name}`, [
    {
      id: "summary",
      label: "Сводка",
      html: `<div class="info-kv">
        <span class="k">Тип</span><span>${esc(r.kind)}</span>
        <span class="k">Навык</span><span>${skillIconHtml(r.skill)}${esc(r.skill_name)} <span class="muted">#${r.skill}</span></span>
        <span class="k">Игроков / целей</span><span>${r.actors} / ${r.targets}</span>
        <span class="k">Срабатываний</span><span>${r.hits}</span>
        <span class="k">Сумма</span><span>${r.amount ? num(r.amount) : "—"}</span>
        <span class="k">Первое / последнее</span><span>${clockSec(r.first)} – ${clockSec(r.last)}</span>
      </div>`,
    },
    {
      id: "time",
      label: "По времени",
      html: r.buckets.length
        ? `<table class="gvg-table"><thead><tr><th>Время</th><th>Срабатываний</th><th>Сумма</th></tr></thead><tbody>${bucketRows}</tbody></table>`
        : `<div class="muted" style="font-size:12px">Нет данных по времени.</div>`,
    },
    { id: "pairs", label: "Пары", html: `<div class="muted" style="font-size:12px">Загрузка…</div>` },
    { id: "source", label: "Источник", html: journalSourceHtml(r, sessions, period) },
  ], { name: `Журнал ГВГ · ${r.kind} · ${r.skill_name}`, png: () => journalRowPng(r) });
  void gvgJournalPairs(sessions, r.kind, r.skill, period || undefined, date)
    .then((x) => dlg.setTab("pairs", journalPairsHtml(x)))
    .catch((e) => dlg.setTab("pairs", `<div class="muted" style="font-size:12px">${esc(String(e))}</div>`));
}

async function drawGvgJournal(
  s: State,
  rec: Recording | undefined,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : rec ? [rec.path] : [];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (s.journalKey !== key) {
    s.journal = undefined;
    s.journalKey = key;
  }
  if (!s.journal) s.journal = await gvgJournal(picked, period || undefined, gvgDate(s));
  const j = s.journal;
  const kinds = j.kinds.map((k) => `<span class="chip">${esc(k)}</span>`).join("");
  pane.innerHTML = `<div class="card" style="margin:0">
    <div class="hd"><span class="t">Журнал ГВГ · все события</span><span class="right"><span class="chip">${j.rows.length} строк</span>${kinds}</span></div>
    <div class="bd">
      ${
        j.rows.length
          ? `<div data-gridbox="gvg-journal"></div>`
          : `<div class="empty"><b>Событий нет</b>Выберите записи с уроном, лечением или эффектами.</div>`
      }
      <div class="foot"><span>${esc(j.note)}</span></div>
    </div>
  </div>`;
  insp.style.display = "none";
  if (!j.rows.length) return;
  const clockVal = (v: string): number => {
    const parts = v.split(":").map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  };
  const rows = j.rows.map((r) => [
    r.kind,
    r.skill_name,
    String(r.actors),
    String(r.targets),
    String(r.hits),
    r.amount ? num(r.amount) : "—",
    clockSec(r.first),
    clockSec(r.last),
  ]);
  mountGrid(
    pane,
    "gvg-journal",
    ["Тип", "Навык", "Игроков", "Целей", "Срабатываний", "Сумма", "Первое", "Последнее"],
    rows,
    {
      title: "Журнал ГВГ · все события",
      cellHtml: (ri, ci, cell) =>
        ci === 1
          ? `<span>${skillIconHtml(j.rows[ri]?.skill ?? 0)}${esc(cell)}</span>`
          : undefined,
      onSelect: (ri) => {
        const r = j.rows[ri];
        if (r) journalRowDetails(r, picked, period, gvgDate(s));
      },
      sortColumns: {
        2: (r) => Number(r[2]) || 0,
        3: (r) => Number(r[3]) || 0,
        4: (r) => Number(r[4]) || 0,
        5: (r) => Number((r[5] || "").replace(/\s/g, "")) || 0,
        6: (r) => clockVal(r[6]),
        7: (r) => clockVal(r[7]),
      },
    },
  );
}

/** «Владение катами»: раздел зарезервирован, данных пока нет. */
/** «Владение катами»: раздел зарезервирован, данных пока нет. */
async function drawCats(
  s: State,
  _rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = recList(s);
  pane.innerHTML = `<div class="card" style="margin:0"><div class="hd"><span class="t">Владение катами</span></div>
    <div class="empty"><b>Пока пусто</b>Информации о катах в записях ещё нет: раздел зарезервирован.</div></div>`;
  insp.innerHTML = `<h3>Владение катами</h3><div class="muted" style="font-size:12px">Появится, когда будет разобран соответствующий пакет.</div>`;
}

async function drawStructures(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (!s.structures || s.structuresKey !== key) {
    s.structures =
      picked.length > 1
        ? await gvgStructuresMany(picked, period, gvgDate(s))
        : await gvgStructures(rec.path, period, gvgDate(s));
    s.structuresKey = key;
    s.stView = undefined;
  }
  const r = s.structures;
  if (
    !r.series.length &&
    !r.machines.length &&
    !r.controls.length &&
    !r.losses.length
  ) {
    pane.innerHTML = `<div class="empty"><b>Строений нет</b>${esc(r.note)}</div>`;
    insp.innerHTML = `<h3>Строения ГВГ</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
  // Клан для фильтра списков машин.
  const clanOptions = [
    ...new Set(
      [...r.machines, ...r.controls]
        .map((x) => x.guild)
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, "ru"));
  const clan =
    s.stClan && (s.stClan === "all" || clanOptions.includes(s.stClan)) ? s.stClan : "all";
  s.stClan = clan;
  const clanMatch = (guild: string) => clan === "all" || guild === clan;
  const totals = r.machine_totals.filter((x) => clanMatch(x.guild));
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Как читать</span></div>
      <div class="bd" style="font-size:12px;line-height:1.55;display:flex;flex-direction:column;gap:3px">
        <div><b>График</b> — текущий запас HP строений по времени, а не нанесённый урон. Чем ниже линия, тем сильнее повреждено.</div>
        <div><b>старт / сейчас / минимум</b> — HP в начале записи, последнее значение и самая низкая точка за период.</div>
        <div><b>Красные / Синие: HP строений</b> — суммарный запас строений стороны. Кристалл входит в это общее значение; отдельной линии кристалла больше нет.</div>
        <div><b>Зелёный пунктир</b> — ориентир 400 кк: момент, когда у строений остаётся 400 кк и открывается кристалл.</div>
        <div><b>Оранжевые полосы</b> — появление и убийство дракона по системному чату.</div>
        <div><b>Ось времени</b> — снизу; колесо приближает, перетаскивание сдвигает, двойной клик сбрасывает.</div>
        <div><b>Клан</b> фильтрует итоги и списки машин.</div>
      </div>
    </div>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span style="flex:1"></span>
      <span class="muted" style="font-size:11px">Клан (фильтр):</span>
      <select id="st-clan" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        <option value="all" ${clan === "all" ? "selected" : ""}>все</option>
        ${clanOptions
          .map((g) => `<option value="${esc(g)}" ${clan === g ? "selected" : ""}>${esc(g)}</option>`)
          .join("")}
      </select>
      <button class="btn sm no-share" id="st-pdf" title="PDF без графика: итоги и списки">PDF без графика</button>
      <span id="st-status" class="muted" style="font-size:11px"></span>
    </div>
    <div class="muted" style="font-size:11px;margin-bottom:6px">Несколько записей: отметьте их слева и нажмите «Показать» — график и списки объединятся без задвоений.</div>
    <div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
      <span class="muted" style="font-size:11px">График:</span>
      <button class="btn sm" data-st-zoom="in" title="Приблизить по времени">+</button>
      <button class="btn sm" data-st-zoom="out" title="Отдалить">−</button>
      <button class="btn sm" data-st-zoom="reset">Сброс</button>
      <span class="muted" style="font-size:11px">колесо / перетаскивание / двойной клик</span>
    </div>
    <div style="background:#11141a;border:1px solid var(--border);border-radius:10px;overflow:hidden">
      <canvas id="st-chart" width="960" height="440" style="display:block;width:100%;height:auto;cursor:grab"></canvas>
    </div>
    <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12px">
      <span><b style="color:#f05a60">━</b> строения красных</span>
      <span><b style="color:#6aa0f0">━</b> строения синих</span>
      <span><b style="color:#5cc896">┄</b> ХП кристалла 400 кк (ориентир)</span>
      <span><b style="color:#f0ba62">■</b> появление / убийство дракона</span>
    </div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Итоги по времени владения машиной:</div>
    <div style="margin-top:4px;max-height:260px;overflow:auto">
      ${machineTotalsHtml(totals)}
    </div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Осадные машины — кто управлял:</div>
    <div style="margin-top:4px;max-height:220px;overflow:auto">
      ${machineRows(r, clan)}
    </div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Использование Чертежа осадной машины:</div>
    <div style="margin-top:4px;max-height:180px;overflow:auto">
      ${controlRows(r, clan)}
    </div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Уничтожение машин (системный чат):</div>
    <div style="margin-top:4px;max-height:160px;overflow:auto">
      ${lossRows(r, clan)}
    </div>`;
  const attacks = r.attacks ?? [];
  const attackTotal = attacks.reduce((n, a) => n + a.hits, 0);
  // Время по МСК, как в остальных отчётах.
  const stClock = (t: number) => new Date((t + 3 * 3600) * 1000).toISOString().slice(11, 19);
  const attackHtml = attacks.length
    ? `<table class="gvg-table"><thead><tr><th>Атакующий</th><th>Клан</th><th>Строение</th><th>Ударов</th><th>Первый</th><th>Последний</th></tr></thead><tbody>${attacks
        .slice(0, 300)
        .map(
          (a) =>
            `<tr><td>${esc(a.nick) || "id " + a.attacker}</td><td>${esc(a.guild || "—")}</td><td class="num">0x${(a.structure >>> 0).toString(16)}</td><td class="num">${a.hits}</td><td class="num">${stClock(a.first)}</td><td class="num">${stClock(a.last)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : `<div class="muted" style="font-size:12px">Ударов по строениям в записи нет.</div>`;
  insp.innerHTML = `
    <h3>Строения ГВГ</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Линий</span><span class="v">${r.series.length}</span>
      <span class="k">Игроков в машинах</span><span class="v">${r.machine_totals.length}</span>
      <span class="k">Машин уничтожено</span><span class="v">${r.losses.reduce((n, l) => n + l.count, 0)}</span>
      <span class="k">Использований чертежа</span><span class="v">${r.controls.length}</span>
      <span class="k">Ударов по строениям</span><span class="v">${attackTotal}</span>
    </div>
    <div style="margin-top:10px">
      ${r.series
        .map((x) => {
          const first = x.points[0]?.v ?? 0;
          const last = x.points[x.points.length - 1]?.v ?? 0;
          const min = Math.min(...x.points.map((p) => p.v));
          return `<div style="margin-bottom:8px;padding:7px 9px;border:1px solid var(--border);border-radius:8px;background:var(--tile)">
                    <div style="font-weight:600;color:${x.color}">${esc(x.label)}</div>
                    <div class="muted" style="font-size:11.5px">старт ${fmtHp(first)} · сейчас ${fmtHp(last)} · минимум ${fmtHp(min)}</div>
                  </div>`;
        })
        .join("")}
    </div>
    <div style="margin-top:14px;font-size:12px;color:var(--muted)">Удары по строениям:</div>
    <div style="margin-top:4px;max-height:240px;overflow:auto">
      ${attackHtml}
    </div>
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
  const canvas = pane.querySelector<HTMLCanvasElement>("#st-chart")!;
  let view = s.stView;
  const drawChart = () => drawStructuresCanvas(canvas, r, view);
  drawChart();
  pane.querySelector<HTMLSelectElement>("#st-clan")!.onchange = (e) => {
    s.stClan = (e.target as HTMLSelectElement).value;
    void s.redraw?.();
  };
  // Приближение графика по времени.
  let st = s.stView;
  const allT = chartRange(r);
  const applySt = () => {
    s.stView = st;
    drawStructuresCanvas(canvas, r, st);
  };
  const zoomSt = (factor: number, at?: number) => {
    const cur = st ?? allT;
    const span = Math.max(10, cur[1] - cur[0]);
    const t = at ?? (cur[0] + cur[1]) / 2;
    let lo = t - (t - cur[0]) * factor;
    let hi = lo + span * factor;
    if (lo < allT[0]) {
      hi += allT[0] - lo;
      lo = allT[0];
    }
    if (hi > allT[1]) {
      lo -= hi - allT[1];
      hi = allT[1];
    }
    st = [Math.max(allT[0], lo), Math.min(allT[1], hi)];
    applySt();
  };
  pane.querySelectorAll<HTMLElement>("[data-st-zoom]").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.stZoom === "reset") {
        st = undefined;
        applySt();
      } else {
        zoomSt(b.dataset.stZoom === "in" ? 0.75 : 1.33);
      }
    };
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const cur = st ?? allT;
      const t = cur[0] + ((mx - 62) / (canvas.width - 80)) * (cur[1] - cur[0]);
      zoomSt(e.deltaY < 0 ? 0.8 : 1.25, Math.max(cur[0], Math.min(cur[1], t)));
    },
    { passive: false },
  );
  let stDrag: { x: number; view: [number, number] } | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    stDrag = { x: e.clientX, view: st ?? allT };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!stDrag) return;
    const rect = canvas.getBoundingClientRect();
    const span = stDrag.view[1] - stDrag.view[0];
    const dt = ((e.clientX - stDrag.x) / rect.width) * span * -1;
    let lo = stDrag.view[0] + dt;
    let hi = stDrag.view[1] + dt;
    const width = hi - lo;
    if (lo < allT[0]) {
      lo = allT[0];
      hi = lo + width;
    }
    if (hi > allT[1]) {
      hi = allT[1];
      lo = hi - width;
    }
    st = [lo, hi];
    applySt();
  });
  const endStDrag = (e: PointerEvent) => {
    if (!stDrag) return;
    stDrag = undefined;
    canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = "grab";
  };
  canvas.addEventListener("pointerup", endStDrag);
  canvas.addEventListener("pointercancel", endStDrag);
  canvas.addEventListener("dblclick", () => {
    st = undefined;
    applySt();
  });
  // PDF без графика: только цифры и списки.
  pane.querySelector<HTMLElement>("#st-pdf")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#st-status");
    try {
      if (status) status.textContent = "готовлю PDF…";
      const clanLabel = clan === "all" ? "все кланы" : clan;
      const rowsHtml = (rows: string[]) => rows.join("");
      const totalRows = totals
        .map(
          (x, i) =>
            `<tr><td>${i + 1}</td><td>${esc(x.nick)}</td><td>${esc(x.guild) || "—"}</td><td>${spanDur(x.seconds)}</td><td>${x.windows}</td><td>${esc(x.kind)}</td></tr>`,
        )
        .join("");
      const machineList = r.machines
        .filter((u) => clanMatch(u.guild))
        .map(
          (u) =>
            `<tr><td>${mapClock(u.start)}–${mapClock(u.end)}</td><td>${esc(u.nick)}</td><td>${esc(u.guild) || "—"}</td><td>${hex(u.machine)}</td><td>${esc(u.kind)}</td><td>${spanDur(u.end - u.start)}</td></tr>`,
        )
        .join("");
      const controlList = r.controls
        .filter((c) => clanMatch(c.guild))
        .map(
          (c) =>
            `<tr><td>${mapClock(c.t)}</td><td>${esc(c.nick)}</td><td>${esc(c.guild) || "—"}</td><td>${hex(c.machine)}</td><td>${c.cooldown} мс</td></tr>`,
        )
        .join("");
      const lossList = r.losses
        .filter((l) => lossMatches(l, clan))
        .map(
          (l) =>
            `<tr><td>${mapClock(l.t)}</td><td>${esc(l.side)}</td><td>${l.count}</td></tr>`,
        )
        .join("");
      const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>
        body{font:13px Segoe UI,Arial,sans-serif;color:#1f2430;margin:24px}
        h1{font-size:20px;margin:0 0 4px} h2{font-size:15px;margin:18px 0 6px}
        .muted{color:#666} table{border-collapse:collapse;width:100%;margin-top:4px}
        th,td{border:1px solid #cfd4dd;padding:4px 6px;text-align:left;font-size:11.5px}
        th{background:#eef1f6}
      </style></head><body>
      <h1>Строения ГВГ — ${esc(rec.name)}</h1>
      <div class="muted">Период: ${period ? esc(period) : "всё ГВГ"} · клан: ${esc(clanLabel)}</div>
      <h2>HP строений</h2>
      <table><thead><tr><th>Линия</th><th>Старт</th><th>Сейчас</th><th>Минимум</th></tr></thead><tbody>${rowsHtml(
        r.series.map((x) => {
          const first = x.points[0]?.v ?? 0;
          const last = x.points[x.points.length - 1]?.v ?? 0;
          const min = Math.min(...x.points.map((p) => p.v));
          return `<tr><td>${esc(x.label)}</td><td>${fmtHp(first)}</td><td>${fmtHp(last)}</td><td>${fmtHp(min)}</td></tr>`;
        }),
      )}</tbody></table>
      <h2>Итоги по времени владения машиной</h2>
      <table><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Владение</th><th>Подхватов (окон)</th><th>Машина</th></tr></thead><tbody>${totalRows || `<tr><td colspan="6">нет данных</td></tr>`}</tbody></table>
      <h2>Кто управлял машиной</h2>
      <table><thead><tr><th>Время</th><th>Игрок</th><th>Клан</th><th>Машина</th><th>Тип</th><th>Длительность</th></tr></thead><tbody>${machineList || `<tr><td colspan="6">нет данных</td></tr>`}</tbody></table>
      <h2>Использование Чертежа</h2>
      <table><thead><tr><th>Время</th><th>Игрок</th><th>Клан</th><th>Машина</th><th>Перезарядка</th></tr></thead><tbody>${controlList || `<tr><td colspan="5">нет данных</td></tr>`}</tbody></table>
      <h2>Уничтожение машин</h2>
      <table><thead><tr><th>Время</th><th>Сторона</th><th>Количество</th></tr></thead><tbody>${lossList || `<tr><td colspan="3">нет данных</td></tr>`}</tbody></table>
      </body></html>`;
      const path = await saveHtmlPdf(html, `Строения ГВГ · ${rec.name}`);
      if (status) status.textContent = path ? "PDF: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  };
}

async function drawGvgAssist(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const pickedKey = picked.join(" | ");
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  if (s.assistData && s.assistData.session !== pickedKey) {
    s.assistId = 0;
    s.assistClass = undefined;
    s.assistClan = undefined;
  }
  const selectedId = s.assistId ?? 0;
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}|${selectedId}`;
  if (s.assistKey !== key) {
    s.assistKey = key;
    s.assistData = await gvgAssist(
      picked,
      selectedId ? String(selectedId) : "",
      period || undefined,
      gvgDate(s),
    );
    s.assistClass = undefined;
    s.assistClan = undefined;
  }
  const a = s.assistData;
  const classFilter = s.assistClass ?? "";
  const clanFilter = s.assistClan ?? "";
  const entries = (a?.entries ?? []).filter(
    (e) =>
      (!classFilter || e.class === classFilter) &&
      (!clanFilter || e.clan === clanFilter),
  );
  const players = new Set(entries.map((e) => e.id)).size;
  const options = (values: string[], current: string, all: string) =>
    `<option value="">${all}</option>` +
    values
      .map(
        (v) =>
          `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(v)}</option>`,
      )
      .join("");
  const filter = (s.assistQuery ?? "").trim().toLowerCase();
  const allPlayers = a?.players ?? [];
  const visiblePlayers = allPlayers.filter(
    (p) =>
      p.id === selectedId ||
      !filter ||
      `${p.nick} ${p.class} ${p.clan} #${p.id}`.toLowerCase().includes(filter),
  );
  const playerOptions =
    `<option value="0">— выберите персонажа —</option>` +
    visiblePlayers
      .map(
        (p) =>
          `<option value="${p.id}"${p.id === selectedId ? " selected" : ""}>${esc(
            p.nick || "#" + p.id,
          )}${p.class ? " · " + esc(p.class) : ""}${p.clan ? " · " + esc(p.clan) : ""}${
            p.records ? ` · ${p.records}` : ""
          }</option>`,
      )
      .join("");
  const candidates = (a?.candidates ?? []).length;
  const candidatesHtml =
    candidates > 1
      ? `<div class="card"><div class="hd"><span class="t">Уточните персонажа · ${candidates}</span></div>
           <div class="bd" style="display:flex;gap:6px;flex-wrap:wrap">
             ${a!.candidates
               .map(
                 (c) =>
                   `<button class="btn sm" data-assist-id="${c.id}">${esc(c.nick || "#" + c.id)}${
                     c.class ? " · " + esc(c.class) : ""
                   }${c.clan ? " · " + esc(c.clan) : ""}${
                     c.records ? " · " + c.records : ""
                   }</button>`,
               )
               .join("")}
           </div></div>`
      : "";
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Ассист по персонажу</span>
        <span class="right">${a?.id ? `<span class="chip">${esc(a.nick || "#" + a.id)}</span>` : ""}${
          allPlayers.length ? `<span class="chip">${visiblePlayers.length} из ${allPlayers.length} участников</span>` : ""
        }</span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <input id="assist-query" value="${esc(s.assistQuery ?? "")}" placeholder="фильтр: ник, класс, клан, ID" style="flex:1;min-width:200px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px" />
          <select id="assist-select" style="flex:1;min-width:260px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${playerOptions}</select>
          <span class="muted" style="font-size:11px;max-width:420px">${esc(a?.note ?? "Выберите персонажа из списка участников ГВГ.")}</span>
        </div>
      </div>
    </div>
    ${candidatesHtml}
    ${
      a?.id
        ? `<div class="tiles">
             <div class="tile t"><div class="k">Записей ассиста</div><div class="v">${num(a.records)}</div><div class="s">выделений целью</div></div>
             <div class="tile"><div class="k">Держали в ассисте</div><div class="v">${players}</div><div class="s">уникальных игроков</div></div>
             <div class="tile"><div class="k">Первый / последний</div><div class="v" style="font-size:15px">${esc(a.first_time || "—")} – ${esc(a.last_time || "—")}</div><div class="s">по времени записи</div></div>
           </div>
           <div class="card"><div class="hd"><span class="t">Кто выделял · ${entries.length}${
             entries.length === a.entries.length ? "" : ` из ${a.entries.length}`
           }</span>
             <span class="right"><span class="chip">${esc(a.class || "класс неизвестен")}</span><span class="chip">${esc(a.clan || "клан неизвестен")}</span></span></div>
             <div class="bd" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
               <span class="muted" style="font-size:11px">Класс:</span>
               <select id="assist-class" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:5px 8px">${options(a.classes, classFilter, "все классы")}</select>
               <span class="muted" style="font-size:11px">Клан:</span>
               <select id="assist-clan" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:5px 8px">${options(a.clans, clanFilter, "все кланы")}</select>
               <span class="chip">${entries.length} игроков</span>
             </div>
             <div data-gridbox="assist-entries"></div>
             <div class="foot"><span>Ассист — это цель, удерживаемая игроком: отдельного пакета ассиста в клиенте нет.</span></div></div>`
        : selectedId && a && a.candidates.length === 0
          ? `<div class="empty"><b>Персонаж не найден</b>Проверьте ник или укажите ID.</div>`
          : `<div class="empty"><b>Выберите персонажа</b>Покажем всех, кто выделял его целью в этой записи.</div>`
    }`;
  const input = pane.querySelector<HTMLInputElement>("#assist-query");
  const select = pane.querySelector<HTMLSelectElement>("#assist-select");
  if (input) {
    input.oninput = () => {
      s.assistQuery = input.value;
      s.assistFocus = true;
      void drawGvgAssist(s, rec, list, pane, insp);
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        const one = visiblePlayers.length === 1 ? visiblePlayers[0] : undefined;
        if (one) {
          s.assistId = one.id;
          s.assistClass = undefined;
          s.assistClan = undefined;
          void drawGvgAssist(s, rec, list, pane, insp);
        }
      }
    };
    if (s.assistFocus) {
      s.assistFocus = false;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  if (select) {
    select.onchange = () => {
      s.assistId = Number(select.value) || 0;
      s.assistClass = undefined;
      s.assistClan = undefined;
      void drawGvgAssist(s, rec, list, pane, insp);
    };
  }
  pane.querySelectorAll<HTMLButtonElement>("[data-assist-id]").forEach((b) => {
    b.addEventListener("click", () => {
      s.assistId = Number(b.dataset.assistId) || 0;
      s.assistClass = undefined;
      s.assistClan = undefined;
      void drawGvgAssist(s, rec, list, pane, insp);
    });
  });
  pane.querySelector<HTMLSelectElement>("#assist-class")?.addEventListener("change", (e) => {
    s.assistClass = (e.target as HTMLSelectElement).value || undefined;
    void drawGvgAssist(s, rec, list, pane, insp);
  });
  pane.querySelector<HTMLSelectElement>("#assist-clan")?.addEventListener("change", (e) => {
    s.assistClan = (e.target as HTMLSelectElement).value || undefined;
    void drawGvgAssist(s, rec, list, pane, insp);
  });
  if (a?.id) {
    mountGrid(
      pane,
      "assist-entries",
      ["Персонаж", "Класс", "Клан", "Записей", "Доля", "Первый", "Последний"],
      entries.map((e) => [
        e.nick || "#" + e.id,
        e.class,
        e.clan,
        num(e.records),
        e.share.toFixed(1) + "%",
        e.first_time,
        e.last_time,
      ]),
      {
        sortColumns: {
          3: (r) => Number((r[3] || "").replace(/\s/g, "")) || 0,
          4: (r) => Number((r[4] || "").replace(/[^\d.]/g, "")) || 0,
        },
      },
    );
  }
  insp.innerHTML = a?.id
    ? `<h3>${esc(a.nick || "#" + a.id)}</h3>
       <div class="muted" style="font-size:12px;line-height:1.5">
         ${esc(a.class || "класс неизвестен")} · ${esc(a.clan || "клан неизвестен")}<br>
         Записей: ${num(a.records)}<br>
         Держали: ${players}<br>
         ${esc(a.first_time || "—")} – ${esc(a.last_time || "—")}
       </div>`
    : `<h3>Ассист</h3><div class="muted" style="font-size:12px">Выберите персонажа и посмотрите, кто держал его целью.</div>`;
}

function kdFmt(kills: number, deaths: number): string {
  // Без смертей K/D не бесконечность и не прочерк: показываем сами убийства.
  return deaths > 0 ? (kills / deaths).toFixed(2) : String(kills);
}

function gvgDeathsTablesHtml(d: GvgDeaths | null | undefined): string {
  if (!d || !d.deaths?.length) return "";
  const clans = d.clan_stats ?? [];
  const clanRows = clans
    .map(
      (c) => `<tr>
        <td><span class="gvg-dot" style="background:${gvgColor(c.name)}"></span>${esc(c.name)}</td>
        <td>${c.kills}</td><td>${c.deaths}</td><td>${c.players}</td><td>${kdFmt(c.kills, c.deaths)}</td>
      </tr>`,
    )
    .join("");
  const playerRows = (d.players ?? [])
    .map(
      (p) => `<tr>
        <td>${p.rank}</td>
        <td class="nm">${esc(p.nick) || "id " + p.id}${p.class ? ` <span class="muted">${esc(p.class)}</span>` : ""}</td>
        <td>${esc(p.clan)}</td>
        <td><b>${p.kills}</b></td>
        <td>${p.deaths}</td>
        <td>${p.assists ?? 0}</td>
        <td>${p.dead_seconds ? Math.round(p.dead_seconds) : "—"}</td>
        <td>${kdFmt(p.kills, p.deaths)}</td>
        <td>${p.kills + p.deaths + (p.assists ?? 0)}</td>
      </tr>`,
    )
    .join("");
  return `<div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Убийства и смерти по кланам</span>
        <span class="right"><span class="chip">убийства / смерти</span></span></div>
      <div class="bd">
        <table class="gvg-table"><thead><tr><th>Клан</th><th>Убийств</th><th>Смертей</th><th>Игроков</th><th>K/D</th></tr></thead><tbody>${clanRows}</tbody></table>
        ${d.other_kills > 0 ? `<div class="muted" style="font-size:11px;margin-top:6px">Убийств мобами/неизвестными (не засчитаны кланам): ${d.other_kills}.</div>` : ""}
      </div>
    </div>
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Убийства и смерти за все ГВГ · ${(d.players ?? []).length}</span>
        <span class="right"><span class="chip">по убыванию убийств</span></span></div>
      <div class="bd" style="max-height:340px;overflow:auto">
        <table class="gvg-table"><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Убийств</th><th>Смертей</th><th>Ассистов</th><th>Мёртв, с</th><th>K/D</th><th>Всего</th></tr></thead><tbody>${playerRows}</tbody></table>
      </div>
    </div>`;
}

async function drawGvgDeaths(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (s.deathsKey !== key) {
    s.deathsKey = key;
    s.deathsData = await gvgDeaths(picked, period || undefined, gvgDate(s));
    s.deathsClass = undefined;
    s.deathsClan = undefined;
    s.deathsPlayer = undefined;
  }
  const d = s.deathsData;
  const cls = s.deathsClass ?? "";
  const clan = s.deathsClan ?? "";
  const player = s.deathsPlayer ?? 0;
  const all = d?.deaths ?? [];
  const rows = all.filter(
    (x) =>
      (!cls || x.victim_class === cls || x.killer_class === cls) &&
      (!clan || x.victim_clan === clan || x.killer_clan === clan) &&
      (!player || x.victim === player || x.killer === player),
  );
  const victims = new Set(rows.map((x) => x.victim)).size;
  const killers = new Set(rows.filter((x) => x.killer && x.killer_nick !== "моб/не игрок").map((x) => x.killer)).size;
  // Суммарное время мёртвыми по возрождениям (когда видно первое движение после смерти).
  const deadTotal = rows.reduce((n, x) => n + (x.dead_seconds ?? 0), 0);
  const deadText = `${Math.floor(deadTotal / 60)} мин ${Math.round(deadTotal % 60)} с`;
  const opt = (vals: string[], cur: string, allLabel: string) =>
    `<option value="">${allLabel}</option>` +
    vals.map((v) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("");
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="chip">${rows.length}${rows.length === all.length ? "" : ` из ${all.length}`} смертей</span>
      <button class="btn sm no-share" id="deaths-csv">⇩ CSV лог</button>
      <button class="btn sm no-share" id="deaths-summary-csv">⇩ CSV итоги</button>
      <span id="deaths-status" class="muted" style="font-size:11px"></span>
    </div>
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Лог смертей</span><span class="right"><span class="chip">кто, кого, когда</span></span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="muted" style="font-size:11px">Класс:</span>
          <select id="deaths-class" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:5px 8px">${opt(d?.classes ?? [], cls, "все классы")}</select>
          <span class="muted" style="font-size:11px">Клан:</span>
          <select id="deaths-clan" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:5px 8px">${opt(d?.clans ?? [], clan, "все кланы")}</select>
          <span class="muted" style="font-size:11px">Персонаж:</span>
          <select id="deaths-player" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:5px 8px;min-width:220px">
            <option value="0">все персонажи</option>
            ${(d?.players ?? [])
              .map(
                (p) =>
                  `<option value="${p.id}"${p.id === player ? " selected" : ""}>${esc(p.nick || "#" + p.id)}${
                    p.class ? " · " + esc(p.class) : ""
                  }${p.clan ? " · " + esc(p.clan) : ""} · смертей ${p.deaths}, убийств ${p.kills}</option>`,
              )
              .join("")}
          </select>
          <span class="muted" style="font-size:11px;max-width:420px">${esc(d?.note ?? "")}</span>
        </div>
        <div class="muted" style="font-size:11px">Фильтры класса, клана и персонажа ищут по жертве и убийце. Время — МСК.</div>
      </div>
    </div>
    ${
      all.length === 0
        ? `<div class="empty"><b>Смертей нет</b>${
            picked.length && d?.note ? esc(d.note) : "В выбранных записях не найдено пакетов PLAYER_DEAD за этот период. Если запись старая — переразбери её в «Расшифровке»."
          }</div>`
        : `<div class="tiles">
             <div class="tile w"><div class="k">Смертей</div><div class="v">${rows.length}</div><div class="s">${esc(period || "всё ГВГ")}</div></div>
             <div class="tile"><div class="k">Погибло игроков</div><div class="v">${victims}</div><div class="s">уникальных жертв</div></div>
             <div class="tile"><div class="k">Убийц</div><div class="v">${killers}</div><div class="s">без мобов/NPC</div></div>
             <div class="tile"><div class="k">Мёртвыми</div><div class="v">${esc(deadText)}</div><div class="s">по возрождениям</div></div>
             <div class="tile"><div class="k">Первый / последний</div><div class="v" style="font-size:15px">${esc(rows[0]?.time_text ?? "—")} – ${esc(rows[rows.length - 1]?.time_text ?? "—")}</div><div class="s">по МСК</div></div>
           </div>
           ${gvgDeathsTablesHtml(d)}
           <div class="card" style="margin:0"><div class="hd"><span class="t">Кто когда умер · ${rows.length}</span>
             <span class="right"><span class="chip">☠ жертва → убийца</span></span></div>
             <div data-gridbox="deaths-grid"></div>
             <div class="foot"><span>Смерти — по PLAYER_DEAD (S2C::CMD 27). Черепки на карте ГВГ ставятся в последней известной точке жертвы.</span></div></div>`
    }`;
  const drawGrid = () => {
    if (!rows.length) return;
    mountGrid(
      pane,
      "deaths-grid",
      ["Время", "Жертва", "Класс", "Клан", "Убийца", "Класс убийцы", "Клан убийцы", "Ассисты", "Мёртв, с", "Координаты"],
      rows.map((x) => {
        const as = x.assists ?? [];
        return [
          x.time_text,
          x.victim_nick || "#" + x.victim,
          x.victim_class,
          x.victim_clan,
          x.killer_nick || (x.killer ? "#" + x.killer : "—"),
          x.killer_class,
          x.killer_clan,
          as.length ? `${as.length}: ${as.slice(0, 3).map((a) => a.nick).join(", ")}${as.length > 3 ? "…" : ""}` : "—",
          x.dead_seconds != null ? x.dead_seconds.toFixed(1) : "—",
          x.x != null && x.z != null ? `${x.x.toFixed(0)}, ${x.z.toFixed(0)}` : "—",
        ];
      }),
      {
        rowClass: (i) => (rows[i]?.victim_clan === "Eternals" ? "hit-out" : "hit-in"),
      },
    );
  };
  drawGrid();
  pane.querySelector<HTMLSelectElement>("#deaths-class")!.onchange = (e) => {
    s.deathsClass = (e.target as HTMLSelectElement).value || undefined;
    void drawGvgDeaths(s, rec, list, pane, insp);
  };
  pane.querySelector<HTMLSelectElement>("#deaths-clan")!.onchange = (e) => {
    s.deathsClan = (e.target as HTMLSelectElement).value || undefined;
    void drawGvgDeaths(s, rec, list, pane, insp);
  };
  pane.querySelector<HTMLSelectElement>("#deaths-player")!.onchange = (e) => {
    s.deathsPlayer = Number((e.target as HTMLSelectElement).value) || undefined;
    void drawGvgDeaths(s, rec, list, pane, insp);
  };
  pane.querySelector<HTMLElement>("#deaths-csv")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#deaths-status");
    try {
      const lines = [
        "Время;Жертва;ID жертвы;Класс жертвы;Клан жертвы;Убийца;ID убийцы;Класс убийцы;Клан убийцы;Ассисты;Мёртв, с;X;Z",
      ];
      for (const x of rows) {
        lines.push(
          [
            x.time_text,
            x.victim_nick,
            String(x.victim),
            x.victim_class,
            x.victim_clan,
            x.killer_nick,
            String(x.killer),
            x.killer_class,
            x.killer_clan,
            (x.assists ?? []).map((a) => a.nick).join(", "),
            x.dead_seconds != null ? x.dead_seconds.toFixed(1) : "",
            x.x != null ? x.x.toFixed(1) : "",
            x.z != null ? x.z.toFixed(1) : "",
          ]
            .map((v) => (/[";\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v))
            .join(";"),
        );
      }
      const path = await saveTextFile("\uFEFF" + lines.join("\r\n"), `ГВГ смерти${period ? " " + period : ""}.csv`, "csv");
      if (status) status.textContent = path ? "CSV: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  };
  pane.querySelector<HTMLElement>("#deaths-summary-csv")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#deaths-status");
    try {
      const lines: string[] = [];
      lines.push("Убийства и смерти по кланам");
      lines.push("Клан;Убийств;Смертей;Игроков;K/D");
      for (const c of d?.clan_stats ?? []) {
        lines.push([c.name, c.kills, c.deaths, c.players, kdFmt(c.kills, c.deaths)].join(";"));
      }
      if ((d?.other_kills ?? 0) > 0) lines.push(`Мобы/неизвестные;${d!.other_kills};;;;`);
      lines.push("");
      lines.push("Убийства и смерти за все ГВГ по игрокам");
      lines.push("№;Игрок;ID;Класс;Клан;Убийств;Смертей;Ассистов;Мёртв, с;K/D;Всего");
      for (const p of d?.players ?? []) {
        lines.push(
          [
            p.rank,
            `"${(p.nick || "id " + p.id).replace(/"/g, '""')}"`,
            p.id,
            p.class,
            p.clan,
            p.kills,
            p.deaths,
            p.assists ?? 0,
            Math.round(p.dead_seconds ?? 0),
            kdFmt(p.kills, p.deaths),
            p.kills + p.deaths + (p.assists ?? 0),
          ].join(";"),
        );
      }
      const path = await saveTextFile(
        "\uFEFF" + lines.join("\r\n"),
        `ГВГ смерти итоги${period ? " " + period : ""}.csv`,
        "csv",
      );
      if (status) status.textContent = path ? "CSV: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  };
  insp.innerHTML = `
    <h3>Лог смертей</h3>
    <div class="kv">
      <span class="k">Записей</span><span class="v">${picked.length}</span>
      <span class="k">Смертей</span><span class="v">${rows.length}${rows.length === all.length ? "" : ` из ${all.length}`}</span>
      <span class="k">Жертв</span><span class="v">${victims}</span>
      <span class="k">Убийц</span><span class="v">${killers}</span>
    </div>
    <div class="muted" style="font-size:11px;margin-top:8px">${esc(d?.note ?? "")}</div>`;
}

async function drawPlayers(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (!s.playersReport || s.playersKey !== key) {
    s.playersReport =
      picked.length > 1
        ? await gvgPlayersMany(picked, period || undefined, gvgDate(s))
        : await gvgPlayers(rec.path, period || undefined, gvgDate(s));
    s.playersKey = key;
  }
  const r = s.playersReport;
    const rows = r.players.map((p) => [
      p.nick,
      p.class,
      p.guild,
      num(p.damage_out),
      num(p.damage_in),
      num(p.script_damage ?? 0),
      num(p.heal_out),
      num(p.heal_in),
      String(p.kills),
      String(p.deaths),
      kdFmt(p.kills, p.deaths),
      String(Math.round(p.machine_seconds)),
      String(p.machine_windows),
    ]);
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span style="flex:1"></span>
      <span class="chip">${r.players.length} игроков</span>
    </div>
    <div class="muted" style="font-size:11px;margin-bottom:6px">Несколько записей: отметьте их слева и нажмите «Показать» — урон и машины объединятся по максимуму, без двойного счёта.</div>
    <div class="card" style="margin:0"><div data-gridbox="players-grid"></div></div>
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
  mountGrid(
    pane,
    "players-grid",
    ["Персонаж", "Класс", "Клан", "Итоговый урон", "Полученный урон", "Скрипт-урон", "Вылечил", "Получено лечения", "Убил", "Умер", "K/D", "Машина, с", "Подхватов (окон)"],
    rows,
    {
      sortColumns: {
        3: (x) => Number((x[3] || "").replace(/\s/g, "")) || 0,
        4: (x) => Number((x[4] || "").replace(/\s/g, "")) || 0,
        5: (x) => Number((x[5] || "").replace(/\s/g, "")) || 0,
        6: (x) => Number((x[6] || "").replace(/\s/g, "")) || 0,
        7: (x) => Number((x[7] || "").replace(/\s/g, "")) || 0,
        10: (x) => Number(x[10]) || 0,
        11: (x) => Number((x[11] || "").replace(/\s/g, "")) || 0,
        12: (x) => Number((x[12] || "").replace(/\s/g, "")) || 0,
      },
    },
  );
  insp.innerHTML = `
    <h3>Итоги игроков</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Игроков</span><span class="v">${r.players.length}</span>
    </div>
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
}

function hex(n: number): string {
  return "0x" + n.toString(16);
}

function fmtHp(v: number): string {
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)} кк` : String(v);
}

function spanDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return m ? `${m} мин ${s % 60} с` : `${s} с`;
}

function controlRows(r: StructuresReport, clan = "all"): string {
  const rows = r.controls.filter((c) => clan === "all" || c.guild === clan);
  if (!rows.length) {
    return `<div class="muted" style="font-size:12px">использований чертежа не найдено</div>`;
  }
  return rows
    .slice(0, 200)
    .map(
      (c) =>
        `<div class="file"><span>📜</span><span class="nm">${mapClock(c.t)} · ${esc(c.nick)}${c.guild ? ` · ${esc(c.guild)}` : ""}</span><span class="sz">${hex(c.machine)} · ${c.cooldown} мс</span></div>`,
    )
    .join("");
}

function lossMatches(l: { side: string }, clan: string): boolean {
  if (clan === "all") return true;
  const side = l.side.toLowerCase();
  const mapped = side.includes("атак") ? "aura" : side.includes("защит") ? "eternals" : "";
  return mapped === clan.toLowerCase();
}

function lossRows(r: StructuresReport, clan = "all"): string {
  const rows = r.losses.filter((l) => lossMatches(l, clan));
  if (!rows.length) {
    return `<div class="muted" style="font-size:12px">сообщений об уничтожении машин нет</div>`;
  }
  return rows
    .slice(0, 200)
    .map(
      (l) =>
        `<div class="file"><span>💥</span><span class="nm">${mapClock(l.t)} · машины ${esc(l.side)}</span><span class="sz">${l.count > 1 ? `×${l.count}` : ""}</span></div>`,
    )
    .join("");
}

function machineRows(r: StructuresReport, clan = "all"): string {
  const rows = r.machines.filter((u) => clan === "all" || u.guild === clan);
  if (!rows.length) {
    return `<div class="muted" style="font-size:12px">привязок к машинам не найдено</div>`;
  }
  return rows
    .slice(0, 200)
    .map(
      (u) =>
        `<div class="file"><span>⚙</span><span class="nm">${mapClock(u.start)}–${mapClock(u.end)} · ${esc(u.nick)}${u.guild ? ` · ${esc(u.guild)}` : ""} → ${esc(u.kind)}</span><span class="sz">${hex(u.machine)} · ${spanDur(u.end - u.start)}</span></div>`,
    )
    .join("");
}

function machineTotalsHtml(totals: MachineTotal[]): string {
  if (!totals.length) {
    return `<div class="muted" style="font-size:12px">владения машинами не найдено</div>`;
  }
  const rows = totals
    .map(
      (x, i) =>
        `<tr><td>${i + 1}</td><td>${esc(x.nick)}</td><td>${esc(x.guild) || "—"}</td><td><b>${spanDur(x.seconds)}</b></td><td>${x.windows}</td><td>${esc(x.kind)}</td></tr>`,
    )
    .join("");
  return `<table class="gvg-table"><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Владение</th><th title="Сколько раз брал машину (непрерывных окон владения)">Подхватов (окон)</th><th>Машина</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function chartRange(r: StructuresReport): [number, number] {
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const s of r.series) {
    for (const p of s.points) {
      tMin = Math.min(tMin, p.t);
      tMax = Math.max(tMax, p.t);
    }
  }
  if (!Number.isFinite(tMin) || tMax <= tMin) return [0, 1];
  return [tMin, tMax];
}

function drawStructuresCanvas(
  canvas: HTMLCanvasElement,
  r: StructuresReport,
  view?: [number, number],
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width, H = canvas.height, padL = 62, padR = 18, padT = 18, padB = 34;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#11141a";
  ctx.fillRect(0, 0, W, H);
  let vMax = 1;
  const all = chartRange(r);
  for (const s of r.series) {
    for (const p of s.points) {
      vMax = Math.max(vMax, p.v);
    }
  }
  const tMin = view && view[0] < view[1] ? view[0] : all[0];
  const tMax = view && view[0] < view[1] ? view[1] : all[1];
  const zero = all[0];
  const total = Math.max(0, all[1] - all[0]);
  const px = (t: number) => padL + ((t - tMin) / (tMax - tMin || 1)) * (W - padL - padR);
  const py = (v: number) => H - padB - (v / vMax) * (H - padT - padB);
  // Сетка.
  ctx.strokeStyle = "rgba(255,255,255,.08)";
  ctx.fillStyle = "rgba(214,219,226,.55)";
  ctx.font = "11px Segoe UI";
  for (let i = 0; i <= 4; i++) {
    const v = (vMax * i) / 4;
    const y = py(v);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(v / 1e6)} кк`, 4, y + 4);
  }
  // Временная шкала снизу: всегда видно, к какому времени относится точка.
  const ticks = 6;
  ctx.textAlign = "center";
  for (let i = 0; i <= ticks; i++) {
    const t = tMin + ((tMax - tMin) * i) / ticks;
    const x = px(t);
    ctx.strokeStyle = "rgba(255,255,255,.06)";
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, H - padB);
    ctx.stroke();
    const label = chartTime(Math.max(0, t - zero));
    ctx.fillStyle = "rgba(214,219,226,.6)";
    ctx.fillText(label, Math.min(W - padR - 24, Math.max(padL + 20, x)), H - 8);
  }
  ctx.textAlign = "start";
  ctx.font = "10px Segoe UI";
  ctx.fillStyle = "rgba(214,219,226,.8)";
  const totalLabel = `длительность ${chartTime(total)}`;
  ctx.fillText(totalLabel, W - padR - ctx.measureText(totalLabel).width, padT + 12);
  // Промежутки драконов: оранжевые полосы от появления до убийства.
  for (const it of r.intervals) {
    const a = Math.max(tMin, it.start);
    const b = Math.min(tMax, it.end);
    if (b <= a) continue;
    const x0 = px(a);
    const x1 = px(b);
    ctx.fillStyle = "rgba(240,186,98,.13)";
    ctx.fillRect(x0, padT, x1 - x0, H - padT - padB);
    ctx.fillStyle = "#f0ba62";
    ctx.fillRect(x0 - 2, padT, 4, 4);
    ctx.fillRect(x1 - 2, padT, 4, 4);
    ctx.font = "10px Segoe UI";
    ctx.fillStyle = "rgba(240,186,98,.95)";
    ctx.fillText("дракон", x0 + 4, padT + 12);
  }
  // Ориентир 400 кк: когда открывается кристалл.
  const crystalLine = 400_000_000;
  if (crystalLine <= vMax) {
    const y = py(crystalLine);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(92,200,150,.7)";
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
    ctx.restore();
    ctx.font = "10px Segoe UI";
    ctx.fillStyle = "rgba(92,200,150,.9)";
    ctx.fillText("400 кк · кристалл", padL + 4, y - 3);
  }
  // Отметка момента, когда строения дошли до 400 кк.
  let opened: number | undefined;
  for (const s of r.series) {
    for (const p of s.points) {
      if (p.v <= crystalLine && (opened === undefined || p.t < opened)) {
        opened = p.t;
        break;
      }
    }
  }
  if (opened !== undefined && opened >= tMin && opened <= tMax) {
    const x = px(opened);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "rgba(92,200,150,.9)";
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, H - padB);
    ctx.stroke();
    ctx.restore();
    ctx.font = "10px Segoe UI";
    ctx.fillStyle = "rgba(92,200,150,.95)";
    ctx.fillText("кристалл открыт", x + 3, padT + 24);
  }
  // Убийства драконов — отдельные вертикальные отметки.
  for (const it of r.intervals) {
    const kill = it.end;
    if (kill < tMin || kill > tMax) continue;
    const x = px(kill);
    ctx.strokeStyle = "rgba(240,186,98,.9)";
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, H - padB);
    ctx.stroke();
    ctx.font = "10px Segoe UI";
    ctx.fillStyle = "rgba(240,186,98,.95)";
    ctx.fillText("убит", x + 3, padT + 36);
  }
  for (const s of r.series) {
    const crystal = s.label.toLowerCase().includes("кристалл");
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash(crystal ? [7, 5] : []);
    const firstPoint = s.points[0];
    // Кристалл до первого удара: пунктир по всему времени, чтобы видеть,
    // кто начал бить его раньше и с каким запасом.
    if (crystal && firstPoint && firstPoint.t > tMin) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(padL, py(firstPoint.v));
      ctx.lineTo(px(firstPoint.t), py(firstPoint.v));
      ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const x = px(p.t), y = py(p.v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    const last = s.points[s.points.length - 1];
    if (last) {
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(px(last.t), py(last.v), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

async function drawMap(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  if (s.gvgPick === undefined) s.gvgPick = rec ? [rec.path] : [];
  const picked = s.gvgPick.length ? s.gvgPick : [rec.path];
  list.innerHTML = recListPick(s, new Set(picked));
  const ev = await defaultMapEvent(s, picked);
  const period = ev.event ?? "";
  const date = ev.date;
  const showTowers = s.mapTowers !== false;
  const key = `${picked.join("|")}|${period}|${date ?? ""}`;
  if (!s.mapData || s.mapKey !== key) {
    s.mapData =
      picked.length > 1
        ? await gvgMapMany(picked, period || undefined, date)
        : await gvgMap(rec.path, period || undefined, date);
    s.mapKey = key;
    s.mapPlayer = undefined;
    s.mapHidden = new Set();
    // Время не сбрасываем: смена периода/фильтра не должна уводить ползунок.
    s.mapZoom = 1;
    s.mapPanX = 0;
    s.mapPanY = 0;
    s.mapPanelScroll = 0;
    s.mapStructures = undefined;
    s.mapStructuresKey = undefined;
    s.mapQuery = "";
    s.mapClasses = new Set();
    s.mapLabels = true;
  }
  const m = fixedMapView(s.mapData);
  if (s.mapHp || showTowers) {
    const skey = `${picked.join("|")}|${period}|${date ?? ""}`;
    if (!s.mapStructures || s.mapStructuresKey !== skey) {
      try {
        s.mapStructures =
          picked.length > 1
            ? await gvgStructuresMany(picked, period || undefined, date)
            : await gvgStructures(rec.path, period || undefined, date);
        s.mapStructuresKey = skey;
      } catch {
        s.mapStructures = undefined;
      }
    }
  }
  if (!m.points) {
    pane.innerHTML = `<div class="empty"><b>Позиций нет</b>${esc(m.note || "В записи нет координат X/Z.")}
      <div class="muted" style="margin-top:6px;font-size:12px">Если запись разобрана старой версией, нажмите «Переразобрать старые» в списке записей.</div></div>`;
    insp.innerHTML = `<h3>Карта ГВГ</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
  // Живое обновление, пока идёт запись (как на Арене): перечитываем только
  // данные карты, не сбрасывая фильтры, время и приближение.
  if (s.mapLiveTimer) window.clearInterval(s.mapLiveTimer);
  let liveWasRunning = false;
  let liveBusy = false;
  s.mapLiveTimer = window.setInterval(async () => {
    if (!pane.isConnected) {
      if (s.mapLiveTimer) window.clearInterval(s.mapLiveTimer);
      s.mapLiveTimer = undefined;
      return;
    }
    if (liveBusy) return;
    liveBusy = true;
    try {
      const st = await captureStatus();
      if (st.running || liveWasRunning) {
        s.mapData =
          picked.length > 1
            ? await gvgMapMany(picked, period || undefined, date)
            : await gvgMap(rec.path, period || undefined, date);
        void s.redraw?.();
      }
      liveWasRunning = st.running;
    } catch {
      // Автообновление не должно мешать работе страницы.
    } finally {
      liveBusy = false;
    }
  }, 5000);
  const guildFilter = s.mapGuild ?? "all";
  const guildMatch = (guild: string): boolean => {
    const g = guild.trim().toLowerCase();
    if (guildFilter === "eternals") return g === "eternals";
    if (guildFilter === "aura") return g === "aura";
    if (guildFilter === "other") return g !== "eternals" && g !== "aura";
    return true;
  };
  const classFilter = s.mapClasses ?? new Set<string>();
  const nickQuery = (s.mapQuery ?? "").trim().toLowerCase();
  const guildTracks = m.tracks.filter(
    (t) =>
      guildMatch(t.guild) &&
      (!classFilter.size || classFilter.has(t.class)) &&
      (!nickQuery || t.nick.toLowerCase().includes(nickQuery)),
  );
  const classOptions = [...new Set(m.tracks.map((t) => t.class).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "ru"),
  );
  const hidden = s.mapHidden ?? new Set<number>();
  const visible = guildTracks.filter((t) => !hidden.has(t.id));
  const selected = visible.find((t) => t.id === s.mapPlayer);
  const showDeaths = s.mapDeaths !== false;
  const showKillers = s.mapKillers !== false;
  // Черепки не прячутся вместе с треком: «Никого» + смерти = только смерти.
  const relevantDeaths = (m.deaths ?? []).filter((d) => {
    if (!guildMatch(d.victim_clan)) return false;
    if (classFilter.size && !classFilter.has(d.victim_class)) return false;
    if (nickQuery && !(d.victim_nick || "").toLowerCase().includes(nickQuery)) return false;
    return true;
  });
  const visibleDeaths = showDeaths ? relevantDeaths : [];
  const pickedDeath = s.mapDeathKey
    ? visibleDeaths.find((d) => `${d.time}:${d.victim}` === s.mapDeathKey)
    : undefined;
  // Когда игрок снова появился в зоне, черепок смерти можно убрать.
  const hideRevived = s.mapDeathsHide !== false;
  const deathHideAt: number[] = relevantDeaths.map((d) => {
    if (!hideRevived) return Infinity;
    let pos: { x: number; z: number } | undefined =
      d.x != null && d.z != null ? { x: d.x, z: d.z } : undefined;
    const tr = m.tracks.find((t) => t.id === d.victim);
    if (!tr) return Infinity;
    const prep = prepareTrack(tr.points);
    if (!pos) {
      const at = pointAt(prep.points, d.time);
      if (at) pos = at;
      else {
        let last: [number, number, number] | undefined;
        for (const q of prep.points) {
          if (q[0] <= d.time) last = q;
          else break;
        }
        if (last) pos = { x: last[1], z: last[2] };
      }
    }
    if (!pos) return Infinity;
    const back = prep.points.find(
      (q) => q[0] > d.time && Math.hypot(q[1] - pos!.x, q[2] - pos!.z) > 30,
    );
    return back ? back[0] : Infinity;
  });
  const deathsOnly = s.mapOnlyDeaths === true;
  const view: GvgMap = {
    ...m,
    tracks: visible,
    machines: deathsOnly
      ? []
      : m.machines.filter((t) => {
          if (s.mapMachines === false) return false;
          if (t.guild === "Aura") return s.mapMachineAttack !== false;
          if (t.guild === "Eternals") return s.mapMachineDefend !== false;
          return true;
        }),
    dragons: deathsOnly ? [] : m.dragons,
    self_tracks: [],
    deaths: relevantDeaths,
    heat: deathsOnly ? [] : mapHeat(visible, m),
  };
  const dragonsForDist = s.mapDragon
    ? m.dragons.filter((d) => d.id === s.mapDragon)
    : m.dragons;
  if (s.mapTimer) {
    window.clearInterval(s.mapTimer);
    s.mapTimer = undefined;
  }
  let tMin = Infinity;
  let tMax = -Infinity;
  // Наблюдатели больше не показываются на карте.
  for (const t of [...m.tracks, ...m.dragons, ...m.machines]) {
    for (const p of t.points) {
      if (p[0] < tMin) tMin = p[0];
      if (p[0] > tMax) tMax = p[0];
    }
  }
  for (const d of m.deaths ?? []) {
    if (d.time < tMin) tMin = d.time;
    if (d.time > tMax) tMax = d.time;
  }
  for (const i of m.intervals) {
    const a = i.start;
    const b = i.end;
    if (a < tMin) tMin = a;
    if (b > tMax) tMax = b;
  }
  // Начало ГВГ — вход в локацию, а не время до него.
  if (m.entry != null && Number.isFinite(m.entry) && m.entry < tMax) {
    tMin = Math.max(tMin, m.entry);
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) {
    tMin = 0;
    tMax = 1;
  }
  // Первый показ начинается с начала боя, а не с конца; дальше только
  // поджимаем к диапазону, не перескакивая на другой край.
  if (s.mapTime === undefined) s.mapTime = tMin;
  else s.mapTime = Math.min(Math.max(s.mapTime, tMin), tMax);
  // Время ГВГ: 00:00 — момент первого появления в зоне, а не время МСК.
  const gvgTime = (t: number): string => {
    const sec = Math.max(0, Math.round(t - tMin));
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(Math.floor(sec / 3600))}:${p(Math.floor((sec % 3600) / 60))}:${p(sec % 60)}`;
  };
  const cutoff = s.mapTime;
  const dist = selected ? mapDistance(selected, dragonsForDist) : undefined;
  const selStats = selected ? mapStats(selected, dragonsForDist) : undefined;
  const stats = visible
    .map((t) => ({ t, s: mapStats(t, dragonsForDist) }))
    .sort((a, b) => (a.s.avg || Infinity) - (b.s.avg || Infinity));
  const closest = stats.filter((x) => x.s.avg > 0).slice(0, 8);
  const interval = (i: { start: number; end: number }) => {
    const a = Math.max(tMin, i.start);
    const b = Math.min(tMax, i.end);
    return { a, b, left: ((a - tMin) / (tMax - tMin || 1)) * 100, width: ((b - a) / (tMax - tMin || 1)) * 100 };
  };
  const laneCount = Math.min(4, Math.max(1, m.intervals.length));
  const bands = m.intervals
    .map((i, idx) => {
      const { a, b, left, width } = interval(i);
      if (b <= a) return "";
      const color = guildColor(i.side ?? "");
      const lane = idx % laneCount;
      return `<div title="${esc(i.name)}${i.mob ? ` (#${i.mob})` : ""}: ${gvgTime(a)}–${gvgTime(b)} от входа · МСК ${mapClock(a)}–${mapClock(b)}" style="position:absolute;left:${left}%;width:${Math.max(width, 0.35)}%;top:${2 + lane * 10}px;height:8px;background:${color};border-radius:4px;opacity:.85"></div>`;
    })
    .join("");
  const intervalLabels = m.intervals
    .map((i) => {
      const { a, b } = interval(i);
      if (b <= a) return "";
      return `<span><b style="color:${guildColor(i.side ?? "")}">■</b> ${esc(i.name)}: ${gvgTime(a)}–${gvgTime(b)}</span>`;
    })
    .join("");
  const autoCal = defaultMapBgCal(m);
  const currentCal = () => s.mapBg ?? autoCal;
  const calNow = currentCal();
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Как читать карту</span></div>
      <div class="bd" style="font-size:12px;line-height:1.55;display:flex;flex-direction:column;gap:3px">
        <div><b>Линии</b> — следы игроков: <b style="color:#6aa0f0">●</b> Eternals, <b style="color:#f05a60">●</b> Aura, <b style="color:#8a93a0">●</b> другие. <b style="color:#f0ba62">━</b> дракон, пунктир цветом стороны с золотой иконкой танка — осадная машина. Рядом подписана сторона (АТК — атакующие, ЗАЩ — защитники), водитель и остаток жизни машины (от 10:00 до 00:00).</div>
        <div><b>Тепло</b> — где чаще стояли и проходили: чем ярче участок, тем больше там времени.</div>
        <div><b>Выбери игрока</b> — останется только его трек: цвет участка покажет скорость (белый → красный = быстрее), а под картой появится график расстояния до дракона.</div>
        <div><b>Ползунок</b> — срез карты на выбранную секунду; кнопка ▶ проигрывает бой, рядом выбирается скорость. Время считается от входа в зону ГВГ (00:00), время МСК — в подсказках.</div>
        <div><b>Приблизить</b> — колесо мыши над картой; тяни мышью, чтобы сдвинуть; двойной клик сбрасывает масштаб.</div>
        <div><b>Галочки игроков</b> — убери лишних, чтобы на карте остались только нужные треки и подписи; черепки смертей остаются.</div>
        <div><b>Стоит на месте</b> — позиция фиксируется, через 15 с метка становится серой, через ${s.mapStandSec ?? 60} с игрок исчезает с карты вместе с ником (время настраивается в «Настройках»).</div>
        <div><b>☠ Ник</b> — игрок мёртв в этой точке (по логу смертей); мёртвые не показываются стоящими.</div>
        <div><b>HP строений</b> — полосы HP башен и кристаллов обеих сторон на выбранное время.</div>
        <div><b>Башни и кристаллы</b> — квадраты на дорогах и ромбы в замках: цвет стороны, пока HP есть; серые — разрушены. Отключаются в «Настройках» или галочкой «Башни».</div>
        <div><b>A / B / C</b> — дороги; <b>1–4</b> — столбы телепортации. Чёрные стрелки — старт сторон, чёрные круги — респаун драконов.</div>
        <div><b>Только зона ГВГ</b> — точки до входа в локацию и после выхода скрыты, поэтому карта не растягивается на километры.</div>
        <div><b>Живая ссылка</b> — локальный сервер на этой машине: другие устройства открывают адрес и видят тот же раздел ГВГ; время и зарисовки общие.</div>
        <div class="muted">Подложка — снимок карты локации; положение треков точное.</div>
      </div>
    </div>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span style="flex:1"></span>
      <span class="muted" style="font-size:11px">Игрок:</span>
      <select id="map-player" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px">
        <option value="">все игроки</option>
        ${visible
          .map(
            (t) =>
              `<option value="${t.id}" ${t.id === s.mapPlayer ? "selected" : ""}>${esc(t.nick)}${t.guild ? ` · ${esc(t.guild)}` : ""}${t.class ? ` · ${esc(t.class)}` : ""}</option>`,
          )
          .join("")}
      </select>
      <span class="muted" style="font-size:11px">Дракон:</span>
      <select id="map-dragon" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px">
        <option value="">все драконы</option>
        ${m.dragons
          .map(
            (d) =>
              `<option value="${d.id}" ${d.id === s.mapDragon ? "selected" : ""}>${esc(d.nick)}</option>`,
          )
          .join("")}
      </select>
    </div>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="muted" style="font-size:11px">Гильдия:</span>
      ${[
        ["all", "Все"],
        ["eternals", "Eternals"],
        ["aura", "Aura"],
        ["other", "Другие"],
      ]
        .map(
          ([id, label]) =>
            `<button class="btn sm ${guildFilter === id ? "pri" : ""}" data-map-guild="${id}">${label}</button>`,
        )
        .join("")}
      <input id="map-search" placeholder="ник + Enter" value="${esc(s.mapQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px;width:130px" />
      <span class="muted" style="font-size:11px">Цели:</span>
      <input id="map-watch" placeholder="ник + Enter" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px;width:120px" />
      ${(s.mapWatch ?? [])
        .map(
          (n) =>
            `<button class="btn sm" data-map-watch-remove="${esc(n)}" title="Убрать из ключевых целей" style="border-color:#ffd24a66;color:#ffd24a">★ ${esc(n)} ×</button>`,
        )
        .join("")}
      <button class="btn sm ${classFilter.size === 0 ? "pri" : ""}" data-map-class-all="1">Все классы</button>
      ${classOptions
        .map(
          (c) =>
            `<button class="btn sm ${classFilter.has(c) ? "pri" : ""}" data-map-class="${esc(c)}">${esc(c)}</button>`,
        )
        .join("")}
      <button class="btn sm ${s.mapMachineAttack !== false ? "pri" : ""}" data-map-machine-atk="1" title="Машины атакующих (Aura)">Машины АТК: ${s.mapMachineAttack !== false ? "вкл" : "выкл"}</button>
      <button class="btn sm ${s.mapMachineDefend !== false ? "pri" : ""}" data-map-machine-def="1" title="Машины защитников (Eternals)">Машины ЗАЩ: ${s.mapMachineDefend !== false ? "вкл" : "выкл"}</button>
      <button class="btn sm ${s.mapMachines !== false ? "pri" : ""}" data-map-machines="1" title="Показывать треки осадных машин">Машины: ${s.mapMachines !== false ? "вкл" : "выкл"}</button>
      <button class="btn sm ${showDeaths ? "pri" : ""}" id="map-deaths" title="Показывать черепки смертей игроков">☠ Смерти: ${showDeaths ? "вкл" : "выкл"}</button>
      <button class="btn sm ${hideRevived ? "pri" : ""}" id="map-deaths-live" title="Прятать черепок, когда игрок снова появился в зоне">☠ до появления: ${hideRevived ? "вкл" : "выкл"}</button>
      <button class="btn sm ${deathsOnly ? "pri" : ""}" id="map-only-deaths" title="Скрыть игроков и показать только черепки смертей с учётом фильтров">☠ Карта смертей: ${deathsOnly ? "вкл" : "выкл"}</button>
      <button class="btn sm ${showKillers ? "pri" : ""}" id="map-killers" title="Последняя известная точка убийц после недавних смертей (30 с)">⚔ Убийцы: ${showKillers ? "вкл" : "выкл"}</button>
      <label class="muted" style="font-size:11px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="map-hp" ${s.mapHp ? "checked" : ""}/> HP строений</label>
      <label class="muted" style="font-size:11px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="map-towers" ${showTowers ? "checked" : ""}/> Башни</label>
      <select id="map-trail" title="Длина следа за игроком" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        ${[
          ["", "След: весь"],
          ["off", "След: только точка"],
          ["30", "След: 30 с"],
          ["60", "След: 60 с"],
          ["120", "След: 2 мин"],
        ]
          .map(([v, label]) => `<option value="${v}" ${(s.mapTrail ?? "") === v ? "selected" : ""}>${label}</option>`)
          .join("")}
      </select>
      <span class="muted" style="font-size:11px">Ники:</span>
      <select id="map-nick-size" title="Размер подписей игроков и смертей на карте" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        ${[9, 10, 11, 12, 14, 16, 18]
          .map((v) => `<option value="${v}" ${(s.mapNickSize ?? 11) === v ? "selected" : ""}>${v}px</option>`)
          .join("")}
      </select>
      <button class="btn sm" id="map-reset" title="Сбросить приближение">Сброс</button>
      <span class="muted" id="map-zoom-label" style="font-size:11px">×1</span>
      <span style="flex:1"></span>
      <button class="btn sm no-share" id="map-png" title="Сохранить карту в PNG">Сохранить PNG</button>
      <button class="btn sm no-share" id="map-csv" title="Экспорт дистанций и времени у дракона">Сохранить CSV</button>
      <button class="btn sm no-share" id="map-video" title="Записать текущую карту в короткое видео WebM">Видео</button>
      ${shareMode() ? "" : `<button class="btn sm no-share" id="map-share" title="Собрать автономный HTML со встроенными данными карты">Поделиться…</button>`}
      <span id="map-png-status" class="muted no-share" style="font-size:11px"></span>
    </div>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
      <button class="btn sm" id="map-play" title="Проиграть бой">▶</button>
      <span class="muted" style="font-size:11px">Скорость:</span>
      <select id="map-speed" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        ${[1, 2, 4, 8, 16, 32, 60]
          .map((v) => `<option value="${v}" ${(s.mapSpeed ?? 8) === v ? "selected" : ""}>${v}×</option>`)
          .join("")}
      </select>
      <span class="muted" style="font-size:11px">Время:</span>
      <input id="map-time" type="range" min="${Math.floor(tMin)}" max="${Math.ceil(tMax)}" step="1" value="${Math.floor(cutoff)}" style="flex:1;min-width:160px;accent-color:#6aa0f0" />
      <span id="map-time-label" class="muted" style="font-size:12px;min-width:64px;text-align:right">${mapClock(cutoff)}</span>
    </div>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
      <span class="muted" style="font-size:11px;min-width:54px">Драконы:</span>
      <div style="position:relative;flex:1;height:${4 + laneCount * 10}px;background:rgba(255,255,255,.06);border-radius:7px;overflow:hidden">
        ${bands}
        <div id="map-dragon-now" style="position:absolute;top:0;bottom:0;width:2px;background:#fff;opacity:.85"></div>
      </div>
    </div>
    <div class="muted" style="font-size:11px;display:flex;gap:14px;flex-wrap:wrap;margin-bottom:8px">${intervalLabels}</div>
    <div style="position:relative;background:#11141a;border:1px solid var(--border);border-radius:10px;overflow:hidden">
      <canvas id="gvg-map" width="1200" height="900" style="display:block;width:100%;height:auto"></canvas>
      <div class="map-alert" id="map-alert" hidden></div>
      <div class="muted" style="position:absolute;left:10px;bottom:8px;font-size:11px;background:rgba(0,0,0,.45);padding:2px 6px;border-radius:6px">колесо — приблизить · перетащить — сдвинуть · двойной клик — сброс</div>
    </div>
    <div id="map-death-info" style="margin-top:8px">${deathInfoHtml(pickedDeath)}</div>
    ${
      shareMode()
        ? ""
        : `<details class="card" id="map-cal" style="margin-top:8px">
             <summary style="cursor:pointer;font-size:12px;padding:7px 9px"><span id="map-cal-summary">Подгонка фона (отладка): X ${calNow.dx.toFixed(2)}, Y ${calNow.dy.toFixed(2)}, масштаб ${calNow.sx.toFixed(1)}×${calNow.sy.toFixed(1)}${s.mapBg ? "" : " · авто"}</span></summary>
             <div class="muted" style="font-size:11px;margin:0 9px 6px">Сдвиг в % от размера карты (X вправо, Y вниз) и масштаб в %. Автоподгонка уже выровнена по машинам/башням; эти числа можно сообщить или подправить вручную.</div>
             <div style="display:flex;gap:8px;flex-wrap:wrap;padding:0 9px 9px;font-size:11px">
               <label>Сдвиг X <input data-map-cal="dx" type="number" step="0.1" value="${calNow.dx.toFixed(2)}" style="width:70px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 5px" /></label>
               <label>Сдвиг Y <input data-map-cal="dy" type="number" step="0.1" value="${calNow.dy.toFixed(2)}" style="width:70px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 5px" /></label>
               <label>Ширина % <input data-map-cal="sx" type="number" step="0.1" value="${calNow.sx.toFixed(1)}" style="width:70px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 5px" /></label>
               <label>Высота % <input data-map-cal="sy" type="number" step="0.1" value="${calNow.sy.toFixed(1)}" style="width:70px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 5px" /></label>
               <button class="btn sm" id="map-cal-reset">Сброс на авто</button>
             </div>
             <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:0 9px 9px;font-size:11px;border-top:1px solid var(--border);padding-top:8px">
               <span class="muted">Точка на карте:</span>
               <select id="map-place-key" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 5px;font-size:11px">
                 <option value="">— выбрать точку —</option>
                 ${MAP_STRUCTURE_POS.map((p) => `<option value="${p.key}">${esc(p.label)}</option>`).join("")}
               </select>
               <button class="btn sm" id="map-place-mode">Указать кликом</button>
               <button class="btn sm" id="map-place-reset">Сброс точек</button>
               <span class="muted" id="map-place-status">кликни по карте, чтобы поставить выбранную точку</span>
             </div>
           </details>`
    }
    <details class="card" id="map-players" ${s.mapPlayersOpen !== false ? "open" : ""} style="margin-top:8px">
      <summary style="cursor:pointer;font-size:12px;padding:7px 9px">Игроки: показать/скрыть (${visible.length} из ${guildTracks.length})</summary>
      <div class="muted" style="font-size:11px;margin:0 9px 6px">Сними галочку — трек и тепло этого игрока исчезнут с карты, а черепки смертей останутся.</div>
      <div style="display:flex;gap:6px;margin:0 9px 6px">
        <button class="btn sm" data-map-all="1">Все</button>
        <button class="btn sm" data-map-all="0">Никого</button>
      </div>
      <div id="map-player-list" style="max-height:220px;overflow:auto;padding:0 9px 8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:2px 10px">
        ${guildTracks
          .map(
            (t) =>
              `<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;min-width:0"><input type="checkbox" data-map-show="${t.id}" ${hidden.has(t.id) ? "" : "checked"} /><span style="color:${guildColor(t.guild)}">●</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.nick)}${t.guild ? ` · ${esc(t.guild)}` : ""}</span></label>`,
          )
          .join("")}
      </div>
    </details>
    <div class="muted" style="font-size:12px;margin-top:8px;display:flex;gap:14px;flex-wrap:wrap">
      <span><b style="color:#6aa0f0">━</b> Eternals</span>
      <span><b style="color:#f05a60">━</b> Aura</span>
      <span><b style="color:#8a93a0">━</b> другие</span>
      <span><b style="color:#f0ba62">━</b> дракон</span>
      <span><b style="color:#f05a60">▰</b> машина атакующих (Aura) · <b style="color:#6aa0f0">▰</b> защитников (Eternals) · отсчёт 10:00 → 00:00</span>
      <span><b>☠</b> смерть игрока (${visibleDeaths.length})</span>
      ${showKillers ? `<span><b style="color:#ff8a8a">◆</b> убийца · последняя точка · возраст</span>` : ""}
      <span>${esc(m.note)}</span>
    </div>
    ${
      selected
        ? `<div style="margin-top:8px;background:var(--card);border:1px solid var(--border);border-radius:10px;padding:8px 10px">
             <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px">
               <b>${esc(selected.nick)}</b>
               <span>${esc(selected.guild || "гильдия неизвестна")}</span>
               <span title="Сколько точек движения записано у игрока">точек: ${selected.points.length}</span>
               ${dist ? `<span title="Минимальное и среднее расстояние до ближайшего дракона">до дракона: мин <b>${dist.min.toFixed(1)}</b>, средняя <b>${dist.avg.toFixed(1)}</b></span>` : ""}
               ${selStats ? `<span title="Сколько секунд игрок был ближе 100 и 300 units к дракону">рядом с драконом: 100 — <b>${selStats.in100.toFixed(0)} с</b>, 300 — <b>${selStats.in300.toFixed(0)} с</b></span>` : ""}
               ${selStats ? `<span title="Пройденное расстояние и максимальная скорость">путь: <b>${selStats.path.toFixed(0)}</b> · макс. скорость: <b>${selStats.maxSpeed.toFixed(1)}</b></span>` : ""}
               <span class="muted">белый → оранжевый → красный = быстрее</span>
             </div>
             <div class="muted" style="font-size:11px;margin-top:5px">мин / средняя — расстояние до дракона; «рядом» — секунды в радиусе 100 и 300; путь — сколько прошёл; скорость — units/сек.</div>
             <canvas id="map-dist" width="960" height="100" style="display:block;width:100%;height:auto;margin-top:6px"></canvas>
           </div>`
        : `<div class="muted" style="font-size:12px;margin-top:8px">Игрок не выбран: на карте все треки. Выбери игрока в списке выше — останется его путь и график расстояния до дракона.</div>`
    }`;
  insp.innerHTML = `
    <h3>Карта ГВГ</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Точек</span><span class="v">${m.points}</span>
      <span class="k">Игроков</span><span class="v">${visible.length}${guildFilter === "all" ? "" : ` из ${m.players}`}</span>
      <span class="k">Драконов</span><span class="v">${m.dragons.length}</span>
      <span class="k">Машин</span><span class="v">${m.machines.length}</span>
      <span class="k">Смертей на карте</span><span class="v">${visibleDeaths.length}</span>
    </div>
    <div class="muted" style="font-size:11px;margin-top:8px;word-break:break-word">X ${m.min_x.toFixed(0)}…${m.max_x.toFixed(0)} · Z ${m.min_z.toFixed(0)}…${m.max_z.toFixed(0)}</div>
    ${
      closest.length
        ? `<div style="margin-top:10px;font-size:12px;color:var(--muted)">Ближе всех к дракону <span style="font-size:11px">(средняя дистанция · секунды в радиусе 100)</span>:</div>
           <div style="margin-top:4px">
             ${closest
               .map(
                 (x) =>
                   `<div class="file" style="cursor:pointer" data-map-pick="${x.t.id}">
                      <span style="color:${guildColor(x.t.guild)}">●</span>
                      <span class="nm">${esc(x.t.nick)}</span>
                      <span class="sz" title="средняя дистанция / время в 100">${x.s.avg.toFixed(0)} · ${x.s.in100.toFixed(0)}с</span>
                    </div>`,
               )
               .join("")}
           </div>`
        : ""
    }
    <div style="margin-top:10px;font-size:12px;color:var(--muted)">Больше всего точек движения:</div>
    <div style="margin-top:4px">
      ${visible
        .slice()
        .sort((a, b) => b.points.length - a.points.length)
        .slice(0, 12)
        .map(
          (t) =>
            `<div class="file" style="cursor:pointer" data-map-pick="${t.id}">
               <span style="color:${guildColor(t.guild)}">●</span>
               <span class="nm">${esc(t.nick)}</span>
               <span class="sz">${t.points.length}</span>
             </div>`,
        )
        .join("")}
    </div>`;
  const canvas = pane.querySelector<HTMLCanvasElement>("#gvg-map")!;
  const timeInput = pane.querySelector<HTMLInputElement>("#map-time")!;
  const timeLabel = pane.querySelector<HTMLElement>("#map-time-label")!;
  const zoomLabel = pane.querySelector<HTMLElement>("#map-zoom-label");
  let zoom = s.mapZoom ?? 1;
  let panX = s.mapPanX ?? 0;
  let panY = s.mapPanY ?? 0;
  let speed = s.mapSpeed ?? 8;
  const clampPan = () => {
    const maxX = (canvas.width * (zoom - 1)) / 2;
    const maxY = (canvas.height * (zoom - 1)) / 2;
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  };
  const hitboxes: { x: number; y: number; id: number; nick: string }[] = [];
  const deathHitboxes: { x: number; y: number; key: string }[] = [];
  // Уведомление по ключевым таргетам: звёздный баннер, когда отмеченный
  // игрок появляется в новом отрезке времени.
  let alertTimer: number | undefined;
  const showMapAlert = (text: string) => {
    const el = pane.querySelector<HTMLElement>("#map-alert");
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    if (alertTimer) window.clearTimeout(alertTimer);
    alertTimer = window.setTimeout(() => {
      el.hidden = true;
    }, 4000);
  };
  const alertTargets = (from: number, to: number) => {
    const watch = new Set((s.mapWatch ?? []).map((n) => n.toLowerCase()));
    if (!watch.size) return;
    const seen: string[] = [];
    for (const t of m.tracks) {
      if (!watch.has(t.nick.toLowerCase())) continue;
      const p = t.points.find((q) => q[0] > from && q[0] <= to);
      if (p) seen.push(`${t.nick} · ${gvgTime(p[0])}`);
    }
    if (seen.length) showMapAlert(`★ ${seen.join(" · ")}`);
  };

  // Таргеты от аналитика (живая ссылка): обновляем список целей на карте.
  if (s.mapTargetsListener) window.removeEventListener("pwmap:targets", s.mapTargetsListener);
  const onTargets = (e: Event) => {
    const list = (e as CustomEvent).detail;
    if (!Array.isArray(list)) return;
    s.mapWatch = list.filter((x): x is string => typeof x === "string");
    void s.redraw?.();
  };
  s.mapTargetsListener = onTargets;
  window.addEventListener("pwmap:targets", onTargets);

  const drawAt = (v = s.mapTime ?? cutoff) => {
    const prev = s.mapTime;
    s.mapTime = v;
    timeInput.value = String(Math.floor(v));
    timeLabel.textContent = gvgTime(v);
    const nowEl = pane.querySelector<HTMLElement>("#map-dragon-now");
    if (nowEl) nowEl.style.left = `${((v - tMin) / (tMax - tMin || 1)) * 100}%`;
    drawMapCanvas(canvas, view, selected, v, s.mapDragon, {
      zoom,
      panX,
      panY,
      trail: s.mapTrail ?? "",
      labels: true,
      standSec: s.mapStandSec ?? 60,
      showDeaths,
      showKillers,
      watch: new Set((s.mapWatch ?? []).map((n) => n.toLowerCase())),
      structures: s.mapStructures,
      showHp: s.mapHp,
      showTowers,
      bgCal: currentCal(),
      structPos: s.mapStructPos,
      hidePlayers: deathsOnly,
      deathsOnly,
      allTracks: m.tracks,
      selectedDeathKey: s.mapDeathKey,
      deathHitboxes,
      labelFont: s.mapNickSize ?? 11,
      hideRevivedDeaths: hideRevived,
      deathHideAt,
      hitboxes,
    });
    if (prev != null && v > prev) alertTargets(prev, v);
  };
  const publishView = () => {
    (window as Window & { __PW_MAP_VIEW__?: unknown }).__PW_MAP_VIEW__ = {
      zoom,
      panX,
      panY,
      width: canvas.width,
      height: canvas.height,
    };
    window.dispatchEvent(new Event("pwmap:view"));
  };
  const apply = () => {
    clampPan();
    s.mapZoom = zoom;
    s.mapPanX = panX;
    s.mapPanY = panY;
    if (zoomLabel) zoomLabel.textContent = "×" + zoom.toFixed(1).replace(/\.0$/, "");
    drawAt();
    publishView();
  };
  drawAt(cutoff);
  if (!mapBgReady) {
    const onBg = () => {
      if (pane.isConnected) drawAt(cutoff);
    };
    window.addEventListener("pwmap:bgready", onBg, { once: true });
  }
  publishView();
  if (selected) {
    const dc = pane.querySelector<HTMLCanvasElement>("#map-dist");
    if (dc && dist) drawDistance(dc, selected, m.dragons);
  }
  // Приближение колесом вокруг курсора.
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const my = ((e.clientY - rect.top) / rect.height) * canvas.height;
      const old = zoom;
      const next = Math.min(16, Math.max(1, old * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
      if (next === old) return;
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      const baseX = (mx - panX - cx) / old + cx;
      const baseY = (my - panY - cy) / old + cy;
      panX = mx - cx - (baseX - cx) * next;
      panY = my - cy - (baseY - cy) * next;
      zoom = next;
      apply();
    },
    { passive: false },
  );
  // Перетаскивание карты мышью; короткий клик по подписи выбирает игрока.
  canvas.style.cursor = "grab";
  let drag: { x: number; y: number } | undefined;
  let dragged = false;
  let placing = false;
  let placeKey = "";
  const canvasToBg = (mx: number, my: number): [number, number] => {
    const W = canvas.width;
    const H = canvas.height;
    const pad = 26;
    const iw = W - pad * 2;
    const ih = H - pad * 2;
    const spanX = m.max_x - m.min_x || 1;
    const spanZ = m.max_z - m.min_z || 1;
    const bx = (x: number) => pad + ((x - m.min_x) / spanX) * iw;
    const bz = (z: number) => H - pad - ((z - m.min_z) / spanZ) * ih;
    const cx = W / 2;
    const cy = H / 2;
    const px = (x: number) => cx + (bx(x) - cx) * zoom + panX;
    const pz = (z: number) => cy + (bz(z) - cy) * zoom + panY;
    const bg = mapBgRect(m, px, pz, currentCal());
    return [(mx - bg.left) / (bg.w || 1), (my - bg.top) / (bg.h || 1)];
  };
  const mapClick = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const my = ((e.clientY - rect.top) / rect.height) * canvas.height;
    if (placing && placeKey) {
      const [u, v] = canvasToBg(mx, my);
      s.mapStructPos = {
        ...(s.mapStructPos ?? {}),
        [placeKey]: [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))],
      };
      prefSet("pwmap:structpos", JSON.stringify(s.mapStructPos));
      placing = false;
      placeKey = "";
      void s.redraw?.();
      return;
    }
    const nearDeaths = deathHitboxes
      .filter((h) => Math.hypot(h.x - mx, h.y - my) <= 18)
      .map((h) => h.key);
    if (nearDeaths.length) {
      const cur = s.mapDeathKey ? nearDeaths.indexOf(s.mapDeathKey) : -1;
      s.mapDeathKey = nearDeaths[(cur + 1) % nearDeaths.length];
      void s.redraw?.();
      return;
    }
    let best: { id: number; nick: string; dist: number } | undefined;
    for (const hb of hitboxes) {
      const dist = Math.hypot(hb.x - mx, hb.y - my);
      if (dist <= 18 && (!best || dist < best.dist)) best = { id: hb.id, nick: hb.nick, dist };
    }
    if (!best) return;
    s.mapPlayer = best.id;
    void s.redraw?.();
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY };
    dragged = false;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const k = canvas.width / canvas.getBoundingClientRect().width;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) dragged = true;
    panX += (e.clientX - drag.x) * k;
    panY += (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY };
    clampPan();
    apply();
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag) return;
    const click = !dragged;
    drag = undefined;
    canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = "grab";
    if (click) mapClick(e);
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("dblclick", () => {
    zoom = 1;
    panX = 0;
    panY = 0;
    apply();
  });
  timeInput.oninput = () => drawAt(Number(timeInput.value));
  pane.querySelector<HTMLElement>("#map-play")!.onclick = () => {
    const btn = pane.querySelector<HTMLElement>("#map-play")!;
    if (s.mapTimer) {
      window.clearInterval(s.mapTimer);
      s.mapTimer = undefined;
      btn.textContent = "▶";
      return;
    }
    btn.textContent = "⏸";
    s.mapTimer = window.setInterval(() => {
      const next = Math.min(tMax, (s.mapTime ?? tMin) + Math.max(0.25, speed * 0.25));
      timeInput.value = String(Math.floor(next));
      drawAt(next);
      if (next >= tMax) {
        window.clearInterval(s.mapTimer!);
        s.mapTimer = undefined;
        btn.textContent = "▶";
      }
    }, 250);
  };
  pane.querySelector<HTMLSelectElement>("#map-player")!.onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    s.mapPlayer = v ? Number(v) : undefined;
    void s.redraw?.();
  };
  pane.querySelector<HTMLSelectElement>("#map-dragon")!.onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    s.mapDragon = v ? Number(v) : undefined;
    void s.redraw?.();
  };
  pane.querySelectorAll<HTMLElement>("[data-map-guild]").forEach((b) => {
    b.onclick = () => {
      s.mapGuild = b.dataset.mapGuild;
      s.mapPlayer = undefined;
      void s.redraw?.();
    };
  });
  pane.querySelector<HTMLInputElement>("#map-search")!.onchange = (e) => {
    s.mapQuery = (e.target as HTMLInputElement).value;
    void s.redraw?.();
  };
  pane.querySelectorAll<HTMLElement>("[data-map-class]").forEach((b) => {
    b.onclick = () => {
      const cls = b.dataset.mapClass || "";
      const set = s.mapClasses ?? new Set<string>();
      if (set.has(cls)) set.delete(cls);
      else set.add(cls);
      s.mapClasses = set;
      s.mapPlayer = undefined;
      void s.redraw?.();
    };
  });
  pane.querySelector<HTMLElement>("[data-map-class-all]")!.onclick = () => {
    s.mapClasses = new Set();
    s.mapPlayer = undefined;
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("[data-map-machines]")!.onclick = () => {
    s.mapMachines = s.mapMachines === false;
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("[data-map-machine-atk]")!.onclick = () => {
    s.mapMachineAttack = s.mapMachineAttack === false;
    prefSet("pwmap:machineatk", s.mapMachineAttack === false ? "0" : "1");
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("[data-map-machine-def]")!.onclick = () => {
    s.mapMachineDefend = s.mapMachineDefend === false;
    prefSet("pwmap:machinedef", s.mapMachineDefend === false ? "0" : "1");
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("#map-deaths")!.onclick = () => {
    s.mapDeaths = s.mapDeaths === false;
    prefSet("pwmap:deaths", s.mapDeaths === false ? "0" : "1");
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("#map-deaths-live")!.onclick = () => {
    s.mapDeathsHide = s.mapDeathsHide === false;
    prefSet("pwmap:deathhide", s.mapDeathsHide === false ? "0" : "1");
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("#map-only-deaths")!.onclick = () => {
    s.mapOnlyDeaths = !s.mapOnlyDeaths;
    prefSet("pwmap:deathsonly", s.mapOnlyDeaths ? "1" : "0");
    void s.redraw?.();
  };
  pane.querySelector<HTMLElement>("#map-killers")!.onclick = () => {
    s.mapKillers = s.mapKillers === false;
    prefSet("pwmap:killers", s.mapKillers === false ? "0" : "1");
    void s.redraw?.();
  };
  const watchInput = pane.querySelector<HTMLInputElement>("#map-watch");
  if (watchInput) {
    watchInput.onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const v = watchInput.value.trim();
      if (!v) return;
      const list = s.mapWatch ?? [];
      if (!list.some((n) => n.toLowerCase() === v.toLowerCase())) {
        s.mapWatch = [...list, v];
      }
      prefSet("pwmap:watch", JSON.stringify(s.mapWatch ?? []));
      // Если открыта живая ссылка, список целей уходит и зрителям.
      void liveTargets(s.mapWatch ?? []);
      watchInput.value = "";
      void s.redraw?.();
    };
  }
  pane.querySelectorAll<HTMLElement>("[data-map-watch-remove]").forEach((btn) => {
    btn.onclick = () => {
      const n = (btn.dataset.mapWatchRemove ?? "").toLowerCase();
      s.mapWatch = (s.mapWatch ?? []).filter((x) => x.toLowerCase() !== n);
      prefSet("pwmap:watch", JSON.stringify(s.mapWatch));
      void liveTargets(s.mapWatch);
      void s.redraw?.();
    };
  });
  const deathClose = pane.querySelector<HTMLElement>("#map-death-close");
  if (deathClose) {
    deathClose.onclick = () => {
      s.mapDeathKey = undefined;
      void s.redraw?.();
    };
  }
  pane.querySelector<HTMLSelectElement>("#map-nick-size")!.onchange = (e) => {
    s.mapNickSize = Number((e.target as HTMLSelectElement).value) || 11;
    prefSet("pwmap:nick", String(s.mapNickSize));
    apply();
  };
  pane.querySelector<HTMLElement>("#map-reset")!.onclick = () => {
    zoom = 1;
    panX = 0;
    panY = 0;
    apply();
  };
  pane.querySelector<HTMLInputElement>("#map-hp")!.onchange = (e) => {
    s.mapHp = (e.target as HTMLInputElement).checked;
    s.mapStructuresKey = undefined;
    void s.redraw?.();
  };
  pane.querySelector<HTMLInputElement>("#map-towers")!.onchange = (e) => {
    s.mapTowers = (e.target as HTMLInputElement).checked;
    s.mapStructuresKey = undefined;
    void s.redraw?.();
  };
  const calSummary = pane.querySelector<HTMLElement>("#map-cal-summary");
  const showCal = () => {
    const c = currentCal();
    if (calSummary) {
      calSummary.textContent = `Подгонка фона (отладка): X ${c.dx.toFixed(2)}, Y ${c.dy.toFixed(2)}, масштаб ${c.sx.toFixed(1)}×${c.sy.toFixed(1)}${s.mapBg ? "" : " · авто"}`;
    }
  };
  pane.querySelectorAll<HTMLInputElement>("[data-map-cal]").forEach((inp) => {
    inp.oninput = () => {
      const cal = { ...currentCal() };
      const key = inp.dataset.mapCal as keyof MapBgCal;
      const v = Number(inp.value);
      if (!Number.isFinite(v)) return;
      cal[key] = key === "sx" || key === "sy" ? Math.max(10, Math.min(500, v)) : v;
      s.mapBg = cal;
      prefSet("pwmap:bg2", JSON.stringify(cal));
      showCal();
      apply();
    };
  });
  const calReset = pane.querySelector<HTMLElement>("#map-cal-reset");
  if (calReset) {
    calReset.onclick = () => {
      s.mapBg = undefined;
      try {
        localStorage.removeItem("pwmap:bg2");
      } catch {
        /* без localStorage */
      }
      pane.querySelectorAll<HTMLInputElement>("[data-map-cal]").forEach((inp) => {
        const key = inp.dataset.mapCal as keyof MapBgCal;
        inp.value = key === "sx" || key === "sy" ? autoCal[key].toFixed(1) : autoCal[key].toFixed(2);
      });
      showCal();
      apply();
    };
  }
  const placeSelect = pane.querySelector<HTMLSelectElement>("#map-place-key");
  const placeBtn = pane.querySelector<HTMLElement>("#map-place-mode");
  const placeStatus = pane.querySelector<HTMLElement>("#map-place-status");
  if (placeBtn) {
    placeBtn.onclick = () => {
      const key = placeSelect?.value ?? "";
      if (!key) {
        if (placeStatus) placeStatus.textContent = "сначала выбери точку в списке";
        return;
      }
      placing = !placing;
      placeKey = placing ? key : "";
      placeBtn.textContent = placing ? "Кликни по карте…" : "Указать кликом";
      placeBtn.classList.toggle("pri", placing);
      canvas.style.cursor = placing ? "crosshair" : "grab";
      if (placeStatus) {
        const label = MAP_STRUCTURE_POS.find((p) => String(p.key) === key)?.label ?? key;
        placeStatus.textContent = placing
          ? `кликни по карте — поставь «${label}»`
          : "кликни по карте, чтобы поставить выбранную точку";
      }
    };
  }
  const placeReset = pane.querySelector<HTMLElement>("#map-place-reset");
  if (placeReset) {
    placeReset.onclick = () => {
      s.mapStructPos = undefined;
      try {
        localStorage.removeItem("pwmap:structpos");
      } catch {
        /* без localStorage */
      }
      void s.redraw?.();
    };
  }
  pane.querySelector<HTMLSelectElement>("#map-trail")!.onchange = (e) => {
    s.mapTrail = (e.target as HTMLSelectElement).value;
    prefSet("pwmap:trail", s.mapTrail);
    apply();
  };
  pane.querySelector<HTMLSelectElement>("#map-speed")!.onchange = (e) => {
    speed = Number((e.target as HTMLSelectElement).value) || 8;
    s.mapSpeed = speed;
    prefSet("pwmap:speed", String(speed));
  };
  const playerList = pane.querySelector<HTMLElement>("#map-player-list");
  if (playerList) playerList.scrollTop = s.mapPanelScroll ?? 0;
  const playersBox = pane.querySelector<HTMLDetailsElement>("#map-players");
  if (playersBox) {
    playersBox.ontoggle = () => {
      s.mapPlayersOpen = playersBox.open;
    };
  }
  const saveScroll = () => {
    s.mapPanelScroll = playerList?.scrollTop ?? 0;
  };
  pane.querySelectorAll<HTMLInputElement>("[data-map-show]").forEach((cb) => {
    cb.onchange = () => {
      const id = Number(cb.dataset.mapShow);
      const set = s.mapHidden ?? new Set<number>();
      if (cb.checked) set.delete(id);
      else set.add(id);
      s.mapHidden = set;
      saveScroll();
      void s.redraw?.();
    };
  });
  pane.querySelectorAll<HTMLElement>("[data-map-all]").forEach((b) => {
    b.onclick = () => {
      const set = s.mapHidden ?? new Set<number>();
      for (const t of guildTracks) {
        if (b.dataset.mapAll === "1") set.delete(t.id);
        else set.add(t.id);
      }
      s.mapHidden = set;
      saveScroll();
      void s.redraw?.();
    };
  });
  pane.querySelector<HTMLElement>("#map-png")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    try {
      const b64 = canvas.toDataURL("image/png").split(",")[1] ?? "";
      const path = await saveMapPng(b64, `${rec.name} — карта ГВГ.png`);
      if (status) status.textContent = path ? "сохранено: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  };
  pane.querySelector<HTMLElement>("#map-video")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    const btn = pane.querySelector<HTMLButtonElement>("#map-video")!;
    try {
      if (!("MediaRecorder" in window) || !canvas.captureStream) {
        if (status) status.textContent = "видео не поддерживается этим окном";
        return;
      }
      btn.disabled = true;
      if (s.mapTimer) {
        window.clearInterval(s.mapTimer);
        s.mapTimer = undefined;
        pane.querySelector<HTMLElement>("#map-play")!.textContent = "▶";
      }
      if (status) status.textContent = "запись видео…";
      const stream = canvas.captureStream(0);
      const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
      const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size) chunks.push(ev.data);
      };
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.start();
      const frames = 600;
      for (let i = 0; i < frames; i++) {
        const t = tMin + ((tMax - tMin) * i) / (frames - 1);
        timeInput.value = String(Math.floor(t));
        drawAt(t);
        track.requestFrame?.();
        await new Promise((resolve) => window.setTimeout(resolve, 33));
      }
      recorder.stop();
      await stopped;
      const b64 = await blobBase64(new Blob(chunks, { type: "video/webm" }));
      const path = await saveMedia(b64, `${rec.name} — карта ГВГ.webm`, "webm");
      if (status) status.textContent = path ? "видео: " + path : "отменено";
      drawAt(cutoff);
    } catch (e) {
      if (status) status.textContent = String(e);
    } finally {
      btn.disabled = false;
    }
  };
  pane.querySelector<HTMLElement>("#map-csv")!.onclick = async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    try {
      const lines = [
        "id;Ник;Гильдия;Точек;Мин;Сред;В_100_с;В_300_с;Путь;Макс_скорость",
      ];
      for (const { t, s } of stats) {
        lines.push(
          [
            String(t.id),
            t.nick,
            t.guild,
            String(s.points),
            s.min < Infinity ? s.min.toFixed(1) : "",
            s.avg > 0 ? s.avg.toFixed(1) : "",
            s.in100.toFixed(0),
            s.in300.toFixed(0),
            s.path.toFixed(1),
            s.maxSpeed.toFixed(1),
          ]
            .map(csvCell)
            .join(";"),
        );
      }
      const path = await saveTextFile("\uFEFF" + lines.join("\r\n"), `${rec.name} — карта.csv`, "csv");
      if (status) status.textContent = path ? "CSV: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  };
  pane.querySelector<HTMLElement>("#map-share")?.addEventListener("click", async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    try {
      if (status) status.textContent = "собираю ссылку…";
      const html = await buildShareHtml(s, rec, {
        m,
        views: ["gvg_map"],
        view: "gvg_map",
      });
      const path = await saveTextFile(html, `${rec.name} — карта ГВГ`, "html");
      if (status) status.textContent = path ? "HTML: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  });
  insp.querySelectorAll<HTMLElement>("[data-map-pick]").forEach((b) => {
    b.onclick = () => {
      s.mapPlayer = Number(b.dataset.mapPick);
      void s.redraw?.();
    };
  });
}

function mapClock(t: number): string {
  if (!t) return "";
  const d = new Date((t + 3 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function emptyMap(note: string): GvgMap {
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
    recorder_id: null,
    recorder_nick: "",
    self_tracks: [],
    observers: [],
    players: 0,
    points: 0,
    periods: [],
    note,
  };
}

async function mapBgDataUrl(): Promise<string | undefined> {
  try {
    if (mapBgReady) {
      const c = document.createElement("canvas");
      c.width = mapBg.naturalWidth || mapBg.width;
      c.height = mapBg.naturalHeight || mapBg.height;
      const ctx = c.getContext("2d");
      if (ctx && c.width && c.height) {
        ctx.drawImage(mapBg, 0, 0);
        return c.toDataURL("image/jpeg", 0.9);
      }
    }
  } catch {
    /* canvas недоступен — пробуем fetch */
  }
  try {
    const r = await fetch(new URL("gvg-map.jpg", location.href).href);
    if (!r.ok) return undefined;
    const blob = await r.blob();
    return `data:${blob.type || "image/jpeg"};base64,${await blobBase64(blob)}`;
  } catch {
    return undefined;
  }
}

/** Окно запуска живой ссылки из левого меню с выбором показываемых разделов. */
function openGvgLiveDialog(s: State): void {
  if (shareMode()) return;
  document.getElementById("gvg-live-modal")?.remove();
  const initial = new Set<ViewId>(
    s.liveViews?.length ? s.liveViews.filter((v) => GVG_VIEW_IDS.includes(v)) : GVG_VIEW_IDS,
  );
  const modal = document.createElement("div");
  modal.id = "gvg-live-modal";
  modal.style.cssText =
    "position:fixed;inset:0;z-index:3000;background:rgba(4,7,12,.74);display:flex;align-items:center;" +
    "justify-content:center;padding:18px;font-family:'Segoe UI',Arial,sans-serif";
  const viewRows = GVG_VIEW_IDS.map((id) => {
    const view = VIEWS.find(([x]) => x === id);
    return `<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid #263344;border-radius:9px;background:#161d28;cursor:pointer;font-size:12px;min-width:0">
      <input type="checkbox" data-gvg-live-view="${id}" ${initial.has(id) ? "checked" : ""} style="accent-color:#6aa0f0" />
      <span class="muted" style="width:16px;text-align:center">${view?.[1] ?? "•"}</span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(view?.[2] ?? id)}</span>
    </label>`;
  }).join("");
  modal.innerHTML = `<div style="width:min(540px,100%);max-height:calc(100vh - 36px);overflow:auto;background:#121821;border:1px solid #2c3746;border-radius:14px;box-shadow:0 22px 70px rgba(0,0,0,.6);color:#dce3ec">
    <div style="padding:14px 16px;border-bottom:1px solid #243040;display:flex;align-items:center;gap:10px">
      <div style="width:30px;height:30px;border-radius:9px;background:linear-gradient(135deg,#6aa0f0,#5cc896);display:flex;align-items:center;justify-content:center;color:#0b0f14;font-weight:700">◉</div>
      <div>
        <div style="font-weight:650;font-size:14px">Живая ссылка на ГВГ</div>
        <div class="muted" style="font-size:11px">Выбери, какие разделы увидят по ссылке</div>
      </div>
      <div style="flex:1"></div>
      <button class="btn sm" data-gvg-live-close title="Закрыть" style="background:#1a2230;border:1px solid #2c3746;color:#dce3ec">×</button>
    </div>
    <div style="padding:12px 16px;display:flex;flex-direction:column;gap:9px">
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn sm" data-gvg-live-all style="background:#1a2230;border:1px solid #2c3746;color:#dce3ec">Все разделы</button>
        <button class="btn sm" data-gvg-live-current style="background:#1a2230;border:1px solid #2c3746;color:#dce3ec">Только текущая</button>
      </div>
      <div id="gvg-live-views" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:7px">${viewRows}</div>
      <div class="muted" style="font-size:11px">Неотмеченные разделы в ссылку не попадут и не будут показываться. Остальные вкладки приложения тоже скрыты.</div>
      <div id="gvg-live-result" style="display:none;padding:9px 10px;border:1px solid #2d4a3d;border-radius:9px;background:#12221b;gap:7px;flex-direction:column">
        <div style="font-size:11px;color:#8fe0bb">Ссылка запущена — можно отправить:</div>
        <div style="display:flex;gap:6px;align-items:center">
          <input id="gvg-live-url" readonly style="flex:1;min-width:0;background:#0b1118;border:1px solid #2b4a3c;color:#dff5ea;border-radius:7px;padding:5px 7px;font-size:11px" />
          <button class="btn sm" id="gvg-live-copy" style="background:#1b3a2e;border:1px solid #2d5a46;color:#b9f2d5">Копировать</button>
          <button class="btn sm" id="gvg-live-stop2" style="background:#2a1d20;border:1px solid #543039;color:#f0b4b4">Стоп</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:2px">
        <span id="gvg-live-msg" class="muted" style="font-size:11px;flex:1"></span>
        <button class="btn sm" data-gvg-live-close style="background:#1a2230;border:1px solid #2c3746;color:#dce3ec">Закрыть</button>
        <button class="btn sm pri" data-gvg-live-launch>Запустить ссылку</button>
      </div>
    </div>
  </div>`;
  document.body.append(modal);
  const close = () => modal.remove();
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  modal.querySelectorAll<HTMLElement>("[data-gvg-live-close]").forEach((b) => (b.onclick = close));
  const boxes = () =>
    Array.from(modal.querySelectorAll<HTMLInputElement>("[data-gvg-live-view]"));
  const selectedViews = () =>
    GVG_VIEW_IDS.filter((id) =>
      boxes().some((b) => b.dataset.gvgLiveView === id && b.checked),
    );
  const msg = modal.querySelector<HTMLElement>("#gvg-live-msg")!;
  const result = modal.querySelector<HTMLElement>("#gvg-live-result")!;
  const urlInput = modal.querySelector<HTMLInputElement>("#gvg-live-url")!;
  const launch = modal.querySelector<HTMLButtonElement>("[data-gvg-live-launch]")!;
  const showRunning = (url: string) => {
    result.style.display = "flex";
    urlInput.value = url;
    launch.disabled = false;
    launch.style.opacity = "1";
    msg.textContent = "";
  };
  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(urlInput.value);
      msg.textContent = "ссылка скопирована";
    } catch {
      urlInput.select();
      msg.textContent = "выдели ссылку и скопируй вручную";
    }
  };
  modal.querySelector<HTMLElement>("#gvg-live-copy")!.onclick = () => void copyUrl();
  modal.querySelector<HTMLElement>("#gvg-live-stop2")!.onclick = async () => {
    try {
      msg.textContent = await liveStop();
      result.style.display = "none";
    } catch (e) {
      msg.textContent = String(e);
    }
  };
  modal.querySelector<HTMLElement>("[data-gvg-live-all]")!.onclick = () => {
    boxes().forEach((b) => (b.checked = true));
    msg.textContent = "";
  };
  modal.querySelector<HTMLElement>("[data-gvg-live-current]")!.onclick = () => {
    boxes().forEach((b) => (b.checked = b.dataset.gvgLiveView === s.view));
    msg.textContent = "";
  };
  boxes().forEach((b) => (b.onchange = () => (msg.textContent = "")));
  launch.onclick = async () => {
    const views = selectedViews();
    if (!views.length) {
      msg.textContent = "выбери хотя бы один раздел";
      return;
    }
    const rec = s.recs[s.rec];
    if (!rec) {
      msg.textContent = "сначала выбери событие/запись слева";
      return;
    }
    launch.disabled = true;
    launch.style.opacity = ".6";
    msg.textContent = "поднимаю сервер и туннель cloudflared…";
    try {
      const view = views.includes(s.view) ? s.view : views[0];
      const html = await buildShareHtml(s, rec, { live: true, views, view });
      const viewLabel = VIEWS.find(([id]) => id === views[0])?.[2] ?? "ГВГ";
      const name = views.length === 1 ? `${rec.name} — ${viewLabel}` : `${rec.name} — ГВГ`;
      const url = await liveStart(html, name);
      s.liveViews = views;
      s.liveScope = views.length === 1 ? "one" : "all";
      showRunning(url);
      await copyUrl();
      if (url.startsWith("http://")) {
        msg.textContent = "cloudflared не запустился — ссылка локальная";
      }
    } catch (e) {
      msg.textContent = String(e);
      launch.disabled = false;
      launch.style.opacity = "1";
    }
  };
  void liveStatus()
    .then((url) => {
      if (url) {
        showRunning(url);
        msg.textContent = "ссылка уже запущена; новая заменит её";
      }
    })
    .catch(() => {});
}

/**
 * Автономный HTML со встроенными данными карты.
 *
 * Собирает текущий интерфейс (JS/CSS уже загружены) в один файл: получатель
 * открывает его и видит ту же карту со всеми фильтрами. Файл можно положить
 * на любой статический хостинг и раздать ссылкой.
 */
async function buildShareHtml(
  s: State,
  rec: Recording,
  opts: { m?: GvgMap; live?: boolean; views?: ViewId[]; view?: ViewId } = {},
): Promise<string> {
  if (!import.meta.env.PROD) {
    throw new Error("ссылку можно собрать только в собранном приложении (npm run build)");
  }
  const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"));
  if (!scripts.length) throw new Error("не найден скрипт приложения");
  const js = (
    await Promise.all(
      scripts.map(async (sc) => {
        const r = await fetch(sc.src);
        if (!r.ok) throw new Error(`не удалось прочитать ${sc.src}: ${r.status}`);
        return r.text();
      }),
    )
  ).join("\n");
  const css: string[] = Array.from(document.querySelectorAll("style")).map(
    (x) => x.textContent ?? "",
  );
  for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
    const r = await fetch(link.href);
    if (r.ok) css.push(await r.text());
  }
  const picked = s.gvgPick?.length ? s.gvgPick : [rec.path];
  // Если событие не выбрано явно (например, ссылка из «Разборов»), берём
  // событие выбранной записи, чтобы карта не смешивала 20:00 и 22:00.
  let period = s.eventMode ? s.gvgEventPeriod ?? "" : "";
  let date = gvgDate(s) ?? "";
  if (!date || !period) {
    const ev = await defaultMapEvent(s, picked);
    period = period || ev.event || "";
    date = date || ev.date || "";
  }
  const sessions = picked;
  const recordings = s.recs.filter((r) => sessions.includes(r.path));
  if (!recordings.some((r) => r.path === rec.path)) recordings.unshift(rec);
  const events = (s.gvgEvents ?? []).filter(
    (e) => (!date || e.date === date) && (!period || e.event === period),
  );
  const eventRef = date && period ? events[0] : undefined;
  const ref = {
    ...(eventRef ?? { date, event: period, windows: period ? [period] : [], sessions: [], sessions_names: [], deaths: 0 }),
    date,
    event: period,
    sessions,
    sessions_names: recordings.map((r) => r.name),
  } as GvgEventRef;
  const map =
    opts.m ??
    s.mapData ??
    (opts.live
      ? emptyMap("данные карты загружаются по живой ссылке")
      : sessions.length > 1
        ? await gvgMapMany(sessions, period, date)
        : await gvgMap(rec.path, period, date));
  const structures = opts.live
    ? null
    : (s.mapStructures ??
      s.structures ??
      (await (sessions.length > 1
        ? gvgStructuresMany(sessions, period, date)
        : gvgStructures(rec.path, period, date)
      ).catch(() => null)));
  const views = opts.views ?? ["gvg_map"];
  const view = opts.view ?? "gvg_map";
  const payload: SharePayload = {
    view,
    views,
    date: date || undefined,
    event: period || undefined,
    sessions,
    recordings,
    settings: {
      my_nick: s.myNick,
      auto_decode: false,
      map_stand_sec: s.mapStandSec ?? 60,
      map_towers: s.mapTowers !== false,
    },
    gvgEvents: [ref],
    map,
    structures,
    map_bg: s.mapBg,
    map_bg_image: await mapBgDataUrl(),
    map_struct_pos: s.mapStructPos,
  };
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");
  // Внутри <script> последовательность </script> недопустима.
  const code = js.replace(/<\/script/gi, "<\\/script");
  const title = VIEWS.find(([id]) => id === view)?.[2] ?? "Карта ГВГ";
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PW Warden · ${esc(title)} · ${esc(rec.name)}</title><style>${css.join("\n")}
.nav{display:none!important}.statusbar{display:none!important}.body{display:block!important}.main{width:100%!important}
.list{display:none!important}
.no-share{display:none!important}
</style></head><body><div id="app"></div>
<script>window.__PW_SHARE__=${json};location.hash="#/gvg";</script>
<script type="module">${code}</script>${opts.live ? `<script>${liveClient}</script>` : ""}</body></html>`;
}

function guildColor(name: string): string {
  const n = name.trim().toLowerCase();
  if (n === "eternals") return "#6aa0f0";
  if (n === "aura") return "#f05a60";
  return "#8a93a0";
}

/** Тепловая карта только по видимым игрокам: скрытые не подсвечиваются. */
function mapHeat(tracks: GvgMapTrack[], m: GvgMap): GvgMapCell[] {
  const gw = 96;
  const gh = 72;
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const cells = new Map<string, GvgMapCell>();
  for (const t of tracks) {
    for (const p of t.points) {
      const x = Math.round(((p[1] - m.min_x) / spanX) * (gw - 1));
      const z = Math.round(((p[2] - m.min_z) / spanZ) * (gh - 1));
      const key = `${x}:${z}`;
      const cell = cells.get(key);
      if (cell) cell.n += 1;
      else cells.set(key, { x, z, n: 1 });
    }
  }
  return [...cells.values()];
}

/** Последнее известное значение серии на выбранное время. */
function valueAt(points: { t: number; v: number }[], cutoff: number): number {
  let v = 0;
  for (const p of points) {
    if (p.t > cutoff) break;
    v = p.v;
  }
  return v;
}

const mapBg = new Image();
let mapBgReady = false;
mapBg.onload = () => {
  mapBgReady = true;
  // Подложка могла загрузиться уже после первого кадра — перерисовываем.
  window.dispatchEvent(new Event("pwmap:bgready"));
};
mapBg.src = shareData()?.map_bg_image || "gvg-map.jpg";

interface MapRect {
  left: number;
  top: number;
  w: number;
  h: number;
}

function mapDataRect(
  m: GvgMap,
  px: (x: number) => number,
  pz: (z: number) => number,
): MapRect {
  const x0 = px(m.min_x), x1 = px(m.max_x);
  const y0 = pz(m.max_z), y1 = pz(m.min_z);
  return {
    left: Math.min(x0, x1),
    top: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

/** Прямоугольник подложки с учётом отладочной подгонки (проценты). */
function mapBgRect(
  m: GvgMap,
  px: (x: number) => number,
  pz: (z: number) => number,
  cal?: MapBgCal,
): MapRect {
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const cx = (m.min_x + m.max_x) / 2;
  const cz = (m.min_z + m.max_z) / 2;
  const sx = Math.max(0.1, (cal?.sx ?? 100) / 100);
  const sy = Math.max(0.1, (cal?.sy ?? 100) / 100);
  const dx = ((cal?.dx ?? 0) / 100) * spanX;
  const dy = ((cal?.dy ?? 0) / 100) * spanZ;
  const x0 = cx - (spanX * sx) / 2 + dx;
  const x1 = cx + (spanX * sx) / 2 + dx;
  // Положительный dy — сдвиг вниз по экрану, то есть в сторону меньшего Z.
  const zTop = cz + (spanZ * sy) / 2 - dy;
  const zBot = cz - (spanZ * sy) / 2 - dy;
  const px0 = px(x0), px1 = px(x1);
  const py0 = pz(zTop), py1 = pz(zBot);
  return {
    left: Math.min(px0, px1),
    top: Math.min(py0, py1),
    w: Math.abs(px1 - px0),
    h: Math.abs(py1 - py0),
  };
}

/** Позиции башен/кристаллов в долях картинки 600×450 (как на подложке). */
const MAP_STRUCTURE_POS: {
  key: number;
  fx: number;
  fy: number;
  color: string;
  label: string;
  crystal?: boolean;
}[] = [
  { key: 0x1954d, fx: 182.5 / 600, fy: 174.0 / 450, color: "#f05a60", label: "Красная башня 1" },
  { key: 0x1954e, fx: 280.7 / 600, fy: 247.0 / 450, color: "#f05a60", label: "Красная башня 2" },
  { key: 0x1954f, fx: 337.5 / 600, fy: 339.5 / 450, color: "#f05a60", label: "Красная башня 3" },
  { key: 0x19550, fx: 184.8 / 600, fy: 292.5 / 450, color: "#f05a60", label: "Красная башня 4" },
  { key: 0x19551, fx: 213.7 / 600, fy: 305.0 / 450, color: "#f05a60", label: "Красная башня 5" },
  { key: 0x19552, fx: 228.9 / 600, fy: 335.1 / 450, color: "#f05a60", label: "Красная башня 6" },
  { key: 0x19553, fx: 259.4 / 600, fy: 105.4 / 450, color: "#6aa0f0", label: "Синяя башня 1" },
  { key: 0x19554, fx: 338.9 / 600, fy: 184.7 / 450, color: "#6aa0f0", label: "Синяя башня 2" },
  { key: 0x19555, fx: 414.6 / 600, fy: 264.7 / 450, color: "#6aa0f0", label: "Синяя башня 3" },
  { key: 0x19556, fx: 375.1 / 600, fy: 101.0 / 450, color: "#6aa0f0", label: "Синяя башня 4" },
  { key: 0x19557, fx: 389.3 / 600, fy: 133.9 / 450, color: "#6aa0f0", label: "Синяя башня 5" },
  { key: 0x19558, fx: 419.0 / 600, fy: 144.3 / 450, color: "#6aa0f0", label: "Синяя башня 6" },
  { key: 0x1955b, fx: 197.0 / 600, fy: 315.0 / 450, color: "#f05a60", label: "Красный кристалл", crystal: true },
  { key: 0x1955c, fx: 407.0 / 600, fy: 118.0 / 450, color: "#6aa0f0", label: "Синий кристалл", crystal: true },
];

/** Автоподгонка подложки: мир → пиксели картинки 600×450 по машинам/башням 13.12.2026. */
function defaultMapBgCal(m: GvgMap): MapBgCal {
  const x0 = MAP_BG_X0;
  const x1 = MAP_BG_X1;
  const zt0 = MAP_BG_ZTOP0;
  const zb0 = MAP_BG_ZBOT0;
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const cx = (m.min_x + m.max_x) / 2;
  const cz = (m.min_z + m.max_z) / 2;
  // Карта ГВГ повторяется с шагом 2048 по Z (окна 20:00 и 22:00).
  const shift = Math.round((cz - MAP_BG_CZ) / MAP_BG_ZSTEP) * MAP_BG_ZSTEP;
  const zt = zt0 + shift;
  const zb = zb0 + shift;
  const imgCx = (x0 + x1) / 2;
  const imgCz = (zt + zb) / 2;
  return {
    dx: ((imgCx - cx) / spanX) * 100,
    dy: ((cz - imgCz) / spanZ) * 100,
    sx: ((x1 - x0) / spanX) * 100,
    sy: ((zt - zb) / spanZ) * 100,
  };
}

function seriesValueAt(points: { t: number; v: number }[], cutoff: number): number {
  if (!points.length) return 0;
  let v = points[0].v;
  for (const p of points) {
    if (p.t > cutoff) break;
    v = p.v;
  }
  return v;
}

/** Башни и кристаллы на подложке: живые — цвет стороны, разрушенные — серые. */
function drawMapTowers(
  ctx: CanvasRenderingContext2D,
  r: StructuresReport,
  cutoff: number,
  rect: MapRect,
  zoom: number,
  positions?: Record<string, [number, number]>,
): void {
  if (rect.w <= 1 || rect.h <= 1) return;
  const byKey = new Map((r.map_series ?? []).map((s) => [s.key, s]));
  for (const p of MAP_STRUCTURE_POS) {
    const s = byKey.get(p.key);
    if (!s) continue;
    const hp = seriesValueAt(s.points, cutoff);
    const alive = hp > 0;
    const ov = positions?.[String(p.key)];
    const x = rect.left + rect.w * (ov ? ov[0] : p.fx);
    const y = rect.top + rect.h * (ov ? ov[1] : p.fy);
    const size = (p.crystal ? 6.5 : 4.2) * Math.min(1.6, Math.max(0.8, zoom));
    ctx.save();
    ctx.fillStyle = alive ? p.color : "#707783";
    ctx.strokeStyle = "rgba(8,10,14,.9)";
    ctx.lineWidth = 1.4;
    if (p.crystal) {
      ctx.beginPath();
      ctx.moveTo(x, y - size);
      ctx.lineTo(x + size, y);
      ctx.lineTo(x, y + size);
      ctx.lineTo(x - size, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
      ctx.strokeRect(x - size, y - size, size * 2, size * 2);
    }
    ctx.restore();
  }
}

function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function deathInfoHtml(d: GvgDeath | undefined): string {
  if (!d) {
    return `<div class="card" style="margin:0"><div class="bd muted" style="font-size:12px">Кликни по черепку ☠ на карте — покажу, кто убил и какой урон прошёл по персонажу за 30 секунд до смерти.</div></div>`;
  }
  const rows = (d.damage ?? [])
    .map(
      (x) => `<div style="display:grid;grid-template-columns:minmax(120px,1.1fr) minmax(110px,1fr) auto;gap:10px;font-size:12px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.06)">
        <span><b>${esc(x.nick)}</b>${x.class ? ` <span class="muted">${esc(x.class)}</span>` : ""}</span>
        <span>${skillIconHtml(x.skill_id ?? 0)}${esc(x.skill)}</span>
        <span style="text-align:right;font-variant-numeric:tabular-nums"><b>${num(x.damage)}</b></span>
      </div>`,
    )
    .join("");
  const total = d.damage_total ?? (d.damage ?? []).reduce((s, x) => s + x.damage, 0);
  return `<div class="card" style="margin:0;border-color:rgba(240,180,180,.35)">
    <div class="hd"><span class="t">☠ ${esc(d.victim_nick || `#${d.victim}`)}${d.victim_clan ? ` · ${esc(d.victim_clan)}` : ""}</span><span class="right"><span class="chip">${esc(d.time_text)}</span><button class="btn sm" id="map-death-close" title="Скрыть окно">×</button></span></div>
    <div class="bd" style="font-size:12px">
      <div style="margin-bottom:6px">Убил: <b>${esc(d.killer_nick || "неизвестно")}</b>${d.killer_class ? ` <span class="muted">(${esc(d.killer_class)})</span>` : ""}${d.killer_clan ? ` · ${esc(d.killer_clan)}` : ""}</div>
      ${d.dead_seconds != null ? `<div style="margin-bottom:6px">Был мёртв: <b>${d.dead_seconds.toFixed(1)} с</b>${d.revived_at ? ` · возродился ${new Date((d.revived_at + 3 * 3600) * 1000).toISOString().slice(11, 19)} МСК` : ""}</div>` : ""}
      ${(d.assists ?? []).length ? `<div style="margin-bottom:6px">Ассисты: ${(d.assists ?? []).map((a) => `<b>${esc(a.nick)}</b>${a.class ? ` <span class="muted">(${esc(a.class)})</span>` : ""} <span class="muted">${num(a.damage)} · ${a.last.toFixed(1)} с до</span>`).join(", ")}</div>` : ""}
      <div class="muted" style="font-size:11px;margin-bottom:4px">Урон по жертве за 30 секунд до смерти:</div>
      ${rows || `<div class="muted" style="font-size:12px">Ударов по жертве за 30 с до смерти в записи нет.</div>`}
      <div style="display:flex;justify-content:space-between;margin-top:8px;font-size:13px"><b>Итого за 30 с</b><b>${num(total)}</b></div>
    </div>
  </div>`;
}

function drawTankIcon(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(12,10,4,.92)";
  ctx.lineWidth = Math.max(1, s * 0.16);
  ctx.beginPath();
  ctx.roundRect(-s, -s * 0.55, s * 2, s * 0.5, s * 0.22);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(-s * 0.72, -s * 0.95, s * 1.44, s * 0.52, s * 0.16);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, -s * 0.9, s * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(s * 0.1, -s * 1.08, s * 1.05, s * 0.2);
  ctx.restore();
}

interface MapDrawOpts {
  zoom?: number;
  panX?: number;
  panY?: number;
  trail?: string;
  labels?: boolean;
  standSec?: number;
  showDeaths?: boolean;
  structures?: StructuresReport;
  showHp?: boolean;
  showTowers?: boolean;
  bgCal?: MapBgCal;
  structPos?: Record<string, [number, number]>;
  /** Скрыть игроков, оставить только черепки смертей. */
  deathsOnly?: boolean;
  hidePlayers?: boolean;
  allTracks?: GvgMapTrack[];
  selectedDeathKey?: string;
  deathHitboxes?: { x: number; y: number; key: string }[];
  /** Показывать последнюю точку убийц после недавних смертей. */
  showKillers?: boolean;
  /** Ники (в нижнем регистре) ключевых целей для подсветки. */
  watch?: Set<string>;
  /** Размер подписей игроков и смертей, px. */
  labelFont?: number;
  /** Прятать черепок смерти, когда игрок снова появился. */
  hideRevivedDeaths?: boolean;
  /** Время возвращения в зону по каждому черепку (параллельно deaths). */
  deathHideAt?: number[];
  /** Куда сложить кликабельные подписи игроков. */
  hitboxes?: { x: number; y: number; id: number; nick: string }[];
}

function drawMapCanvas(
  canvas: HTMLCanvasElement,
  m: GvgMap,
  selected?: { id: number },
  cutoff?: number,
  dragonId?: number,
  opts: MapDrawOpts = {},
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  opts.hitboxes?.splice(0);
  opts.deathHitboxes?.splice(0);
  const deathsOnly = opts.deathsOnly === true;
  const W = canvas.width;
  const H = canvas.height;
  const pad = 26;
  const iw = W - pad * 2;
  const ih = H - pad * 2;
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const zoom = Math.max(0.5, opts.zoom ?? 1);
  const panX = opts.panX ?? 0;
  const panY = opts.panY ?? 0;
  const bx = (x: number) => pad + ((x - m.min_x) / spanX) * iw;
  const bz = (z: number) => H - pad - ((z - m.min_z) / spanZ) * ih;
  const cx = W / 2;
  const cy = H / 2;
  const px = (x: number) => cx + (bx(x) - cx) * zoom + panX;
  const pz = (z: number) => cy + (bz(z) - cy) * zoom + panY;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#11141a";
  ctx.fillRect(0, 0, W, H);
  const bgRect = mapBgRect(m, px, pz, opts.bgCal);
  drawMapBackground(ctx, m, px, pz, zoom, opts.bgCal);
  if (opts.showTowers && opts.structures) {
    drawMapTowers(
      ctx,
      opts.structures,
      cutoff ?? Number.POSITIVE_INFINITY,
      bgRect,
      zoom,
      opts.structPos,
    );
  }
  // Тепловая карта: ячейки той же сетки 96×72, что и на сервере.
  const maxN = Math.max(1, ...m.heat.map((c) => c.n));
  const gw = 96;
  const gh = 72;
  const cw = spanX / (gw - 1);
  const ch = spanZ / (gh - 1);
  for (const c of m.heat) {
    const a = 0.04 + 0.46 * Math.sqrt(c.n / maxN);
    const x0 = px(m.min_x + c.x * cw);
    const x1 = px(m.min_x + (c.x + 1) * cw);
    const y0 = pz(m.min_z + (c.z + 1) * ch);
    const y1 = pz(m.min_z + c.z * ch);
    ctx.fillStyle = `rgba(240,125,70,${a.toFixed(3)})`;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + 0.6, Math.abs(y1 - y0) + 0.6);
  }
  // Длина следа: весь бой, только текущая точка или окно последних секунд.
  const trail = opts.trail ?? "";
  const trailSec = trail === "off" ? 0 : Number(trail) || Infinity;
  const standSec = Math.max(5, opts.standSec ?? 60);
  const upto = (pts: [number, number, number][], limit = cutoff) => {
    let out = limit == null ? pts : pts.filter((p) => p[0] <= limit);
    if (trailSec === 0) return out.length ? [out[out.length - 1]] : [];
    if (Number.isFinite(trailSec) && limit != null) {
      out = out.filter((p) => p[0] >= limit - trailSec);
    }
    return out;
  };
  // Разрывы трека не соединяем линией: иначе игрок «летит» через всю карту.
  const strokeTrack = (pts: [number, number, number][]) => {
    let seg: [number, number, number][] = [];
    const flush = () => {
      if (!seg.length) return;
      ctx.beginPath();
      seg.forEach((p, i) => {
        const x = px(p[1]);
        const z = pz(p[2]);
        if (i === 0) ctx.moveTo(x, z);
        else ctx.lineTo(x, z);
      });
      ctx.stroke();
      seg = [];
    };
    for (const p of pts) {
      if (seg.length && isGap(seg[seg.length - 1], p)) flush();
      seg.push(p);
    }
    flush();
  };
  const labels = true;
  let labelCount = 0;
  const drawLabel = (x: number, z: number, text: string, color: string) => {
    if (labelCount >= 250) return;
    if (x < 0 || x > W || z < 0 || z > H) return;
    const fs = opts.labelFont ?? 11;
    ctx.font = `${fs}px Segoe UI`;
    const tw = ctx.measureText(text).width;
    const h = fs + 3;
    ctx.fillStyle = "rgba(8,10,14,.72)";
    ctx.fillRect(x + 5, z - h + 3, tw + 6, h);
    ctx.fillStyle = color;
    ctx.fillText(text, x + 8, z);
    labelCount++;
  };
  const dot = Math.max(2.2, Math.min(5, 2.2 * Math.sqrt(zoom)));
  const now = cutoff ?? Number.POSITIVE_INFINITY;
  // Кто мёртв к выбранному времени: последняя смерть и её координата.
  const deathsByVictim = new Map<number, GvgDeath[]>();
  for (const d of m.deaths ?? []) {
    const list = deathsByVictim.get(d.victim);
    if (list) list.push(d);
    else deathsByVictim.set(d.victim, [d]);
  }
  const trackById = new Map<number, GvgMapTrack>();
  for (const t of opts.allTracks ?? m.tracks) trackById.set(t.id, t);
  const playerNicks = new Map<number, string>();
  for (const t of opts.allTracks ?? m.tracks) playerNicks.set(t.id, t.nick);
  const deadStates = new Map<number, DeadState>();
  if (cutoff != null) {
    for (const [victim, list] of deathsByVictim) {
      const tr = trackById.get(victim);
      const prep = tr ? prepareTrack(tr.points) : undefined;
      const state = deathStateAt(prep?.points ?? [], list, cutoff);
      if (state) deadStates.set(victim, state);
    }
  }
  const machineViews: {
    t: GvgMapTrack;
    status: MachineStatus;
    pts: [number, number, number][];
    x: number;
    z: number;
  }[] = [];
  if (!deathsOnly) {
    for (const t of m.machines) {
      const prep = prepareTrack(t.points);
      const first = prep.points[0];
      const last0 = prep.points[prep.points.length - 1];
      if (!first || !last0) continue;
      const refT = cutoff ?? last0[0];
      const status = machineStatus(t, refT);
      if (!status.alive) continue;
      const still = cutoff == null ? 0 : stillSeconds(prep, cutoff);
      if (status.hp == null && cutoff != null && still >= standSec) continue;
      if (cutoff != null && cutoff < first[0]) continue;
      const pos = cutoff == null ? undefined : pointAt(prep.points, cutoff);
      const pts = upto(prep.points);
      if (pos) pts.push([cutoff!, pos.x, pos.z]);
      const last = pts[pts.length - 1] ?? last0;
      const x = px(last[1]);
      const z = pz(last[2]);
      machineViews.push({ t, status, pts, x, z });
    }
  }
  const machineOwners = new Set<number>();
  for (const mv of machineViews) {
    if (mv.status.driver && !deadStates.get(mv.status.driver)) machineOwners.add(mv.status.driver);
  }
  // Треки игроков: фоном. Сначала активные — им и достанутся подписи.
  if (!deathsOnly)
  for (const t of [...m.tracks].sort((a, b) => b.points.length - a.points.length)) {
    if (selected && t.id === selected.id) continue;
    if (machineOwners.has(t.id)) continue;
    const watched = opts.watch?.has(t.nick.toLowerCase()) ?? false;
    const prep = prepareTrack(t.points);
    const dead = deadStates.get(t.id);
    const still = cutoff == null || dead ? 0 : stillSeconds(prep, cutoff);
    if (!watched && !dead && cutoff != null && still >= standSec) continue;
    const limit = dead ? dead.death.time : cutoff;
    const pts = upto(prep.points, limit);
    if (!pts.length) continue;
    const cur = cutoff == null || dead ? undefined : pointAt(prep.points, cutoff);
    if (cur) pts.push([cutoff!, cur.x, cur.z]);
    if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
    const grey = !watched && !dead && still >= 15;
    const color = watched ? "#ffd24a" : grey ? "#8a93a0" : guildColor(t.guild);
    ctx.strokeStyle = color + (dead ? "66" : watched ? "cc" : "55");
    ctx.lineWidth = watched ? Math.min(5, 2 + zoom * 0.5) : Math.min(3, 0.8 + zoom * 0.35);
    strokeTrack(pts);
    if (dead) continue;
    const last = pts[pts.length - 1];
    const x = px(last[1]);
    const z = pz(last[2]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, z, dot, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.85)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // Драконы.
  if (!deathsOnly)
  for (const d of m.dragons) {
    const pts = upto(d.points);
    if (!pts.length) continue;
    ctx.strokeStyle = dragonId && d.id !== dragonId ? "#f0ba6266" : "#f0ba62";
    ctx.lineWidth = dragonId && d.id === dragonId ? 4 : 2.5;
    strokeTrack(pts);
    const last = pts[pts.length - 1];
    if (last) {
      const x = px(last[1]);
      const z = pz(last[2]);
      ctx.fillStyle = "#f0ba62";
      ctx.beginPath();
      ctx.arc(x, z, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "11px Segoe UI";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(10,12,16,.8)";
      const label = d.nick ? `дракон: ${d.nick}` : "дракон";
      ctx.strokeText(label, x + 6, z + 3);
      ctx.fillStyle = "#f0ba62";
      ctx.fillText(label, x + 6, z + 3);
    }
  }
  // Выбранный игрок.
  const cur = !deathsOnly && selected ? m.tracks.find((t) => t.id === selected.id) : undefined;
  let selectedTop: { x: number; z: number; color: string; label: string } | undefined;
  if (cur) {
    const prep = prepareTrack(cur.points);
    const dead = deadStates.get(cur.id);
    const still = cutoff == null || dead ? 0 : stillSeconds(prep, cutoff);
    if (dead || cutoff == null || still < standSec) {
      const pts = upto(prep.points, dead ? dead.death.time : cutoff);
      const pos = cutoff == null || dead ? undefined : pointAt(prep.points, cutoff);
      if (pos) pts.push([cutoff!, pos.x, pos.z]);
      if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
      // Скорость на участках: красный — быстрее, оранжевый — средний, белый — обычный.
      const speed: number[] = [0];
      let maxV = 1;
      for (let i = 1; i < pts.length; i++) {
        const dt = pts[i][0] - pts[i - 1][0];
        const step = Math.hypot(pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
        const v = dt > 0 && dt <= 5 && step < 500 ? step / dt : 0;
        speed.push(v);
        maxV = Math.max(maxV, v);
      }
      for (let i = 1; i < pts.length; i++) {
        if (isGap(pts[i - 1], pts[i])) continue;
        ctx.strokeStyle =
          speed[i] > maxV * 0.65 ? "#f05a60" : speed[i] > maxV * 0.3 ? "#f0ba62" : "#ffffff";
        ctx.lineWidth = Math.min(6, 2.5 + zoom * 0.4);
        ctx.beginPath();
        ctx.moveTo(px(pts[i - 1][1]), pz(pts[i - 1][2]));
        ctx.lineTo(px(pts[i][1]), pz(pts[i][2]));
        ctx.stroke();
      }
      const grey = !dead && still >= 15;
      const color = grey ? "#8a93a0" : guildColor(cur.guild);
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (first && !dead) {
        ctx.fillStyle = "#5cc896";
        ctx.beginPath();
        ctx.arc(px(first[1]), pz(first[2]), dot, 0, Math.PI * 2);
        ctx.fill();
      }
      if (last && !dead) {
        const x = px(last[1]);
        const z = pz(last[2]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, z, dot + 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,.9)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.font = `${(opts.labelFont ?? 11) + 1}px Segoe UI`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(10,12,16,.85)";
        const label = still >= 15 ? `${cur.nick} · стоит` : cur.nick;
        ctx.strokeText(label, x + 7, z + 4);
        ctx.fillStyle = color;
        ctx.fillText(label, x + 7, z + 4);
        selectedTop = { x, z, color, label };
        opts.hitboxes?.push({ x, y: z, id: cur.id, nick: cur.nick });
      }
    }
  }
  if (labels && !deathsOnly) {
    const order = [...m.tracks].sort((a, b) => b.points.length - a.points.length);
    for (const t of order) {
      if (selected && t.id === selected.id) continue;
      if (machineOwners.has(t.id)) continue;
      // У ключевых целей своя подпись со звездой ниже.
      if (opts.watch?.has(t.nick.toLowerCase())) continue;
      const dead = deadStates.get(t.id);
      if (dead) continue;
      const prep = prepareTrack(t.points);
      const pos = cutoff == null ? undefined : pointAt(prep.points, cutoff);
      if (cutoff != null && !pos) continue;
      const last = prep.points[prep.points.length - 1];
      if (!last) continue;
      const still = cutoff == null ? 0 : stillSeconds(prep, cutoff);
      if (cutoff != null && still >= standSec) continue;
      const color = still >= 15 ? "#8a93a0" : guildColor(t.guild);
      const label = still >= 15 ? `${t.nick} · стоит` : t.nick;
      const lx = px(pos?.x ?? last[1]);
      const lz = pz(pos?.z ?? last[2]);
      drawLabel(lx, lz, label, color);
      opts.hitboxes?.push({ x: lx, y: lz, id: t.id, nick: t.nick });
    }
  }
  // Выбранный игрок — повторно поверх подписей остальных.
  if (selectedTop) {
    ctx.save();
    ctx.fillStyle = selectedTop.color;
    ctx.beginPath();
    ctx.arc(selectedTop.x, selectedTop.z, dot + 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.font = `${(opts.labelFont ?? 11) + 1}px Segoe UI`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(10,12,16,.85)";
    ctx.strokeText(selectedTop.label, selectedTop.x + 7, selectedTop.z + 4);
    ctx.fillStyle = selectedTop.color;
    ctx.fillText(selectedTop.label, selectedTop.x + 7, selectedTop.z + 4);
    ctx.restore();
  }
  const gold = "#ffd24a";
  const ownerShown = new Set<number>();
  // Активные водители машин: золотой след и подпись поверх всех (без второй иконки танка).
  if (!deathsOnly) {
    for (const t of m.tracks) {
      if (!machineOwners.has(t.id)) continue;
      const dead = deadStates.get(t.id);
      if (dead) continue;
      const prep = prepareTrack(t.points);
      const pos = cutoff == null ? undefined : pointAt(prep.points, cutoff);
      if (cutoff != null && !pos) continue;
      const last0 = prep.points[prep.points.length - 1];
      if (!last0) continue;
      const still = cutoff == null ? 0 : stillSeconds(prep, cutoff);
      if (cutoff != null && still >= standSec) continue;
      const lx = px(pos?.x ?? last0[1]);
      const lz = pz(pos?.z ?? last0[2]);
      const pts = upto(prep.points);
      if (pos) pts.push([cutoff!, pos.x, pos.z]);
      if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
      ctx.save();
      ctx.strokeStyle = "rgba(255,210,74,.55)";
      ctx.lineWidth = Math.min(4, 1.4 + zoom * 0.4);
      strokeTrack(pts);
      ctx.fillStyle = "rgba(255,210,74,.22)";
      ctx.beginPath();
      ctx.arc(lx, lz, Math.max(9, dot + 6), 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowColor = "rgba(255,196,40,.95)";
      ctx.shadowBlur = 10;
      ctx.fillStyle = gold;
      ctx.beginPath();
      ctx.arc(lx, lz, dot + 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(20,16,6,.9)";
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
      const fs = (opts.labelFont ?? 11) + 1;
      ctx.save();
      ctx.font = `bold ${fs}px Segoe UI`;
      const tw = ctx.measureText(t.nick).width;
      ctx.fillStyle = "rgba(22,17,4,.84)";
      ctx.fillRect(lx + 12, lz - fs - 1, tw + 8, fs + 5);
      ctx.strokeStyle = "rgba(255,210,74,.45)";
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 12, lz - fs - 1, tw + 8, fs + 5);
      ctx.fillStyle = gold;
      ctx.fillText(t.nick, lx + 16, lz + 3);
      ctx.restore();
      ownerShown.add(t.id);
      opts.hitboxes?.push({ x: lx, y: lz, id: t.id, nick: t.nick });
    }
  }
  // Осадные машины: сторона цветом, золотая иконка танка, остаток жизни и увядание.
  if (!deathsOnly) {
    for (const mv of machineViews) {
      const { t, status, pts, x, z } = mv;
      if (x < -20 || x > W + 20 || z < -20 || z > H + 20) continue;
      if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
      const sideColor = guildColor(t.guild);
      ctx.save();
      ctx.setLineDash([7, 4]);
      ctx.strokeStyle = sideColor;
      ctx.lineWidth = 2.6;
      ctx.shadowColor = sideColor;
      ctx.shadowBlur = 6;
      strokeTrack(pts);
      ctx.restore();
      const tankSize = Math.max(7, Math.min(11, 7 * Math.sqrt(zoom)));
      ctx.save();
      ctx.fillStyle = `${sideColor}33`;
      ctx.beginPath();
      ctx.arc(x, z, Math.max(11, dot + 8), 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowColor = sideColor;
      ctx.shadowBlur = 10;
      drawTankIcon(ctx, x, z, tankSize, gold);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = sideColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x, z, Math.max(10, dot + 7), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      const nick = status.driver ? playerNicks.get(status.driver) ?? t.nick : t.nick;
      // Счётчик машины убывает на 12 500 в секунду: это остаток жизни
      // 10:00 → 00:00 (7 500 000 = 10 минут). У каждой машины свой отсчёт.
      const hpPts = t.hp ?? [];
      let remain = "";
      if (hpPts.length && cutoff != null) {
        let hp = hpPts[0][1];
        for (const [pt, v] of hpPts) {
          if (pt <= cutoff) hp = v;
          else break;
        }
        remain = fmtRemain(Math.min(MACHINE_LIFE_MAX, Math.max(0, hp) / MACHINE_LIFE_RATE));
      }
      const sideTag = t.guild === "Aura" ? "АТК" : t.guild === "Eternals" ? "ЗАЩ" : "?";
      const shownOwner = !!status.driver && ownerShown.has(status.driver);
      const text = shownOwner
        ? `${sideTag}${remain ? ` · ${remain}` : ""}`
        : `${sideTag} · ${nick}${remain ? ` · ${remain}` : ""}`;
      if (text) {
        const fs = opts.labelFont ?? 11;
        const color = gold;
        ctx.save();
        ctx.font = `bold ${fs}px Segoe UI`;
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = "rgba(12,10,6,.82)";
        ctx.fillRect(x + 11, z - fs - 1, tw + 8, fs + 5);
        ctx.strokeStyle = `${sideColor}88`;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 11, z - fs - 1, tw + 8, fs + 5);
        ctx.fillStyle = color;
        ctx.fillText(text, x + 15, z + 3);
        ctx.restore();
      }
      const hitId = status.driver || t.owner;
      if (hitId) opts.hitboxes?.push({ x, y: z, id: hitId, nick });
    }
  }
  // Смерти: черепок с ником поверх треков; мёртвый игрок не рисуется как живой.
  const deathList = m.deaths ?? [];
  const deathKey = (d: GvgDeath) => `${d.time}:${d.victim}`;
  const deathEntries: { d: GvgDeath; di: number }[] = [];
  if (opts.showDeaths !== false) {
    for (let di = 0; di < deathList.length; di++) {
      const d = deathList[di];
      if (cutoff != null && d.time > cutoff) continue;
      // Игрок уже снова появился в зоне: черепок больше не держим.
      if (opts.hideRevivedDeaths && cutoff != null && cutoff >= (opts.deathHideAt?.[di] ?? Infinity)) {
        continue;
      }
      deathEntries.push({ d, di });
    }
  }
  deathEntries.sort((a, b) => {
    const sa = deathKey(a.d) === opts.selectedDeathKey ? 1 : 0;
    const sb = deathKey(b.d) === opts.selectedDeathKey ? 1 : 0;
    return sa - sb;
  });
  const deathFont = Math.max(10, opts.labelFont ?? 11);
  for (const { d } of deathEntries) {
    const dead = deadStates.get(d.victim);
    const currentDead = dead?.death === d;
    let dx = d.x;
    let dz = d.z;
    if ((dx == null || dz == null) && currentDead && dead) {
      dx = dead.x;
      dz = dead.z;
    }
    if (dx == null || dz == null) continue;
    const x = px(dx);
    const z = pz(dz);
    if (x < -20 || x > W + 20 || z < -20 || z > H + 20) continue;
    const key = deathKey(d);
    const pickedDeath = opts.selectedDeathKey === key;
    opts.deathHitboxes?.push({ x, y: z, key });
    const ring =
      d.victim_clan === "Eternals" ? "#6aa0f0" : d.victim_clan === "Aura" ? "#f05a60" : "#c9d1dc";
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, z, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(10,12,16,.88)";
    ctx.fill();
    ctx.strokeStyle = ring;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    if (pickedDeath) {
      ctx.beginPath();
      ctx.arc(x, z, 11.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.font = "13px Segoe UI Symbol, Segoe UI";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#f2f5fa";
    ctx.fillText("☠", x, z + 1);
    ctx.restore();
    const selectedDeath = (!!selected && d.victim === selected.id) || pickedDeath;
    const showFull = deathsOnly || pickedDeath || selectedDeath || zoom >= 1.55;
    if (deathsOnly || currentDead || showFull) {
      ctx.font = `${deathFont}px Segoe UI`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const base = d.victim_nick || `#${d.victim}`;
      const label = showFull ? `☠ ${base} · ${d.time_text}` : `☠ ${base}`;
      const tw = ctx.measureText(label).width;
      const boxH = deathFont + 5;
      ctx.fillStyle = currentDead ? "rgba(8,10,14,.88)" : "rgba(8,10,14,.78)";
      ctx.fillRect(x + 9, z - boxH + 1, tw + 8, boxH);
      ctx.fillStyle = currentDead ? "#f2d0d0" : "#f0b4b4";
      ctx.fillText(label, x + 12, z + 1);
    }
  }
  // Убийцы: последняя известная точка после недавней смерти, с возрастом.
  if (opts.showKillers && cutoff != null) {
    const KILLER_WINDOW = 30;
    const seen = new Set<number>();
    const recent = deathList
      .filter((d) => d.time <= cutoff && cutoff - d.time <= KILLER_WINDOW && d.killer && d.killer !== d.victim)
      .sort((a, b) => b.time - a.time);
    for (const d of recent) {
      if (seen.has(d.killer)) continue;
      seen.add(d.killer);
      const tr = trackById.get(d.killer);
      if (!tr) continue;
      const pt = pointAt(prepareTrack(tr.points).points, cutoff);
      if (!pt) continue;
      const age = Math.max(0, cutoff - pt.time);
      if (age > KILLER_WINDOW) continue;
      const x = px(pt.x);
      const z = pz(pt.z);
      if (x < -20 || x > W + 20 || z < -20 || z > H + 20) continue;
      ctx.save();
      ctx.translate(x, z);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "rgba(255,110,110,.95)";
      ctx.fillRect(-4, -4, 8, 8);
      ctx.strokeStyle = "rgba(10,12,16,.9)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-4, -4, 8, 8);
      ctx.restore();
      const label = `⚔ ${tr.nick || `#${d.killer}`} · ${Math.round(age)} с`;
      ctx.font = `${deathFont}px Segoe UI`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(8,10,14,.78)";
      ctx.fillRect(x + 7, z - deathFont - 1, tw + 8, deathFont + 5);
      ctx.fillStyle = "#ffb0b0";
      ctx.fillText(label, x + 11, z);
    }
  }
  // Ключевые цели: звезда у последней точки и подпись с возрастом.
  if (opts.watch?.size && cutoff != null && !deathsOnly) {
    for (const t of opts.allTracks ?? m.tracks) {
      if (!opts.watch.has(t.nick.toLowerCase())) continue;
      const pt = pointAt(prepareTrack(t.points).points, cutoff);
      if (!pt) continue;
      const x = px(pt.x);
      const z = pz(pt.z);
      if (x < -20 || x > W + 20 || z < -20 || z > H + 20) continue;
      ctx.save();
      ctx.font = "14px Segoe UI Symbol, Segoe UI";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = "rgba(10,12,16,.9)";
      ctx.lineWidth = 3;
      ctx.strokeText("★", x, z);
      ctx.fillStyle = "#ffd24a";
      ctx.fillText("★", x, z);
      ctx.restore();
      const age = Math.max(0, cutoff - pt.time);
      const label = `★ ${t.nick} · ${Math.round(age)} с`;
      const fs = opts.labelFont ?? 11;
      ctx.font = `${fs}px Segoe UI`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(8,10,14,.82)";
      ctx.fillRect(x + 9, z - fs - 1, tw + 8, fs + 5);
      ctx.fillStyle = "#ffd24a";
      ctx.fillText(label, x + 13, z);
    }
  }
  ctx.fillStyle = "rgba(214,219,226,.65)";
  ctx.font = "12px Segoe UI";
  ctx.fillText(`X ${m.min_x.toFixed(0)}`, pad, H - 8);
  ctx.fillText(`X ${m.max_x.toFixed(0)}`, W - pad - 60, H - 8);
  ctx.fillText(`Z ${m.max_z.toFixed(0)}`, 4, pad + 10);
  ctx.fillText(`Z ${m.min_z.toFixed(0)}`, 4, H - pad);
  let panelBottom = pad + 8;
  if (opts.showHp && opts.structures) {
    panelBottom = drawHpPanel(ctx, opts.structures, now, pad, W);
  }
  drawMachinePanel(ctx, machineViews.map((mv) => mv.t), now, pad, W, panelBottom + 8);
}

/** Полосы HP строений обеих сторон поверх карты. */
function drawHpPanel(
  ctx: CanvasRenderingContext2D,
  r: StructuresReport,
  cutoff: number,
  pad: number,
  W: number,
): number {
  const defs: [number, string, string][] = [
    [0x1955f, "Красные · строения", "#f05a60"],
    [0x1955b, "Красные · кристалл", "#f0ba62"],
    [0x19560, "Синие · строения", "#6aa0f0"],
    [0x1955c, "Синие · кристалл", "#5cc896"],
  ];
  const rows: { s: StructuresReport["series"][number]; label: string; color: string }[] = [];
  for (const [key, label, color] of defs) {
    const s = r.series.find((x) => x.key === key);
    if (s) rows.push({ s, label, color });
  }
  if (!rows.length) return pad + 8;
  const x = pad + 8;
  const y = pad + 8;
  const w = Math.min(300, W * 0.38);
  const lh = 22;
  ctx.save();
  ctx.fillStyle = "rgba(10,12,16,.74)";
  ctx.fillRect(x, y, w, rows.length * lh + 8);
  ctx.strokeStyle = "rgba(255,255,255,.18)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, rows.length * lh + 8);
  ctx.font = "11px Segoe UI";
  let yy = y + 4;
  for (const { s, label, color } of rows) {
    const val = valueAt(s.points, cutoff);
    const base = Math.max(1, s.points[0]?.v ?? 0, val);
    const pct = Math.max(0, Math.min(1, val / base));
    ctx.fillStyle = color;
    ctx.fillText(`${label}  ${fmtHp(val)}`, x + 6, yy + 11);
    ctx.fillStyle = "rgba(255,255,255,.12)";
    ctx.fillRect(x + 6, yy + 14, w - 12, 3);
    ctx.fillStyle = color;
    ctx.fillRect(x + 6, yy + 14, (w - 12) * pct, 3);
    yy += lh;
  }
  ctx.restore();
  return y + rows.length * lh + 8;
}

/// Остаток жизни машины на момент `cutoff`, секунды (0..600).
function machineLifeAt(t: GvgMapTrack, cutoff: number): number | undefined {
  const hp = t.hp ?? [];
  if (!hp.length) return undefined;
  let value = hp[0][1];
  for (const [pt, v] of hp) {
    if (pt <= cutoff) value = v;
    else break;
  }
  return Math.min(MACHINE_LIFE_MAX, Math.max(0, value) / MACHINE_LIFE_RATE);
}

/// Плашка машин двух сторон, как панель HP строений: число и суммарный
/// остаток жизни у атакующих и защитников.
function drawMachinePanel(
  ctx: CanvasRenderingContext2D,
  machines: GvgMapTrack[],
  cutoff: number,
  pad: number,
  W: number,
  top: number,
): void {
  if (!machines.length) return;
  const sides = [
    { label: "АТК · Aura", color: "#f05a60", match: (g: string) => g === "Aura" },
    { label: "ЗАЩ · Eternals", color: "#6aa0f0", match: (g: string) => g === "Eternals" },
    { label: "машины без стороны", color: "#8a93a0", match: (g: string) => g !== "Aura" && g !== "Eternals" },
  ];
  const rows = sides
    .map((sd) => {
      const list = machines.filter((t) => sd.match(t.guild));
      const times = list.map((t) => machineLifeAt(t, cutoff)).filter((x): x is number => x != null);
      return {
        ...sd,
        count: list.length,
        total: times.reduce((n, x) => n + x, 0),
      };
    })
    .filter((r) => r.count > 0);
  if (!rows.length) return;
  const x = pad + 8;
  const y = top;
  const w = Math.min(300, W * 0.38);
  const lh = 22;
  ctx.save();
  ctx.fillStyle = "rgba(10,12,16,.74)";
  ctx.fillRect(x, y, w, rows.length * lh + 8);
  ctx.strokeStyle = "rgba(255,255,255,.18)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, rows.length * lh + 8);
  ctx.font = "11px Segoe UI";
  let yy = y + 4;
  for (const r of rows) {
    const pct = Math.max(0, Math.min(1, r.total / Math.max(1, r.count * MACHINE_LIFE_MAX)));
    ctx.fillStyle = r.color;
    ctx.fillText(`${r.label}  ${r.count} · ${fmtRemain(r.total)}`, x + 6, yy + 11);
    ctx.fillStyle = "rgba(255,255,255,.12)";
    ctx.fillRect(x + 6, yy + 14, w - 12, 3);
    ctx.fillStyle = r.color;
    ctx.fillRect(x + 6, yy + 14, (w - 12) * pct, 3);
    yy += lh;
  }
  ctx.restore();
}

/// Схема локации: дороги A/B/C, замки и башни. Приближается и сдвигается
/// вместе с треками, поэтому служит подложкой, а не отдельной картинкой.
function drawMapBackground(
  ctx: CanvasRenderingContext2D,
  m: GvgMap,
  px: (x: number) => number,
  pz: (z: number) => number,
  zoom: number,
  cal?: MapBgCal,
): void {
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const dataRect = mapDataRect(m, px, pz);
  const bgRect = mapBgRect(m, px, pz, cal);
  const left = (mapBgReady ? bgRect : dataRect).left;
  const top = (mapBgReady ? bgRect : dataRect).top;
  const w = (mapBgReady ? bgRect : dataRect).w;
  const h = (mapBgReady ? bgRect : dataRect).h;
  if (w <= 1 || h <= 1) return;
  if (mapBgReady) {
    ctx.drawImage(mapBg, left, top, w, h);
    // Лёгкое затемнение, чтобы треки читались поверх карты.
    ctx.fillStyle = "rgba(8,10,14,.22)";
    ctx.fillRect(left, top, w, h);
    // Чёрные стрелки — примерный старт сторон.
    const arrow = (fx: number, fz: number, dir: number) => {
      const ax = left + w * fx;
      const ay = top + h * fz;
      const len = Math.max(10, 10 * Math.min(zoom, 2));
      ctx.strokeStyle = "rgba(0,0,0,.9)";
      ctx.fillStyle = "rgba(0,0,0,.9)";
      ctx.lineWidth = Math.max(2, 2.5 * Math.min(zoom, 2));
      ctx.beginPath();
      ctx.moveTo(ax + dir * len, ay);
      ctx.lineTo(ax - dir * len, ay);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ax - dir * len, ay);
      ctx.lineTo(ax - dir * len * 0.4, ay - len * 0.45);
      ctx.lineTo(ax - dir * len * 0.4, ay + len * 0.45);
      ctx.closePath();
      ctx.fill();
    };
    arrow(0.77, 0.22, -1);
    arrow(0.30, 0.75, 1);
    // Чёрные круги — респауны драконов.
    for (const [fx, fz] of [
      [0.46, 0.33],
      [0.58, 0.6],
    ] as [number, number][]) {
      const dx = left + w * fx;
      const dy = top + h * fz;
      ctx.fillStyle = "rgba(0,0,0,.92)";
      ctx.strokeStyle = "rgba(240,186,98,.9)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(dx, dy, Math.max(3.5, 4.5 * Math.min(zoom, 2)), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    return;
  }
  const wx = (fx: number) => px(m.min_x + fx * spanX);
  const wz = (fz: number) => pz(m.min_z + fz * spanZ);
  ctx.save();
  // Поле.
  ctx.fillStyle = "#1c1d16";
  ctx.fillRect(left, top, w, h);
  // Каменная кромка и лес по краям.
  ctx.strokeStyle = "rgba(120,124,130,.65)";
  ctx.lineWidth = Math.max(3, 8 * Math.min(zoom, 2));
  ctx.strokeRect(left, top, w, h);
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const r = (5 + (i * 7) % 9) * Math.min(zoom, 2.2);
    for (const [fx, fz] of [
      [t, 0.015],
      [t, 0.985],
      [0.015, t],
      [0.985, t],
    ] as [number, number][]) {
      ctx.fillStyle = i % 2 ? "rgba(48,72,44,.55)" : "rgba(62,84,50,.45)";
      ctx.beginPath();
      ctx.arc(wx(fx), wz(fz), r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Дороги: кольцо и три луча A/B/C.
  ctx.strokeStyle = "rgba(176,151,102,.25)";
  ctx.lineWidth = Math.max(3, 8 * Math.min(zoom, 2));
  ctx.beginPath();
  ctx.ellipse(left + w / 2, top + h / 2, w * 0.31, h * 0.29, 0, 0, Math.PI * 2);
  ctx.stroke();
  const road = (pts: [number, number][]) => {
    ctx.beginPath();
    pts.forEach(([fx, fz], i) => {
      const x = wx(fx);
      const y = wz(fz);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };
  road([[0.15, 0.78], [0.34, 0.62], [0.5, 0.5]]);
  road([[0.5, 0.5], [0.56, 0.72], [0.52, 0.86]]);
  road([[0.5, 0.5], [0.7, 0.55], [0.86, 0.7]]);
  road([[0.5, 0.5], [0.66, 0.32], [0.74, 0.16]]);
  // Замки сторон.
  const castle = (fx: number, fz: number, color: string, label: string) => {
    const x = wx(fx);
    const y = wz(fz);
    const s = Math.max(7, 8 * Math.min(zoom, 2.5));
    ctx.fillStyle = "rgba(18,20,24,.85)";
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - s, y - s, s * 2, s * 2);
    ctx.fillStyle = color;
    for (const dx of [-1, 0, 1]) ctx.fillRect(x + dx * s * 0.62 - 1.5, y - s - 3, 3, s * 0.5);
    ctx.font = "10px Segoe UI";
    ctx.fillStyle = "rgba(230,232,238,.8)";
    ctx.fillText(label, x + s + 4, y + 3);
  };
  castle(0.84, 0.8, "#6aa0f0", "синие");
  castle(0.16, 0.2, "#f05a60", "красные");
  // Башни на дорогах.
  const tower = (fx: number, fz: number, n: string, color: string) => {
    const x = wx(fx);
    const y = wz(fz);
    const s = Math.max(3, 4 * Math.min(zoom, 2.5));
    ctx.fillStyle = color;
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
    ctx.fillStyle = "rgba(235,236,240,.85)";
    ctx.font = "9px Segoe UI";
    ctx.fillText(n, x + s + 2, y + 3);
  };
  tower(0.38, 0.68, "", "#f05a60");
  tower(0.62, 0.68, "", "#6aa0f0");
  tower(0.38, 0.37, "", "#f05a60");
  tower(0.6, 0.35, "", "#6aa0f0");
  // Крупные метки дорог.
  ctx.font = `${Math.min(56, Math.max(22, 28 * zoom))}px Georgia`;
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(226,216,184,.2)";
  ctx.fillText("A", wx(0.2), wz(0.52));
  ctx.fillText("B", wx(0.5), wz(0.5));
  ctx.fillText("C", wx(0.8), wz(0.48));
  ctx.textAlign = "start";
  ctx.restore();
}

function nearestDragon(
  t: number,
  x: number,
  z: number,
  dragons: { points: [number, number, number][] }[],
): number {
  let best = Infinity;
  for (const d of dragons) {
    // Неподвижный дракон может иметь одну точку — она годится для всего боя.
    if (d.points.length === 1) {
      best = Math.min(best, Math.hypot(d.points[0][1] - x, d.points[0][2] - z));
      continue;
    }
    for (const p of d.points) {
      if (Math.abs(p[0] - t) > 5) continue;
      best = Math.min(best, Math.hypot(p[1] - x, p[2] - z));
    }
  }
  return best;
}

function csvCell(s: string): string {
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function mapStats(
  track: { points: [number, number, number][] },
  dragons: { points: [number, number, number][] }[],
): {
  points: number;
  min: number;
  avg: number;
  in100: number;
  in300: number;
  path: number;
  maxSpeed: number;
  avgSpeed: number;
} {
  let min = Infinity;
  let sum = 0;
  let n = 0;
  let in100 = 0;
  let in300 = 0;
  let path = 0;
  let maxSpeed = 0;
  let prev: [number, number, number] | undefined;
  for (const p of track.points) {
    const d = nearestDragon(p[0], p[1], p[2], dragons);
    if (d < Infinity) {
      min = Math.min(min, d);
      sum += d;
      n++;
    }
    if (prev) {
      const dt = p[0] - prev[0];
      const step = Math.hypot(p[1] - prev[1], p[2] - prev[2]);
      if (dt > 0 && dt <= 5) {
        path += step;
        if (step < 500) maxSpeed = Math.max(maxSpeed, step / dt);
        if (d <= 100) in100 += dt;
        if (d <= 300) in300 += dt;
      }
    }
    prev = p;
  }
  const duration =
    track.points.length > 1
      ? track.points[track.points.length - 1][0] - track.points[0][0]
      : 0;
  return {
    points: track.points.length,
    min,
    avg: n ? sum / n : 0,
    in100,
    in300,
    path,
    maxSpeed,
    avgSpeed: duration > 0 ? path / duration : 0,
  };
}

function mapDistance(
  track: { points: [number, number, number][] },
  dragons: { points: [number, number, number][] }[],
): { min: number; avg: number } | undefined {
  if (!dragons.some((d) => d.points.length)) return undefined;
  let min = Infinity;
  let sum = 0;
  let n = 0;
  for (const p of track.points) {
    const best = nearestDragon(p[0], p[1], p[2], dragons);
    if (best < Infinity) {
      min = Math.min(min, best);
      sum += best;
      n++;
    }
  }
  return n ? { min, avg: sum / n } : undefined;
}

function drawDistance(
  canvas: HTMLCanvasElement,
  track: { points: [number, number, number][] },
  dragons: { points: [number, number, number][] }[],
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width, H = canvas.height, pad = 14;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#151920";
  ctx.fillRect(0, 0, W, H);
  const vals: [number, number][] = [];
  for (const p of track.points) {
    const best = nearestDragon(p[0], p[1], p[2], dragons);
    if (best < Infinity) vals.push([p[0], best]);
  }
  if (vals.length < 2) return;
  const t0 = vals[0][0], t1 = vals[vals.length - 1][0] || t0 + 1;
  const maxD = Math.max(...vals.map((v) => v[1]), 1);
  ctx.strokeStyle = "#f0ba62";
  ctx.lineWidth = 2;
  ctx.beginPath();
  vals.forEach(([t, d], i) => {
    const x = pad + ((t - t0) / (t1 - t0 || 1)) * (W - pad * 2);
    const y = H - pad - (d / maxD) * (H - pad * 2);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = "rgba(214,219,226,.6)";
  ctx.font = "11px Segoe UI";
  ctx.fillText(`0`, 2, H - 2);
  ctx.fillText(`${Math.round(maxD)}`, 2, 12);
}

async function drawZone(
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.zone || s.zoneRec !== rec.path) {
    s.zone = await zoneReport(rec.path);
    s.zoneRec = rec.path;
  }
  const r = s.zone;
  if (!s.gvg || s.gvgRec !== rec.path) {
    s.gvg = await gvgReport(rec.path);
    s.gvgRec = rec.path;
  }
  const fighters = new Set(
    s.gvg.events
      .flatMap((e) => e.dragons)
      .flatMap((d) => (d.all_players ?? d.top_players).map((p) => p.id)),
  );
  const total = r.zones.reduce((n, z) => n + z.players, 0);
  pane.innerHTML = r.zones.length
    ? `<div class="zone">${r.zones.map((z) => zoneHtml(z, fighters)).join("")}</div>`
    : `<div class="empty"><b>Зон нет</b>Позиционные отметки клиента в этой записи не найдены.</div>`;
  insp.innerHTML = `
    <h3>Монитор зоны</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${esc(rec.name)}</span>
      <span class="k">Зон</span><span class="v">${r.zones.length}</span>
      <span class="k">Игроков</span><span class="v">${total}</span>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>
    <button class="btn" data-zone-export style="width:100%;margin-top:10px">⇩ Выгрузить CSV + Markdown</button>
    <div id="zone-export-status" class="muted" style="font-size:11px;margin-top:8px;word-break:break-all"></div>`;
}

async function drawGvgAll(
  s: State,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  // Ничего не отмечено заранее: история по всем записям считается долго,
  // поэтому её запускает явная кнопка «Показать».
  if (s.gvgPick === undefined) s.gvgPick = [];
  const picked = s.gvgPick;
  list.innerHTML = recListPick(s, new Set(picked));
  if (!picked.length) {
    pane.innerHTML = `<div class="empty"><b>Записи не выбраны</b>Отметьте записи слева и нажмите «Показать».</div>`;
    insp.innerHTML = `<h3>Всё ГВГ</h3><div class="muted" style="font-size:12px">Выберите одну или несколько записей.</div>`;
    return;
  }
  const key = picked.join("|");
  if (!s.gvgAll || s.gvgAllKey !== key) {
    s.gvgAll = await gvgHistoryMany(picked);
    s.gvgAllKey = key;
  }
  const r = s.gvgAll;
  const entries =
    s.eventMode && s.gvgEventDate
      ? r.entries.filter(
          (e) => e.date === s.gvgEventDate && (!s.gvgEventPeriod || e.event === s.gvgEventPeriod),
        )
      : r.entries;
  pane.innerHTML = entries.length
    ? `<div class="gvg"><div class="gvg-session">▤ ${esc(entries[0].session_name)}</div>${entries
        .map((ev) => gvgEventHtml(ev))
        .join("")}${s.eventMode && s.gvgEventDate ? "" : gvgSummaryHtml(r.summary)}${s.eventMode && s.gvgEventDate ? "" : gvgDeathsTablesHtml(r.deaths)}</div>`
    : `<div class="empty"><b>ГВГ пока нет</b>В выбранных записях нет драконов.</div>`;
  virtualizeGvgSummary(pane);
  insp.innerHTML = `
    <h3>Всё ГВГ</h3>
    <div class="kv">
      ${s.gvgEventKey ? `<span class="k">Событие</span><span class="v">${esc(gvgEventLabel(s))}</span>` : ""}
      <span class="k">Выбрано записей</span><span class="v">${picked.length}</span>
      <span class="k">Событий</span><span class="v">${entries.length}</span>
      <span class="k">Драконов</span><span class="v">${entries.reduce((n, e) => n + e.dragons.length, 0)}</span>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>
    <div class="muted" style="font-size:12px;margin-top:6px">Одинаковые события и драконы сводятся; у игрока берётся максимальный урон, суммы не складываются.</div>
    <button class="btn no-share" data-gvg-history-export style="width:100%;margin-top:10px">⇩ Выгрузить выбранные CSV + Markdown</button>
    <button class="btn no-share" data-gvg-history-pdf style="width:100%;margin-top:6px">⇩ Общий PDF по выбранным</button>
    <div id="gvg-history-status" class="muted" style="font-size:11px;margin-top:8px;word-break:break-all"></div>`;
}

function zoneHtml(z: Zone, fighters: Set<number>): string {
  const rows = z.rows
    .map((p, i) => {
      const src = [
        p.hits > 0 ? "урон" : "",
        p.seen ? "появление" : "",
        p.chat ? "чат" : "",
        fighters.has(p.id) ? "дракон" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const when = [p.first, p.last].filter(Boolean).join("–");
      return `<tr title="${when ? "виден: " + esc(when) : ""}">
        <td>${i + 1}</td>
        <td class="nm">${esc(p.nick) || "id " + p.id}</td>
        <td class="cl">${esc(p.class)}</td>
        <td class="cl">${esc(p.guild)}</td>
        <td>${p.damage ? kk(p.damage) : "—"}</td>
        <td>${p.hits || "—"}</td>
        <td class="cl">${esc(src)}</td>
      </tr>`;
    })
    .join("");
  const dragon_fighters = z.rows.filter((p) => fighters.has(p.id)).length;
  return `<div class="zone-card">
    <div class="zone-head">
      <span class="zone-name">${esc(z.name)}</span>
      <span class="zone-time">${esc(z.from)}–${esc(z.to)} · (${z.x}, ${z.y})</span>
    </div>
    <div class="zone-chips">
      <span class="chip">игроков ${z.players}</span>
      <span class="chip">с уроном ${z.damage_players}</span>
      <span class="chip">появлений ${z.seen_players}</span>
      <span class="chip">авторов чата ${z.chat_authors}</span>
      <span class="chip">били дракона ${dragon_fighters}</span>
    </div>
    <div class="zone-scroll">
      <table class="zone-table">
        <thead><tr><th>№</th><th>Игрок</th><th>Класс</th><th>Гильдия</th><th>Урон</th><th>Попаданий</th><th>Источники</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

async function drawSearch(
  root: HTMLElement,
  s: State,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = `<div class="head"><span class="t">Поиск по базе</span></div>
    <div class="row"><div class="l1">Персонажи</div><div class="l2"><span>ник или ID</span></div></div>
    <div class="row"><div class="l1">Чат</div><div class="l2"><span>автор или текст</span></div></div>`;
  pane.innerHTML = `
    <div class="card" style="margin:0"><div class="hd"><span class="t">Поиск во всех записях</span>
      <span class="right"><span class="chip">SQLite</span></span></div>
      <div class="bd">
        <div style="display:flex;gap:8px;align-items:center">
          <input id="db-search-input" style="flex:1" placeholder="ник, ID, слово из чата…" value="${esc(s.query)}" />
          <button class="btn pri" id="db-search-go">Искать</button>
        </div>
        <div class="muted" style="font-size:11px;margin-top:6px">Ищет по персонажам и чату во всех разобранных записях.</div>
      </div>
      <div data-gridbox="search-results"></div>
    </div>`;
  const input = pane.querySelector<HTMLInputElement>("#db-search-input")!;
  const run = async () => {
    s.query = input.value.trim();
    s.searchRows = s.query ? await searchDb(s.query) : undefined;
    await drawView(root, s);
  };
  pane.querySelector("#db-search-go")?.addEventListener("click", () => void run());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void run();
  });
  if (s.searchRows) {
    mountGrid(pane, "search-results", s.searchRows.header, s.searchRows.rows, {
      onSelect: (i) => {
        const r = s.searchRows?.rows[i];
        insp.innerHTML = r
          ? `<h3>Результат</h3><div class="kv">${s.searchRows!.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
    insp.innerHTML = `<h3>Поиск</h3><div class="muted" style="font-size:12px">Найдено строк: ${s.searchRows.rows.length}.</div>`;
  } else {
    insp.innerHTML = `<h3>Поиск</h3><div class="muted" style="font-size:12px">Введите запрос и нажмите «Искать».</div>`;
  }
}

async function drawEvents(s: State, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.eventsRows) s.eventsRows = await dbEvents(2000);
  pane.innerHTML = `<div class="card" style="margin:0"><div class="hd"><span class="t">События чата</span><span class="right"><span class="chip">${s.eventsRows.rows.length}</span></span></div>
    <div data-gridbox="events"></div></div>`;
  mountGrid(pane, "events", s.eventsRows.header, s.eventsRows.rows, {
    onSelect: (i) => {
      const r = s.eventsRows?.rows[i];
      insp.innerHTML = r
        ? `<h3>Событие</h3><div class="kv">${s.eventsRows!.header
            .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
            .join("")}</div>`
        : "";
    },
  });
  insp.innerHTML = `<h3>События</h3><div class="muted" style="font-size:12px">Чат из всех записей; удары и потери подключим после разбора боя.</div>`;
}

async function drawHistory(s: State, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.historyRows) s.historyRows = await dbGuildEvents();
  if (!s.diplomacyRows) s.diplomacyRows = await dbDiplomacy();
  const ev = s.historyRows;
  const dip = s.diplomacyRows;
  pane.innerHTML = `
    <div class="card" style="margin:0"><div class="hd"><span class="t">События гильдий</span><span class="right"><span class="chip">${ev.rows.length}</span></span></div>
      ${ev.rows.length ? `<div data-gridbox="history-events"></div>` : `<div class="empty">Событий 4505 в записях нет.</div>`}</div>
    <div class="card" style="margin:0"><div class="hd"><span class="t">Дипломатия 851</span><span class="right"><span class="chip">${dip.rows.length}</span></span></div>
      ${dip.rows.length ? `<div data-gridbox="history-diplomacy"></div>` : `<div class="empty">Дипломатии 851 в записях нет.</div>`}</div>`;
  if (ev.rows.length) {
    mountGrid(pane, "history-events", ev.header, ev.rows, {
      onSelect: (i) => {
        const r = ev.rows[i];
        insp.innerHTML = r
          ? `<h3>Событие гильдии</h3><div class="kv">${ev.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
  }
  if (dip.rows.length) {
    mountGrid(pane, "history-diplomacy", dip.header, dip.rows, {
      onSelect: (i) => {
        const r = dip.rows[i];
        insp.innerHTML = r
          ? `<h3>Дипломатия</h3><div class="kv">${dip.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
  }
  insp.innerHTML = `<h3>История гильдий</h3><div class="muted" style="font-size:12px">4505 — события, 851 — дипломатия. Смысл кодов пока не доказан.</div>`;
}

async function drawAnomalies(s: State, list: HTMLElement, pane: HTMLElement, insp: HTMLElement): Promise<void> {
  list.innerHTML = recList(s);
  if (!s.anomaliesRows) s.anomaliesRows = await dbAnomalies();
  pane.innerHTML = `<div class="card" style="margin:0"><div class="hd"><span class="t">Стоит посмотреть</span><span class="right"><span class="chip">${s.anomaliesRows.rows.length}</span></span></div>
    ${s.anomaliesRows.rows.length ? `<div data-gridbox="anomalies"></div>` : `<div class="empty"><b>Аномалий нет</b>Все записи разобраны без потерь.</div>`}</div>`;
  if (s.anomaliesRows.rows.length) {
    mountGrid(pane, "anomalies", s.anomaliesRows.header, s.anomaliesRows.rows, {
      onSelect: (i) => {
        const r = s.anomaliesRows?.rows[i];
        insp.innerHTML = r
          ? `<h3>Запись</h3><div class="kv">${s.anomaliesRows!.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
  }
  insp.innerHTML = `<h3>Аномалии</h3><div class="muted" style="font-size:12px">Записи с потерями, gaps или неполным покрытием.</div>`;
}

async function drawCompare(
  root: HTMLElement,
  s: State,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = recList(s);
  if (s.compareA === undefined) s.compareA = 0;
  if (s.compareB === undefined) s.compareB = Math.min(1, s.recs.length - 1);
  const options = s.recs
    .map((r, i) => `<option value="${i}" ${i === s.compareA ? "selected" : ""}>A: ${esc(r.name)}</option>`)
    .join("");
  const optionsB = s.recs
    .map((r, i) => `<option value="${i}" ${i === s.compareB ? "selected" : ""}>B: ${esc(r.name)}</option>`)
    .join("");
  pane.innerHTML = `<div class="card" style="margin:0"><div class="hd"><span class="t">Сравнение записей</span></div>
    <div class="bd"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <select id="cmp-a" style="flex:1;min-width:180px">${options}</select>
      <select id="cmp-b" style="flex:1;min-width:180px">${optionsB}</select>
      <button class="btn pri" id="cmp-go">Сравнить</button>
    </div></div></div>
    ${s.compareRows ? `<div class="card" style="margin:0"><div class="hd"><span class="t">Размеры таблиц</span></div><div data-gridbox="compare"></div></div>` : `<div class="empty">Выберите две записи и нажмите «Сравнить».</div>`}
    ${s.compareNewRows ? `<div class="card" style="margin:0"><div class="hd"><span class="t">Что изменилось в B</span><span class="right"><span class="chip">${s.compareNewRows.rows.length}</span></span></div>${s.compareNewRows.rows.length ? `<div data-gridbox="compare-new"></div>` : `<div class="empty">Новых персонажей/гильдий и изменений полей нет.</div>`}</div>` : ""}`;
  const run = async () => {
    const a = s.recs[Number((pane.querySelector<HTMLSelectElement>("#cmp-a")!).value)];
    const b = s.recs[Number((pane.querySelector<HTMLSelectElement>("#cmp-b")!).value)];
    if (!a || !b) return;
    s.compareA = Number((pane.querySelector<HTMLSelectElement>("#cmp-a")!).value);
    s.compareB = Number((pane.querySelector<HTMLSelectElement>("#cmp-b")!).value);
    const [rows, newRows] = await Promise.all([
      dbCompare(a.path, b.path),
      dbCompareNew(a.path, b.path),
    ]);
    s.compareRows = rows;
    s.compareNewRows = newRows;
    await drawView(root, s);
  };
  pane.querySelector("#cmp-go")?.addEventListener("click", () => void run());
  if (s.compareRows) {
    mountGrid(pane, "compare", s.compareRows.header, s.compareRows.rows, {
      onSelect: (i) => {
        const r = s.compareRows?.rows[i];
        insp.innerHTML = r
          ? `<h3>Таблица</h3><div class="kv">${s.compareRows!.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
  }
  if (s.compareNewRows?.rows.length) {
    mountGrid(pane, "compare-new", s.compareNewRows.header, s.compareNewRows.rows, {
      onSelect: (i) => {
        const r = s.compareNewRows?.rows[i];
        insp.innerHTML = r
          ? `<h3>Изменение</h3><div class="kv">${s.compareNewRows!.header
              .map((h, j) => `<span class="k">${esc(h)}</span><span class="v">${esc(r[j] ?? "")}</span>`)
              .join("")}</div>`
          : "";
      },
    });
  }
  insp.innerHTML = `<h3>Сравнение</h3><div class="muted" style="font-size:12px">«Размеры таблиц» — число строк. «Что изменилось в B» — новые персонажи/гильдии в B относительно A и различающиеся поля. Отсутствие объекта в A не считается удалением: запись A могла не содержать нужных пакетов.</div>`;
}

let smileyNames: Map<string, string> | undefined;

async function loadSmileys(): Promise<void> {
  if (smileyNames) return;
  smileyNames = new Map();
  try {
    const r = await fetch("/smileys.json");
    if (!r.ok) return;
    const list = (await r.json()) as { set: number; index: number; name: string }[];
    for (const s of list) smileyNames.set(`${s.set}_${s.index}`, s.name);
  } catch {
    // без манифеста оставляем код смайла
  }
}

/** Смайлы в тексте: `2:33 — На велосипеде`. */
function smileyList(text: string): string {
  const out: string[] = [];
  for (const m of text.matchAll(/<0><(\d+):(\d+)>/g)) {
    const set = Number(m[1]);
    const index = Number(m[2]);
    const name = smileyNames?.get(`${set}_${index}`) ?? `смайл ${set}:${index}`;
    out.push(`${set}:${index} — ${name}`);
  }
  return out.join("; ");
}

function renderChat(text: string): string {
  let html = esc(text);
  html = html.replace(/&lt;0&gt;/g, "");
  html = html.replace(/&lt;(\d+):(\d+)&gt;/g, (_m, set: string, index: string) => {
    const name = smileyNames?.get(`${set}_${index}`) ?? `смайл ${set}:${index}`;
    return `<img class="smiley" src="/smileys/${set}_${index}.webp" alt="${esc(name)}" title="${esc(name)}" />`;
  });
  html = html.replace(/(https?:\/\/[^\s<>"]+)/g, (url) => {
    return `<a href="${url}" target="_blank" rel="noreferrer">${url}</a>`;
  });
  return html;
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

