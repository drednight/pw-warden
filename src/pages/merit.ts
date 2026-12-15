/** «Доблесть»: недельная доблесть клана и месячное единство гильдий. */
import { meritClan, meritHide, meritUnity, rosterExport } from "../api";
import { mountGrid } from "../components/grid";
import type { MeritPoint, PageResult, UnityPoint } from "../types";
import { esc, num } from "../util";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

const pad = (n: number) => String(n).padStart(2, "0");
const msk = (ts: number) => new Date((ts + 3 * 3600) * 1000);
const dayKey = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
/** Единство обновляется в понедельник после 03:00 МСК: месяц считаем по UTC. */
const unityMonthKey = (ts: number) => monthKey(new Date(ts * 1000));

function weekStartOf(ts: number): string {
  const d = msk(ts);
  const shift = (d.getUTCDay() + 6) % 7;
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - shift * DAY_MS;
  return dayKey(new Date(monday));
}

interface WeekDay {
  key: string;
  label: string;
}

function weekDays(start: string): WeekDay[] {
  const [y, m, d] = start.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  return WEEKDAYS.map((name, i) => {
    const date = new Date(base + i * DAY_MS);
    return {
      key: dayKey(date),
      label: `${name} ${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}`,
    };
  });
}

function weekLabel(start: string): string {
  const days = weekDays(start);
  const first = start.slice(8, 10) + "." + start.slice(5, 7);
  const last = days[6].key.slice(8, 10) + "." + days[6].key.slice(5, 7);
  return `${first}-${last}`;
}

/** Неделя единства: граница — понедельник 03:00 МСК, это 00:00 UTC. */
function unityWeekLabel(ts: number): string {
  const d = new Date(ts * 1000);
  const shift = (d.getUTCDay() + 6) % 7;
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - shift * DAY_MS;
  const start = new Date(monday);
  const end = new Date(monday + 6 * DAY_MS);
  const fmt = (x: Date) => `${pad(x.getUTCDate())}.${pad(x.getUTCMonth() + 1)}`;
  return `${fmt(start)}-${fmt(end)}`;
}

function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

function delta(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

/** Короткая запись крупных сумм для подписи на графике. */
function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}кк`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}к`;
  return String(n);
}

interface BarPoint {
  key: string;
  label: string;
  value: number;
}

/** Горизонтальные полосы: подписи читаются лучше, чем у вертикальных. */
function barChart(title: string, points: BarPoint[], selected: string): string {
  if (!points.length) return "";
  const max = Math.max(...points.map((p) => p.value), 1);
  return `<div class="mchart"><div class="mchart-title">${esc(title)}</div><div class="mrows">${points
    .map(
      (p) =>
        `<div class="mrow ${p.key === selected ? "on" : ""}" title="${esc(p.label)}: ${esc(compact(p.value))}">
          <span class="mlabel">${esc(p.label)}</span>
          <span class="mtrack"><i style="width:${Math.max(2, Math.round((100 * p.value) / max))}%"></i></span>
          <b>${esc(compact(p.value))}</b>
        </div>`,
    )
    .join("")}</div></div>`;
}

/** Сумма последних известных значений доблести по неделям. */
function weekTotals(points: MeritPoint[]): BarPoint[] {
  const weeks = new Map<string, Map<number, { ts: number; merit: number }>>();
  for (const p of points) {
    const week = weekStartOf(p.ts);
    const chars = weeks.get(week) ?? new Map<number, { ts: number; merit: number }>();
    const old = chars.get(p.id);
    if (!old || p.ts >= old.ts) chars.set(p.id, { ts: p.ts, merit: p.merit });
    weeks.set(week, chars);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, chars]) => ({
      key,
      label: weekLabel(key),
      value: [...chars.values()].reduce((sum, x) => sum + x.merit, 0),
    }));
}

/** Сумма последних известных значений единства по месяцам. */
function unityTotals(points: UnityPoint[]): BarPoint[] {
  const months = new Map<string, Map<number, { ts: number; unity: number }>>();
  for (const p of points) {
    const month = unityMonthKey(p.ts);
    const guilds = months.get(month) ?? new Map<number, { ts: number; unity: number }>();
    const old = guilds.get(p.id);
    if (!old || p.ts >= old.ts) guilds.set(p.id, { ts: p.ts, unity: p.unity });
    months.set(month, guilds);
  }
  return [...months.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, guilds]) => ({
      key,
      label: monthLabel(key),
      value: [...guilds.values()].reduce((sum, x) => sum + x.unity, 0),
    }));
}

