/** Общие загрузчики и экспорт для альтернативных страниц-концептов ГВГ. */
import {
  gvgChronicle,
  gvgDeaths,
  gvgEvents,
  gvgHeal,
  gvgJournal,
  gvgMapMany,
  gvgPlayersMany,
  gvgReportMany,
  gvgReportManyPeriod,
  saveHtmlPdf,
  saveMapPng,
  saveMedia,
  saveTextFile,
} from "../api";
import type {
  GvgDeaths,
  GvgEventRef,
  GvgHealReport,
  GvgJournal,
  GvgMap,
  GvgReport,
  PlayersReport,
} from "../types";
import {
  chronicleStem,
  eventDateKey,
  mapRange,
  timeAtU,
} from "./gvg-chronicle-core";
import type { ChronicleData, ChronicleRange } from "./gvg-chronicle-core";
import { blobToBase64, recordChronicleMapVideo } from "./gvg-chronicle-map";
import type { ChronicleMapLayers } from "./gvg-chronicle-map";
import { loadSkillAtlasDataUrl } from "../skill-icons";
import {
  buildChronicleMarkdown,
  buildChroniclePrintHtml,
  renderChroniclePosterPng,
} from "./gvg-chronicle-export";

export function defaultLayers(): ChronicleMapLayers {
  return { heat: true, tracks: true, dragons: true, deaths: true, machines: true };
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

export async function loadGvgEventsSorted(): Promise<GvgEventRef[]> {
  const events = await gvgEvents().catch(() => []);
  return events
    .slice()
    .sort((a, b) => eventDateKey(b.date) - eventDateKey(a.date) || (b.event || "").localeCompare(a.event || "", "ru"))
    .map((e) => ({ ...e, sessions: e.sessions ?? [], sessions_names: e.sessions_names ?? [] }));
}

const variantChronicleCache = new Map<string, Promise<ChronicleData>>();

export async function loadChronicleData(ev: GvgEventRef): Promise<ChronicleData> {
  const key = `${(ev.sessions ?? []).join("|")}::${ev.date || ""}::${ev.event || ""}`;
  const cached = variantChronicleCache.get(key);
  if (cached) return cached;
  const task = (async () => {
    try {
      const bundle = await gvgChronicle(ev.sessions, ev.event || undefined, ev.date || undefined);
      return { event: ev, ...bundle };
    } catch {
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
      return { event: ev, report, players, heal, journal, deaths, map };
    }
  })();
  variantChronicleCache.set(key, task);
  task.catch(() => variantChronicleCache.delete(key));
  return task;
}

export function emptyChronicleShell(ev: GvgEventRef): ChronicleData {
  return {
    event: ev,
    report: emptyReport(ev),
    players: emptyPlayers(),
    heal: emptyHeal(ev),
    journal: emptyJournal(),
    deaths: emptyDeaths(ev),
    map: emptyMap(),
  };
}

export function rangeOf(data: ChronicleData): ChronicleRange {
  return mapRange(data.map);
}

export function cutoffAt(range: ChronicleRange, u: number): number {
  return timeAtU(range, u);
}

export async function exportVariantMd(data: ChronicleData): Promise<string> {
  const text = buildChronicleMarkdown(data);
  return saveTextFile(text, chronicleStem(data.event), "md");
}

export async function exportVariantPdf(data: ChronicleData, mapCanvas: HTMLCanvasElement): Promise<string> {
  const mapPng = mapCanvas.toDataURL("image/png").split(",")[1] ?? "";
  const atlas = await loadSkillAtlasDataUrl();
  const html = buildChroniclePrintHtml(data, mapPng, undefined, atlas);
  return saveHtmlPdf(html, chronicleStem(data.event));
}

export async function exportVariantPng(data: ChronicleData, mapCanvas: HTMLCanvasElement): Promise<string> {
  const b64 = renderChroniclePosterPng(data, mapCanvas);
  if (!b64) throw new Error("не удалось нарисовать PNG-постер");
  return saveMedia(b64, `${chronicleStem(data.event)}.png`, "png");
}

export async function exportVariantMapPng(data: ChronicleData, mapCanvas: HTMLCanvasElement): Promise<string> {
  const b64 = mapCanvas.toDataURL("image/png").split(",")[1] ?? "";
  return saveMapPng(b64, `${chronicleStem(data.event)}_карта.png`);
}

export async function exportVariantVideo(
  data: ChronicleData,
  mapCanvas: HTMLCanvasElement,
  opts: { range: ChronicleRange; selectedPlayer?: number | null; layers: ChronicleMapLayers },
  durationSec: number,
  fps: number,
  onProgress?: (ratio: number) => void,
): Promise<string> {
  const blob = await recordChronicleMapVideo(
    mapCanvas,
    data.map,
    {
      range: opts.range,
      title: `${data.event.date} · ${data.event.event}`,
      selectedPlayer: opts.selectedPlayer ?? null,
      layers: opts.layers,
    },
    durationSec,
    fps,
    onProgress,
  );
  const b64 = await blobToBase64(blob);
  return saveMedia(b64, `${chronicleStem(data.event)}_карта.webm`, "webm");
}

export function setVariantStatus(el: HTMLElement | null, text: string, tone: "ok" | "err" | "" = ""): void {
  if (!el) return;
  el.textContent = text;
  el.dataset.tone = tone;
}
