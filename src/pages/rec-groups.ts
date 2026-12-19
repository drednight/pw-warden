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

/** Ник из имени папки записи: «13-12-2026 20-45 мешок» → «мешок». */
export function recorderNick(name: string): string | null {
  const looksDate = (w: string): boolean => {
    const t = w.replace(/[()]/g, "");
    return /[-.]/.test(t) && /^[\d._-]+$/.test(t);
  };
  const looksTime = (w: string): boolean => /^\d{1,2}[-:]\d{2}$/.test(w);
  const skip = (w: string): boolean => SERVICE_WORDS.includes(w.toLowerCase());
  const kept = name
    .split(/\s+/)
    .filter((w) => w && !looksDate(w) && !looksTime(w) && !skip(w));
  const nick = kept.join(" ").trim();
  return nick || null;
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
    const nick = it.r.incoming ? recorderNick(it.r.name) : "моя";
    if (nick && !g.recorders.includes(nick)) g.recorders.push(nick);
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
