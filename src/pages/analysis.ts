/** «Разборы»: у каждой страницы свой список слева, содержимое и карточка справа. */
import { chat, chatMany, character as dbCharacter, dbAnomalies, dbCompare, dbCompareNew, dbDamage, dbDiplomacy, dbEvents, dbGuildEvents, exportRecordingBundle, pickFolder, gvgExport, gvgExportMany, gvgCoverage, gvgHistoryMany, gvgHistoryPdf, gvgMap, gvgStructures, saveMapPng, saveTextFile, gvgPdf, gvgPdfCheck, gvgReport, gvgFocus, gvgFocusExport, gvgDuel, gvgReportMany, newInfo, newInfoExport, openFolder, recordings, recordingCheck, decodePending, reparseStale, cancelDecode, decodeProgress, inTauri, onDecodeDone, onIncomingChanged, onDecodeProgress, reparseRecording, saveChat, saveTable, searchDb, setRecordingExcluded, settingsGet, table, tableMany, zoneExport, zoneReport, pickFiles, importIncomingZip } from "../api";
import type { DecodeProgress } from "../api";
import type { PageResult, Recording, TableData, FocusDuel, FocusPoint, FocusPeer, FocusSkill, GvgDragon, GvgEvent, GvgFocus, GvgHistory, GvgMap, GvgReport, GvgSummary, GvgSummaryClan, GvgCoverageUnion, NewInfo, StructuresReport, Zone, ZoneReport } from "../types";
import { mountGrid } from "../components/grid";
import { bytes, esc, mskTime, num } from "../util";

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
  mapTime?: number;
  mapTimer?: number;
  redraw?: () => Promise<void>;
  gvgAll?: GvgHistory;
  gvgAllKey?: string;
  focusData?: GvgFocus;
  focusRec?: string;
  focusId?: number;
  focusPeriod?: string;
  focusDuel?: FocusDuel;
  focusDuelKey?: string;
  newInfo?: NewInfo;
  newInfoRec?: string;
  newTab?: string;
  newFilters?: Record<string, Record<number, string>>;
  newCompareRows?: TableData;
  newCompareKey?: string;
  newCompareWith?: string;
  recFilter: "all" | "mine" | "incoming";
  autoRefresh?: boolean;
  decoding?: boolean;
  decodeText?: string;
  zone?: ZoneReport;
  zoneRec?: string;
}

let decodeUnlisten: (() => void)[] = [];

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

