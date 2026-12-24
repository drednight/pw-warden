/**
 * Доступ к данным.
 *
 * В окне Tauri команды выполняет Rust-ядро. В обычном браузере (npm run dev
 * без Tauri) используется демонстрационный набор из настоящих разборов
 * PWtool, чтобы вёрстку можно было проверять без запуска приложения.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ArenaReport, Character, DiskStats, FocusDuel, GemSnapshot, Guild, GvgAssist, GvgChronicle, GvgCoverageUnion, GvgDeaths, GvgEffects, GvgEventRef, GvgFocus, GvgHealReport, GvgHistory, GvgJournal, GvgJournalPairs, GvgMap, GvgReport, MeritPoint, NewInfo, PlayersReport, Recording, StructuresReport, TableData, UnityPoint, ZoneReport } from "./types";

export const inTauri = (): boolean => "__TAURI_INTERNALS__" in window;

export interface MapBgCal {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

/** Снимок данных для автономной HTML-ссылки на карту ГВГ. */
export interface SharePayload {
  view?: string;
  views?: string[];
  date?: string;
  event?: string;
  sessions: string[];
  recordings: Recording[];
  settings: Settings;
  gvgEvents: GvgEventRef[];
  map: GvgMap;
  structures?: StructuresReport | null;
  map_bg?: MapBgCal;
  map_bg_image?: string;
  /** Ручные поправки точек башен/кристаллов в долях картинки (0..1). */
  map_struct_pos?: Record<string, [number, number]>;
}

/** Данные встроенной ссылки, если страница открыта из общего HTML. */
export const shareData = (): SharePayload | undefined =>
  (window as Window & { __PW_SHARE__?: SharePayload }).__PW_SHARE__;

/** Открыта ли автономная ссылка вместо приложения. */
export const shareMode = (): boolean => !!shareData();

/** Токен живой ссылки (страница с сервера приложения). */
const liveToken = (): string | null => {
  try {
    if (!/^https?:$/.test(location.protocol)) return null;
    return new URLSearchParams(location.search).get("t");
  } catch {
    return null;
  }
};

/** Открыта ли живая ссылка: данные можно запрашивать у приложения по RPC. */
export const liveBridge = (): boolean => !inTauri() && !!liveToken();