/** Оставить последние 16 точек, но не потерять выбранную. */
function chartPoints(all: BarPoint[], selected: string): BarPoint[] {
  let shown = all.slice(-16);
  if (!shown.some((p) => p.key === selected)) {
    const cur = all.find((p) => p.key === selected);
    if (cur) shown = [cur, ...shown.slice(-15)];
  }
  return shown;
}

function iconCell(gid: number, icons: Record<string, string[]>): string {
  const file = gid ? icons[String(gid)]?.[0] : undefined;
  return file ? `\u0001/guild_icons/${file}` : "";
}

function loadIcons(): Promise<Record<string, string[]>> {
  return fetch("/guild_icons.json")
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, string[]>>) : {}))
    .catch(() => ({}));
}

interface ClanRow {
  id: number;
  nick: string;
  raw: (number | undefined)[];
  cells: string[];
  total: number;
}

interface UnityRow {
  id: number;
  name: string;
  cells: string[];
  total: number;
}

export async function renderMerit(): Promise<PageResult> {
  const [clan, unity, icons] = await Promise.all([meritClan(), meritUnity(), loadIcons()]);

  return {
    html: `
      <div class="title-row"><h1>Доблесть</h1><span class="sub">недельная доблесть клана и месячное единство</span></div>
      <div class="tabs" id="merit-tabs">
        <button data-mtab="clan" class="on">Мой клан</button>
        <button data-mtab="unity">Единство</button>
        <button data-mtab="roster">Состав</button>
      </div>
      <div id="merit-controls" style="margin-bottom:8px"></div>
      <div id="merit-grid"></div>`,
    mount: (root) => {
      let tab: "clan" | "unity" | "roster" = "clan";
      let week = "";
      let month = "";
      let weekA = "";
      let weekB = "";
      let sortKey = "total";
      let sortDir = "desc";
      let filterDay = 0;

      let weeks = Array.from(new Set(clan.map((p) => weekStartOf(p.ts)))).sort().reverse();
      let months = Array.from(new Set(unity.map((p) => unityMonthKey(p.ts)))).sort();
      week = weeks[0] ?? "";
      month = months[months.length - 1] ?? "";
      weekB = weeks[0] ?? "";
      weekA = weeks[1] ?? weeks[0] ?? "";

      const refreshWeeks = () => {
        weeks = Array.from(new Set(clan.map((p) => weekStartOf(p.ts)))).sort().reverse();
        if (!weeks.includes(week)) week = weeks[0] ?? "";
        if (!weeks.includes(weekA)) weekA = weeks[0] ?? "";
        if (!weeks.includes(weekB)) weekB = weeks[0] ?? "";
      };
      const removeClan = async (id: number) => {
        await meritHide("character", id);
        for (let i = clan.length - 1; i >= 0; i--) {
          if (clan[i].id === id) clan.splice(i, 1);
        }
        refreshWeeks();
        draw();
      };
      const removeUnity = async (id: number) => {
        await meritHide("guild", id);
        for (let i = unity.length - 1; i >= 0; i--) {
          if (unity[i].id === id) unity.splice(i, 1);
        }
        months = Array.from(new Set(unity.map((p) => unityMonthKey(p.ts)))).sort();
        if (!months.includes(month)) month = months[months.length - 1] ?? "";
        draw();
      };

      const draw = () => {
        root.querySelectorAll<HTMLElement>("[data-mtab]").forEach((b) => {
          b.classList.toggle("on", b.dataset.mtab === tab);
        });
        const controls = root.querySelector<HTMLElement>("#merit-controls")!;
        const grid = root.querySelector<HTMLElement>("#merit-grid")!;
        if (tab === "clan") {
          drawClan(
            controls,
            grid,
            weeks,
            week,
            clan,
            sortKey,
            sortDir,
            filterDay,
            (w) => { week = w; draw(); },
            (v) => { sortKey = v; draw(); },
            (v) => { sortDir = v; draw(); },
            (v) => { filterDay = v; draw(); },
            removeClan,
          );
        } else if (tab === "unity") {
          drawUnity(controls, grid, months, month, unity, icons, (m) => { month = m; draw(); }, removeUnity);
        } else {
          drawRoster(
            controls,
            grid,
            weeks,
            weekA,
            weekB,
            clan,
            (v) => { weekA = v; draw(); },
            (v) => { weekB = v; draw(); },
            removeClan,
          );
        }
      };

      root.addEventListener("click", (e) => {
        const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mtab]");
        if (!b) return;
        tab = b.dataset.mtab as "clan" | "unity" | "roster";
        draw();
      });

      draw();
    },
  };
}

