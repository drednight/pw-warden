/** «Разборы»: у каждой страницы свой список слева, содержимое и карточка справа. */
import { chat, chatMany, character as dbCharacter, dbAnomalies, dbCompare, dbCompareNew, dbDamage, dbDiplomacy, dbEvents, dbGuildEvents, deleteRecording, exportRecordingBundle, pickFolder, gvgAssist, gvgDeaths, gvgExport, gvgExportMany, gvgCoverage, gvgEvents, gvgHistoryMany, gvgHistoryPdf, gvgMap, gvgMapMany, gvgPeriodPdf, gvgStructures, gvgStructuresMany, saveMapPng, saveTextFile, saveMedia, saveHtmlPdf, gvgPdf, gvgPdfCheck, gvgReport, gvgFocus, gvgFocusExport, gvgPlayers, gvgPlayersMany, gvgDuel, gvgReportMany, gvgReportManyPeriod, liveStart, liveStop, liveStatus, newInfo, newInfoExport, openFolder, recordings, recordingCheck, decodePending, reparseStale, reparseAll, cancelDecode, decodeProgress, inTauri, onDecodeDone, onIncomingChanged, onDecodeProgress, reparseRecording, saveChat, saveTable, searchDb, setRecordingExcluded, settingsGet, shareData, shareMode, table, tableMany, zoneExport, zoneReport, pickFiles, importIncomingZip } from "../api";
import liveClient from "../share/live-client.js?raw";
import type { DecodeProgress, SharePayload } from "../api";
import type { PageResult, Recording, TableData, FocusDuel, FocusPoint, FocusPeer, FocusSkill, GvgAssist, GvgDeath, GvgDeaths, GvgDragon, GvgEvent, GvgEventRef, GvgFocus, GvgHistory, GvgMap, GvgMapCell, GvgMapTrack, GvgReport, GvgSummary, GvgSummaryClan, GvgCoverageUnion, MachineTotal, NewInfo, PlayersReport, StructuresReport, Zone, ZoneReport } from "../types";
import { mountGrid } from "../components/grid";
import { deathStateAt, isGap, pointAt, prepareTrack, stillSeconds } from "./map-track";
import type { DeadState } from "./map-track";
import { bytes, esc, mskTime, num, weekLabel, weekStartOf } from "../util";

const VIEWS = [
  ["summary", "◈", "Сводка"],
  ["tables", "▦", "Таблицы"],
  ["newinfo", "✚", "Новая информация"],
  ["chat", "✉", "Чат"],
  ["damage", "⚔", "Бой"],
  ["gvg", "♞", "Драконы ГВГ"],
  ["gvg_structures", "▥", "Строения ГВГ"],
  ["gvg_map", "⌖", "Карта ГВГ"],
  ["gvg_focus", "☄", "ГВГ · по игроку"],
  ["gvg_assist", "⚑", "ГВГ · ассист"],
  ["gvg_deaths", "☠", "ГВГ · смерти"],
  ["players", "★", "Итоги игроков"],
  ["gvg_all", "♛", "Всё ГВГ"],
  ["zone", "◎", "Монитор зоны"],
  ["history", "♜", "История гильдии"],
  ["events", "≡", "События"],
  ["anomalies", "!", "Стоит посмотреть"],
  ["compare", "⇄", "Сравнение"],
  ["cats", "◇", "Владение катами"],
  ["search", "⌕", "Поиск"],
] as const;
type ViewId = (typeof VIEWS)[number][0];

