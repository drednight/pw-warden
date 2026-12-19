/** Группировка записей по дням: одна «папка» на день с общим названием. */
import type { Recording } from "../types";
import { mskTime } from "../util";

export interface RecItem {
  r: Recording;
  i: number;
}

export interface RecDayGroup {
  /** Ключ дня: `ДД.ММ.ГГГГ` или `без даты`. */
  key: string;
  date: string;
  times: string[];
  recorders: string[];
  /** Дата · промежутки записей · ники (свои записи — «моя»). */
  label: string;
  items: RecItem[];
}

const SERVICE_WORDS = [
  "гвг",
  "объединенный",
  "объединённый",
  "merged",
  "combined",
  "запись",
  "моя",
  "my",
  "all",
  "все",
];

/** Ники из имени папки записи: «13-12-2026 20-45 мешок» → [«мешок»].
 *  Объединённые папки вида «13.12.2026 21_56 (… Дреднайт + … мeшок)» разбираются по частям. */
export function recorderNicks(name: string): string[] {
  const looksDate = (w: string): boolean => /[-.]/.test(w) && /^[\d._-]+$/.test(w);
  const looksTime = (w: string): boolean => /^\d{1,2}[-:_]\d{2}$/.test(w);
  const skip = (w: string): boolean => SERVICE_WORDS.includes(w.toLowerCase());
  const out: string[] = [];
  for (const part of name.replace(/[()]/g, " ").split("+")) {
    const nick = part
      .split(/\s+/)
      .filter((w) => w && !looksDate(w) && !looksTime(w) && !skip(w))
      .join(" ")
      .trim();
    if (nick && !out.includes(nick)) out.push(nick);
  }
  return out;
}

/** Сгруппировать записи по дню; порядок групп и элементов сохраняется. */
export function groupRecordingsByDay(items: RecItem[]): RecDayGroup[] {
  const map = new Map<string, RecDayGroup>();
  for (const it of items) {
    const stamp = it.r.started ? mskTime(it.r.started) : "";
    const [date, time] = stamp ? stamp.split(" ") : ["", ""];
    const key = date || "без даты";
    let g = map.get(key);
    if (!g) {
      g = { key, date: key, times: [], recorders: [], label: "", items: [] };
      map.set(key, g);
    }
    g.items.push(it);
    if (time && !g.times.includes(time)) g.times.push(time);
    const nicks = it.r.incoming ? recorderNicks(it.r.name) : ["моя"];
    for (const nick of nicks) {
      if (!g.recorders.includes(nick)) g.recorders.push(nick);
    }
  }
  const groups = [...map.values()];
  for (const g of groups) {
    g.times.sort();
    const mine = g.recorders.filter((n) => n === "моя");
    g.recorders = [
      ...g.recorders.filter((n) => n !== "моя").sort((a, b) => a.localeCompare(b, "ru")),
      ...mine,
    ];
    g.label = [g.date, g.times.join(", "), g.recorders.join("+")].filter(Boolean).join(" · ");
  }
  return groups;
}