function drawClan(
  controls: HTMLElement,
  grid: HTMLElement,
  weeks: string[],
  week: string,
  points: MeritPoint[],
  sortKey: string,
  sortDir: string,
  filterDay: number,
  onWeek: (w: string) => void,
  onSortKey: (v: string) => void,
  onSortDir: (v: string) => void,
  onFilterDay: (v: number) => void,
  onDelete: (id: number) => Promise<void>,
): void {
  if (!weeks.length) {
    controls.innerHTML = "";
    grid.innerHTML = `<div class="empty"><b>Нет данных о доблести</b>Нужны записи с составом клана (clan.csv).</div>`;
    return;
  }
  const days = weekDays(week);
  const dayIndex = new Map(days.map((d, i) => [d.key, i]));
  const chars = new Map<number, { nick: string; days: Map<number, { ts: number; merit: number }> }>();
  for (const p of points) {
    if (weekStartOf(p.ts) !== week) continue;
    const di = dayIndex.get(dayKey(msk(p.ts)));
    if (di === undefined) continue;
    const c = chars.get(p.id) ?? { nick: p.nick, days: new Map() };
    if (p.nick) c.nick = p.nick;
    const old = c.days.get(di);
    if (!old || p.ts >= old.ts) c.days.set(di, { ts: p.ts, merit: p.merit });
    chars.set(p.id, c);
  }

  const rows: ClanRow[] = [];
  for (const [id, c] of chars) {
    let prev = 0;
    const raw: (number | undefined)[] = [];
    const cells = days.map((_, i) => {
      const hit = c.days.get(i);
      raw.push(hit?.merit);
      if (!hit) return "";
      const d = hit.merit - prev;
      prev = hit.merit;
      return `${delta(d)} (${hit.merit})`;
    });
    rows.push({ id, nick: c.nick, raw, cells, total: prev });
  }

  const shown = filterDay > 0 ? rows.filter((r) => r.raw[filterDay - 1] !== undefined) : rows;
  if (sortKey !== "none") {
    const dir = sortDir === "asc" ? 1 : -1;
    const value = (r: ClanRow): number => {
      if (sortKey === "total") return r.total;
      const i = Number(sortKey.startsWith("day-") ? sortKey.slice(4) : 0);
      return r.raw[i] ?? (dir === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
    };
    shown.sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av !== bv) return (av < bv ? -1 : 1) * dir;
      return a.nick.localeCompare(b.nick);
    });
  }

  const weekOptions = weeks
    .map((w) => `<option value="${w}"${w === week ? " selected" : ""}>${weekLabel(w)}</option>`)
    .join("");
  const sortOptions = [
    ["total", "Итого"],
    ...days.map((d, i) => [`day-${i}`, d.label]),
    ["none", "Без сортировки"],
  ]
    .map(([v, label]) => `<option value="${v}"${v === sortKey ? " selected" : ""}>${label}</option>`)
    .join("");
  const dirOptions = [
    ["desc", "По убыванию"],
    ["asc", "По возрастанию"],
  ]
    .map(([v, label]) => `<option value="${v}"${v === sortDir ? " selected" : ""}>${label}</option>`)
    .join("");
  const filterOptions = ["Все дни", ...days.map((d) => d.label)]
    .map((label, i) => `<option value="${i}"${i === filterDay ? " selected" : ""}>${label}</option>`)
    .join("");
  const disabled = sortKey === "none" ? " disabled" : "";
  controls.innerHTML = `<div class="row" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <label class="muted" style="font-size:12px">Неделя:</label>
    <select id="merit-week" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${weekOptions}</select>
    <label class="muted" style="font-size:12px">Сортировать:</label>
    <select id="merit-sort" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${sortOptions}</select>
    <select id="merit-dir"${disabled} style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${dirOptions}</select>
    <label class="muted" style="font-size:12px">День:</label>
    <select id="merit-day" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${filterOptions}</select>
    <span class="chip">${shown.length} персонажей</span>
  </div>`;
  controls.querySelector<HTMLSelectElement>("#merit-week")!.onchange = (e) =>
    onWeek((e.target as HTMLSelectElement).value);
  controls.querySelector<HTMLSelectElement>("#merit-sort")!.onchange = (e) =>
    onSortKey((e.target as HTMLSelectElement).value);
  controls.querySelector<HTMLSelectElement>("#merit-dir")!.onchange = (e) =>
    onSortDir((e.target as HTMLSelectElement).value);
  controls.querySelector<HTMLSelectElement>("#merit-day")!.onchange = (e) =>
    onFilterDay(Number((e.target as HTMLSelectElement).value));

  const chart = barChart(
    "Доблесть по неделям · сумма последних значений",
    chartPoints(weekTotals(points), week),
    week,
  );
  grid.innerHTML = `${chart}<div data-gridbox="merit-clan"></div>`;
  mountGrid(
    grid,
    "merit-clan",
    ["id", "id персонажа", "Ник персонажа", ...days.map((d) => d.label), "Итого"],
    shown.map((r, i) => [String(i + 1), String(r.id), r.nick, ...r.cells, String(r.total)]),
    {
      defaultWrap: true,
      noFilter: Array.from({ length: 3 + days.length + 1 }, (_, i) => i),
      onDeleteRow: async (i) => {
        const r = shown[i];
        if (r) await onDelete(r.id);
      },
    },
  );
}