/** Запрос к приложению из страницы живой ссылки. */
async function liveRpc<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const token = liveToken();
  if (!token) throw new Error("нет токена живой ссылки");
  const res = await fetch(`/rpc?t=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
  });
  if (res.status === 403) throw new Error("нет доступа: ссылка неполная");
  if (!res.ok) throw new Error(await res.text());
  const out = (await res.json()) as { ok: boolean; result?: T; error?: string };
  if (!out.ok) throw new Error(out.error || "ошибка запроса");
  return out.result as T;
}

const DEMO_RECORDINGS: Recording[] = [
  { name: "2026-12-06_20-17-10", path: "…\\Записи\\2026-12-06_20-17-10", size: 17_118_132, decoded: true,
    tables: ["clan.csv", "entities.csv", "guilds.csv", "role_faction.csv", "classes.csv"], has_chat: true },
  { name: "2026-12-05_20-17-37", path: "…\\Записи\\2026-12-05_20-17-37", size: 12_903_118, decoded: true,
    tables: ["clan.csv", "entities.csv", "guilds.csv"], has_chat: true },
  { name: "2026-12-04_14-13-26", path: "…\\Записи\\2026-12-04_14-13-26", size: 9_812_430, decoded: true,
    tables: ["clan.csv", "entities.csv", "guilds.csv"], has_chat: true },
  { name: "2026-12-03_16-18-06", path: "…\\Записи\\2026-12-03_16-18-06", size: 7_024_991, decoded: true,
    tables: ["clan.csv", "entities.csv", "guilds.csv"], has_chat: true },
  { name: "2026-12-02_20-04-58", path: "…\\Записи\\2026-12-02_20-04-58", size: 4_112_008, decoded: false,
    tables: [], has_chat: false },
];

const DEMO_CLAN: TableData = {
  header: ["id", "Никнейм", "Титул", "Уровень", "Класс", "Должность", "Доблесть"],
  rows: [
    ["4976", "ТвояMамка", "Настя", "105", "Паладин", "Капитан", "43"],
    ["31856", "Рpriorа", "Блэк", "105", "Лучник", "Капитан", "212"],
    ["7584500", "Angel_Fox", "Марина", "105", "Друид", "Рядовой", "240"],
    ["13320677", "Sway", "Карина", "105", "Друид", "Майор", "240"],
    ["13287682", "Crаg_Hack", "Игоръ", "105", "Маг", "Мастер", "42"],
    ["2082946116", "Шaлyнишкa", "Анатолий", "105", "Убийца", "Рядовой", "56"],
    ["2072399923", "Deplоre", "Лёша", "105", "Убийца", "Рядовой", "48"],
  ],
};

const DEMO_GUILDS: TableData = {
  header: ["Сцена", "ID", "Название", "Участников", "Рейтинг единства", "Ранг", "Мастер"],
  rows: [
    ["694629", "1613", "Eternals", "190", "29865", "1", "13287682"],
    ["694629", "93015", "Aura", "200", "25406", "0", "2070239120"],
    ["694629", "6", "Murr", "189", "20171", "1", "7760769"],
    ["694629", "42446", "КopниOзеp", "199", "43327", "1", "12084774"],
    ["694629", "51285", "Order", "200", "29486", "1", "2083156641"],
  ],
};

const DEMO_CHAT: TableData = {
  header: ["время", "Время МСК", "тип", "канал", "набор", "id", "автор", "текст", "смещение"],
  rows: [
    ["16.303", "06.12.2026 20:17:33.815", "реплика игрока", "1", "0", "1466432", "GeroStraz", "Вар и дд в ми с пб ", "25230"],
    ["39.023", "06.12.2026 20:17:56.535", "реплика игрока", "1", "0", "1466432", "GeroStraz", "мист + дд в ми ", "256254"],
    ["47.361", "06.12.2026 20:18:04.874", "системное сообщение", "11", "0", "", "", "{IDICON:92}", "258736"],
    ["69.114", "06.12.2026 20:18:26.627", "реплика игрока", "12", "2", "2070524471", "Крусс", "кто в кх? <0><2:33>", "261000"],
    ["232.902", "06.12.2026 20:21:10.415", "реплика игрока", "1", "0", "154684736", "Shomchik", "кто в рейд на дракона?", "300000"],
  ],
};

const DEMO_CHARACTERS: Character[] = [
  { id: 7584500, nick: "Angel_Fox", cls: "Друид", guild: "Eternals", guild_id: 1613, level: "105", post: "Рядовой", merit: "240", prev_nicks: [], class_history: ["Друид · 04.12.2026"], clan_history: ["Eternals (1613) · 04.12.2026"] },
  { id: 2082946116, nick: "Шaлyнишкa", cls: "Убийца", guild: "Eternals", guild_id: 1613, level: "105", post: "Рядовой", merit: "56", prev_nicks: [], class_history: [], clan_history: ["Eternals (1613) · 06.12.2026"] },
  { id: 2072399923, nick: "Deplоre", cls: "Убийца", guild: "Eternals", guild_id: 1613, level: "105", post: "Рядовой", merit: "48", prev_nicks: [], class_history: [], clan_history: ["Eternals (1613) · 07.12.2026"] },
  { id: 2081622497, nick: "Singulaг", cls: "Убийца", guild: "", guild_id: 0, level: "105", post: "", merit: "", prev_nicks: [], class_history: [], clan_history: [] },
  { id: 2070239120, nick: "Somehalе", cls: "Жнец", guild: "Aura", guild_id: 93015, level: "105", post: "Рядовой", merit: "150", prev_nicks: ["Sоmehale · 05.12.2026"], class_history: ["Убийца · 04.12.2026"], clan_history: ["Aura (93015) · 07.12.2026"] },
  { id: 13218705, nick: "oтБога", cls: "Шаман", guild: "Murr", guild_id: 6, level: "105", post: "Мастер", merit: "20", prev_nicks: [], class_history: [], clan_history: ["Murr (6) · 09.12.2026"] },
];

const DEMO_MERIT: MeritPoint[] = [
  { id: 4976, nick: "ТвояMамка", ts: 1796297029, merit: 191 },
  { id: 4976, nick: "ТвояMамка", ts: 1796382806, merit: 210 },
  { id: 4976, nick: "ТвояMамка", ts: 1796491057, merit: 228 },
  { id: 31856, nick: "Рriorа", ts: 1796297029, merit: 64 },
  { id: 31856, nick: "Рriorа", ts: 1796491057, merit: 80 },
];

const DEMO_UNITY: UnityPoint[] = [
  { id: 1613, name: "Eternals", ts: 1796297029, unity: 29865 },
  { id: 1613, name: "Eternals", ts: 1796491057, unity: 30120 },
  { id: 93015, name: "Aura", ts: 1796297029, unity: 25406 },
  { id: 93015, name: "Aura", ts: 1796491057, unity: 25510 },
];

const DEMO_GUILD_LIST: Guild[] = [
  { id: 1613, name: "Eternals", members: 190, unity: 29865, rank: 1, master: 13287682 },
  { id: 93015, name: "Aura", members: 200, unity: 25406, rank: 0, master: 2070239120 },
  { id: 6, name: "Murr", members: 189, unity: 20171, rank: 1, master: 7760769 },
  { id: 42446, name: "КopниOзеp", members: 199, unity: 43327, rank: 1, master: 12084774 },
  { id: 51285, name: "Order", members: 200, unity: 29486, rank: 1, master: 2083156641 },
];

export async function diskStats(): Promise<DiskStats> {
  if (!inTauri()) return { own: 0, incoming: 0, trash: 0, archive: 0, reports: 0, database: 0, backups: 0, total: 0 };
  return invoke<DiskStats>("disk_stats");
}

let recordingsCache: { at: number; list: Recording[] } | null = null;
let recordingsInflight: Promise<Recording[]> | null = null;
// Короткий кэш: переключение вкладок не перечитывает папки заново,
// а явные действия и события приложения сбрасывают его.
const RECORDINGS_TTL = 15_000;

export function invalidateRecordings(): void {
  recordingsCache = null;
}

export async function recordings(force = false): Promise<Recording[]> {
  const share = shareData();
  if (share) return share.recordings;
  if (!inTauri()) return DEMO_RECORDINGS;
  if (!force && recordingsCache && Date.now() - recordingsCache.at < RECORDINGS_TTL) {
    return recordingsCache.list;
  }
  if (!force && recordingsInflight) return recordingsInflight;
  const task = invoke<Recording[]>("recordings").then(
    (list) => {
      recordingsCache = { at: Date.now(), list };
      recordingsInflight = null;
      return list;
    },
    (err) => {
      recordingsInflight = null;
      throw err;
    },
  );
  recordingsInflight = task;
  return task;
}

/** Подробная проверка папки записи: pcap, ключи, разбор, база. */
export async function recordingCheck(path: string): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("recording_check", { path });
}

/** Удалить исходный pcap записи (расшифровка и таблицы остаются). */
export async function dropRecordingPcap(path: string): Promise<string> {
  if (!inTauri()) return "удаление pcap доступно только в приложении PW Warden";
  return invoke<string>("drop_recording_pcap", { path });
}

/** Дополнительные папки, которые приложение просматривает вместе с Данные\Записи. */
export async function recordingDirs(): Promise<string[]> {
  return inTauri() ? invoke<string[]>("recording_dirs") : [];
}

export async function addRecordingDir(dir: string): Promise<string[]> {
  return invoke<string[]>("recording_dir_add", { dir });
}

export async function removeRecordingDir(dir: string): Promise<string[]> {
  return invoke<string[]>("recording_dir_remove", { dir });
}

export async function table(session: string, name: string): Promise<TableData> {
  if (!inTauri()) return name.startsWith("guilds") ? DEMO_GUILDS : DEMO_CLAN;
  return invoke<TableData>("table", { session, name });
}

/** Таблица с одним именем, слитая из нескольких записей. */
export async function tableMany(sessions: string[], name: string): Promise<TableData> {
  if (!inTauri()) return name.startsWith("guilds") ? DEMO_GUILDS : DEMO_CLAN;
  return invoke<TableData>("table_many", { sessions, name });
}

export async function chat(session: string): Promise<TableData> {
  return inTauri() ? invoke<TableData>("chat", { session }) : DEMO_CHAT;
}

/** Последние сообщения чата из базы (обзор). */
export async function recentChat(limit = 8): Promise<TableData> {
  if (liveBridge()) return liveRpc<TableData>("recent_chat", { limit });
  if (!inTauri()) return DEMO_CHAT;
  return invoke<TableData>("recent_chat", { limit });
}

/** Самоцветы грёз по своим персонажам (снимки инвентаря из записей). */
export async function gemsReport(): Promise<GemSnapshot[]> {
  return inTauri() ? invoke<GemSnapshot[]>("gems_report") : [];
}

/** Персонажи и самоцветы в идущей прямо сейчас записи. */
export async function liveCharacters(): Promise<GemSnapshot[]> {
  return inTauri() ? invoke<GemSnapshot[]>("live_characters") : [];
}

/** Чат, слитый из нескольких записей, с колонкой «Запись». */
export async function chatMany(sessions: string[]): Promise<TableData> {
  return inTauri() ? invoke<TableData>("chat_many", { sessions }) : DEMO_CHAT;
}

export async function characters(): Promise<Character[]> {
  return inTauri() ? invoke<Character[]>("characters") : DEMO_CHARACTERS;
}

export async function guilds(): Promise<Guild[]> {
  return inTauri() ? invoke<Guild[]>("guilds") : DEMO_GUILD_LIST;
}

/** Доблесть состава клана по записям. */
export async function meritClan(): Promise<MeritPoint[]> {
  if (!inTauri()) return DEMO_MERIT;
  return invoke<MeritPoint[]>("merit_clan");
}

/** Рейтинг единства гильдий по записям. */
export async function meritUnity(): Promise<UnityPoint[]> {
  if (!inTauri()) return DEMO_UNITY;
  return invoke<UnityPoint[]>("merit_unity");
}

/** Удалить персонажа или гильдию из страницы «Доблесть». */
export async function meritHide(entity: "character" | "guild", id: number): Promise<void> {
  if (!inTauri()) return;
  await invoke("merit_hide", { entity, id });
}

/** Выгрузить сравнение состава клана в `Данные\отчёты\Доблесть`. */
export async function rosterExport(
  name: string,
  header: string[],
  rows: string[][],
): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("roster_export", { name, header, rows });
}

/** Что запись добавила к базе по сравнению с более ранними. */
export async function newInfo(session: string): Promise<NewInfo> {
  if (!inTauri()) {
    return {
      characters: { header: [], rows: [] },
      guilds: { header: [], rows: [] },
      names: { header: [], rows: [] },
      classes: { header: [], rows: [] },
      clans: { header: [], rows: [] },
      changes: { header: [], rows: [] },
      note: "новая информация доступна только в приложении PW Warden",
      source: "",
      started: 0,
    };
  }
  return invoke<NewInfo>("new_info", { session });
}

/** Выгрузить все разделы «Новой информации» в CSV + Markdown. */
export async function newInfoExport(session: string): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("new_info_export", { session });
}

/** Есть ли права администратора (нужны для записи трафика). */
export async function isAdmin(): Promise<boolean> {
  return inTauri() ? invoke<boolean>("is_admin") : false;
}

/** Перезапустить приложение с запросом UAC. */
export async function restartAsAdmin(): Promise<void> {
  if (!inTauri()) return;
  await invoke("restart_as_admin");
}

/** Выбрать папку проводником (только в приложении). */
export async function pickFolder(start?: string): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("pick_folder", { start: start ?? null });
}

/** Собрать папку «Данные-записи» с pcap и ключами. */
export async function exportRecordingBundle(sessions: string[], dest: string): Promise<string> {
  if (!inTauri()) throw new Error("экспорт доступен только в приложении PW Warden");
  return invoke<string>("export_recording_bundle", { sessions, dest });
}

/** Открыть папку записи в проводнике. */
export async function openFolder(path: string): Promise<void> {
  await invoke("open_folder", { path });
}

/** Учитывать запись в базе или исключить её. */
export async function setRecordingExcluded(path: string, excluded: boolean): Promise<string> {
  return invoke<string>("set_recording_excluded", { path, excluded });
}

/** Выбрать файлы проводником (только в приложении). */
export async function pickFiles(filters: string[]): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("pick_files", { filters });
}

/** Импортировать ключи из файла в локальный кэш. */
export async function importKeys(path: string): Promise<string> {
  if (!inTauri()) return "импорт ключей доступен только в приложении PW Warden";
  return invoke<string>("import_keys", { path });
}

/** Найти ключи во всех записях (или в указанной папке) по рукопожатию. */
export async function deriveKeys(dir?: string): Promise<string> {
  if (!inTauri()) return "поиск ключей доступен только в приложении PW Warden";
  return invoke<string>("derive_keys", { dir: dir ?? null });
}

/** Одноразово перенести старые ключи и CSV-базу PWtool в «Данные». */
export async function importLegacy(): Promise<string> {
  if (!inTauri()) return "импорт PWtool доступен только в приложении PW Warden";
  return invoke<string>("import_legacy");
}

/** Сводка по своей SQLite-базе. */
export async function dbStats(): Promise<string> {
  if (!inTauri()) return "база доступна только в приложении PW Warden";
  return invoke<string>("db_stats");
}

/** Снимок базы в `Данные\бэкапы`. */
export async function dbBackup(): Promise<string> {
  if (!inTauri()) return "бэкап доступен только в приложении PW Warden";
  return invoke<string>("db_backup");
}

/** Оставить несколько самых свежих бэкапов, старые удалить. */
export async function dbPruneBackups(keep = 5): Promise<string> {
  if (!inTauri()) return "очистка бэкапов доступна только в приложении PW Warden";
  return invoke<string>("db_prune_backups", { keep });
}

/** Поиск по персонажам и чату во всей базе. */
export async function searchDb(query: string): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_search", { query });
}

/** Отчёт ГВГ по записи: драконы, кланы, игроки, навыки. */
export async function gvgReport(session: string): Promise<GvgReport> {
  if (liveBridge()) return liveRpc<GvgReport>("gvg_report", { session });
  if (!inTauri()) return { session, events: [], summary: { dragons: [], clans: [] }, note: "отчёт ГВГ доступен только в приложении PW Warden" };
  return invoke<GvgReport>("gvg_report", { session });
}

/** История HP башен и кристаллов. */
export async function gvgStructures(session: string, period?: string, date?: string): Promise<StructuresReport> {
  if (liveBridge()) return liveRpc<StructuresReport>("gvg_structures", { session, period: period ?? null, date: date ?? null });
  const share = shareData();
  if (share?.structures) return share.structures;
  if (!inTauri()) return { series: [], map_series: [], usage: [], machines: [], controls: [], losses: [], periods: [], intervals: [], machine_totals: [], note: "доступно только в приложении PW Warden" };
  return invoke<StructuresReport>("gvg_structures", { session, period: period ?? null, date: date ?? null });
}

/** Строения ГВГ по нескольким записям без задвоений. */
export async function gvgStructuresMany(
  sessions: string[],
  period?: string,
  date?: string,
): Promise<StructuresReport> {
  if (liveBridge()) return liveRpc<StructuresReport>("gvg_structures_many", { sessions, period: period ?? null, date: date ?? null });
  const share = shareData();
  if (share?.structures) return share.structures;
  if (!inTauri()) return { series: [], map_series: [], usage: [], machines: [], controls: [], losses: [], periods: [], intervals: [], machine_totals: [], note: "доступно только в приложении PW Warden" };
  return invoke<StructuresReport>("gvg_structures_many", { sessions, period: period ?? null, date: date ?? null });
}

/** Лог смертей игроков по записям (период: пусто, 20:00 или 22:00). */
export async function gvgDeaths(sessions: string[], period?: string, date?: string): Promise<GvgDeaths> {
  if (liveBridge()) return liveRpc<GvgDeaths>("gvg_deaths", { sessions, period: period ?? null, date: date ?? null });
  if (!inTauri()) {
    return { session: sessions.join(" | "), period: period ?? "", note: "лог смертей доступен только в приложении PW Warden", periods: [], deaths: [], players: [], clan_stats: [], other_kills: 0, classes: [], clans: [] };
  }
  return invoke<GvgDeaths>("gvg_deaths", { sessions, period: period ?? null, date: date ?? null });
}

/** Карта ГВГ по позициям X/Z. */
export async function gvgMap(session: string, period?: string, date?: string): Promise<GvgMap> {
  if (liveBridge()) return liveRpc<GvgMap>("gvg_map", { session, period: period ?? null, date: date ?? null });
  const share = shareData();
  if (share) return share.map;
  if (!inTauri()) {
    return {
      min_x: 0, max_x: 1, min_z: 0, max_z: 1, heat: [], tracks: [], dragons: [], machines: [], deaths: [], intervals: [],
      recorder_id: null, recorder_nick: "", self_tracks: [], observers: [],
      players: 0, points: 0, periods: [], note: "карта доступна только в приложении PW Warden",
    };
  }
  return invoke<GvgMap>("gvg_map", { session, period: period ?? null, date: date ?? null });
}

/** Карта ГВГ по нескольким записям без задвоения точек. */
export async function gvgMapMany(sessions: string[], period?: string, date?: string): Promise<GvgMap> {
  if (liveBridge()) return liveRpc<GvgMap>("gvg_map_many", { sessions, period: period ?? null, date: date ?? null });
  const share = shareData();
  if (share) return share.map;
  if (!inTauri()) {
    return {
      min_x: 0, max_x: 1, min_z: 0, max_z: 1, heat: [], tracks: [], dragons: [], machines: [], deaths: [], intervals: [],
      recorder_id: null, recorder_nick: "", self_tracks: [], observers: [],
      players: 0, points: 0, periods: [], note: "карта доступна только в приложении PW Warden",
    };
  }
  return invoke<GvgMap>("gvg_map_many", { sessions, period: period ?? null, date: date ?? null });
}

/** Сохранить PNG карты ГВГ. `base64` — данные canvas без префикса data:. */
export async function saveMapPng(base64: string, name: string): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("save_map_png", { base64, name });
}

/** Сохранить текст (CSV/JSON) через диалог проводника. */
export async function saveTextFile(text: string, name: string, ext: string): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("save_text_file", { text, name, ext });
}

/** Сохранить бинарные данные (видео WebM) через диалог проводника. */
export async function saveMedia(base64: string, name: string, ext: string): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("save_media", { base64, name, ext });
}

/** Напечатать HTML-отчёт в PDF в папку отчётов ГВГ. */
export async function saveHtmlPdf(html: string, name: string): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("save_html_pdf", { html, name });
}

/** Сводка по всем игрокам записи. */
export async function gvgPlayers(session: string, period?: string, date?: string): Promise<PlayersReport> {
  if (liveBridge()) return liveRpc<PlayersReport>("gvg_players", { session, period: period ?? null, date: date ?? null });
  if (!inTauri()) return { periods: [], players: [], note: "только в приложении PW Warden" };
  return invoke<PlayersReport>("gvg_players", { session, period: period ?? null, date: date ?? null });
}

/** Сводка по игрокам из нескольких записей без задвоений. */
export async function gvgPlayersMany(
  sessions: string[],
  period?: string,
  date?: string,
): Promise<PlayersReport> {
  if (liveBridge()) return liveRpc<PlayersReport>("gvg_players_many", { sessions, period: period ?? null, date: date ?? null });
  if (!inTauri()) return { periods: [], players: [], note: "только в приложении PW Warden" };
  return invoke<PlayersReport>("gvg_players_many", { sessions, period: period ?? null, date: date ?? null });
}

/** Кто держал персонажа в ассисте (выделял целью) в записях. */
export async function gvgAssist(
  sessions: string[],
  query: string,
  period?: string,
  date?: string,
): Promise<GvgAssist> {
  if (liveBridge()) return liveRpc<GvgAssist>("gvg_assist", { sessions, query, period: period ?? null, date: date ?? null });
  if (!inTauri()) {
    return {
      session: sessions.join(" | "),
      query,
      note: "ассист доступен только в приложении PW Warden",
      players: [],
      candidates: [],
      id: 0,
      nick: "",
      class: "",
      clan: "",
      records: 0,
      first_time: "",
      last_time: "",
      entries: [],
      classes: [],
      clans: [],
    };
  }
  return invoke<GvgAssist>("gvg_assist", { sessions, query, period: period ?? null, date: date ?? null });
}

/** Разбор ГВГ вокруг одного персонажа (id=0 — только список участников). */
export async function gvgFocus(
  sessions: string[],
  id: number,
  period?: string,
  date?: string,
): Promise<GvgFocus> {
  if (liveBridge()) return liveRpc<GvgFocus>("gvg_focus", { sessions, id, period: period ?? null, date: date ?? null });
  if (!inTauri()) {
    return {
      id,
      nick: "",
      class: "",
      guild: "",
      period: period ?? "",
      total_in: 0,
      total_out: 0,
      hits_in: 0,
      hits_out: 0,
      incoming: [],
      outgoing: [],
      incoming_skills: [],
      outgoing_skills: [],
      timeline: [],
      players: [],
      periods: [],
      note: "разбор ГВГ доступен только в приложении PW Warden",
    };
  }
  return invoke<GvgFocus>("gvg_focus", { sessions, id, period: period ?? null, date: date ?? null });
}

/** Подробный разбор лечения и поддержки ГВГ. */
export async function gvgHeal(
  sessions: string[],
  period?: string,
  date?: string,
): Promise<GvgHealReport> {
  if (liveBridge()) return liveRpc<GvgHealReport>("gvg_heal", { sessions, period: period ?? null, date: date ?? null });
  if (!inTauri()) {
    return {
      session: sessions.join(" | "),
      period: period ?? "",
      note: "разбор лечения доступен только в приложении PW Warden",
      periods: [],
      total_heal: 0,
      total_events: 0,
      total_casts: 0,
      total_effects: 0,
      players: [],
      pairs: [],
    };
  }
  return invoke<GvgHealReport>("gvg_heal", { sessions, period: period ?? null, date: date ?? null });
}

/** События эффектов на персонаже для таймлайна бафов/дебафов. */
export async function gvgEffects(
  sessions: string[],
  id: number,
  period?: string,
  date?: string,
): Promise<GvgEffects> {
  if (!inTauri() && !liveBridge()) {
    return { id, nick: "", class: "", guild: "", base: 0, span: 0, events: [], note: "только в приложении PW Warden" };
  }
  const args = { sessions, id, period: period ?? null, date: date ?? null };
  if (liveBridge()) return liveRpc<GvgEffects>("gvg_effects", args);
  return invoke<GvgEffects>("gvg_effects", args);
}

/** Единый журнал ГВГ: урон, лечение, эффекты и смерти одной таблицей. */
export async function gvgJournal(
  sessions: string[],
  period?: string,
  date?: string,
): Promise<GvgJournal> {
  if (liveBridge()) return liveRpc<GvgJournal>("gvg_journal", { sessions, period: period ?? null, date: date ?? null });
  if (!inTauri()) return { rows: [], kinds: [], periods: [], note: "журнал доступен только в приложении PW Warden" };
  return invoke<GvgJournal>("gvg_journal", { sessions, period: period ?? null, date: date ?? null });
}

/** Пары «кто → кого» для строки журнала ГВГ. */
export async function gvgJournalPairs(
  sessions: string[],
  kind: string,
  skill: number,
  period?: string,
  date?: string,
): Promise<GvgJournalPairs> {
  if (liveBridge()) return liveRpc<GvgJournalPairs>("gvg_journal_pairs", { sessions, kind, skill, period: period ?? null, date: date ?? null });
  if (!inTauri()) return { kind, skill, skill_name: "", pairs: [], note: "только в приложении PW Warden" };
  return invoke<GvgJournalPairs>("gvg_journal_pairs", { sessions, kind, skill, period: period ?? null, date: date ?? null });
}

/** Выгрузить разбор фокуса ГВГ в CSV + Markdown. */
export async function gvgFocusExport(
  sessions: string[],
  id: number,
  period?: string,
  date?: string,
): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("gvg_focus_export", { sessions, id, period: period ?? null, date: date ?? null });
}

/** Удары между двумя персонажами: A по B и B по A. */
export async function gvgDuel(
  sessions: string[],
  a: number,
  b: number,
  period?: string,
  date?: string,
): Promise<FocusDuel> {
  if (liveBridge()) return liveRpc<FocusDuel>("gvg_duel", { sessions, a, b, period: period ?? null, date: date ?? null });
  if (!inTauri()) {
    return { a, b, a_nick: "", b_nick: "", a_damage: 0, b_damage: 0, a_hits: 0, b_hits: 0, hits: [], note: "только в приложении" };
  }
  return invoke<FocusDuel>("gvg_duel", { sessions, a, b, period: period ?? null, date: date ?? null });
}

/** Отчёт ГВГ по выбранным записям без двойного счёта. */
export async function gvgReportMany(sessions: string[]): Promise<GvgReport> {
  if (liveBridge()) return liveRpc<GvgReport>("gvg_report_many", { sessions });
  if (!inTauri()) return { session: "объединённый", events: [], summary: { dragons: [], clans: [] }, note: "только в приложении" };
  return invoke<GvgReport>("gvg_report_many", { sessions });
}

/** Отчёт ГВГ по выбранным записям только за один период. */
export async function gvgReportManyPeriod(sessions: string[], period: string, date?: string): Promise<GvgReport> {
  if (liveBridge()) return liveRpc<GvgReport>("gvg_report_many_period", { sessions, period, date: date ?? null });
  if (!inTauri()) return { session: "объединённый", events: [], summary: { dragons: [], clans: [] }, note: "только в приложении" };
  return invoke<GvgReport>("gvg_report_many_period", { sessions, period, date: date ?? null });
}

/** Список ГВГ-событий (дата + окно) со всеми источниками. */
let gvgEventsCache: { at: number; list: GvgEventRef[] } | null = null;
let gvgEventsInflight: Promise<GvgEventRef[]> | null = null;
const GVG_EVENTS_TTL = 30_000;

/** Сбросить кэш событий (например, после импорта или переразбора записи). */
export function invalidateGvgEvents(): void {
  gvgEventsCache = null;
}

export async function gvgEvents(force = false): Promise<GvgEventRef[]> {
  const share = shareData();
  if (share) return share.gvgEvents;
  if (!inTauri()) return [];
  if (!force && gvgEventsCache && Date.now() - gvgEventsCache.at < GVG_EVENTS_TTL) {
    return gvgEventsCache.list;
  }
  if (!force && gvgEventsInflight) return gvgEventsInflight;
  const task = invoke<GvgEventRef[]>("gvg_events").then(
    (list) => {
      gvgEventsCache = { at: Date.now(), list };
      gvgEventsInflight = null;
      return list;
    },
    (err) => {
      gvgEventsInflight = null;
      throw err;
    },
  );
  gvgEventsInflight = task;
  return task;
}

/** Ручные пометки «это ГВГ» по дням. */
export async function gvgMarks(): Promise<Record<string, boolean>> {
  if (!inTauri()) return {};
  return invoke<Record<string, boolean>>("gvg_marks");
}

/** Поставить пометку дню: true/false, null убирает пометку. */
export async function gvgMark(date: string, marked: boolean | null): Promise<string> {
  if (!inTauri()) return "пометки доступны только в приложении PW Warden";
  invalidateGvgEvents();
  return invoke<string>("gvg_mark", { date, marked });
}

/** Все данные «Хроники» одним запросом (меньше блокировок базы и IPC). */
export async function gvgChronicle(
  sessions: string[],
  period?: string,
  date?: string,
): Promise<GvgChronicle> {
  if (liveBridge()) {
    return liveRpc<GvgChronicle>("gvg_chronicle", { sessions, period: period ?? null, date: date ?? null });
  }
  if (!inTauri()) {
    return {
      report: { session: sessions.join(" | "), events: [], summary: { dragons: [], clans: [] }, note: "только в приложении PW Warden" },
      players: { periods: [], players: [], note: "только в приложении PW Warden" },
      heal: { session: sessions.join(" | "), period: period ?? "", note: "только в приложении PW Warden", periods: [], total_heal: 0, total_events: 0, total_casts: 0, total_effects: 0, players: [], pairs: [] },
      journal: { rows: [], kinds: [], periods: [], note: "только в приложении PW Warden" },
      deaths: { session: sessions.join(" | "), period: period ?? "", note: "только в приложении PW Warden", periods: [], deaths: [], players: [], clan_stats: [], other_kills: 0, classes: [], clans: [] },
      map: {
        min_x: 0, max_x: 1, min_z: 0, max_z: 1, heat: [], tracks: [], dragons: [], machines: [], deaths: [], intervals: [],
        players: 0, points: 0, recorder_id: null, recorder_nick: "", self_tracks: [], observers: [], periods: [], note: "только в приложении PW Warden",
      },
    };
  }
  return invoke<GvgChronicle>("gvg_chronicle", { sessions, period: period ?? null, date: date ?? null });
}

/** Выгрузить разбор ГВГ в `Данные\отчёты\ГВГ\<запись>`. */
export async function gvgExport(session: string): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("gvg_export", { session });
}

/** Выгрузить объединённый разбор выбранных записей. */
export async function gvgExportMany(sessions: string[]): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("gvg_export_many", { sessions });
}

/** Собрать PDF-разбор ГВГ (скрипт, при неудаче — HTML-резерв). */
export interface PdfResult {
  path: string;
  engine: string;
  warning: string;
}

export interface PdfCheck {
  ready: boolean;
  detail: string;
}

export async function gvgPdf(session: string): Promise<PdfResult> {
  if (!inTauri()) throw new Error("PDF доступен только в приложении PW Warden");
  return invoke<PdfResult>("gvg_pdf", { session });
}

/** Полный PDF по ГВГ за период (`20:00`/`22:00`): драконы, смерти, машины. */
export async function gvgPeriodPdf(sessions: string[], period: string, date?: string): Promise<PdfResult> {
  if (!inTauri()) throw new Error("PDF доступен только в приложении PW Warden");
  return invoke<PdfResult>("gvg_period_pdf", { sessions, period, date: date ?? null });
}

/** Проверить, готов ли точный PDF: Python и пакеты. */
export async function gvgPdfCheck(): Promise<PdfCheck> {
  if (!inTauri()) return { ready: false, detail: "только в приложении" };
  return invoke<PdfCheck>("gvg_pdf_check");
}

/** Бои «Арены Авроры» из расшифрованных записей. */
export async function arenaReport(): Promise<ArenaReport> {
  if (!inTauri()) return { matches: [], sessions: 0, note: "разбор арены доступен только в приложении PW Warden" };
  return invoke<ArenaReport>("arena_report");
}

/** Сохранить HTML-отчёт Арены как PDF в `Данные\отчёты\Арена`. */
export async function arenaPdf(html: string, name: string): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("arena_pdf", { html, name });
}

/** Монитор зоны: кто был в локации и что о нём известно. */
export async function zoneReport(session: string): Promise<ZoneReport> {
  if (!inTauri()) return { session, zones: [], note: "монитор зоны доступен только в приложении PW Warden" };
  return invoke<ZoneReport>("zone_report", { session });
}

/** ГВГ по всем записям базы. */
export async function gvgHistory(): Promise<GvgHistory> {
  if (!inTauri()) return { entries: [], summary: { dragons: [], clans: [] }, sessions: 0, dragons: 0, note: "история ГВГ доступна только в приложении PW Warden" };
  return invoke<GvgHistory>("gvg_history");
}

/** Покрытие выбранных записей ГВГ и что добавляет объединение. */
export async function gvgCoverage(sessions: string[]): Promise<GvgCoverageUnion> {
  if (liveBridge()) return liveRpc<GvgCoverageUnion>("gvg_coverage", { sessions });
  if (!inTauri()) return { sessions: [], players: 0, guilds: 0, machines: 0, structures: 0, controls: 0, note: "только в приложении" };
  return invoke<GvgCoverageUnion>("gvg_coverage", { sessions });
}

/** История ГВГ по выбранным записям без двойного счёта. */
export async function gvgHistoryMany(sessions: string[]): Promise<GvgHistory> {
  if (liveBridge()) return liveRpc<GvgHistory>("gvg_history_many", { sessions });
  if (!inTauri()) return { entries: [], summary: { dragons: [], clans: [] }, sessions: 0, dragons: 0, note: "только в приложении" };
  return invoke<GvgHistory>("gvg_history_many", { sessions });
}

/** Общий PDF по выбранным записям ГВГ. */
export async function gvgHistoryPdf(sessions: string[]): Promise<string> {
  if (!inTauri()) throw new Error("PDF доступен только в приложении PW Warden");
  return invoke<string>("gvg_history_pdf", { sessions });
}

/** Выгрузить историю ГВГ в CSV. */
export async function gvgHistoryExport(): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("gvg_history_export");
}

/** Выгрузить монитор зоны в CSV/Markdown. */
export async function zoneExport(session: string): Promise<string[]> {
  if (!inTauri()) return [];
  return invoke<string[]>("zone_export", { session });
}

/** Один персонаж по ID — для карточки в сырых таблицах. */
export async function character(id: number): Promise<Character | null> {
  if (!inTauri()) return null;
  return invoke<Character | null>("db_character", { id });
}

/** Единая лента событий чата. */
export async function dbEvents(limit = 1000): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_events", { limit });
}

/** События гильдий 4505. */
export async function dbGuildEvents(): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_guild_events");
}

/** Дипломатия гильдий 851. */
export async function dbDiplomacy(): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_diplomacy");
}

/** Удары из всех записей. */
export async function dbDamage(limit = 5000): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_damage", { limit });
}

/** Каталог ID → имя из elements.data. */
export async function dbCatalog(query = "", limit = 1000): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_catalog", { query, limit });
}

/** Записи с потерями/gaps/неполным покрытием. */
export async function dbAnomalies(): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_anomalies");
}

/** Сравнение двух записей по таблицам. */
export async function dbCompare(a: string, b: string): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_compare", { a, b });
}

/** Что появилось в B относительно A и какие поля изменились. */
export async function dbCompareNew(a: string, b: string): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_compare_new", { a, b });
}

export interface Settings {
  my_nick: string;
  auto_decode: boolean;
  map_stand_sec: number;
  map_towers?: boolean;
  ingest_port?: number;
  ingest_token?: string;
}

/** Настройки приложения. */
export async function settingsGet(): Promise<Settings> {
  const share = shareData();
  if (share) return share.settings;
  if (!inTauri()) return { my_nick: "", auto_decode: true, map_stand_sec: 60, map_towers: true };
  return invoke<Settings>("settings_get");
}

export async function settingsSave(
  myNick: string,
  autoDecode: boolean,
  mapStandSec: number,
  mapTowers?: boolean,
  ingestPort?: number,
  ingestToken?: string,
): Promise<void> {
  if (!inTauri()) return;
  await invoke("settings_save", {
    myNick,
    autoDecode,
    mapStandSec,
    mapTowers: mapTowers ?? null,
    ingestPort: ingestPort ?? null,
    ingestToken: ingestToken ?? null,
  });
}

/** Происхождение значений: откуда взято поле персонажа или гильдии. */
export async function observations(entity: string, key: string): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_observations", { entity, key });
}

/** Скрытые строки базы. */
export async function hiddenEntities(): Promise<TableData> {
  if (!inTauri()) return { header: [], rows: [] };
  return invoke<TableData>("db_hidden");
}

/** Вернуть скрытую строку в базу. */
export async function restoreEntity(entity: string, id: number): Promise<void> {
  if (!inTauri()) return;
  await invoke("db_restore", { entity, id });
}

/** Удалить скрытую строку навсегда. */
export async function deleteHiddenEntity(entity: string, id: number): Promise<void> {
  if (!inTauri()) return;
  await invoke("db_delete_hidden", { entity, id });
}

/** Восстановить ключ для записи без рукопожатия. */
export async function recoverKey(dir: string): Promise<string> {
  if (!inTauri()) return "восстановление ключа доступно только в приложении PW Warden";
  return invoke<string>("recover_key", { dir });
}

/** Локальные IPv4-адреса интерфейсов для выбора адаптера. */
export async function devices(): Promise<string[]> {
  return inTauri() ? invoke<string[]>("devices") : ["192.168.0.19", "10.20.0.1"];
}

/** Начать запись трафика в папку (пустой список адресов = все адаптеры). */
export async function startCapture(dir: string, ips: string[] = []): Promise<string> {
  if (!inTauri()) throw new Error("запись доступна только в приложении PW Warden");
  return invoke<string>("start_capture", { dir, ips });
}

/** Расшифровать pcap/pcapng собственным движком. */
export async function decodePcap(path: string, outDir?: string): Promise<string> {
  if (!inTauri()) return "расшифровка доступна только в приложении PW Warden";
  return invoke<string>("decode_pcap", { path, outDir: outDir ?? null });
}

/** Переразобрать запись: заново расшифровать pcap и обновить базу. */
export async function reparseRecording(path: string): Promise<string> {
  if (!inTauri()) return "переразбор доступен только в приложении PW Warden";
  return invoke<string>("reparse_recording", { path });
}

/** Переразобрать записи, сделанные старой версией парсера. */
export async function reparseStale(): Promise<string> {
  if (!inTauri()) return "переразбор доступен только в приложении PW Warden";
  return invoke<string>("reparse_stale");
}

/** Переразобрать все записи заново текущим парсером. */
export async function reparseAll(): Promise<string> {
  if (!inTauri()) return "переразбор доступен только в приложении PW Warden";
  return invoke<string>("reparse_all");
}

/** Расшифровать все записи, у которых есть pcap, но нет разбора. */
export async function decodePending(): Promise<string> {
  if (!inTauri()) return "расшифровка доступна только в приложении PW Warden";
  return invoke<string>("decode_pending");
}

export interface DecodeProgress {
  done: number;
  total: number;
  /** Сколько задач ещё ждёт в очереди. */
  queued?: number;
  name: string;
  /** Этап: подготовка, ключи, расшифровка, таблицы, база, итог. */
  status: "start" | "keys" | "decode" | "tables" | "db" | "done" | "cancelled" | "error";
  /** Текст ошибки текущей записи. */
  error?: string;
  /** Процент внутри этапа расшифровки (по прочитанным байтам pcap). */
  percent?: number | null;
  /** Идёт ли задача прямо сейчас. */
  running?: boolean;
  /** Текущая задача и очередь: каждую запись можно отменить отдельно. */
  items?: { path: string; name: string; running: boolean }[];
}

/** Прогресс фоновой расшифровки. Возвращает функцию отписки. */
export async function onDecodeProgress(cb: (p: DecodeProgress) => void): Promise<() => void> {
  if (!inTauri()) return () => {};
  return listen<DecodeProgress>("decode-progress", (e) => cb(e.payload));
}

/** Итог фоновой расшифровки. Возвращает функцию отписки. */
export async function onDecodeDone(cb: (msg: string) => void): Promise<() => void> {
  if (!inTauri()) return () => {};
  return listen<string>("decode-done", (e) => cb(e.payload));
}

/** Новая папка в «Присланных»: watcher уже увидел изменение. */
export async function onIncomingChanged(cb: () => void): Promise<() => void> {
  if (!inTauri()) return () => {};
  return listen("incoming-changed", () => cb());
}

/** Остановить фоновую расшифровку после текущей записи. */
export async function cancelDecode(): Promise<boolean> {
  if (!inTauri()) return false;
  return invoke<boolean>("cancel_decode");
}

/** Отменить одну запись в очереди расшифровки (текущую или ожидающую). */
export async function cancelDecodeJob(path: string): Promise<string> {
  if (!inTauri()) return "очередь доступна только в приложении PW Warden";
  return invoke<string>("cancel_decode_job", { path });
}

/** Идёт ли фоновая расшифровка прямо сейчас. */
export async function decodeRunning(): Promise<boolean> {
  if (!inTauri()) return false;
  return invoke<boolean>("decode_status");
}

/** Последний прогресс расшифровки: этап и запись. */
export async function decodeProgress(): Promise<DecodeProgress> {
  if (!inTauri()) {
    return { done: 0, total: 0, name: "", status: "done", running: false };
  }
  return invoke<DecodeProgress>("decode_progress");
}

/** Распаковать присланный ZIP в папку «Присланные». */
export async function importIncomingZip(path: string): Promise<string> {
  if (!inTauri()) return "импорт ZIP доступен только в приложении PW Warden";
  return invoke<string>("import_incoming_zip", { path });
}

/** Скопировать сторонний pcap в «Присланные» вместе с ключами. */
export async function importIncomingRecording(pcap: string, keys?: string): Promise<string> {
  if (!inTauri()) throw new Error("импорт записей доступен только в приложении PW Warden");
  return invoke<string>("import_incoming_recording", { pcap, keys: keys ?? null });
}

/** Скопировать папку с записями (одну или несколько) в «Присланные». */
export async function importIncomingFolder(dir: string): Promise<string> {
  if (!inTauri()) throw new Error("импорт папок доступен только в приложении PW Warden");
  return invoke<string>("import_incoming_folder", { dir });
}

/** Слить несколько pcap/pcapng в одну запись в «Присланные». */
export async function mergePcaps(paths: string[], keys?: string, name?: string): Promise<string> {
  if (!inTauri()) throw new Error("объединение pcap доступно только в приложении PW Warden");
  return invoke<string>("merge_pcaps", { paths, keys: keys ?? null, name: name ?? null });
}

/** Перенести исходные записи в архив после объединения и пересобрать базу. */
export async function archiveMergedSources(sources: string[], merged: string): Promise<string> {
  if (!inTauri()) throw new Error("архив объединённых записей доступен только в приложении PW Warden");
  return invoke<string>("archive_merged_sources", { sources, merged });
}

/** Запустить живую ссылку на карту (локальный HTTP/WebSocket-сервер). */
export async function liveStart(html: string, name: string): Promise<string> {
  if (!inTauri()) throw new Error("живая ссылка доступна только в приложении PW Warden");
  return invoke<string>("live_start", { html, name });
}

/** Остановить живую ссылку. */
export async function liveStop(): Promise<string> {
  if (!inTauri()) return "";
  return invoke<string>("live_stop");
}

/** Адрес запущенной живой ссылки, если она есть. */
/** Разослать ключевые таргеты всем зрителям живой ссылки. */
export async function liveTargets(list: string[]): Promise<void> {
  if (!inTauri()) return;
  return invoke("live_targets", { list });
}

export async function liveStatus(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("live_status");
}

/** Запустить приём записей от Recorder (ZIP по HTTP). Возвращает адрес. */
export async function ingestStart(port: number, token: string): Promise<string> {
  if (!inTauri()) throw new Error("приём записей доступен только в приложении PW Warden");
  return invoke<string>("ingest_start", { port, token });
}

/** Остановить приём записей. */
export async function ingestStop(): Promise<boolean> {
  if (!inTauri()) return false;
  return invoke<boolean>("ingest_stop");
}

/** Адрес запущенного приёма, если он идёт. */
export async function ingestStatus(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("ingest_status");
}

/** Остановить запись и вернуть путь к pcap (для авторазбора). */
export async function stopCapture(): Promise<string | null> {
  if (!inTauri()) return null;
  return invoke<string | null>("stop_capture");
}

export interface CaptureStatus {
  running: boolean;
  pcap: string;
  packets: number;
  bytes: number;
  /** Пакеты посторонних программ, которые не пишутся в pcap. */
  skipped: number;
  seconds: number;
  /** 1 — рукопожатие поймано, 0 — нет. */
  handshakes: number;
  /** Сколько ключей выведено из pcap. */
  keys: number;
  /** Сколько пакетов уже расшифровано в файлы во время записи. */
  decoded_packets?: number;
}

/** Текущее состояние записи. */
export async function captureStatus(): Promise<CaptureStatus> {
  if (!inTauri()) return { running: false, pcap: "", packets: 0, bytes: 0, skipped: 0, seconds: 0, handshakes: 0, keys: 0, decoded_packets: 0 };
  return invoke<CaptureStatus>("capture_status");
}

/** Реплики игрока из всех чатов. */
export async function playerLines(nick: string): Promise<TableData> {
  if (!inTauri()) {
    const rows = DEMO_CHAT.rows.filter((r) => r[4] === nick);
    return { header: DEMO_CHAT.header, rows };
  }
  return invoke<TableData>("player_lines", { nick });
}

/** Стандартная папка новых записей. */
export async function defaultCaptureDir(): Promise<string> {
  return inTauri() ? invoke<string>("default_capture_dir") : "C:\\Projects\\Клан-доблесть\\PW-Warden\\Данные\\Записи\\Мои";
}

/** Удалить запись: папка уезжает в «_Удалённые» и возвращается вручную. */
export async function deleteRecording(path: string): Promise<string> {
  if (!inTauri()) throw new Error("удаление доступно только в приложении PW Warden");
  return invoke<string>("delete_recording", { path });
}

/** Записи в корзине `_Удалённые`. */
export async function deletedRecordings(): Promise<Recording[]> {
  return inTauri() ? invoke<Recording[]>("deleted_recordings") : [];
}

/** Вернуть запись из корзины. */
export async function restoreRecording(path: string): Promise<string> {
  if (!inTauri()) throw new Error("восстановление доступно только в приложении PW Warden");
  return invoke<string>("restore_recording", { path });
}

/** Удалить запись из корзины навсегда. */
export async function deleteRecordingForever(path: string): Promise<string> {
  if (!inTauri()) throw new Error("удаление доступно только в приложении PW Warden");
  return invoke<string>("delete_recording_forever", { path });
}

/** Перезаписать таблицу записи после ручной правки. */
export async function saveTable(session: string, name: string, header: string[], rows: string[][]): Promise<void> {
  if (!inTauri()) return;
  await invoke("save_table", { session, name, header, rows });
}

/** Перезаписать чат записи после ручной правки. */
export async function saveChat(session: string, header: string[], rows: string[][]): Promise<void> {
  if (!inTauri()) return;
  await invoke("save_chat", { session, header, rows });
}

/** Перезаписать список клана последней записи. */
export async function saveMyClan(header: string[], rows: string[][]): Promise<void> {
  if (!inTauri()) return;
  await invoke("my_clan_save", { header, rows });
}

/** Список клана из последней записи (clan.csv). */
export async function myClan(): Promise<TableData> {
  if (!inTauri()) return DEMO_CLAN;
  return invoke<TableData>("my_clan");
}

/** Сохранить ручную правку персонажа. */
export async function saveCharacter(c: Character): Promise<void> {
  if (!inTauri()) return;
  await invoke("character_save", {
    id: c.id,
    nick: c.nick,
    cls: c.cls,
    guild: c.guild,
    guildId: c.guild_id,
    level: c.level,
    post: c.post,
  });
}

/** Скрыть персонажа из базы. */
export async function deleteCharacter(id: number): Promise<void> {
  if (!inTauri()) return;
  await invoke("character_delete", { id });
}

/** Сохранить ручную правку гильдии. */
export async function saveGuild(g: Guild): Promise<void> {
  if (!inTauri()) return;
  await invoke("guild_save", { id: g.id, name: g.name, members: g.members, master: g.master });
}

/** Скрыть гильдию из базы. */
export async function deleteGuild(id: number): Promise<void> {
  if (!inTauri()) return;
  await invoke("guild_delete", { id });
}

export interface WardenServerConfig {
  url: string;
  adminToken: string;
  ageKey: string;
  publicKey: string;
}

/** Настройки сервера приёма записей Warden. */
export async function wardenServerConfigGet(): Promise<WardenServerConfig> {
  if (!inTauri()) return { url: "", adminToken: "", ageKey: "", publicKey: "" };
  return invoke<WardenServerConfig>("warden_server_config_get");
}

export async function wardenServerConfigSet(
  url: string,
  adminToken: string,
  ageKey: string,
): Promise<WardenServerConfig> {
  if (!inTauri()) return { url, adminToken, ageKey, publicKey: "" };
  return invoke<WardenServerConfig>("warden_server_config_set", { url, adminToken, ageKey });
}

export async function wardenServerGenerateKey(): Promise<WardenServerConfig> {
  if (!inTauri()) throw new Error("ключ доступен только в приложении PW Warden");
  return invoke<WardenServerConfig>("warden_server_generate_key");
}

export async function wardenServerImport(): Promise<string> {
  if (!inTauri()) throw new Error("импорт с сервера доступен только в приложении PW Warden");
  return invoke<string>("warden_server_import");
}
