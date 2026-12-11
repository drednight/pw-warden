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