/** Состав клана на неделю: последняя запись каждого персонажа. */
function weekRoster(
  points: MeritPoint[],
  week: string,
): Map<number, { nick: string; merit: number; ts: number }> {
  const map = new Map<number, { nick: string; merit: number; ts: number }>();
  for (const p of points) {
    if (weekStartOf(p.ts) !== week) continue;
    const old = map.get(p.id);
    if (!old || p.ts >= old.ts) {
      map.set(p.id, { nick: p.nick || old?.nick || "", merit: p.merit, ts: p.ts });
    }
  }
  return map;
}

function drawRoster(
  controls: HTMLElement,
  grid: HTMLElement,
  weeks: string[],
  weekA: string,
  weekB: string,
  points: MeritPoint[],
  onA: (v: string) => void,
  onB: (v: string) => void,
  onDelete: (id: number) => Promise<void>,
): void {
  if (weeks.length < 2) {
    controls.innerHTML = "";
    grid.innerHTML = `<div class="empty"><b>Недостаточно недель</b>Для сравнения состава нужны записи минимум за две недели.</div>`;
    return;
  }
  const before = weekRoster(points, weekA);
  const after = weekRoster(points, weekB);
  const rows: string[][] = [];
  let arrived = 0;
  let left = 0;
  let changed = 0;
  for (const [id, cur] of after) {
    const old = before.get(id);
    if (!old) {
      arrived += 1;
      rows.push(["пришёл", String(id), cur.nick, "—", num(cur.merit), "—"]);
    } else if (old.merit !== cur.merit) {
      changed += 1;
      rows.push([
        "остался",
        String(id),
        cur.nick,
        num(old.merit),
        num(cur.merit),
        delta(cur.merit - old.merit),
      ]);
    }
  }
  for (const [id, old] of before) {
    if (after.has(id)) continue;
    left += 1;
    rows.push(["ушёл", String(id), old.nick, num(old.merit), "—", "—"]);
  }
  const order = new Map([
    ["пришёл", 0],
    ["ушёл", 1],
    ["остался", 2],
  ]);
  rows.sort(
    (a, b) =>
      (order.get(a[0]) ?? 9) - (order.get(b[0]) ?? 9) || a[2].localeCompare(b[2]),
  );

  const header = ["Статус", "id", "Ник", "Доблесть было", "Доблесть стало", "Изменение"];
  const options = (current: string) =>
    weeks
      .map((w) => `<option value="${w}"${w === current ? " selected" : ""}>${weekLabel(w)}</option>`)
      .join("");
  controls.innerHTML = `<div class="row" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <label class="muted" style="font-size:12px">Было:</label>
    <select id="roster-a" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${options(weekA)}</select>
    <label class="muted" style="font-size:12px">Стало:</label>
    <select id="roster-b" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${options(weekB)}</select>
    <span class="chip ok-text">пришли: ${arrived}</span>
    <span class="chip warn-text">ушли: ${left}</span>
    <span class="chip">изменили доблесть: ${changed}</span>
    <button class="btn sm" data-roster-export title="Выгрузить таблицу в CSV">⇩ CSV</button>
    <span id="roster-export-status" class="muted" style="font-size:11px;word-break:break-all"></span>
  </div>`;
  controls.querySelector<HTMLSelectElement>("#roster-a")!.onchange = (e) =>
    onA((e.target as HTMLSelectElement).value);
  controls.querySelector<HTMLSelectElement>("#roster-b")!.onchange = (e) =>
    onB((e.target as HTMLSelectElement).value);
  controls.querySelector<HTMLButtonElement>("[data-roster-export]")!.onclick = () => {
    const out = controls.querySelector<HTMLElement>("#roster-export-status");
    if (out) out.textContent = "выгружаю…";
    const name = `состав_${weekA}_${weekB}.csv`;
    void rosterExport(name, header, rows)
      .then((path) => {
        if (out) out.textContent = path ? `готово: ${path}` : "только в приложении";
      })
      .catch((e) => {
        if (out) out.textContent = `ошибка: ${e}`;
      });
  };

  grid.innerHTML = `<div class="mchart"><div class="mchart-title">Состав клана: ${weekLabel(weekA)} → ${weekLabel(weekB)}</div>
      <div class="muted" style="font-size:11px">Показаны пришедшие, ушедшие и изменившие доблесть. Остальные не выводятся.</div></div>
    <div data-gridbox="merit-roster"></div>`;
  mountGrid(grid, "merit-roster", header, rows, {
    defaultWrap: true,
    noFilter: [1],
    onDeleteRow: async (i) => {
      const id = Number(rows[i]?.[1]);
      if (id) await onDelete(id);
    },
  });
}