interface State {
  view: ViewId;
  recs: Recording[];
  rec: number;
  gvgPick?: string[];
  /** Страница «ГВГ»: слева события (дата + окно), а не папки записей. */
  eventMode?: boolean;
  gvgEvents?: GvgEventRef[];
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
  mapSelf?: boolean;
  mapStreamsOpen?: boolean;
  mapDeaths?: boolean;
  mapDeathsHide?: boolean;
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
  playersReport?: PlayersReport;
  playersKey?: string;
  playersPeriod?: string;
  focusDuel?: FocusDuel;
  focusDuelKey?: string;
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
    case "players":
      return has("damage.csv");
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
  const gvgEventRows = opts?.gvgOnly || share ? await gvgEvents().catch(() => []) : undefined;
  const gvgIds = new Set<ViewId>([
    "gvg",
    "gvg_structures",
    "gvg_map",
    "gvg_focus",
    "gvg_assist",
    "gvg_deaths",
    "players",
    "gvg_all",
  ]);
  let views = opts?.gvgOnly ? VIEWS.filter(([id]) => gvgIds.has(id as ViewId)) : VIEWS;
  // В автономной ссылке оставляем только карту: остальные вкладки без базы бесполезны.
  if (share) views = views.filter(([id]) => id === (share.view ?? "gvg_map"));
  const initialView: ViewId = share?.view ?? (opts?.gvgOnly ? "gvg" : "summary");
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
        gvgPick: share ? share.sessions : opts?.gvgOnly ? [] : undefined,
        ...(share
          ? {
              gvgEventKey: share.date && share.event ? `${share.date}|${share.event}` : undefined,
              gvgEventDate: share.date,
              gvgEventPeriod: share.event,
              mapPeriod: share.event,
            }
          : {}),
        channel: "все",
        focus: false,
        query: "",
        myNick: settings.my_nick,
        mapStandSec: settings.map_stand_sec || 60,
        recFilter: "all",
        mapNickSize: Number(prefGet("pwmap:nick") ?? 11) || 11,
        mapTrail: prefGet("pwmap:trail") ?? "",
        mapSpeed: Number(prefGet("pwmap:speed") ?? 8) || 8,
        mapDeathsHide: prefGet("pwmap:deathhide") !== "0",
        mapDeaths: prefGet("pwmap:deaths") !== "0",
      };
      const draw = async () => {
        const cur = state.recs[state.rec];
        // Вкладки без данных у выбранной записи не показываем.
        if (!state.eventMode && cur && !viewAvailable(cur, state.view)) state.view = "summary";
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
          const fresh = await recordings();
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
        if (p.running || p.total > 0) {
          state.decodeText = decodeProgressText(p);
          const el = document.getElementById("decode-status");
          if (el) el.textContent = state.decodeText;
        }
        if (p.running) void draw();
      });
      void onDecodeProgress((p) => {
        state.decodeText = decodeProgressText(p);
        const el = document.getElementById("decode-status");
        if (el) el.textContent = state.decodeText;
      }).then((un) => decodeUnlisten.push(un));
      void onDecodeDone((msg) => {
        state.decoding = false;
        state.decodeText = msg.split("\n")[0];
        void recordings()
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
      // новую папку. Опрос остаётся запасным вариантом.
      void onIncomingChanged(() => {
        if (!state.autoRefresh) return;
        const list = root.querySelector<HTMLElement>("#an-list");
        if (!list || !list.isConnected) return;
        stopAuto();
        void autoTick(list);
      }).then((un) => decodeUnlisten.push(un));
      root.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest("input[data-pick]")) return;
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
              const fresh = await recordings();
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
        if (t.closest("[data-gvg-events-reload]")) {
          void gvgEvents()
            .then((list) => {
              state.gvgEvents = list;
              void draw();
            })
            .catch((e) => alert(String(e)));
          return;
        }
        if (t.closest("[data-reload-recs]")) {
          void recordings()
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
              const fresh = await recordings();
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
              const fresh = await recordings();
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
          if (!cur || !id) return;
          const out = document.getElementById("focus-export-status");
          if (out) out.textContent = "выгружаю…";
          void gvgFocusExport(cur.path, id, state.focusPeriod || undefined, gvgDate(state))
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
        const fp = t.closest<HTMLElement>("[data-focus-period]");
        if (fp) {
          state.focusPeriod = fp.dataset.focusPeriod || undefined;
          state.focusData = undefined;
          state.focusId = 0;
          state.focusDuel = undefined;
          void draw();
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
        const gev = t.closest<HTMLElement>("[data-gvg-event]");
        if (gev) {
          const [date, period] = (gev.dataset.gvgEvent ?? "").split("|");
          const e = state.gvgEvents?.find((x) => x.date === date && x.event === period);
          if (!e) return;
          state.gvgEventKey = `${date}|${period}`;
          state.gvgEventDate = date;
          state.gvgEventPeriod = period;
          state.gvgPick = e.sessions;
          state.rec = state.recs.findIndex((r) => r.path === e.sessions[0]);
          // Все вкладки смотрят на это же окно.
          state.mapPeriod = period;
          state.deathsPeriod = period;
          state.playersPeriod = period;
          state.focusPeriod = period;
          state.structuresPeriod = period;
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
          if (state.view === "gvg" || state.view === "gvg_map" || state.view === "gvg_structures" || state.view === "players") {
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
          state.rec = -1;
          state.gvgPick = undefined;
          dropGvgCaches(state);
          void draw();
          return;
        }
        const rw = (e.target as HTMLElement).closest<HTMLSelectElement>("[data-rec-week]");
        if (rw) {
          state.recWeek = rw.value || undefined;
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
    } else if (s.view === "gvg_assist") {
      await drawGvgAssist(s, rec, list, pane, insp);
    } else if (s.view === "gvg_deaths") {
      await drawGvgDeaths(s, rec, list, pane, insp);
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
  } else if (s.view === "gvg_all") {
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

function visibleRecs(s: State): { r: Recording; i: number }[] {
  const q = (s.recQuery ?? "").trim().toLowerCase();
  return s.recs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      if (q && !r.name.toLowerCase().includes(q)) return false;
      if (s.recWeek && weekStartOf(r.started ?? 0) !== s.recWeek) return false;
      if (s.recFilter === "mine") return !r.incoming;
      if (s.recFilter === "incoming") return !!r.incoming;
      return true;
    });
}

/** Недели, по которым есть записи, свежие сверху. */
function recWeeks(s: State): string[] {
  return [...new Set(s.recs.map((r) => weekStartOf(r.started ?? 0)).filter(Boolean))].sort().reverse();
}

/** Список ГВГ-событий для страницы «ГВГ»: дата · окно, без папок записей. */
function gvgEventList(s: State): string {
  const events = s.gvgEvents ?? [];
  const head = `<div class="head" style="flex-wrap:wrap;gap:4px">
    <span class="t">ГВГ · ${events.length}</span>
    <span class="muted" style="font-size:11px">дата · период · все источники</span>
    <span style="flex:1"></span>
    <button class="btn sm" data-gvg-events-reload title="Перечитать события из базы">Обновить</button>
  </div>`;
  if (!events.length) return `${head}<div class="empty">ГВГ в базе нет</div>`;
  return (
    head +
    events
      .map((e) => {
        const key = `${e.date}|${e.event}`;
        const on = s.gvgEventKey === key;
        const names = e.sessions_names.slice(0, 2).join(", ");
        return `<div class="row ${on ? "on" : ""}" data-gvg-event="${esc(key)}">
          <div class="l1">${esc(e.date)} · ${esc(e.event)}</div>
          <div class="l2"><span>${e.sessions.length} источн. · ${e.deaths} записей смертей</span></div>
          <div class="l2"><span class="muted" style="font-size:11px">${esc(names)}${e.sessions_names.length > 2 ? "…" : ""}</span></div>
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

function recList(s: State): string {
  if (s.eventMode) return gvgEventList(s);
  const vis = visibleRecs(s);
  return `<div class="head" style="flex-wrap:wrap;gap:4px"><span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<input data-rec-query placeholder="фильтр по имени" value="${esc(s.recQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:140px" />${recWeekSelect(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button><button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button><button class="btn sm" data-reparse-all title="Переразобрать все записи текущим парсером">Обновить все</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span></div>` +
    vis.map(({ r, i }) => `<div class="row ${i === s.rec ? "on" : ""}" data-rec="${i}">
      <div class="l1">${esc(r.name)}</div>
      <div class="l2">${recStatus(r)}<span>${bytes(r.size)}</span></div>
      ${r.started ? `<div class="l2"><span>${mskTime(r.started)} МСК</span></div>` : ""}
      ${r.error ? `<div class="l2"><span class="warn-text" title="${esc(r.error)}">${esc(r.error.length > 90 ? r.error.slice(0, 90) + "…" : r.error)}</span></div>` : ""}
    </div>`).join("");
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
}

function recListPick(s: State, picked: Set<string>): string {
  if (s.eventMode) return gvgEventList(s);
  const vis = visibleRecs(s);
  return `<div class="head" style="flex-wrap:wrap;gap:4px">
      <span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<input data-rec-query placeholder="фильтр по имени" value="${esc(s.recQuery ?? "")}" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:140px" />${recWeekSelect(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button><button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button><button class="btn sm" data-reparse-all title="Переразобрать все записи текущим парсером">Обновить все</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span>
    </div>
    <div class="head" style="flex-wrap:wrap;gap:4px">
      <span class="chip" id="pick-count">${picked.size}</span>
      <button class="btn sm" data-pick-all>Все</button>
      <button class="btn sm" data-pick-none>Снять</button>
      <button class="btn sm pri" data-pick-show>Показать</button>
    </div>` +
    vis.map(({ r, i }) => `<div class="row ${i === s.rec ? "on" : ""}" data-rec="${i}">
      <div class="l1"><input type="checkbox" data-pick="${i}" ${picked.has(r.path) ? "checked" : ""} /> ${esc(r.name)}</div>
      <div class="l2">${recStatus(r)}<span>${bytes(r.size)}</span></div>
      ${r.started ? `<div class="l2"><span>${mskTime(r.started)} МСК</span></div>` : ""}
      ${r.error ? `<div class="l2"><span class="warn-text" title="${esc(r.error)}">${esc(r.error.length > 90 ? r.error.slice(0, 90) + "…" : r.error)}</span></div>` : ""}
    </div>`).join("");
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
  pane.innerHTML = dragons
    ? `<div class="gvg">${shownEvents.map(gvgEventHtml).join("")}${cov ? gvgCoverageHtml(cov) : ""}${s.eventMode && s.gvgEventDate ? "" : gvgSummaryHtml(r.summary)}</div>`
    : `<div class="empty"><b>ГВГ в выбранных записях нет</b>Дракон определяется по потолочному урону 100 000 по одной цели. Если урон не разобран, проверьте экран «Бой».</div>`;
  insp.innerHTML = `
    <h3>Драконы ГВГ</h3>
    <div class="kv">
      ${s.gvgEventKey ? `<span class="k">Событие</span><span class="v">${esc(s.gvgEventDate ?? "")} · ${esc(s.gvgEventPeriod ?? "")}</span>` : ""}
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
    <button class="btn" data-gvg-export style="width:100%">⇩ Выгрузить CSV + Markdown</button>
    ${picked.length === 1 ? `<button class="btn" data-gvg-pdf style="width:100%;margin-top:6px">⇩ Собрать PDF-разбор</button>` : ""}
    ${shownEvents
      .map(
        (ev) =>
          `<button class="btn" data-gvg-period-pdf="${esc(ev.event)}" style="width:100%;margin-top:6px">⇩ Полный PDF · ГВГ ${esc(ev.event)}</button>`,
      )
      .join("")}
    <div id="gvg-pdf-check" class="muted" style="font-size:11px;margin-top:4px"></div>
    <div id="gvg-export-status" class="muted" style="font-size:11px;margin-top:8px;word-break:break-all"></div>
    <div class="muted" style="font-size:11px;margin-top:8px">Папка: <code>Данные\\отчёты\\ГВГ\\${picked.length === 1 ? esc(singleRec?.name ?? "") : "объединённый"}</code></div>`;
  if (picked.length === 1) {
    void gvgPdfCheck().then((st) => {
      const el = document.getElementById("gvg-pdf-check");
      if (!el) return;
      el.textContent = st.ready ? "PDF: точный скрипт готов" : "PDF: HTML-резерв — " + st.detail;
      el.className = st.ready ? "ok-text" : "warn-text";
    });
  }
}

const GVG_COLORS: Record<string, string> = {
  Eternals: "#ff7a70",
  Aura: "#5aa9ff",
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
        <span class="nm">${esc(sk.name)}</span>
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
      <div class="gvg-sum-scroll">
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

/** Разбор ГВГ вокруг выбранного персонажа. */
async function drawGvgFocus(
  root: HTMLElement,
  s: State,
  rec: Recording,
  list: HTMLElement,
  pane: HTMLElement,
  insp: HTMLElement,
): Promise<void> {
  list.innerHTML = recList(s);
  const period = s.focusPeriod ?? "";
  const focusKey = `${rec.path}|${period}|${gvgDate(s) ?? ""}`;
  if (s.focusRec !== focusKey) {
    s.focusData = undefined;
    s.focusId = 0;
    s.focusRec = focusKey;
    s.focusDuel = undefined;
    s.focusDuelKey = undefined;
  }
  if (!s.focusData) s.focusData = await gvgFocus(rec.path, s.focusId ?? 0, period || undefined, gvgDate(s));
  const f = s.focusData;
  if (period && f.periods.length && !f.periods.includes(period)) {
    s.focusPeriod = "";
    s.focusRec = undefined;
    return drawGvgFocus(root, s, rec, list, pane, insp);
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
  const periodBtn = (p: string, label: string) =>
    `<button class="btn sm ${period === p ? "pri" : ""}" data-focus-period="${p}">${label}</button>`;
  const periodButtons = [
    periodBtn("", "Всё"),
    ...f.periods.map((p) => periodBtn(p, `ГВГ ${p}`)),
  ].join("");
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Фокус ГВГ</span><span class="right"><span class="chip" id="focus-count">${peersList().length}${
        peersList().length === f.players.length ? "" : ` из ${f.players.length}`
      } участников</span></span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <span class="muted" style="font-size:11px">Период:</span>
          ${periodButtons}
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="muted" style="font-size:11px">Смотреть от лица:</span>
          <input id="focus-filter" value="${esc(s.focusQuery ?? "")}" placeholder="фильтр: ник, гильдия, класс" style="flex:1;min-width:180px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px" />
          <select id="focus-select" style="flex:1;min-width:220px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">
            <option value="0">— выберите персонажа —</option>${options}
          </select>
          <button class="btn sm" data-focus-export ${f.id ? "" : "disabled"} title="Сохранить разбор в CSV и Markdown">⇩ Выгрузить</button>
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
             <div class="tile w"><div class="k">Урон по нему</div><div class="v">${num(f.total_in)}</div><div class="s">${f.hits_in} ударов</div></div>
             <div class="tile t"><div class="k">Урон от него</div><div class="v">${num(f.total_out)}</div><div class="s">${f.hits_out} ударов</div></div>
             <div class="tile"><div class="k">Осадная машина</div><div class="v">${spanDur(f.machine_seconds ?? 0)}</div><div class="s">подхвачено ${f.machine_count ?? 0} раз · время владения</div></div>
             <div class="tile"><div class="k">Бафы / дебафы</div><div class="v">—</div><div class="s">пока не разбираются</div></div>
           </div>
           <div class="card"><div class="hd"><span class="t">Урон по времени · ${esc(f.nick || "#" + f.id)}</span>
             <span class="right"><span class="chip" style="color:#f87171">■ били его</span><span class="chip" style="color:#6aa0f0">■ бил он</span></span></div>
             <div class="bd">${focusChart(f.timeline)}</div></div>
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
           <div style="display:flex;flex-direction:column;gap:10px">
             <div class="card"><div class="hd"><span class="t">Навыки по нему</span></div><div data-gridbox="focus-in-skills"></div></div>
             <div class="card"><div class="hd"><span class="t">Его навыки</span></div><div data-gridbox="focus-out-skills"></div></div>
           </div>`
        : `<div class="empty"><b>Персонаж не выбран</b>Выберите участника записи в списке выше.</div>`
    }`;
  const sel = pane.querySelector<HTMLSelectElement>("#focus-select");
  if (sel) {
    sel.onchange = () => {
      s.focusId = Number(sel.value) || 0;
      s.focusData = undefined;
      s.focusDuel = undefined;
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
      onSelect: (i) => {
        const peer = peers[i];
        if (!peer) return;
        const key = `${rec.path}|${f.id}|${peer.peer.id}|${period}|${gvgDate(s) ?? ""}`;
        if (s.focusDuelKey === key) {
          s.focusDuelKey = undefined;
          s.focusDuel = undefined;
          void drawView(root, s);
          return;
        }
        void gvgDuel(rec.path, f.id, peer.peer.id, period || undefined, gvgDate(s))
          .then((d) => {
            s.focusDuel = d;
            s.focusDuelKey = key;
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
      const rows = s.focusDuel.hits.map((h) => [
        h.time,
        h.skill,
        num(h.damage),
        h.outgoing ? "я → он" : "он → я",
      ]);
      mountGrid(pane, "focus-duel", ["Время", "Навык", "Урон", "Кто"], rows, {
        title: `Обмен ударами · ${who} · ${per}`,
        rowClass: (i) => (s.focusDuel?.hits[i]?.outgoing ? "hit-out" : "hit-in"),
      });
    }
    const skillRows = (list: FocusSkill[]) =>
      list.map((k) => [k.name, String(k.hits), num(k.damage), k.share.toFixed(1) + "%"]);
    mountGrid(pane, "focus-in-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.incoming_skills), {
      title: `Фокус ГВГ · ${who} · ${per} · входящие навыки`,
    });
    mountGrid(pane, "focus-out-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.outgoing_skills), {
      title: `Фокус ГВГ · ${who} · ${per} · исходящие навыки`,
    });
  }
  insp.innerHTML = `
    <h3>${f.id ? esc(f.nick || "#" + f.id) : "Фокус ГВГ"}</h3>
    ${
      f.id
        ? `<div class="kv">
             <span class="k">ID</span><span class="v">${f.id}</span>
             <span class="k">Класс</span><span class="v">${esc(f.class) || "—"}</span>
             <span class="k">Гильдия</span><span class="v">${esc(f.guild) || "—"}</span>
             <span class="k">Период</span><span class="v">${period ? esc(period) : "всё ГВГ"}</span>
             <span class="k">Запись</span><span class="v">${esc(rec.name)}</span>
           </div>`
        : `<div class="muted" style="font-size:12px">Выберите персонажа, чтобы увидеть, кто его бил и кого бил он.</div>`
    }
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(f.note)}</div>`;
}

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
  const period = s.structuresPeriod ?? "";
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
  if (period && r.periods.length && !r.periods.includes(period)) {
    s.structuresPeriod = "";
    s.structuresKey = undefined;
    return drawStructures(s, rec, list, pane, insp);
  }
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
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ...r.periods.map((p) => [p, p] as [string, string]),
  ];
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
      <span class="muted" style="font-size:11px">Период:</span>
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-st-period="${p}">${label}</button>`,
        )
        .join("")}
      <span style="flex:1"></span>
      <span class="muted" style="font-size:11px">Клан (фильтр):</span>
      <select id="st-clan" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        <option value="all" ${clan === "all" ? "selected" : ""}>все</option>
        ${clanOptions
          .map((g) => `<option value="${esc(g)}" ${clan === g ? "selected" : ""}>${esc(g)}</option>`)
          .join("")}
      </select>
      <button class="btn sm" id="st-pdf" title="PDF без графика: итоги и списки">PDF без графика</button>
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
  insp.innerHTML = `
    <h3>Строения ГВГ</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Линий</span><span class="v">${r.series.length}</span>
      <span class="k">Игроков в машинах</span><span class="v">${r.machine_totals.length}</span>
      <span class="k">Машин уничтожено</span><span class="v">${r.losses.reduce((n, l) => n + l.count, 0)}</span>
      <span class="k">Использований чертежа</span><span class="v">${r.controls.length}</span>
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
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
  const canvas = pane.querySelector<HTMLCanvasElement>("#st-chart")!;
  let view = s.stView;
  const drawChart = () => drawStructuresCanvas(canvas, r, view);
  drawChart();
  pane.querySelectorAll<HTMLElement>("[data-st-period]").forEach((b) => {
    b.onclick = () => {
      s.structuresPeriod = b.dataset.stPeriod || "";
      s.structuresKey = undefined;
      s.stView = undefined;
      void s.redraw?.();
    };
  });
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
            `<tr><td>${i + 1}</td><td>${esc(x.nick)}</td><td>${esc(x.guild) || "—"}</td><td>${spanDur(x.seconds)}</td><td>${x.windows}</td><td>${x.machines}</td><td>${esc(x.kind)}</td></tr>`,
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
      <table><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Владение</th><th>Подхватов</th><th>Машин</th><th>Машина</th></tr></thead><tbody>${totalRows || `<tr><td colspan="7">нет данных</td></tr>`}</tbody></table>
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
  list.innerHTML = recList(s);
  if (s.assistData && s.assistData.session !== rec.path) {
    s.assistId = 0;
    s.assistClass = undefined;
    s.assistClan = undefined;
  }
  const selectedId = s.assistId ?? 0;
  const key = `${rec.path}|${selectedId}`;
  if (s.assistKey !== key) {
    s.assistKey = key;
    s.assistData = await gvgAssist(rec.path, selectedId ? String(selectedId) : "");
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
        <td>${kdFmt(p.kills, p.deaths)}</td>
        <td>${p.kills + p.deaths}</td>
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
        <table class="gvg-table"><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Убийств</th><th>Смертей</th><th>K/D</th><th>Всего</th></tr></thead><tbody>${playerRows}</tbody></table>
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
  const period = s.deathsPeriod ?? "";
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
  const opt = (vals: string[], cur: string, allLabel: string) =>
    `<option value="">${allLabel}</option>` +
    vals.map((v) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("");
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ...(d?.periods ?? []).map((p) => [p, p] as [string, string]),
  ];
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="muted" style="font-size:11px">Период:</span>
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-deaths-period="${p}">${label}</button>`,
        )
        .join("")}
      <span style="flex:1"></span>
      <span class="chip">${rows.length}${rows.length === all.length ? "" : ` из ${all.length}`} смертей</span>
      <button class="btn sm" id="deaths-csv">⇩ CSV лог</button>
      <button class="btn sm" id="deaths-summary-csv">⇩ CSV итоги</button>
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
      ["Время", "Жертва", "Класс", "Клан", "Убийца", "Класс убийцы", "Клан убийцы", "Координаты"],
      rows.map((x) => [
        x.time_text,
        x.victim_nick || "#" + x.victim,
        x.victim_class,
        x.victim_clan,
        x.killer_nick || (x.killer ? "#" + x.killer : "—"),
        x.killer_class,
        x.killer_clan,
        x.x != null && x.z != null ? `${x.x.toFixed(0)}, ${x.z.toFixed(0)}` : "—",
      ]),
      {
        rowClass: (i) => (rows[i]?.victim_clan === "Eternals" ? "hit-out" : "hit-in"),
      },
    );
  };
  drawGrid();
  const reload = () => {
    s.deathsKey = undefined;
    void drawGvgDeaths(s, rec, list, pane, insp);
  };
  pane.querySelectorAll<HTMLElement>("[data-deaths-period]").forEach((b) => {
    b.onclick = () => {
      s.deathsPeriod = b.dataset.deathsPeriod || "";
      s.deathsClass = undefined;
      s.deathsClan = undefined;
      s.deathsPlayer = undefined;
      reload();
    };
  });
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
        "Время;Жертва;ID жертвы;Класс жертвы;Клан жертвы;Убийца;ID убийцы;Класс убийцы;Клан убийцы;X;Z",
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
      lines.push("№;Игрок;ID;Класс;Клан;Убийств;Смертей;K/D;Всего");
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
            kdFmt(p.kills, p.deaths),
            p.kills + p.deaths,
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
      <span class="k">Период</span><span class="v">${period ? esc(period) : "всё ГВГ"}</span>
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
  const period = s.playersPeriod ?? "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (!s.playersReport || s.playersKey !== key) {
    s.playersReport =
      picked.length > 1
        ? await gvgPlayersMany(picked, period || undefined, gvgDate(s))
        : await gvgPlayers(rec.path, period || undefined, gvgDate(s));
    s.playersKey = key;
  }
  const r = s.playersReport;
  if (period && r.periods.length && !r.periods.includes(period)) {
    s.playersPeriod = "";
    s.playersKey = undefined;
    return drawPlayers(s, rec, list, pane, insp);
  }
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ...r.periods.map((p) => [p, p] as [string, string]),
  ];
    const rows = r.players.map((p) => [
      p.nick,
      p.class,
      p.guild,
      num(p.damage_out),
      num(p.damage_in),
      String(p.kills),
      String(p.deaths),
      kdFmt(p.kills, p.deaths),
      String(Math.round(p.machine_seconds)),
      String(p.machine_windows),
    ]);
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="muted" style="font-size:11px">Период:</span>
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-players-period="${p}">${label}</button>`,
        )
        .join("")}
      <span style="flex:1"></span>
      <span class="chip">${r.players.length} игроков</span>
    </div>
    <div class="muted" style="font-size:11px;margin-bottom:6px">Несколько записей: отметьте их слева и нажмите «Показать» — урон и машины объединятся по максимуму, без двойного счёта.</div>
    <div class="card" style="margin:0"><div data-gridbox="players-grid"></div></div>
    <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(r.note)}</div>`;
  mountGrid(
    pane,
    "players-grid",
    ["Персонаж", "Класс", "Клан", "Итоговый урон", "Полученный урон", "Убил", "Умер", "K/D", "Машина, с", "Подхватов"],
    rows,
    {
      sortColumns: {
        3: (x) => Number((x[3] || "").replace(/\s/g, "")) || 0,
        4: (x) => Number((x[4] || "").replace(/\s/g, "")) || 0,
        7: (x) => Number(x[7]) || 0,
        8: (x) => Number((x[8] || "").replace(/\s/g, "")) || 0,
        9: (x) => Number((x[9] || "").replace(/\s/g, "")) || 0,
      },
    },
  );
  pane.querySelectorAll<HTMLElement>("[data-players-period]").forEach((b) => {
    b.onclick = () => {
      s.playersPeriod = b.dataset.playersPeriod || "";
      s.playersKey = undefined;
      void s.redraw?.();
    };
  });
  insp.innerHTML = `
    <h3>Итоги игроков</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${picked.length > 1 ? `объединённый · ${picked.length}` : esc(rec.name)}</span>
      <span class="k">Период</span><span class="v">${period ? esc(period) : "всё ГВГ"}</span>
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
        `<tr><td>${i + 1}</td><td>${esc(x.nick)}</td><td>${esc(x.guild) || "—"}</td><td><b>${spanDur(x.seconds)}</b></td><td>${x.windows}</td><td>${x.machines}</td><td>${esc(x.kind)}</td></tr>`,
    )
    .join("");
  return `<table class="gvg-table"><thead><tr><th>№</th><th>Игрок</th><th>Клан</th><th>Владение</th><th>Подхватов</th><th>Машин</th><th>Машина</th></tr></thead><tbody>${rows}</tbody></table>`;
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
    const a = Math.max(tMin, it.spawn ?? it.start);
    const b = Math.min(tMax, it.win ?? it.end);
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
    const kill = it.win ?? it.end;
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
  const period = s.mapPeriod ?? "";
  const key = `${picked.join("|")}|${period}|${gvgDate(s) ?? ""}`;
  if (!s.mapData || s.mapKey !== key) {
    s.mapData =
      picked.length > 1
        ? await gvgMapMany(picked, period, gvgDate(s))
        : await gvgMap(rec.path, period, gvgDate(s));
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
  const m = s.mapData;
  if (s.mapHp) {
    const skey = `${rec.path}|${period}|${gvgDate(s) ?? ""}`;
    if (!s.mapStructures || s.mapStructuresKey !== skey) {
      try {
        s.mapStructures = await gvgStructures(rec.path, period, gvgDate(s));
        s.mapStructuresKey = skey;
      } catch {
        s.mapStructures = undefined;
      }
    }
  }
  // Период мог остаться от другой записи: если в этой его нет — назад ко «всё ГВГ».
  if (period && m.periods.length && !m.periods.includes(period)) {
    s.mapPeriod = "";
    s.mapKey = undefined;
    return drawMap(s, rec, list, pane, insp);
  }
  if (!m.points) {
    pane.innerHTML = `<div class="empty"><b>Позиций нет</b>${esc(m.note || "В записи нет координат X/Z.")}
      <div class="muted" style="margin-top:6px;font-size:12px">Если запись разобрана старой версией, нажмите «Переразобрать старые» в списке записей.</div></div>`;
    insp.innerHTML = `<h3>Карта ГВГ</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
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
  // Черепки не прячутся вместе с треком: «Никого» + смерти = только смерти.
  const relevantDeaths = (m.deaths ?? []).filter((d) => {
    if (!guildMatch(d.victim_clan)) return false;
    if (classFilter.size && !classFilter.has(d.victim_class)) return false;
    if (nickQuery && !(d.victim_nick || "").toLowerCase().includes(nickQuery)) return false;
    return true;
  });
  const visibleDeaths = showDeaths ? relevantDeaths : [];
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
  const view: GvgMap = {
    ...m,
    tracks: visible,
    machines: s.mapMachines === false ? [] : m.machines,
    self_tracks: s.mapSelf === false ? [] : m.self_tracks ?? [],
    deaths: relevantDeaths,
    heat: mapHeat(visible, m),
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
  // Наблюдатели не входят в диапазон: их выключение не должно двигать ползунок.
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
    const a = i.spawn ?? i.start;
    const b = i.win ?? i.end;
    if (a < tMin) tMin = a;
    if (b > tMax) tMax = b;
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
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ...m.periods.map((p) => [p, p] as [string, string]),
  ];
  const interval = (i: { spawn?: number | null; start: number; win?: number | null; end: number }) => {
    const a = Math.max(tMin, i.spawn ?? i.start);
    const b = Math.min(tMax, i.win ?? i.end);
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
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Как читать карту</span></div>
      <div class="bd" style="font-size:12px;line-height:1.55;display:flex;flex-direction:column;gap:3px">
        <div><b>Линии</b> — следы игроков: <b style="color:#6aa0f0">●</b> Eternals, <b style="color:#f05a60">●</b> Aura, <b style="color:#8a93a0">●</b> другие. <b style="color:#f0ba62">━</b> дракон, пунктир с квадратом — осадная машина.</div>
        <div><b>Тепло</b> — где чаще стояли и проходили: чем ярче участок, тем больше там времени.</div>
        <div><b>Выбери игрока</b> — останется только его трек: цвет участка покажет скорость (белый → красный = быстрее), а под картой появится график расстояния до дракона.</div>
        <div><b>Ползунок</b> — срез карты на выбранную секунду; кнопка ▶ проигрывает бой, рядом выбирается скорость. Время считается от входа в зону ГВГ (00:00), время МСК — в подсказках.</div>
        <div><b>Приблизить</b> — колесо мыши над картой; тяни мышью, чтобы сдвинуть; двойной клик сбрасывает масштаб.</div>
        <div><b>Галочки игроков</b> — убери лишних, чтобы на карте остались только нужные треки и подписи; черепки смертей остаются.</div>
        <div><b>Стоит на месте</b> — позиция фиксируется, через 15 с метка становится серой, через ${s.mapStandSec ?? 60} с игрок исчезает с карты вместе с ником (время настраивается в «Настройках»).</div>
        <div><b>☠ Ник</b> — игрок мёртв в этой точке (по логу смертей); мёртвые не показываются стоящими.</div>
        <div><b>HP строений</b> — полосы HP башен и кристаллов обеих сторон на выбранное время.</div>
        <div><b>Наблюдатели</b> — зелёные линии с квадратом: перемещения собственных персонажей по потокам объединённой записи; список с уроном и числом игроков ниже карты.</div>
        <div><b>A / B / C</b> — дороги; <b>1–4</b> — столбы телепортации. Чёрные стрелки — старт сторон, чёрные круги — респаун драконов.</div>
        <div><b>Только зона ГВГ</b> — точки до входа в локацию и после выхода скрыты, поэтому карта не растягивается на километры.</div>
        <div><b>Живая ссылка</b> — локальный сервер на этой машине: другие устройства открывают адрес и видят ту же карту; время и зарисовки общие.</div>
        <div class="muted">Подложка — схема локации (дороги A/B/C, замки, башни); положение треков точное.</div>
      </div>
    </div>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="muted" style="font-size:11px">Период:</span>
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-map-period="${p}">${label}</button>`,
        )
        .join("")}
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
      <button class="btn sm ${classFilter.size === 0 ? "pri" : ""}" data-map-class-all="1">Все классы</button>
      ${classOptions
        .map(
          (c) =>
            `<button class="btn sm ${classFilter.has(c) ? "pri" : ""}" data-map-class="${esc(c)}">${esc(c)}</button>`,
        )
        .join("")}
      <button class="btn sm ${s.mapMachines !== false ? "pri" : ""}" data-map-machines="1" title="Показывать треки осадных машин">Машины: ${s.mapMachines !== false ? "вкл" : "выкл"}</button>
      <button class="btn sm ${s.mapSelf !== false ? "pri" : ""}" data-map-self="1" title="Показывать перемещения наблюдателей (свои треки по потокам)">Наблюдатели: ${s.mapSelf !== false ? "вкл" : "выкл"}</button>
      <button class="btn sm ${showDeaths ? "pri" : ""}" id="map-deaths" title="Показывать черепки смертей игроков">☠ Смерти: ${showDeaths ? "вкл" : "выкл"}</button>
      <button class="btn sm ${hideRevived ? "pri" : ""}" id="map-deaths-live" title="Прятать черепок, когда игрок снова появился в зоне">☠ до появления: ${hideRevived ? "вкл" : "выкл"}</button>
      <label class="muted" style="font-size:11px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="map-hp" ${s.mapHp ? "checked" : ""}/> HP строений</label>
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
      <select id="map-nick-size" title="Размер подписей игроков на карте" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px;font-size:12px">
        ${[9, 10, 11, 12, 14, 16, 18]
          .map((v) => `<option value="${v}" ${(s.mapNickSize ?? 11) === v ? "selected" : ""}>${v}px</option>`)
          .join("")}
      </select>
      <button class="btn sm" id="map-reset" title="Сбросить приближение">Сброс</button>
      <span class="muted" id="map-zoom-label" style="font-size:11px">×1</span>
      <span style="flex:1"></span>
      <button class="btn sm" id="map-png" title="Сохранить карту в PNG">Сохранить PNG</button>
      <button class="btn sm" id="map-csv" title="Экспорт дистанций и времени у дракона">Сохранить CSV</button>
      <button class="btn sm" id="map-video" title="Записать текущую карту в короткое видео WebM">Видео</button>
      ${shareMode() ? "" : `<button class="btn sm" id="map-share" title="Собрать автономный HTML со встроенными данными карты">Поделиться…</button><button class="btn sm" id="map-live" title="Поднять локальный сервер и раздать живую ссылку на эту карту">Живая ссылка…</button><button class="btn sm" id="map-live-stop" title="Остановить живую ссылку">Стоп</button>`}
      <span id="map-png-status" class="muted" style="font-size:11px"></span>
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
      <canvas id="gvg-map" width="960" height="620" style="display:block;width:100%;height:auto"></canvas>
      <div class="muted" style="position:absolute;left:10px;bottom:8px;font-size:11px;background:rgba(0,0,0,.45);padding:2px 6px;border-radius:6px">колесо — приблизить · перетащить — сдвинуть · двойной клик — сброс</div>
    </div>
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
    ${
      (m.observers ?? []).length
        ? `<details class="card" id="map-streams" ${s.mapStreamsOpen !== false ? "open" : ""} style="margin-top:8px">
             <summary style="cursor:pointer;font-size:12px;padding:7px 9px">Наблюдатели / потоки: ${m.observers!.length}</summary>
             <div class="muted" style="font-size:11px;margin:0 9px 6px">Свои треки каждого клиента в объединённой записи. Нажми на строку, чтобы выделить его персонажа на карте.</div>
             <div style="padding:0 9px 8px">
               ${m.observers!
                 .map(
                   (o) =>
                     `<div class="file" style="cursor:pointer" data-map-pick="${o.wid}">
                        <span style="color:#5cc896">●</span>
                        <span class="nm">поток ${o.stream} · ${esc(o.nick)}${o.guild ? ` · ${esc(o.guild)}` : ""}</span>
                        <span class="sz" title="урон / удары / сообщения / точек / игроков в потоке">${o.damage} · ${o.hits} · ${o.chat} · ${o.points} · ${o.players}</span>
                      </div>`,
                 )
                 .join("")}
             </div>
           </details>`
        : ""
    }
    <div class="muted" style="font-size:12px;margin-top:8px;display:flex;gap:14px;flex-wrap:wrap">
      <span><b style="color:#6aa0f0">━</b> Eternals</span>
      <span><b style="color:#f05a60">━</b> Aura</span>
      <span><b style="color:#8a93a0">━</b> другие</span>
      <span><b style="color:#f0ba62">━</b> дракон</span>
      <span><b style="color:#5cc896">━</b> свой персонаж наблюдателя</span>
      <span><b>☠</b> смерть игрока (${visibleDeaths.length})</span>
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
      <span class="k">Наблюдателей</span><span class="v">${m.observers?.length ?? 0}</span>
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
  const hitboxes: { x: number; y: number; id: number; nick: string }[] = [];
  const drawAt = (v = s.mapTime ?? cutoff) => {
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
      structures: s.mapStructures,
      showHp: s.mapHp,
      labelFont: s.mapNickSize ?? 11,
      hideRevivedDeaths: hideRevived,
      deathHideAt,
      hitboxes,
    });
  };
  const apply = () => {
    s.mapZoom = zoom;
    s.mapPanX = panX;
    s.mapPanY = panY;
    if (zoomLabel) zoomLabel.textContent = "×" + zoom.toFixed(1).replace(/\.0$/, "");
    drawAt();
  };
  drawAt(cutoff);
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
  const mapClick = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const my = ((e.clientY - rect.top) / rect.height) * canvas.height;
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
  pane.querySelectorAll<HTMLElement>("[data-map-period]").forEach((b) => {
    b.onclick = () => {
      s.mapPeriod = b.dataset.mapPeriod || "";
      s.mapKey = undefined;
      s.mapHidden = new Set();
      s.mapZoom = 1;
      s.mapPanX = 0;
      s.mapPanY = 0;
      void s.redraw?.();
    };
  });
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
  pane.querySelector<HTMLElement>("[data-map-self]")!.onclick = () => {
    s.mapSelf = s.mapSelf === false;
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
  const streamsBox = pane.querySelector<HTMLDetailsElement>("#map-streams");
  if (streamsBox) {
    streamsBox.ontoggle = () => {
      s.mapStreamsOpen = streamsBox.open;
    };
  }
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
      if ((m.observers ?? []).length) {
        lines.push("");
        lines.push("Поток;WID;Ник;Гильдия;Точки своего трека;Игроков в потоке;Удары;Урон;Сообщений;Первая точка;Последняя точка");
        for (const o of m.observers ?? []) {
          lines.push(
            [
              String(o.stream),
              String(o.wid),
              o.nick,
              o.guild,
              String(o.points),
              String(o.players),
              String(o.hits),
              String(o.damage),
              String(o.chat),
              o.first,
              o.last,
            ]
              .map(csvCell)
              .join(";"),
          );
        }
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
      const html = await buildShareHtml(s, rec, m, picked, period);
      const path = await saveTextFile(html, `${rec.name} — карта ГВГ`, "html");
      if (status) status.textContent = path ? "HTML: " + path : "отменено";
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  });
  pane.querySelector<HTMLElement>("#map-live")?.addEventListener("click", async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    try {
      if (status) status.textContent = "поднимаю живую ссылку…";
      const html = await buildShareHtml(s, rec, m, picked, period, true);
      const url = await liveStart(html, rec.name);
      if (status) {
        status.innerHTML = `живая ссылка: <code>${esc(url)}</code>`;
        try {
          await navigator.clipboard.writeText(url);
          status.textContent += " (скопировано)";
        } catch {
          /* буфер обмена может быть запрещён */
        }
      }
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  });
  pane.querySelector<HTMLElement>("#map-live-stop")?.addEventListener("click", async () => {
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    try {
      const msg = await liveStop();
      if (status) status.textContent = msg;
    } catch (e) {
      if (status) status.textContent = String(e);
    }
  });
  void liveStatus().then((url) => {
    if (!url) return;
    const status = pane.querySelector<HTMLElement>("#map-png-status");
    if (status) status.innerHTML = `живая ссылка: <code>${esc(url)}</code>`;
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
  m: GvgMap,
  picked: string[],
  period: string,
  live = false,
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
  const structures =
    s.mapStructures ??
    (await gvgStructures(rec.path, period, gvgDate(s)).catch(() => null));
  const date = s.gvgEventDate ?? "";
  const event = period || s.gvgEventPeriod || "";
  const events = (s.gvgEvents ?? []).filter((e) => !date || e.date === date).slice(0, 1);
  const ref =
    events[0] ??
    ({ date, event, sessions: picked, sessions_names: [rec.name], deaths: 0 } as GvgEventRef);
  const payload: SharePayload = {
    view: "gvg_map",
    date: date || undefined,
    event: event || undefined,
    sessions: picked,
    recordings: [rec],
    settings: { my_nick: s.myNick, auto_decode: false, map_stand_sec: s.mapStandSec ?? 60 },
    gvgEvents: [ref],
    map: m,
    structures,
  };
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");
  // Внутри <script> последовательность </script> недопустима.
  const code = js.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PW Warden · карта ГВГ · ${esc(rec.name)}</title><style>${css.join("\n")}
.nav{display:none!important}.statusbar{display:none!important}.body{display:block!important}.main{width:100%!important}
</style></head><body><div id="app"></div>
<script>window.__PW_SHARE__=${json};location.hash="#/gvg";</script>
<script type="module">${code}</script>${live ? `<script>${liveClient}</script>` : ""}</body></html>`;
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
};
mapBg.src = "gvg-map.jpg";

