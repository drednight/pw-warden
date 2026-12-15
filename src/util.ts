/** Экранирование текста для шаблонов HTML. */
export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Число с разрядами, как в отчётах PWtool. */
export function num(n: number): string {
  return n.toLocaleString("ru-RU");
}

/** Размер в байтах/КБ/МБ. */
export function bytes(n: number): string {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

/** Unix-секунды -> «ДД.ММ.ГГГГ ЧЧ:ММ» по Москве. */
export function mskTime(epoch: number): string {
  if (!epoch) return "";
  const d = new Date((epoch + 3 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, "0");

/** Понедельник недели (МСК) как `ГГГГ-ММ-ДД`. */
export function weekStartOf(ts: number): string {
  if (!ts) return "";
  const d = new Date((ts + 3 * 3600) * 1000);
  const shift = (d.getUTCDay() + 6) % 7;
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - shift * DAY_MS;
  const m = new Date(monday);
  return `${m.getUTCFullYear()}-${pad2(m.getUTCMonth() + 1)}-${pad2(m.getUTCDate())}`;
}

/** Подпись недели по её понедельнику: `ДД.ММ-ДД.ММ`. */
export function weekLabel(start: string): string {
  if (!start) return "";
  const [y, m, d] = start.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  const fmt = (t: number) => {
    const x = new Date(t);
    return `${pad2(x.getUTCDate())}.${pad2(x.getUTCMonth() + 1)}`;
  };
  return `${fmt(base)}-${fmt(base + 6 * DAY_MS)}`;
}