export async function renderAnalysis(): Promise<PageResult> {
  decodeUnlisten.forEach((un) => un());
  decodeUnlisten = [];
  const recs = await recordings();
  const settings = await settingsGet();
  return {
    html: `
      <div class="title-row"><h1>Разборы</h1><span class="sub">записи, таблицы, чат и отчёты</span><span style="flex:1"></span><button data-focus title="Скрыть боковые панели">⇔ во всю ширину</button></div>
      <div class="tabs" id="an-tabs">${VIEWS.map(
        ([id, ic, title], i) =>
          `<button data-view="${id}" class="${i === 0 ? "on" : ""}">${ic} ${title}</button>`,
      ).join("")}</div>
      <div class="ws">
        <aside class="list" id="an-list"></aside>
        <div class="pane" id="an-pane"></div>
        <aside class="inspector" id="an-insp"></aside>
      </div>`,
    mount: (root) => {
      const state: State = { view: "summary", recs, rec: 0, channel: "все", focus: false, query: "", myNick: settings.my_nick, recFilter: "all" };
      const draw = async () => {
        root.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => {
          b.classList.toggle("on", b.dataset.view === state.view);
        });
        await drawView(root, state);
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
            state.rec = i >= 0 ? i : 0;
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
              state.rec = i >= 0 ? i : 0;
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
        if (t.closest("[data-reload-recs]")) {
          void recordings()
            .then(async (fresh) => {
              state.recs.splice(0, state.recs.length, ...fresh);
              const vis = visibleRecs(state);
              if (!vis.some((x) => x.i === state.rec) && vis.length) state.rec = vis[0].i;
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
          if (!vis.some((x) => x.i === state.rec) && vis.length) state.rec = vis[0].i;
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
              state.rec = i >= 0 ? i : 0;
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
          void gvgFocusExport(cur.path, id, state.focusPeriod || undefined)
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
        const rec = t.closest<HTMLElement>("[data-rec]");
        if (rec) {
          state.rec = Number(rec.dataset.rec);
          if (state.view === "gvg") {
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
  if (!rec) {
    list.innerHTML = `<div class="empty">записей нет</div>`;
    pane.innerHTML = "";
    insp.innerHTML = "";
    return;
  }
  if (s.view === "tables") {
    await drawTables(s, rec, list, pane, insp);
  } else if (s.view === "newinfo") {
    await drawNewInfo(s, rec, list, pane, insp);
  } else if (s.view === "chat") {
    await drawChat(s, rec, list, pane, insp);
  } else if (s.view === "damage") {
    await drawDamage(s, list, pane, insp);
  } else if (s.view === "gvg") {
    await drawGvg(s, rec, list, pane, insp);
  } else if (s.view === "gvg_structures") {
    await drawStructures(s, rec, list, pane, insp);
  } else if (s.view === "gvg_map") {
    await drawMap(s, rec, list, pane, insp);
  } else if (s.view === "gvg_focus") {
    await drawGvgFocus(root, s, rec, list, pane, insp);
  } else if (s.view === "cats") {
    await drawCats(s, rec, list, pane, insp);
  } else if (s.view === "gvg_all") {
    await drawGvgAll(s, list, pane, insp);
  } else if (s.view === "zone") {
    await drawZone(s, rec, list, pane, insp);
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
  } else if (s.view === "summary") {
    drawSummary(s, rec, list, pane, insp);
  } else {
    drawSimple(s, rec, list, pane, insp);
  }
}

function visibleRecs(s: State): { r: Recording; i: number }[] {
  return s.recs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      if (s.recFilter === "mine") return !r.incoming;
      if (s.recFilter === "incoming") return !!r.incoming;
      return true;
    });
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
  const vis = visibleRecs(s);
  return `<div class="head" style="flex-wrap:wrap;gap:4px"><span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button><button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span></div>` +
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
  const vis = visibleRecs(s);
  return `<div class="head" style="flex-wrap:wrap;gap:4px">
      <span class="t">Записи · ${vis.length}</span>${recFilterButtons(s)}<button class="btn sm ${s.autoRefresh ? "pri" : ""}" data-auto-recs title="Проверять новые записи и расшифровывать присланные каждые 10 секунд">Авто</button><button class="btn sm" data-import-zip title="Распаковать присланный ZIP в Присланные">ZIP</button><button class="btn sm" data-export-pcap title="Скопировать pcap всех видимых записей и ключи в папку «Данные-записи»">pcap</button><button class="btn sm" data-decode-pending title="Расшифровать все записи с pcap без разбора">Расшифровать</button><button class="btn sm" data-reparse-stale title="Переразобрать записи, сделанные старой версией парсера">Переразобрать старые</button>${s.decoding ? `<button class="btn sm danger" data-cancel-decode>Стоп</button>` : ""}<button class="btn sm" data-reload-recs title="Перечитать папки записей">Обновить</button><span id="decode-status" class="muted" style="font-size:12px">${esc(s.decodeText ?? "")}</span>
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
      <span class="k">Таблиц</span><span class="v">${rec.tables.length}</span></div>`;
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
  rec: Recording,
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
  const key = picked.join("|");
  if (!s.gvg || s.gvgRec !== key) {
    s.gvg = picked.length === 1 ? await gvgReport(picked[0]) : await gvgReportMany(picked);
    s.gvgRec = key;
  }
  const r = s.gvg;
  if (!s.gvgCoverage || s.gvgCoverageKey !== key) {
    s.gvgCoverage = await gvgCoverage(picked);
    s.gvgCoverageKey = key;
  }
  const cov = s.gvgCoverage;
  const singleRec = picked.length === 1 ? s.recs.find((x) => x.path === picked[0]) : undefined;
  const dragons = r.events.reduce((n, e) => n + e.dragons.length, 0);
  const players = r.summary.clans.reduce((n, c) => n + c.rows.length, 0);
  pane.innerHTML = dragons
    ? `<div class="gvg">${r.events.map(gvgEventHtml).join("")}${cov ? gvgCoverageHtml(cov) : ""}${gvgSummaryHtml(r.summary)}</div>`
    : `<div class="empty"><b>ГВГ в выбранных записях нет</b>Дракон определяется по потолочному урону 100 000 по одной цели. Если урон не разобран, проверьте экран «Бой».</div>`;
  insp.innerHTML = `
    <h3>Драконы ГВГ</h3>
    <div class="kv">
      <span class="k">Записей</span><span class="v">${picked.length}</span>
      <span class="k">Драконов</span><span class="v">${dragons}</span>
      <span class="k">Событий</span><span class="v">${r.events.length}</span>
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
  const pad = 26;
  const max = Math.max(1, ...points.map((p) => Math.max(p.incoming, p.outgoing)));
  const bw = (w - pad * 2) / points.length;
  const half = Math.max(1, bw / 2 - 0.5);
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
        ? `<text x="${(pad + i * bw).toFixed(1)}" y="${h - 8}" fill="#9ea6b0" font-size="9">${chartTime(p.t)}</text>`
        : "",
    )
    .join("");
  return `<svg viewBox="0 0 ${w} ${h}" class="focuschart" preserveAspectRatio="none">
    ${bars}<line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#3a3f47"/>${labels}</svg>`;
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
  const focusKey = `${rec.path}|${period}`;
  if (s.focusRec !== focusKey) {
    s.focusData = undefined;
    s.focusId = 0;
    s.focusRec = focusKey;
    s.focusDuel = undefined;
    s.focusDuelKey = undefined;
  }
  if (!s.focusData) s.focusData = await gvgFocus(rec.path, s.focusId ?? 0, period || undefined);
  const f = s.focusData;
  const options = f.players
    .map(
      (p) =>
        `<option value="${p.id}"${p.id === f.id ? " selected" : ""}>${esc(p.nick || "#" + p.id)}${
          p.class ? " · " + esc(p.class) : ""
        }${p.guild ? " · " + esc(p.guild) : ""}</option>`,
    )
    .join("");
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
    "—",
    x.peer.top_skill,
  ]);
  const periodBtn = (p: string, label: string) =>
    `<button class="btn sm ${period === p ? "pri" : ""}" data-focus-period="${p}">${label}</button>`;
  pane.innerHTML = `
    <div class="card" style="margin:0 0 10px">
      <div class="hd"><span class="t">Фокус ГВГ</span><span class="right"><span class="chip">${f.players.length} участников</span></span></div>
      <div class="bd" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <span class="muted" style="font-size:11px">Период:</span>
          ${periodBtn("", "Всё")}${periodBtn("20:00", "ГВГ 20:00")}${periodBtn("22:00", "ГВГ 22:00")}
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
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
             <div class="tile w"><div class="k">Умер</div><div class="v">—</div><div class="s">смерти пока не разбираются</div></div>
             <div class="tile t"><div class="k">Убил</div><div class="v">—</div><div class="s">убийства пока не разбираются</div></div>
             <div class="tile w"><div class="k">Урон по нему</div><div class="v">${num(f.total_in)}</div><div class="s">${f.hits_in} ударов</div></div>
             <div class="tile t"><div class="k">Урон от него</div><div class="v">${num(f.total_out)}</div><div class="s">${f.hits_out} ударов</div></div>
             <div class="tile"><div class="k">Владение катой</div><div class="v">${spanDur(f.machine_seconds ?? 0)}</div><div class="s">${f.machine_count ?? 0} посадок · осадная машина</div></div>
             <div class="tile"><div class="k">Бафы / дебафы</div><div class="v">—</div><div class="s">пока не разбираются</div></div>
           </div>
           <div class="card"><div class="hd"><span class="t">Урон по времени · ${esc(f.nick || "#" + f.id)}</span>
             <span class="right"><span class="chip" style="color:#f87171">■ били его</span><span class="chip" style="color:#6aa0f0">■ бил он</span></span></div>
             <div class="bd">${focusChart(f.timeline)}</div></div>
           <div class="card"><div class="hd"><span class="t">Игроки · ${peers.length}</span>
             <span class="right"><span class="chip" style="color:#6aa0f0">■ мой урон</span><span class="chip" style="color:#f87171">■ его урон</span></span></div>
             <div data-gridbox="focus-peers"></div>
             <div class="foot"><span>Клик по игроку — его удары по времени. Убийства и смерти пока не разбираются.</span></div></div>
           ${
             s.focusDuel
               ? `<div class="card"><div class="hd"><span class="t">Обмен ударами · ${esc(s.focusDuel.a_nick || "#" + s.focusDuel.a)} против ${esc(s.focusDuel.b_nick || "#" + s.focusDuel.b)}</span>
                    <span class="right"><span class="chip" style="color:#6aa0f0">мой ${num(s.focusDuel.a_damage)}</span><span class="chip" style="color:#f87171">его ${num(s.focusDuel.b_damage)}</span></span></div>
                  <div data-gridbox="focus-duel"></div>
                  ${s.focusDuel.note ? `<div class="foot"><span>${esc(s.focusDuel.note)}</span></div>` : ""}</div>`
               : ""
           }
           <div class="duo">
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
  if (f.id) {
    mountGrid(pane, "focus-peers", ["Персонаж", "Класс", "Гильдия", "Мой урон", "Его урон", "В машине", "Убил/умер", "Топ навык"], peerGridRows, {
      onSelect: (i) => {
        const peer = peers[i];
        if (!peer) return;
        const key = `${rec.path}|${f.id}|${peer.peer.id}|${period}`;
        if (s.focusDuelKey === key) {
          s.focusDuelKey = undefined;
          s.focusDuel = undefined;
          void drawView(root, s);
          return;
        }
        void gvgDuel(rec.path, f.id, peer.peer.id, period || undefined)
          .then((d) => {
            s.focusDuel = d;
            s.focusDuelKey = key;
            void drawView(root, s);
          })
          .catch((e) => alert(String(e)));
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
        rowClass: (i) => (s.focusDuel?.hits[i]?.outgoing ? "hit-out" : "hit-in"),
      });
    }
    const skillRows = (list: FocusSkill[]) =>
      list.map((k) => [k.name, String(k.hits), num(k.damage), k.share.toFixed(1) + "%"]);
    mountGrid(pane, "focus-in-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.incoming_skills));
    mountGrid(pane, "focus-out-skills", ["Навык", "Ударов", "Урон", "Доля"], skillRows(f.outgoing_skills));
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
  list.innerHTML = recList(s);
  const period = s.structuresPeriod ?? "";
  const key = `${rec.path}|${period}`;
  if (!s.structures || s.structuresKey !== key) {
    s.structures = await gvgStructures(rec.path, period);
    s.structuresKey = key;
  }
  const r = s.structures;
  if (!r.series.length) {
    pane.innerHTML = `<div class="empty"><b>Строений нет</b>${esc(r.note)}</div>`;
    insp.innerHTML = `<h3>Строения ГВГ</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ["20:00", "20:00"],
    ["22:00", "22:00"],
  ];
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-st-period="${p}">${label}</button>`,
        )
        .join("")}
    </div>
    <div style="background:#11141a;border:1px solid var(--border);border-radius:10px;overflow:hidden">
      <canvas id="st-chart" width="960" height="440" style="display:block;width:100%;height:auto"></canvas>
    </div>
    <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12px">
      ${r.series
        .map(
          (x) =>
            `<span><b style="color:${x.color}">━</b> ${esc(x.label)} · ${fmtHp(x.points[x.points.length - 1]?.v ?? 0)}</span>`,
        )
        .join("")}
    </div>
    <div style="margin-top:12px;font-size:12px;color:var(--muted)">Осадные машины — кто управлял:</div>
    <div style="margin-top:4px;max-height:220px;overflow:auto">
      ${machineRows(r)}
    </div>
    <div style="margin-top:12px;font-size:12px;color:var(--muted)">Использование Чертежа осадной машины:</div>
    <div style="margin-top:4px;max-height:180px;overflow:auto">
      ${controlRows(r)}
    </div>
    <div style="margin-top:12px;font-size:12px;color:var(--muted)">Уничтожение машин (системный чат):</div>
    <div style="margin-top:4px;max-height:160px;overflow:auto">
      ${lossRows(r)}
    </div>
    <div style="margin-top:12px;font-size:12px;color:var(--muted)">Игроки, державшие строение целью (косвенный признак):</div>
    <div style="margin-top:4px;max-height:200px;overflow:auto">
      ${machineUsageRows(r)}
    </div>
    <div style="margin-top:12px;font-size:12px;color:var(--muted)">Удары осадных машин по строениям:</div>
    <div style="margin-top:4px;max-height:220px;overflow:auto">
      ${
        r.attacks.length
          ? r.attacks
              .map(
                (h) =>
                  `<div class="file"><span>⚔</span><span class="nm">${mapClock(h.t)} · ${esc(h.nick)}${h.guild ? ` · ${esc(h.guild)}` : ""} → ${esc(h.kind)}</span><span class="sz">${hex(h.structure)}</span></div>`,
              )
              .join("")
          : r.machine_hits.length
            ? r.machine_hits
                .map(
                  (h) =>
                    `<div class="file"><span>⚔</span><span class="nm">${mapClock(h.t)} · ${esc(h.nick)}${h.guild ? ` · ${esc(h.guild)}` : ""}</span><span class="sz">${num(h.damage)}</span></div>`,
                )
                .join("")
            : `<div class="muted" style="font-size:12px">ударов по строениям не найдено</div>`
      }
    </div>`;
  insp.innerHTML = `
    <h3>Строения ГВГ</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${esc(rec.name)}</span>
      <span class="k">Линий</span><span class="v">${r.series.length}</span>
      <span class="k">Ударов по строениям</span><span class="v">${r.attacks.length || r.machine_hits.length}</span>
      <span class="k">Игроков в машинах</span><span class="v">${new Set(r.machines.map((u) => u.player)).size || new Set(r.usage.map((u) => u.player)).size}</span>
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
  drawStructuresCanvas(canvas, r);
  pane.querySelectorAll<HTMLElement>("[data-st-period]").forEach((b) => {
    b.onclick = () => {
      s.structuresPeriod = b.dataset.stPeriod || "";
      s.structuresKey = undefined;
      void s.redraw?.();
    };
  });
}

function hex(n: number): string {
  return "0x" + n.toString(16);
}

function fmtHp(v: number): string {
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)} млн` : String(v);
}

function spanDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return m ? `${m} мин ${s % 60} с` : `${s} с`;
}

function controlRows(r: StructuresReport): string {
  if (!r.controls.length) {
    return `<div class="muted" style="font-size:12px">использований чертежа не найдено</div>`;
  }
  return r.controls
    .slice(0, 60)
    .map(
      (c) =>
        `<div class="file"><span>📜</span><span class="nm">${mapClock(c.t)} · ${esc(c.nick)}${c.guild ? ` · ${esc(c.guild)}` : ""}</span><span class="sz">${hex(c.machine)} · ${c.cooldown} мс</span></div>`,
    )
    .join("");
}

function lossRows(r: StructuresReport): string {
  if (!r.losses.length) {
    return `<div class="muted" style="font-size:12px">сообщений об уничтожении машин нет</div>`;
  }
  return r.losses
    .slice(0, 60)
    .map(
      (l) =>
        `<div class="file"><span>💥</span><span class="nm">${mapClock(l.t)} · машины ${esc(l.side)}</span><span class="sz">${l.count > 1 ? `×${l.count}` : ""}</span></div>`,
    )
    .join("");
}

function machineRows(r: StructuresReport): string {
  if (!r.machines.length) {
    return `<div class="muted" style="font-size:12px">привязок к машинам не найдено</div>`;
  }
  return r.machines
    .slice(0, 80)
    .map(
      (u) =>
        `<div class="file"><span>⚙</span><span class="nm">${mapClock(u.start)}–${mapClock(u.end)} · ${esc(u.nick)}${u.guild ? ` · ${esc(u.guild)}` : ""} → ${esc(u.kind)}</span><span class="sz">${hex(u.machine)} · ${spanDur(u.end - u.start)}</span></div>`,
    )
    .join("");
}

function machineUsageRows(r: StructuresReport): string {
  if (!r.usage.length) {
    return `<div class="muted" style="font-size:12px">целей-строений у игроков не найдено</div>`;
  }
  const by = new Map<number, { nick: string; guild: string; total: number; count: number; first: number; last: number; kind: string }>();
  for (const u of r.usage) {
    const d = Math.max(0, u.end - u.start);
    const cur = by.get(u.player);
    if (cur) {
      cur.total += d;
      cur.count += 1;
      cur.first = Math.min(cur.first, u.start);
      cur.last = Math.max(cur.last, u.end);
      if (u.end >= cur.last) cur.kind = u.kind;
    } else {
      by.set(u.player, { nick: u.nick, guild: u.guild, total: d, count: 1, first: u.start, last: u.end, kind: u.kind });
    }
  }
  return [...by.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, 40)
    .map(
      (u) =>
        `<div class="file"><span>⚙</span><span class="nm">${esc(u.nick)}${u.guild ? ` · ${esc(u.guild)}` : ""} → ${esc(u.kind)}</span><span class="sz">${spanDur(u.total)}${u.count > 1 ? ` · ${u.count}×` : ""}</span></div>`,
    )
    .join("");
}

function drawStructuresCanvas(canvas: HTMLCanvasElement, r: StructuresReport): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width, H = canvas.height, padL = 62, padR = 18, padT = 18, padB = 34;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#11141a";
  ctx.fillRect(0, 0, W, H);
  let tMin = Infinity, tMax = -Infinity, vMax = 1;
  for (const s of r.series) {
    for (const p of s.points) {
      tMin = Math.min(tMin, p.t);
      tMax = Math.max(tMax, p.t);
      vMax = Math.max(vMax, p.v);
    }
  }
  if (!Number.isFinite(tMin)) return;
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
    ctx.fillText(`${Math.round(v / 1e6)} млн`, 4, y + 4);
  }
  ctx.fillText(mapClock(tMin), padL, H - 8);
  const endLabel = mapClock(tMax);
  ctx.fillText(endLabel, W - padR - ctx.measureText(endLabel).width, H - 8);
  for (const s of r.series) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash(s.label.includes("Кристалл") ? [7, 5] : []);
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
  list.innerHTML = recList(s);
  const period = s.mapPeriod ?? "";
  const key = `${rec.path}|${period}`;
  if (!s.mapData || s.mapKey !== key) {
    s.mapData = await gvgMap(rec.path, period);
    s.mapKey = key;
    s.mapPlayer = undefined;
  }
  const m = s.mapData;
  if (!m.points) {
    pane.innerHTML = `<div class="empty"><b>Позиций нет</b>${esc(m.note || "В записи нет координат X/Z.")}</div>`;
    insp.innerHTML = `<h3>Карта ГВГ</h3><div class="muted" style="font-size:12px">${esc(rec.name)}</div>`;
    return;
  }
  const guildFilter = s.mapGuild ?? "all";
  const visible = m.tracks.filter((t) => {
    const g = t.guild.trim().toLowerCase();
    if (guildFilter === "eternals") return g === "eternals";
    if (guildFilter === "aura") return g === "aura";
    if (guildFilter === "other") return g !== "eternals" && g !== "aura";
    return true;
  });
  const view: GvgMap =
    guildFilter === "all" && s.mapMachines !== false
      ? m
      : { ...m, tracks: visible, machines: s.mapMachines === false ? [] : m.machines };
  const dragonsForDist = s.mapDragon
    ? m.dragons.filter((d) => d.id === s.mapDragon)
    : m.dragons;
  if (s.mapTimer) {
    window.clearInterval(s.mapTimer);
    s.mapTimer = undefined;
  }
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const t of [...m.tracks, ...m.dragons, ...m.machines]) {
    for (const p of t.points) {
      if (p[0] < tMin) tMin = p[0];
      if (p[0] > tMax) tMax = p[0];
    }
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) {
    tMin = 0;
    tMax = 1;
  }
  if (s.mapTime === undefined || s.mapTime < tMin || s.mapTime > tMax) s.mapTime = tMax;
  const cutoff = s.mapTime;
  const selected = visible.find((t) => t.id === s.mapPlayer);
  const dist = selected ? mapDistance(selected, dragonsForDist) : undefined;
  const selStats = selected ? mapStats(selected, dragonsForDist) : undefined;
  const stats = visible
    .map((t) => ({ t, s: mapStats(t, dragonsForDist) }))
    .sort((a, b) => (a.s.avg || Infinity) - (b.s.avg || Infinity));
  const closest = stats.filter((x) => x.s.avg > 0).slice(0, 8);
  const periods: [string, string][] = [
    ["", "всё ГВГ"],
    ["20:00", "20:00"],
    ["22:00", "22:00"],
  ];
  pane.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      ${periods
        .map(
          ([p, label]) =>
            `<button class="btn sm ${period === p ? "pri" : ""}" data-map-period="${p}">${label}</button>`,
        )
        .join("")}
      <span style="flex:1"></span>
      <select id="map-player" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px">
        <option value="">все игроки</option>
        ${visible
          .map(
            (t) =>
              `<option value="${t.id}" ${t.id === s.mapPlayer ? "selected" : ""}>${esc(t.nick)}${t.guild ? ` · ${esc(t.guild)}` : ""}</option>`,
          )
          .join("")}
      </select>
      <select id="map-dragon" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px">
        <option value="">все драконы</option>
        ${m.dragons
          .map(
            (d) =>
              `<option value="${d.id}" ${d.id === s.mapDragon ? "selected" : ""}>${esc(d.nick)}</option>`,
          )
          .join("")}
      </select>
      <button class="btn sm" id="map-png" title="Сохранить карту в PNG">PNG</button>
      <button class="btn sm" id="map-csv" title="Экспорт дистанций и времени у дракона">CSV</button>
      <span id="map-png-status" class="muted" style="font-size:11px"></span>
    </div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px">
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
      <button class="btn sm ${s.mapMachines !== false ? "pri" : ""}" data-map-machines="1" title="Показать треки осадных машин">Машины</button>
    </div>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
      <button class="btn sm" id="map-play" title="Проиграть бой">▶</button>
      <input id="map-time" type="range" min="${Math.floor(tMin)}" max="${Math.ceil(tMax)}" step="1" value="${Math.floor(cutoff)}" style="flex:1;min-width:160px;accent-color:#6aa0f0" />
      <span id="map-time-label" class="muted" style="font-size:12px;min-width:64px;text-align:right">${mapClock(cutoff)}</span>
    </div>
    <div style="position:relative;background:#11141a;border:1px solid var(--border);border-radius:10px;overflow:hidden">
      <canvas id="gvg-map" width="960" height="620" style="display:block;width:100%;height:auto"></canvas>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px;display:flex;gap:14px;flex-wrap:wrap">
      <span><b style="color:#6aa0f0">━</b> Eternals</span>
      <span><b style="color:#f05a60">━</b> Aura</span>
      <span><b style="color:#8a93a0">━</b> другие</span>
      <span><b style="color:#f0ba62">━</b> дракон</span>
      <span>${esc(m.note)}</span>
    </div>
    ${
      selected
        ? `<div style="margin-top:8px;background:var(--card);border:1px solid var(--border);border-radius:10px;padding:8px 10px">
             <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px">
               <b>${esc(selected.nick)}</b>
               <span>${esc(selected.guild || "гильдия неизвестна")}</span>
               <span>точек: ${selected.points.length}</span>
               ${dist ? `<span>до дракона: мин <b>${dist.min.toFixed(1)}</b>, средняя <b>${dist.avg.toFixed(1)}</b></span>` : ""}
               ${selStats ? `<span>в радиусе 100: <b>${selStats.in100.toFixed(0)} с</b> · 300: <b>${selStats.in300.toFixed(0)} с</b></span>` : ""}
               ${selStats ? `<span>путь: <b>${selStats.path.toFixed(0)}</b> · макс. скорость: <b>${selStats.maxSpeed.toFixed(1)}</b></span>` : ""}
               <span class="muted">белый → оранжевый → красный = быстрее</span>
             </div>
             <canvas id="map-dist" width="960" height="100" style="display:block;width:100%;height:auto;margin-top:6px"></canvas>
           </div>`
        : `<div class="muted" style="font-size:12px;margin-top:8px">Выбери игрока — покажу его трек и дистанцию до дракона по времени.</div>`
    }`;
  insp.innerHTML = `
    <h3>Карта ГВГ</h3>
    <div class="kv">
      <span class="k">Запись</span><span class="v">${esc(rec.name)}</span>
      <span class="k">Точек</span><span class="v">${m.points}</span>
      <span class="k">Игроков</span><span class="v">${visible.length}${guildFilter === "all" ? "" : ` из ${m.players}`}</span>
      <span class="k">Драконов</span><span class="v">${m.dragons.length}</span>
      <span class="k">Машин</span><span class="v">${m.machines.length}</span>
    </div>
    <div class="muted" style="font-size:11px;margin-top:8px;word-break:break-word">X ${m.min_x.toFixed(0)}…${m.max_x.toFixed(0)} · Z ${m.min_z.toFixed(0)}…${m.max_z.toFixed(0)}</div>
    ${
      closest.length
        ? `<div style="margin-top:10px;font-size:12px;color:var(--muted)">Ближе всех к дракону:</div>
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
    <div style="margin-top:10px;font-size:12px;color:var(--muted)">Больше всего точек:</div>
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
  const redrawAt = (v: number) => {
    s.mapTime = v;
    timeLabel.textContent = mapClock(v);
    drawMapCanvas(canvas, view, selected, v, s.mapDragon);
  };
  drawMapCanvas(canvas, view, selected, cutoff, s.mapDragon);
  if (selected) {
    const dc = pane.querySelector<HTMLCanvasElement>("#map-dist");
    if (dc && dist) drawDistance(dc, selected, m.dragons);
  }
  timeInput.oninput = () => redrawAt(Number(timeInput.value));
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
      const next = Math.min(tMax, (s.mapTime ?? tMin) + 2);
      timeInput.value = String(Math.floor(next));
      redrawAt(next);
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
  pane.querySelector<HTMLElement>("[data-map-machines]")!.onclick = () => {
    s.mapMachines = s.mapMachines === false;
    void s.redraw?.();
  };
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

function guildColor(name: string): string {
  const n = name.trim().toLowerCase();
  if (n === "eternals") return "#6aa0f0";
  if (n === "aura") return "#f05a60";
  return "#8a93a0";
}

function drawMapCanvas(
  canvas: HTMLCanvasElement,
  m: GvgMap,
  selected?: { id: number },
  cutoff?: number,
  dragonId?: number,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const pad = 26;
  const iw = W - pad * 2;
  const ih = H - pad * 2;
  const spanX = m.max_x - m.min_x || 1;
  const spanZ = m.max_z - m.min_z || 1;
  const px = (x: number) => pad + ((x - m.min_x) / spanX) * iw;
  const pz = (z: number) => H - pad - ((z - m.min_z) / spanZ) * ih;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#11141a";
  ctx.fillRect(0, 0, W, H);
  // Тепловая карта.
  const maxN = Math.max(1, ...m.heat.map((c) => c.n));
  const cw = iw / 96;
  const ch = ih / 72;
  for (const c of m.heat) {
    const a = 0.04 + 0.46 * Math.sqrt(c.n / maxN);
    ctx.fillStyle = `rgba(240,125,70,${a.toFixed(3)})`;
    ctx.fillRect(pad + c.x * cw, pad + c.z * ch, cw + 0.5, ch + 0.5);
  }
  ctx.strokeStyle = "rgba(255,255,255,.08)";
  ctx.lineWidth = 1;
  ctx.strokeRect(pad, pad, iw, ih);
  const upto = (pts: [number, number, number][]) =>
    cutoff == null ? pts : pts.filter((p) => p[0] <= cutoff);
  // Треки игроков: фоном.
  for (const t of m.tracks) {
    if (selected && t.id === selected.id) continue;
    const pts = upto(t.points);
    if (!pts.length) continue;
    ctx.strokeStyle = guildColor(t.guild) + "44";
    ctx.lineWidth = 1;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = px(p[1]), z = pz(p[2]);
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    });
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.fillStyle = guildColor(t.guild);
    ctx.beginPath();
    ctx.arc(px(last[1]), pz(last[2]), 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  // Драконы.
  for (const d of m.dragons) {
    const pts = upto(d.points);
    if (!pts.length) continue;
    ctx.strokeStyle = dragonId && d.id !== dragonId ? "#f0ba6266" : "#f0ba62";
    ctx.lineWidth = dragonId && d.id === dragonId ? 4 : 2.5;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = px(p[1]), z = pz(p[2]);
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    });
    ctx.stroke();
    const last = pts[pts.length - 1];
    if (last) {
      ctx.fillStyle = "#f0ba62";
      ctx.beginPath();
      ctx.arc(px(last[1]), pz(last[2]), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Осадные машины: пунктир и квадрат, чтобы не путать с игроками.
  for (const t of m.machines) {
    const pts = upto(t.points);
    if (!pts.length) continue;
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = guildColor(t.guild);
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = px(p[1]), z = pz(p[2]);
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    });
    ctx.stroke();
    ctx.restore();
    const last = pts[pts.length - 1];
    if (last) {
      ctx.fillStyle = guildColor(t.guild);
      const x = px(last[1]), z = pz(last[2]);
      ctx.fillRect(x - 2.5, z - 2.5, 5, 5);
      ctx.fillStyle = "rgba(214,219,226,.8)";
      ctx.font = "10px Segoe UI";
      ctx.fillText(t.nick, x + 6, z + 3);
    }
  }
  // Выбранный игрок.
  const cur = selected ? m.tracks.find((t) => t.id === selected.id) : undefined;
  if (cur) {
    const pts = upto(cur.points);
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
      ctx.strokeStyle =
        speed[i] > maxV * 0.65 ? "#f05a60" : speed[i] > maxV * 0.3 ? "#f0ba62" : "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(px(pts[i - 1][1]), pz(pts[i - 1][2]));
      ctx.lineTo(px(pts[i][1]), pz(pts[i][2]));
      ctx.stroke();
    }
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (first) {
      ctx.fillStyle = "#5cc896";
      ctx.beginPath();
      ctx.arc(px(first[1]), pz(first[2]), 4, 0, Math.PI * 2);
      ctx.fill();
    }
    if (last) {
      ctx.fillStyle = guildColor(cur.guild);
      ctx.beginPath();
      ctx.arc(px(last[1]), pz(last[2]), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = "rgba(214,219,226,.65)";
  ctx.font = "12px Segoe UI";
  ctx.fillText(`X ${m.min_x.toFixed(0)}`, pad, H - 8);
  ctx.fillText(`X ${m.max_x.toFixed(0)}`, W - pad - 60, H - 8);
  ctx.fillText(`Z ${m.max_z.toFixed(0)}`, 4, pad + 10);
  ctx.fillText(`Z ${m.min_z.toFixed(0)}`, 4, H - pad);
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
  if (s.gvgPick === undefined) s.gvgPick = visibleRecs(s).filter(({ r }) => !r.excluded).map(({ r }) => r.path);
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
  pane.innerHTML = r.entries.length
    ? `<div class="gvg"><div class="gvg-session">▤ ${esc(r.entries[0].session_name)}</div>${r.entries
        .map((ev) => gvgEventHtml(ev))
        .join("")}${gvgSummaryHtml(r.summary)}</div>`
    : `<div class="empty"><b>ГВГ пока нет</b>В выбранных записях нет драконов.</div>`;
  insp.innerHTML = `
    <h3>Всё ГВГ</h3>
    <div class="kv">
      <span class="k">Выбрано записей</span><span class="v">${picked.length}</span>
      <span class="k">Событий</span><span class="v">${r.entries.length}</span>
      <span class="k">Драконов</span><span class="v">${r.dragons}</span>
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