function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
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
  /** Размер подписей игроков, px. */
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
  drawMapBackground(ctx, m, px, pz, zoom);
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
  for (const t of m.tracks) trackById.set(t.id, t);
  const deadStates = new Map<number, DeadState>();
  if (cutoff != null) {
    for (const [victim, list] of deathsByVictim) {
      const tr = trackById.get(victim);
      const prep = tr ? prepareTrack(tr.points) : undefined;
      const state = deathStateAt(prep?.points ?? [], list, cutoff);
      if (state) deadStates.set(victim, state);
    }
  }
  // Треки игроков: фоном. Сначала активные — им и достанутся подписи.
  for (const t of [...m.tracks].sort((a, b) => b.points.length - a.points.length)) {
    if (selected && t.id === selected.id) continue;
    const prep = prepareTrack(t.points);
    const dead = deadStates.get(t.id);
    const still = cutoff == null || dead ? 0 : stillSeconds(prep, cutoff);
    if (!dead && cutoff != null && still >= standSec) continue;
    const limit = dead ? dead.death.time : cutoff;
    const pts = upto(prep.points, limit);
    if (!pts.length) continue;
    const cur = cutoff == null || dead ? undefined : pointAt(prep.points, cutoff);
    if (cur) pts.push([cutoff!, cur.x, cur.z]);
    if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
    const grey = !dead && still >= 15;
    const color = grey ? "#8a93a0" : guildColor(t.guild);
    ctx.strokeStyle = color + (dead ? "66" : "55");
    ctx.lineWidth = Math.min(3, 0.8 + zoom * 0.35);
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
  // Осадные машины: пунктир и квадрат, чтобы не путать с игроками.
  for (const t of m.machines) {
    const prep = prepareTrack(t.points);
    const still = cutoff == null ? 0 : stillSeconds(prep, cutoff);
    if (cutoff != null && still >= standSec) continue;
    const pts = upto(prep.points);
    if (!pts.length) continue;
    const cur = cutoff == null ? undefined : pointAt(prep.points, cutoff);
    if (cur) pts.push([cutoff!, cur.x, cur.z]);
    if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
    const grey = still >= 15;
    const color = grey ? "#8a93a0" : guildColor(t.guild);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    strokeTrack(pts);
    ctx.restore();
    const last = pts[pts.length - 1];
    if (last) {
      ctx.fillStyle = color;
      const x = px(last[1]), z = pz(last[2]);
      ctx.fillRect(x - 2.5, z - 2.5, 5, 5);
      ctx.fillStyle = "rgba(214,219,226,.8)";
      ctx.font = "10px Segoe UI";
      ctx.fillText(t.nick, x + 6, z + 3);
    }
  }
  // Свои персонажи наблюдателей: отдельный зелёный слой с квадратной меткой.
  for (const t of m.self_tracks ?? []) {
    const prep = prepareTrack(t.points);
    const still = cutoff == null ? 0 : stillSeconds(prep, cutoff);
    if (cutoff != null && still >= standSec) continue;
    const pts = upto(prep.points);
    if (!pts.length) continue;
    const cur = cutoff == null ? undefined : pointAt(prep.points, cutoff);
    if (cur) pts.push([cutoff!, cur.x, cur.z]);
    if (trailSec === 0 && pts.length > 1) pts.splice(0, pts.length - 1);
    const color = "#5cc896";
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.min(4, 2 + zoom * 0.4);
    strokeTrack(pts);
    ctx.restore();
    const last = pts[pts.length - 1];
    if (last) {
      const x = px(last[1]), z = pz(last[2]);
      ctx.fillStyle = color;
      ctx.fillRect(x - 3, z - 3, 6, 6);
      ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 3, z - 3, 6, 6);
      if (labels) {
        ctx.font = "10px Segoe UI";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(10,12,16,.8)";
        ctx.strokeText(t.nick, x + 6, z + 3);
        ctx.fillStyle = color;
        ctx.fillText(t.nick, x + 6, z + 3);
      }
    }
  }
  // Выбранный игрок.
  const cur = selected ? m.tracks.find((t) => t.id === selected.id) : undefined;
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
        opts.hitboxes?.push({ x, y: z, id: cur.id, nick: cur.nick });
      }
    }
  }
  if (labels) {
    const order = [...m.tracks].sort((a, b) => b.points.length - a.points.length);
    for (const t of order) {
      if (selected && t.id === selected.id) continue;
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
  // Смерти: черепок с ником поверх треков; мёртвый игрок не рисуется как живой.
  const deathList = m.deaths ?? [];
  for (let di = 0; di < deathList.length; di++) {
    const d = deathList[di];
    if (cutoff != null && d.time > cutoff) continue;
    if (opts.showDeaths === false) continue;
    // Игрок уже снова появился в зоне: черепок больше не держим.
    if (opts.hideRevivedDeaths && cutoff != null && cutoff >= (opts.deathHideAt?.[di] ?? Infinity)) {
      continue;
    }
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
    ctx.font = "13px Segoe UI Symbol, Segoe UI";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#f2f5fa";
    ctx.fillText("☠", x, z + 1);
    ctx.restore();
    const selectedDeath = !!selected && d.victim === selected.id;
    if (currentDead || zoom >= 1.55 || selectedDeath) {
      ctx.font = "10px Segoe UI";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const base = d.victim_nick || `#${d.victim}`;
      const label = zoom >= 1.55 || selectedDeath ? `☠ ${base} · ${d.time_text}` : `☠ ${base}`;
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = currentDead ? "rgba(8,10,14,.88)" : "rgba(8,10,14,.78)";
      ctx.fillRect(x + 9, z - 11, tw + 8, 14);
      ctx.fillStyle = currentDead ? "#f2d0d0" : "#f0b4b4";
      ctx.fillText(label, x + 12, z);
    }
  }
  ctx.fillStyle = "rgba(214,219,226,.65)";
  ctx.font = "12px Segoe UI";
  ctx.fillText(`X ${m.min_x.toFixed(0)}`, pad, H - 8);
  ctx.fillText(`X ${m.max_x.toFixed(0)}`, W - pad - 60, H - 8);
  ctx.fillText(`Z ${m.max_z.toFixed(0)}`, 4, pad + 10);
  ctx.fillText(`Z ${m.min_z.toFixed(0)}`, 4, H - pad);
  if (opts.showHp && opts.structures) {
    drawHpPanel(ctx, opts.structures, now, pad, W);
  }
}

/** Полосы HP строений обеих сторон поверх карты. */
function drawHpPanel(
  ctx: CanvasRenderingContext2D,
  r: StructuresReport,
  cutoff: number,
  pad: number,
  W: number,
): void {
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
  if (!rows.length) return;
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
}

/// Схема локации: дороги A/B/C, замки и башни. Приближается и сдвигается
/// вместе с треками, поэтому служит подложкой, а не отдельной картинкой.
function drawMapBackground(
  ctx: CanvasRenderingContext2D,
  m: GvgMap,
  px: (x: number) => number,
  pz: (z: number) => number,
  zoom: number,
): void {
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const rectX0 = px(m.min_x);
  const rectX1 = px(m.max_x);
  const rectY0 = pz(m.max_z);
  const rectY1 = pz(m.min_z);
  const left = Math.min(rectX0, rectX1);
  const top = Math.min(rectY0, rectY1);
  const w = Math.abs(rectX1 - rectX0);
  const h = Math.abs(rectY1 - rectY0);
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
  insp.innerHTML = `
    <h3>Всё ГВГ</h3>
    <div class="kv">
      ${s.gvgEventKey ? `<span class="k">Событие</span><span class="v">${esc(s.gvgEventDate ?? "")} · ${esc(s.gvgEventPeriod ?? "")}</span>` : ""}
      <span class="k">Выбрано записей</span><span class="v">${picked.length}</span>
      <span class="k">Событий</span><span class="v">${entries.length}</span>
      <span class="k">Драконов</span><span class="v">${entries.reduce((n, e) => n + e.dragons.length, 0)}</span>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">${esc(r.note)}</div>
    <div class="muted" style="font-size:12px;margin-top:6px">Одинаковые события и драконы сводятся; у игрока берётся максимальный урон, суммы не складываются.</div>
    <button class="btn" data-gvg-history-export style="width:100%;margin-top:10px">⇩ Выгрузить выбранные CSV + Markdown</button>
    <button class="btn" data-gvg-history-pdf style="width:100%;margin-top:6px">⇩ Общий PDF по выбранным</button>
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