function drawUnity(
  controls: HTMLElement,
  grid: HTMLElement,
  months: string[],
  month: string,
  points: UnityPoint[],
  icons: Record<string, string[]>,
  onMonth: (m: string) => void,
  onDelete: (id: number) => Promise<void>,
): void {
  if (!months.length) {
    controls.innerHTML = "";
    grid.innerHTML = `<div class="empty"><b>Нет данных о единстве</b>Нужны записи с таблицей гильдий (guilds.csv).</div>`;
    return;
  }
  const latest = new Map<string, number>();
  for (const p of points) {
    const mk = unityMonthKey(p.ts);
    if (!latest.has(mk) || p.ts > (latest.get(mk) ?? 0)) latest.set(mk, p.ts);
  }
  const monthTitle = (m: string) => {
    const ts = latest.get(m);
    return ts ? `${monthLabel(m)} · ${unityWeekLabel(ts)}` : monthLabel(m);
  };
  const shown = months.filter((m) => m <= month);
  const guilds = new Map<number, { name: string; values: Map<string, { ts: number; unity: number }> }>();
  for (const p of points) {
    const mk = unityMonthKey(p.ts);
    if (!shown.includes(mk)) continue;
    const g = guilds.get(p.id) ?? { name: p.name, values: new Map() };
    if (p.name) g.name = p.name;
    const old = g.values.get(mk);
    if (!old || p.ts >= old.ts) g.values.set(mk, { ts: p.ts, unity: p.unity });
    guilds.set(p.id, g);
  }

  const rows: UnityRow[] = [];
  for (const [id, g] of guilds) {
    let prev = 0;
    let any = false;
    const cells = shown.map((mk) => {
      const hit = g.values.get(mk);
      if (!hit) return "";
      any = true;
      const d = hit.unity - prev;
      prev = hit.unity;
      return String(d);
    });
    if (any) rows.push({ id, name: g.name || `ID ${id}`, cells, total: prev });
  }
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const options = months
    .map((m) => `<option value="${m}"${m === month ? " selected" : ""}>${monthTitle(m)}</option>`)
    .join("");
  controls.innerHTML = `<div class="row" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <label class="muted" style="font-size:12px">Месяц:</label>
    <select id="merit-month" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">${options}</select>
    <span class="chip">${rows.length} гильдий</span>
    <span class="muted" style="font-size:11px">единство на последнюю запись месяца; в скобках — неделя</span>
  </div>`;
  controls.querySelector<HTMLSelectElement>("#merit-month")!.onchange = (e) =>
    onMonth((e.target as HTMLSelectElement).value);

  const chart = barChart(
    "Единство по месяцам · сумма по гильдиям",
    chartPoints(unityTotals(points), month),
    month,
  );
  grid.innerHTML = `${chart}<div data-gridbox="merit-unity"></div>`;
  mountGrid(
    grid,
    "merit-unity",
    ["id", "id клана", "Иконка", "Название клана", ...shown.map(monthTitle), "Итого"],
    rows.map((r, i) => [String(i + 1), String(r.id), iconCell(r.id, icons), r.name, ...r.cells, String(r.total)]),
    {
      defaultWrap: true,
      noFilter: Array.from({ length: 4 + shown.length + 1 }, (_, i) => i),
      onDeleteRow: async (i) => {
        const r = rows[i];
        if (r) await onDelete(r.id);
      },
    },
  );
}
