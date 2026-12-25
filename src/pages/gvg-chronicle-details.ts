/** Подробные таблицы-детализация для «ГВГ · Хроника»: открываются поверх страницы. */
import type {
  GvgFocus,
  GvgJournalPairs,
  StructuresReport,
} from "../types";
import { esc } from "../util";
import { skillIconHtml } from "../skill-icons";
import {
  chronicleClans,
  chronicleDragonDamage,
  chronicleDragonClans,
  chronicleDragons,
  chronicleKpis,
  chronicleTopPlayers,
  clanColor,
  exactNum,
  fmtClock,
  journalKindColor,
  shortNum,
} from "./gvg-chronicle-core";
import type {
  ChronicleBeat,
  ChronicleData,
  ChronicleRange,
  ChronicleRhythm,
} from "./gvg-chronicle-core";

export type ChronicleDrillKind =
  | "overview"
  | "rhythm"
  | "beats"
  | "players"
  | "clans"
  | "dragons"
  | "heal"
  | "journal"
  | "deaths"
  | "map"
  | "structures"
  | "player";

export interface ChronicleJournalPairsState {
  kind: string;
  skill: number;
  label: string;
  loading?: boolean;
  data?: GvgJournalPairs;
  error?: string;
}

export interface ChronicleDrillContext {
  data: ChronicleData;
  range: ChronicleRange;
  rhythm?: ChronicleRhythm;
  beats?: ChronicleBeat[];
  structures?: StructuresReport;
  structuresLoading?: boolean;
  selectedPlayer?: number | null;
  focus?: GvgFocus;
  focusLoading?: boolean;
  journalPairs?: ChronicleJournalPairsState;
}

interface HeadCell {
  label: string;
  num?: boolean;
}

function tbl(headers: HeadCell[], rows: string[][], empty = "Нет данных для таблицы."): string {
  if (!rows.length) return `<div class="chr-empty-mini">${esc(empty)}</div>`;
  const head = headers
    .map(
      (h, i) =>
        `<th class="${h.num ? "num" : ""}" data-chr-sort="${i}" title="Сортировать">${esc(h.label)}<i>⇅</i></th>`,
    )
    .join("");
  const body = rows
    .map(
      (r) =>
        `<tr>${r
          .map((c, i) => `<td class="${headers[i]?.num ? "num" : ""}">${c}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<div class="chr-table-block"><div class="chr-table-tools"><button class="chr-btn chr-btn-ghost" data-chr-table-pdf title="Сохранить эту таблицу в PDF">PDF</button></div><div class="chr-table-wrap"><table class="chr-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function section(title: string, body: string, hint = ""): string {
  return `<section class="chr-drill-section">
    <div class="chr-table-title"><b>${esc(title)}</b>${hint ? `<span>${esc(hint)}</span>` : ""}</div>
    ${body}
  </section>`;
}

function wall(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "—";
  const d = new Date((ts + 3 * 3600) * 1000);
  return d.toISOString().slice(11, 19);
}

function pct(v: number): string {
  return `${(Number(v) || 0).toFixed(1).replace(".", ",")}%`;
}

function skillLine(skills: { id: number; name?: string; amount?: number; hits?: number; casts?: number; effects?: number; events?: number }[] | undefined): string {
  if (!skills?.length) return "—";
  return skills
    .slice()
    .sort((a, b) => (b.amount || b.hits || 0) - (a.amount || a.hits || 0))
    .map((s) => {
      const name = esc(s.name || `#${s.id}`);
      const value = s.amount ? ` — ${esc(shortNum(s.amount))}` : s.hits ? ` ×${s.hits}` : "";
      return `<span class="chr-skill-chip">${skillIconHtml(s.id)}${name}${value}</span>`;
    })
    .join("");
}

function eventLabel(data: ChronicleData): string {
  const ev = data.event;
  return `${ev.date || "—"} · окно ${ev.event || "—"}`;
}

export function drillMeta(kind: ChronicleDrillKind, ctx: ChronicleDrillContext): { eyebrow: string; title: string; sub: string } {
  const data = ctx.data;
  switch (kind) {
    case "overview":
      return { eyebrow: "СВОДКА СОБЫТИЯ", title: "Полная сводка", sub: `${eventLabel(data)} · все показатели и покрытие записи` };
    case "rhythm":
      return { eyebrow: "БОЕВОЙ ПУЛЬС", title: "Ритм боя по отрезкам", sub: `${eventLabel(data)} · урон, лечение, поддержка и смерти во времени` };
    case "beats":
      return { eyebrow: "ЛЕНТА СОБЫТИЙ", title: "Все события хроники", sub: `${ctx.beats?.length ?? 0} записей ленты · время от входа в зону` };
    case "players":
      return { eyebrow: "СОЗВЕЗДИЕ СИЛЫ", title: "Полная статистика игроков", sub: `${data.players.players.length} игроков · урон, лечение, K/D, машины и скрипты` };
    case "clans":
      return { eyebrow: "СОСТАВ СТОРОН", title: "Кланы и их вклад", sub: `${chronicleClans(data).length} кланов · драконы, бой, лечение и техника` };
    case "dragons":
      return { eyebrow: "ДРАКОНЬИ ДУЭЛИ", title: "Все драконы и их участники", sub: `${chronicleDragons(data).length} драконов · кланы, игроки, навыки и трофеи` };
    case "heal":
      return { eyebrow: "ПОТОКИ ПОДДЕРЖКИ", title: "Лечение и пары «кто → кого»", sub: `${data.heal.players.length} целителей · ${data.heal.pairs.length} пар · очищение, рассеивание, спасение и контроль` };
    case "journal":
      return { eyebrow: "ПОТОК НАВЫКОВ", title: "Полный журнал событий", sub: `${data.journal.rows.length} строк · нажмите «пары», чтобы увидеть, кто применял навык и по кому` };
    case "deaths": {
      const kills = data.deaths.deaths.filter((d) => (d.killer_clan || "").trim()).length;
      return { eyebrow: "ЛЕНТА ПАДЕНИЙ", title: "Убийства и смерти игроков", sub: `${kills} убийств игроков · ${data.deaths.deaths.length} смертей всего · отфильтровано по убийствам · убийства и смерти — отдельные колонки` };
    }
    case "map":
      return { eyebrow: "ТАКТИЧЕСКАЯ СЦЕНА", title: "Карта: треки и объекты", sub: `${data.map.tracks.length} треков игроков · ${data.map.dragons.length} драконов · ${data.map.machines.length} машин` };
    case "structures":
      return { eyebrow: "ОСАДА И СТРОЕНИЯ", title: "Строения и осадные машины", sub: `${eventLabel(data)} · HP башен, кристаллов и экипажи машин` };
    case "player": {
      const id = ctx.selectedPlayer;
      const p = data.players.players.find((x) => x.id === id);
      const nick = p?.nick || (ctx.focus?.nick ?? (id ? `#${id}` : "Игрок"));
      return { eyebrow: "ДОСЬЕ ИГРОКА", title: nick, sub: `${p?.class || ctx.focus?.class || "класс неизвестен"} · ${p?.guild || ctx.focus?.guild || "без клана"} · полный разбор` };
    }
  }
}

export function renderDrill(kind: ChronicleDrillKind, ctx: ChronicleDrillContext): string {
  switch (kind) {
    case "overview":
      return renderOverview(ctx);
    case "rhythm":
      return renderRhythm(ctx);
    case "beats":
      return renderBeats(ctx);
    case "players":
      return renderPlayers(ctx);
    case "clans":
      return renderClans(ctx);
    case "dragons":
      return renderDragons(ctx);
    case "heal":
      return renderHeal(ctx);
    case "journal":
      return renderJournal(ctx);
    case "deaths":
      return renderDeaths(ctx);
    case "map":
      return renderMapDetails(ctx);
    case "structures":
      return renderStructures(ctx);
    case "player":
      return renderPlayer(ctx);
  }
}

function renderOverview(ctx: ChronicleDrillContext): string {
  const { data } = ctx;
  const k = chronicleKpis(data);
  const kpiRows = [
    ["Урон по игрокам", exactNum(k.damage)],
    ["Получено урона игроками", exactNum(k.damageIn)],
    ["Лечение", exactNum(k.heal)],
    ["Убийства / смерти", `${k.kills} / ${k.deaths}`],
    ["Игроков с активностью", exactNum(k.players)],
    ["Драконов", exactNum(k.dragons)],
    ["Скриптовый урон", exactNum(k.scripts)],
    ["Время в машинах", `${exactNum(k.machineSeconds)} с`],
    ["Строк журнала", exactNum(k.journalRows)],
    ["Строк лечения и поддержки", `${exactNum(data.heal.total_events)} событий 602 · ${exactNum(data.heal.total_casts)} применений 85 · ${exactNum(data.heal.total_effects)} эффектов 139`],
  ].map(([a, b]) => [esc(a), esc(b)]);
  const covRows = (data.report.events ?? [])
    .filter((e) => e.coverage)
    .map((e) => [
      esc(`${e.date || "—"} · ${e.event || "—"}`),
      esc(String(e.dragons?.length ?? 0)),
      esc(exactNum(e.coverage?.damage ?? 0)),
      esc(exactNum(e.coverage?.seen ?? 0)),
      esc(exactNum(e.coverage?.chat ?? 0)),
      esc(exactNum(e.coverage?.players ?? 0)),
    ]);
  const sessionRows = data.event.sessions.map((s, i) => [
    esc(String(i + 1)),
    esc(data.event.sessions_names?.[i] || "—"),
    `<span class="chr-mono">${esc(s)}</span>`,
  ]);
  const dragonDamage = chronicleDragonDamage(data);
  const topPlayers = chronicleTopPlayers(data);
  const dragonDamageTotal = dragonDamage.reduce((n, d) => n + d.total, 0);
  const dragonDamageRows = dragonDamage.map((d) => [
    esc(d.title),
    esc(d.name),
    esc([d.date, d.event].filter(Boolean).join(" · ") || "—"),
    esc(exactNum(d.total)),
    esc(pct(d.share)),
    esc(String(d.players)),
    esc(String(d.clans)),
    d.top
      .map(
        (p) =>
          `<span class="chr-dragon-p"><i style="background:${clanColor(p.clan)}"></i>${esc(p.nick || `#${p.id}`)} <b>${esc(shortNum(p.damage))}</b></span>`,
      )
      .join(" ") || "—",
  ]);
  const topPlayerRows = topPlayers.map((p, i) => [
    esc(String(i + 1)),
    esc(p.nick || `#${p.id}`),
    esc(p.class || "—"),
    `<span class="chr-clan-dot" style="--c:${clanColor(p.clan)}"></span>${esc(p.clan || "—")}`,
    esc(exactNum(p.damage)),
    esc(pct(p.share)),
    esc(String(p.dragons)),
  ]);
  return [
    section("Ключевые показатели", tbl([{ label: "Показатель" }, { label: "Значение", num: true }], kpiRows)),
    section(
      "Урон по драконам · топ-5 игроков",
      tbl(
        [
          { label: "Дракон" },
          { label: "Имя" },
          { label: "Событие" },
          { label: "Урон", num: true },
          { label: "Доля", num: true },
          { label: "Игроков", num: true },
          { label: "Кланов", num: true },
          { label: "Топ-5" },
        ],
        dragonDamageRows,
        "В событии нет драконов.",
      ),
      `${dragonDamage.length} драконов · ${exactNum(dragonDamageTotal)} урона`,
    ),
    section(
      "Топ-5 игроков по урону в драконах",
      tbl(
        [
          { label: "#", num: true },
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Клан" },
          { label: "Урон", num: true },
          { label: "Доля", num: true },
          { label: "Драконов", num: true },
        ],
        topPlayerRows,
        "Нет игроков с уроном по драконам.",
      ),
    ),
    section(
      "Границы и источники события",
      tbl(
        [{ label: "Параметр" }, { label: "Значение", num: true }],
        [
          ["Дата", esc(data.event.date || "—")],
          ["Окно", esc(`ГВГ ${data.event.event || "—"} МСК`)],
          ["Длительность записи", esc(`${fmtClock(ctx.range.duration)} (${wall(ctx.range.t0)}–${wall(ctx.range.t1)})`)],
          ["Записей в событии", esc(String(data.event.sessions.length))],
          ["Смертей в списке", esc(String(data.event.deaths))],
          ["Драконов в списке", esc(String(data.report.events.reduce((n, e) => n + (e.dragons?.length ?? 0), 0) || data.report.summary.dragons.length))],
          ["Точек карты", esc(exactNum(data.map.points))],
        ],
      ),
    ),
    section("Покрытие зоны", tbl([{ label: "Событие" }, { label: "Драконов", num: true }, { label: "Урон", num: true }, { label: "Замечено", num: true }, { label: "Чат", num: true }, { label: "Игроков", num: true }], covRows, "Покрытие зоны в отчёте отсутствует.")),
    section("Исходные записи", tbl([{ label: "#", num: true }, { label: "Имя" }, { label: "Путь" }], sessionRows)),
    section(
      "Примечания разборов",
      `<div class="chr-notes">
        ${[
          ["Отчёт", data.report.note],
          ["Игроки", data.players.note],
          ["Лечение", data.heal.note],
          ["Журнал", data.journal.note],
          ["Смерти", data.deaths.note],
          ["Карта", data.map.note],
        ]
          .filter(([, n]) => n)
          .map(([t, n]) => `<div><b>${esc(String(t))}</b><span>${esc(String(n))}</span></div>`)
          .join("")}
      </div>`,
    ),
  ].join("");
}

function renderRhythm(ctx: ChronicleDrillContext): string {
  const { range, rhythm } = ctx;
  const r = rhythm ?? { points: [], maxDamage: 1, maxHeal: 1, maxUtility: 1, maxDeaths: 1 };
  const rows = r.points
    .filter((p) => p.damage || p.heal || p.utility || p.deaths)
    .map((p) => {
      const t = range.t0 + p.u * range.duration;
      return [
        esc(fmtClock(p.u * range.duration)),
        esc(wall(t)),
        esc(exactNum(p.damage)),
        esc(exactNum(p.heal)),
        esc(exactNum(p.utility)),
        esc(String(p.deaths)),
      ];
    });
  const totals = r.points.reduce(
    (a, p) => ({
      damage: a.damage + p.damage,
      heal: a.heal + p.heal,
      utility: a.utility + p.utility,
      deaths: a.deaths + p.deaths,
    }),
    { damage: 0, heal: 0, utility: 0, deaths: 0 },
  );
  const peak = (key: "damage" | "heal" | "utility") =>
    r.points.reduce((best, p) => (p[key] > best[key] ? p : best), r.points[0] ?? { u: 0, damage: 0, heal: 0, utility: 0, deaths: 0 });
  const peakLabel = (key: "damage" | "heal" | "utility") => {
    const p = peak(key);
    return `${fmtClock(p.u * range.duration)} · ${exactNum(p[key])}`;
  };
  const summaryRows = [
    ["Диапазон", `${fmtClock(0)}–${fmtClock(range.duration)} (${wall(range.t0)}–${wall(range.t1)})`],
    ["Суммарный урон в ритме", exactNum(totals.damage)],
    ["Суммарное лечение в ритме", exactNum(totals.heal)],
    ["Суммарная поддержка (срабатывания)", exactNum(totals.utility)],
    ["Смерти в ритме", exactNum(totals.deaths)],
    ["Пик урона", peakLabel("damage")],
    ["Пик лечения", peakLabel("heal")],
    ["Пик поддержки", peakLabel("utility")],
  ].map(([a, b]) => [esc(a), esc(b)]);
  return [
    section("Сводка ритма", tbl([{ label: "Показатель" }, { label: "Значение", num: true }], summaryRows)),
    section(
      "Отрезки времени",
      tbl(
        [
          { label: "От старта" },
          { label: "МСК" },
          { label: "Урон", num: true },
          { label: "Лечение", num: true },
          { label: "Поддержка", num: true },
          { label: "Смерти", num: true },
        ],
        rows,
        "В ритме нет ненулевых точек.",
      ),
      "Показаны только отрезки с активностью",
    ),
  ].join("");
}

function renderBeats(ctx: ChronicleDrillContext): string {
  const beats = ctx.beats ?? [];
  const rows = beats.map((b) => [
    esc(fmtClock(b.t - ctx.range.t0)),
    esc(b.kind),
    esc(b.title),
    esc(b.sub),
    esc(b.clan || "—"),
  ]);
  return section(
    "События ленты",
    tbl([{ label: "Время" }, { label: "Тип" }, { label: "Событие" }, { label: "Подробности" }, { label: "Клан" }], rows, "Лента событий пуста."),
    `${beats.length} записей`,
  );
}

function renderPlayers(ctx: ChronicleDrillContext): string {
  const players = ctx.data.players.players.slice().sort((a, b) => b.damage_out - a.damage_out || b.heal_out - a.heal_out);
  const totalDmg = players.reduce((n, p) => n + (p.damage_out || 0), 0) || 1;
  // Распределение по классам и кланам: урон, лечение, убийства и смерти.
  const agg = (key: (p: (typeof players)[number]) => string) => {
    const m = new Map<string, { dmg: number; heal: number; kills: number; deaths: number; n: number }>();
    for (const p of players) {
      const k = key(p) || "неизвестно";
      const e = m.get(k) ?? { dmg: 0, heal: 0, kills: 0, deaths: 0, n: 0 };
      e.dmg += p.damage_out || 0;
      e.heal += p.heal_out || 0;
      e.kills += p.kills || 0;
      e.deaths += p.deaths || 0;
      e.n += 1;
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => b[1].dmg - a[1].dmg);
  };
  const aggTable = (title: string, key: (p: (typeof players)[number]) => string) =>
    section(
      title,
      tbl(
        [
          { label: "Группа" },
          { label: "Игроков", num: true },
          { label: "Урон", num: true },
          { label: "Доля", num: true },
          { label: "Лечение", num: true },
          { label: "Убил / умер", num: true },
        ],
        agg(key).map(([k, e]) => [
          esc(k),
          esc(String(e.n)),
          esc(exactNum(e.dmg)),
          esc(pct((100 * e.dmg) / totalDmg)),
          esc(exactNum(e.heal)),
          esc(`${e.kills} / ${e.deaths}`),
        ]),
      ),
    );
  const byClass = aggTable("Урон по классам", (p) => p.class || "");
  const byClan = aggTable("Урон по кланам", (p) => p.guild || "");
  const rows = players.map((p, i) => {
    const color = clanColor(p.guild || "");
    return [
      esc(String(i + 1)),
      esc(p.nick || `#${p.id}`),
      esc(p.class || "—"),
      `<span class="chr-clan-dot" style="--c:${color}"></span>${esc(p.guild || "—")}`,
      esc(exactNum(p.damage_out)),
      esc(pct((100 * p.damage_out) / totalDmg)),
      esc(exactNum(p.damage_in)),
      esc(exactNum(p.heal_out)),
      esc(exactNum(p.heal_in)),
      esc(`${p.kills} / ${p.deaths}`),
      esc((p.deaths ? p.kills / p.deaths : p.kills).toFixed(2)),
      esc(exactNum(p.machine_seconds)),
      esc(String(p.machine_windows)),
      esc(exactNum(p.script_damage ?? 0)),
      `<button class="chr-link" data-chr-pick-player="${p.id}">досье →</button>`,
    ];
  });
  return section(
    "Все игроки",
    tbl(
      [
        { label: "#", num: true },
        { label: "Игрок" },
        { label: "Класс" },
        { label: "Клан" },
        { label: "Урон", num: true },
        { label: "Доля", num: true },
        { label: "Получено", num: true },
        { label: "Лечение", num: true },
        { label: "Получ. леч.", num: true },
        { label: "Убил / умер", num: true },
        { label: "K/D", num: true },
        { label: "Машины, с", num: true },
        { label: "Окон", num: true },
        { label: "Скрипт", num: true },
        { label: "Досье" },
      ],
      rows,
      "В выбранном событии нет игроков.",
    ),
    `${players.length} игроков`,
  ) + byClass + byClan;
}

function renderClans(ctx: ChronicleDrillContext): string {
  const { data } = ctx;
  const clans = chronicleClans(data);
  const byGuild = new Map<string, { kills: number; deaths: number; damageOut: number; damageIn: number; heal: number; machines: number; scripts: number; rows: number }>();
  for (const p of data.players.players) {
    const key = p.guild || "Без клана";
    const a = byGuild.get(key) ?? { kills: 0, deaths: 0, damageOut: 0, damageIn: 0, heal: 0, machines: 0, scripts: 0, rows: 0 };
    a.kills += p.kills;
    a.deaths += p.deaths;
    a.damageOut += p.damage_out;
    a.damageIn += p.damage_in;
    a.heal += p.heal_out;
    a.machines += p.machine_seconds;
    a.scripts += p.script_damage ?? 0;
    a.rows += 1;
    byGuild.set(key, a);
  }
  const rows = clans.map((c) => {
    const a = byGuild.get(c.name) ?? { kills: 0, deaths: 0, damageOut: 0, damageIn: 0, heal: 0, machines: 0, scripts: 0, rows: 0 };
    return [
      `<span class="chr-clan-dot" style="--c:${c.color}"></span><b>${esc(c.name)}</b>`,
      esc(exactNum(c.damage)),
      esc(pct(c.share)),
      esc(String(c.players)),
      esc(exactNum(a.damageOut)),
      esc(exactNum(a.damageIn)),
      esc(exactNum(a.heal)),
      esc(`${a.kills} / ${a.deaths}`),
      esc(exactNum(a.machines)),
      esc(exactNum(a.scripts)),
    ];
  });
  const clanPlayerRows = (data.report.summary?.clans ?? []).flatMap((c) =>
    (c.rows ?? []).map((p) => [
      esc(c.name),
      esc(String(p.rank)),
      esc(p.nick || `#${p.id}`),
      esc(p.class || "—"),
      esc(exactNum(p.damage)),
      esc(pct(p.share)),
      esc(String(p.dragons)),
      esc((p.by_dragon ?? []).map((v) => exactNum(v)).join(" · ") || "—"),
    ]),
  );
  return [
    section(
      "Кланы",
      tbl(
        [
          { label: "Клан" },
          { label: "Урон по драконам", num: true },
          { label: "Доля", num: true },
          { label: "Игроков", num: true },
          { label: "Урон игрокам", num: true },
          { label: "Получено", num: true },
          { label: "Лечение", num: true },
          { label: "Убил / умер", num: true },
          { label: "Машины, с", num: true },
          { label: "Скрипт", num: true },
        ],
        rows,
        "Кланы в событии не найдены.",
      ),
    ),
    section(
      "Игроки кланов по драконам",
      tbl(
        [
          { label: "Клан" },
          { label: "Ранг", num: true },
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Урон", num: true },
          { label: "Доля", num: true },
          { label: "Драконов", num: true },
          { label: "По драконам", num: true },
        ],
        clanPlayerRows,
        "Нет разбивки игроков по драконам.",
      ),
    ),
  ].join("");
}

function renderDragons(ctx: ChronicleDrillContext): string {
  const raw = (ctx.data.report.events ?? [])
    .flatMap((e) => e.dragons ?? [])
    .slice()
    .sort((a, b) => a.n - b.n);
  if (!raw.length) {
    const fallback = chronicleDragons(ctx.data);
    if (!fallback.length) return `<div class="chr-empty-mini">Драконов в событии нет.</div>`;
    return section(
      "Драконы",
      tbl(
        [{ label: "Дракон" }, { label: "Имя" }, { label: "Окно" }, { label: "Урон", num: true }],
        fallback.map((d) => [esc(d.title), esc(d.name), esc(d.event), esc(exactNum(d.total))]),
      ),
    );
  }
  const clanCell = (clan: string): string =>
    clan
      ? `<span class="chr-clan-dot" style="--c:${clanColor(clan)}"></span>${esc(clan)}`
      : "—";
  const sideCell = (clan: string, cls: string): string =>
    `${clan ? `<span class="chr-clan-dot" style="--c:${clanColor(clan)}"></span>` : ""}${esc([cls, clan].filter(Boolean).join(" · ") || "—")}`;
  const playerCell = (id: number, nick: string): string =>
    `<button class="chr-link" data-chr-pick-player="${id}" title="Открыть досье игрока">${esc(nick || `#${id}`)}</button>`;
  const block = (title: string, hint: string, count: number, body: string): string =>
    section(title, body, `${hint} · ${count}`);
  // Ноль — первый удар по дракону; точность до миллисекунд.
  const dragonTime = (t?: number | null): string => {
    if (t == null) return "—";
    const sign = t < 0 ? "-" : "+";
    return `${sign}${Math.abs(t).toFixed(3).padStart(6, "0")}`;
  };
  const firstHitText = (p: { first_hit_text?: string; first_hit_spawn?: number | null }): string => {
    const txt = p.first_hit_text || "—";
    const fromSpawn = p.first_hit_spawn;
    return fromSpawn == null ? txt : `${txt} (+${fromSpawn.toFixed(3)} с)`;
  };
  const linkSourcesText = (sources?: { id: number; nick: string; hits: number; transferred: number }[]): string =>
    (sources ?? [])
      .map((s) => `${s.nick || `#${s.id}`}×${s.hits}${s.transferred ? ` (${exactNum(s.transferred)})` : ""}`)
      .join("; ") || "—";
  const mainRows = raw.map((d) => [
    esc(d.title || `Дракон ${d.n}`),
    esc(d.name),
    `<span class="chr-mono">${esc(d.mob ? `0x${d.mob.toString(16)}` : "—")}</span>`,
    esc(`${d.date} · ${d.event}`),
    esc(`${d.start}${d.spawn ? ` · спавн ${d.spawn}` : ""}${d.win ? ` · победа ${d.win}` : ""}`),
    esc(d.side || "—"),
    esc(exactNum(d.duration)),
    esc(exactNum(d.total)),
    esc(String(d.players)),
    esc(exactNum(d.pos)),
    esc(exactNum(d.zero)),
    esc(exactNum(d.caps)),
    esc(d.killer || "—"),
    esc(d.location ? `${d.location.label}` : "—"),
  ]);
  const playerRowsOf = (d: (typeof raw)[number]) =>
    (d.all_players?.length ? d.all_players : d.top_players ?? []).map((p) => [
      esc(String(p.rank)),
      esc(p.nick || `#${p.id}`),
      esc(p.class || "—"),
      clanCell(p.clan),
      esc(exactNum(p.damage)),
      esc(pct(p.share)),
      esc(exactNum(p.recs)),
      esc(exactNum(p.pos)),
      esc(exactNum(p.zero)),
      esc(exactNum(p.caps)),
      esc(firstHitText(p)),
      `<span class="chr-skills-cell">${esc(p.skills || "—")}</span>`,
    ]);
  const detailSectionsFor = (d: (typeof raw)[number]): string[] => {
    const out: string[] = [];
    const title = d.title || d.name || `Дракон ${d.n}`;
    const casualties = (d.casualties ?? [])
      .slice()
      .sort(
        (a, b) =>
          (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY) ||
          a.nick.localeCompare(b.nick, "ru"),
      );
    if (casualties.length) {
      const rows = casualties.map((x) => [
        esc(dragonTime(x.t)),
        playerCell(x.id, x.nick),
        sideCell(x.clan, x.class),
        esc([x.killer_nick, x.killer_class, x.killer_clan].filter(Boolean).join(" · ") || "—"),
        esc(exactNum(x.damage)),
        esc(exactNum(x.hits)),
        esc(x.control || "—"),
      ]);
      out.push(
        block(
          `Не смогли бить · ${title}`,
          "радиус 300; контроль по 139 приблизительный",
          casualties.length,
          tbl(
            [
              { label: "Время" },
              { label: "Игрок" },
              { label: "Класс · клан" },
              { label: "Убийца" },
              { label: "Урон по дракону", num: true },
              { label: "Ударов", num: true },
              { label: "Контроль" },
            ],
            rows,
            "Нет павших и контрольных.",
          ),
        ),
      );
    }
    const controls = (d.controls ?? []).slice().sort((a, b) => a.from - b.from);
    if (controls.length) {
      const rows = controls.map((c) => [
        playerCell(c.source, c.source_nick),
        playerCell(c.target, c.target_nick),
        `${skillIconHtml(c.skill)}${esc(c.skill_name || `#${c.skill}`)}`,
        esc(c.control || "—"),
        esc(dragonTime(c.from)),
        esc(dragonTime(c.to)),
        esc(c.duration.toFixed(3)),
      ]);
      out.push(
        block(
          `Контроль · ${title}`,
          "конец контроля — смерть, следующее действие цели или конец боя",
          controls.length,
          tbl(
            [
              { label: "От" },
              { label: "По" },
              { label: "Навык" },
              { label: "Контроль" },
              { label: "С", num: true },
              { label: "До", num: true },
              { label: "Длит.", num: true },
            ],
            rows,
            "Нет контроля.",
          ),
        ),
      );
    }
    const mass = (d.mass ?? [])
      .slice()
      .sort((a, b) => a.at - b.at || a.nick.localeCompare(b.nick, "ru") || a.skill - b.skill);
    const links = mass.filter((x) => x.deadly);
    if (links.length) {
      const rows = links.map((x) => [
        esc(dragonTime(x.at)),
        playerCell(x.id, x.nick),
        sideCell(x.clan, x.class),
        `${skillIconHtml(x.skill)}${esc(x.skill_name || `#${x.skill}`)}`,
        esc(exactNum(x.link_received ?? 0)),
        esc(exactNum(x.link_damage ?? 0)),
        esc(exactNum(x.link_hits ?? 0)),
        esc(linkSourcesText(x.link_sources)),
      ]);
      out.push(
        block(
          `Смертельная связь · ${title}`,
          "получено — урон по убийце за время связи; перенесено — доп. удары по дракону; ударов — сколько перенесено; от кого — источники входящего урона",
          links.length,
          tbl(
            [
              { label: "Секунда", num: true },
              { label: "Убийца" },
              { label: "Класс · клан" },
              { label: "Навык" },
              { label: "Получено", num: true },
              { label: "Перенесено", num: true },
              { label: "Ударов", num: true },
              { label: "От кого" },
            ],
            rows,
            "Нет строк.",
          ),
        ),
      );
    }
    const rest = mass.filter((x) => !x.deadly);
    if (rest.length) {
      const rows = rest.map((x) => [
        esc(dragonTime(x.at)),
        playerCell(x.id, x.nick),
        sideCell(x.clan, x.class),
        `${skillIconHtml(x.skill)}${esc(x.skill_name || `#${x.skill}`)}`,
        esc(exactNum(x.targets)),
        esc(exactNum(x.burst)),
        esc(x.on_dragon ? "да" : "нет"),
        esc(x.source || "—"),
      ]);
      out.push(
        block(
          `Массовые навыки · ${title}`,
          "только враждебные цели: автоатака и баффы своей пати не считаются",
          rest.length,
          tbl(
            [
              { label: "Секунда", num: true },
              { label: "Игрок" },
              { label: "Класс · клан" },
              { label: "Навык" },
              { label: "Целей", num: true },
              { label: "Всплеск 2 с", num: true },
              { label: "По дракону" },
              { label: "Источник" },
            ],
            rows,
            "Нет строк.",
          ),
        ),
      );
    }
    return out;
  };

  const sections: string[] = [];
  // Сначала общая информация по всем драконам и цветам (кланам).
  sections.push(
    section(
      "Драконы · общая информация",
      tbl(
        [
          { label: "Дракон" },
          { label: "Имя" },
          { label: "WID" },
          { label: "Событие" },
          { label: "Тайминг" },
          { label: "Победа" },
          { label: "Длит., с", num: true },
          { label: "Урон", num: true },
          { label: "Игроков", num: true },
          { label: "С уроном", num: true },
          { label: "Нулевых", num: true },
          { label: "Потолок", num: true },
          { label: "Добил" },
          { label: "Локация" },
        ],
        mainRows,
      ),
    ),
  );
  const summary = chronicleDragonClans(ctx.data);
  if (summary.length) {
    sections.push(
      section(
        "Драконы · урон по цветам (кланам)",
        tbl(
          [{ label: "Цвет · клан" }, { label: "Урон", num: true }, { label: "Драконов", num: true }, { label: "Доля", num: true }],
          summary.map((c) => [
            `<span class="chr-clan-dot" style="--c:${c.color}"></span>${esc(c.name)}`,
            esc(exactNum(c.damage)),
            esc(String(c.dragons)),
            esc(pct(c.share)),
          ]),
          "Нет урона по драконам.",
        ),
        "общая информация",
      ),
    );
  }
  // Затем последовательно: дракон 1 целиком, дракон 2 целиком и так далее.
  for (const d of raw) {
    const title = d.title || d.name || `Дракон ${d.n}`;
    const godsByClan = new Map((d.gods ?? []).map((g) => [g.clan, g.players]));
    const godsTotal = (d.gods ?? []).reduce((n, g) => n + (g.players || 0), 0);
    const clans = (d.clans ?? [])
      .slice()
      .sort((a, b) => b.damage - a.damage)
      .map((c) => [
        clanCell(c.name),
        esc(exactNum(c.damage)),
        esc(exactNum(c.hits)),
        esc(String(c.players)),
        esc(String(godsByClan.get(c.name) ?? 0)),
        esc(pct(c.share)),
      ]);
    if (clans.length) {
      sections.push(
        section(
          `Кланы по цветам · ${title}`,
          tbl(
            [
              { label: "Цвет · клан" },
              { label: "Урон", num: true },
              { label: "Срабатываний", num: true },
              { label: "Игроков", num: true },
              { label: "Богов (Покров света)", num: true },
              { label: "Доля", num: true },
            ],
            clans,
            "Нет разбивки по кланам.",
          ),
          `использовано богов (Покров света): ${godsTotal}`,
        ),
      );
    }
    sections.push(
      section(
        `Все игроки · ${title}`,
        tbl(
          [
            { label: "Ранг", num: true },
            { label: "Игрок" },
            { label: "Класс" },
            { label: "Цвет · клан" },
            { label: "Урон", num: true },
            { label: "Доля", num: true },
            { label: "Записей", num: true },
            { label: "С уроном", num: true },
            { label: "Нулевых", num: true },
            { label: "Потолок", num: true },
            { label: "Первый удар (от спавна)" },
            { label: "Навыки" },
          ],
          playerRowsOf(d),
          "Нет игроков по этому дракону.",
        ),
      ),
    );
    const skills = (d.skills ?? [])
      .slice()
      .sort((a, b) => b.damage - a.damage)
      .map((s) => [
        skillIconHtml(s.id),
        esc(s.name || `#${s.id}`),
        esc(exactNum(s.hits)),
        esc(exactNum(s.damage)),
        esc(exactNum(s.avg)),
        esc(pct(s.share)),
      ]);
    if (skills.length) {
      sections.push(
        section(
          `Навыки · ${title}`,
          tbl(
            [{ label: "Иконка" }, { label: "Навык" }, { label: "Ударов", num: true }, { label: "Урон", num: true }, { label: "Средний", num: true }, { label: "Доля", num: true }],
            skills,
            "Навыки по дракону отсутствуют.",
          ),
        ),
      );
    }
    sections.push(...detailSectionsFor(d));
  }
  return sections.join("");
}

function renderHeal(ctx: ChronicleDrillContext): string {
  const { data } = ctx;
  const heal = data.heal;
  const players = heal.players.slice().sort((a, b) => b.heal_out - a.heal_out || b.casts_out - a.casts_out);
  const playerRows = players.map((p, i) => [
    esc(String(i + 1)),
    esc(p.nick || `#${p.id}`),
    esc(p.class || "—"),
    esc(p.guild || "—"),
    esc(exactNum(p.heal_out)),
    esc(exactNum(p.heal_in)),
    esc(exactNum(p.heal_events_out)),
    esc(exactNum(p.heal_events_in)),
    esc(exactNum(p.casts_out)),
    esc(exactNum(p.effects_out)),
    esc(exactNum(p.cleanse)),
    esc(exactNum(p.dispel)),
    esc(exactNum(p.save)),
    esc(exactNum(p.control)),
    esc(String(p.targets)),
    `<span class="chr-skills-cell">${skillLine(p.skills)}</span>`,
  ]);
  const pairs = heal.pairs.slice().sort((a, b) => b.amount - a.amount || b.casts + b.effects - (a.casts + a.effects));
  const pairRows = pairs.map((p, i) => [
    esc(String(i + 1)),
    esc(p.healer_nick || `#${p.healer}`),
    esc([p.healer_class, p.healer_guild].filter(Boolean).join(" · ") || "—"),
    esc("→"),
    esc(p.target_nick || `#${p.target}`),
    esc([p.target_class, p.target_guild].filter(Boolean).join(" · ") || "—"),
    esc(exactNum(p.amount)),
    esc(exactNum(p.events)),
    esc(exactNum(p.casts)),
    esc(exactNum(p.effects)),
    `<span class="chr-skills-cell">${skillLine(p.skills)}</span>`,
  ]);
  return [
    section(
      "Итоги лечения",
      tbl(
        [{ label: "Показатель" }, { label: "Значение", num: true }],
        [
          ["Суммарное лечение", exactNum(heal.total_heal)],
          ["События лечения (602)", exactNum(heal.total_events)],
          ["Применения навыков (85)", exactNum(heal.total_casts)],
          ["Эффекты на целях (139)", exactNum(heal.total_effects)],
          ["Целителей", String(players.length)],
          ["Пар «кто → кого»", String(pairs.length)],
        ].map(([a, b]) => [esc(a), esc(b)]),
      ),
    ),
    section(
      "Целители и поддержка",
      tbl(
        [
          { label: "#", num: true },
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Клан" },
          { label: "Вылечил", num: true },
          { label: "Получил", num: true },
          { label: "Событий исх.", num: true },
          { label: "Событий вх.", num: true },
          { label: "Применений", num: true },
          { label: "Эффектов", num: true },
          { label: "Очищ.", num: true },
          { label: "Рассеив.", num: true },
          { label: "Спас.", num: true },
          { label: "Контр.", num: true },
          { label: "Целей", num: true },
          { label: "Навыки" },
        ],
        playerRows,
        "В событии нет лечения и поддержки.",
      ),
    ),
    section(
      "Все пары «кто → кого»",
      tbl(
        [
          { label: "#", num: true },
          { label: "Кто" },
          { label: "Класс / клан" },
          { label: "" },
          { label: "Кого" },
          { label: "Класс / клан" },
          { label: "Сумма", num: true },
          { label: "Событий", num: true },
          { label: "Применений", num: true },
          { label: "Эффектов", num: true },
          { label: "Навыки" },
        ],
        pairRows,
        "Пар лечения и поддержки нет.",
      ),
    ),
  ].join("");
}

function renderJournal(ctx: ChronicleDrillContext): string {
  const { data } = ctx;
  const kindRank = (kind: string): number => {
    const order = ["урон", "лечение", "очищение", "рассеивание", "контроль", "бафф", "самоэффект", "смерть"];
    const i = order.indexOf(kind);
    return i < 0 ? 99 : i;
  };
  const rows = data.journal.rows
    .slice()
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || b.hits - a.hits || b.amount - a.amount)
    .map((r) => {
      const color = journalKindColor(r.kind);
      const kind = String(r.kind || "").replace(/"/g, "");
      return [
        `<span class="chr-kind-badge" style="--c:${color}">${esc(r.kind)}</span>`,
        `<span class="chr-journal-skill">${skillIconHtml(r.skill)}<b>${esc(r.skill_name || `#${r.skill}`)}</b><span class="chr-mono">#${r.skill}</span></span>`,
        esc(String(r.actors)),
        esc(String(r.targets)),
        esc(exactNum(r.hits)),
        esc(exactNum(r.amount)),
        esc(fmtClock(r.first)),
        esc(fmtClock(r.last)),
        esc(String(r.buckets?.length ?? 0)),
        `<button class="chr-link" data-chr-journal-pair="${esc(`${kind}|${r.skill}`)}">пары →</button>`,
      ];
    });
  let pairsHtml = "";
  if (ctx.journalPairs) {
    const jp = ctx.journalPairs;
    if (jp.loading) {
      pairsHtml = `<div class="chr-empty-mini">Загружаю пары для «${esc(jp.label)}»…</div>`;
    } else if (jp.error) {
      pairsHtml = `<div class="chr-empty-mini">Не удалось загрузить пары: ${esc(jp.error)}</div>`;
    } else if (jp.data) {
      const pRows = jp.data.pairs.map((p) => [
        esc(p.actor_name || `#${p.actor}`),
        esc("→"),
        esc(p.target_name || `#${p.target}`),
        esc(exactNum(p.hits)),
        esc(exactNum(p.amount)),
        esc(fmtClock(p.first)),
        esc(fmtClock(p.last)),
      ]);
      pairsHtml = `<div class="chr-pairs-block">
        <div class="chr-pairs-head"><b>${esc(jp.label)}</b><span>${jp.data.pairs.length} пар${jp.data.note ? ` · ${esc(jp.data.note)}` : ""}</span></div>
        ${tbl(
          [
            { label: "Кто" },
            { label: "" },
            { label: "Кого" },
            { label: "Срабатываний", num: true },
            { label: "Сумма", num: true },
            { label: "Первое" },
            { label: "Последнее" },
          ],
          pRows,
          "Пар для этого навыка нет.",
        )}
      </div>`;
    }
  }
  return [
    section(
      "Журнал навыков",
      tbl(
        [
          { label: "Тип" },
          { label: "Навык" },
          { label: "Игроков", num: true },
          { label: "Целей", num: true },
          { label: "Срабатываний", num: true },
          { label: "Сумма", num: true },
          { label: "Первое" },
          { label: "Последнее" },
          { label: "Отрезков", num: true },
          { label: "Детали" },
        ],
        rows,
        "Журнал событий пуст.",
      ),
    ),
    pairsHtml,
  ].join("");
}

function renderDeaths(ctx: ChronicleDrillContext): string {
  const { data, range } = ctx;
  const clanCell = (clan: string): string =>
    clan
      ? `<span class="chr-clan-dot" style="--c:${clanColor(clan)}"></span>${esc(clan)}`
      : "—";
  const sideCell = (clan: string, cls: string): string =>
    `${clan ? `<span class="chr-clan-dot" style="--c:${clanColor(clan)}"></span>` : ""}${esc([cls, clan].filter(Boolean).join(" · ") || "—")}`;
  // Отчёт по убийствам: только смерти от игроков (известный клан убийцы),
  // без «прочих смертей» от мобов/неизвестных источников.
  const isPlayerKill = (d: (typeof data.deaths.deaths)[number]): boolean =>
    Boolean((d.killer_clan || "").trim()) && d.killer !== 0 && d.killer !== 0xffffffff;
  const deaths = data.deaths.deaths
    .filter(isPlayerKill)
    .slice()
    .sort((a, b) => b.time - a.time);
  const deathRows = deaths.map((d) => {
    const dmg = d.damage ?? [];
    const breakdown = dmg.length
      ? `<div class="chr-death-dmg"><div class="chr-death-dmg-head">${dmg.length} ист. · ${exactNum(d.damage_total ?? dmg.reduce((n, x) => n + x.damage, 0))}</div>${dmg
          .map(
            (x) =>
              `<div><span>${esc(x.nick)}${x.class ? ` <i>${esc(x.class)}</i>` : ""}</span><span>${skillIconHtml(x.skill_id ?? 0)}${esc(x.skill)}</span><b>${esc(exactNum(x.damage))}</b></div>`,
          )
          .join("")}</div>`
      : "—";
    return [
      esc(fmtClock(d.time - range.t0)),
      esc(wall(d.time)),
      esc(d.killer_nick || `#${d.killer}`),
      sideCell(d.killer_clan, d.killer_class),
      esc(d.victim_nick || `#${d.victim}`),
      sideCell(d.victim_clan, d.victim_class),
      esc(d.x != null && d.z != null ? `${Math.round(d.x)}; ${Math.round(d.z)}` : "—"),
      breakdown,
    ];
  });
  const playerRows = data.deaths.players
    .filter((p) => p.kills > 0 && (p.clan || "").trim() !== "")
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.kd - a.kd || a.nick.localeCompare(b.nick, "ru"))
    .map((p, i) => [
      esc(String(i + 1)),
      esc(p.nick || `#${p.id}`),
      esc(p.class || "—"),
      clanCell(p.clan),
      esc(String(p.kills)),
      esc(String(p.deaths)),
      esc(p.kd.toFixed(2)),
    ]);
  const clanRows = data.deaths.clan_stats
    .slice()
    .sort((a, b) => b.kills - a.kills || b.kd - a.kd)
    .map((c) => [
      clanCell(c.name),
      esc(String(c.players)),
      esc(String(c.kills)),
      esc(String(c.deaths)),
      esc(c.kd.toFixed(2)),
    ]);
  return [
    section(
      "Игроки: убийства и смерти",
      tbl(
        [
          { label: "№", num: true },
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Цвет · клан" },
          { label: "Убийства", num: true },
          { label: "Смерти", num: true },
          { label: "K/D", num: true },
        ],
        playerRows,
        "Нет игроков с убийствами.",
      ),
      "только игроки с убийствами; колонки раздельные",
    ),
    section(
      "Убийства и смерти по цветам (кланам)",
      tbl(
        [{ label: "Цвет · клан" }, { label: "Игроков", num: true }, { label: "Убийства", num: true }, { label: "Смерти", num: true }, { label: "K/D", num: true }],
        clanRows,
        "Нет данных по кланам.",
      ),
      "общая информация",
    ),
    section(
      "Итоги убийств и смертей",
      tbl(
        [{ label: "Показатель" }, { label: "Значение", num: true }],
        [
          ["Убийств игроков", String(deaths.length)],
          ["Смертей всего", String(data.deaths.deaths.length)],
          ["Прочих смертей (мобы/неизвестные)", String(data.deaths.other_kills)],
          ["Классов в замесе", String(data.deaths.classes.length)],
          ["Кланов в замесе", String(data.deaths.clans.length)],
        ].map(([a, b]) => [esc(a), esc(b)]),
      ),
      "отфильтровано по убийствам игроков",
    ),
    section(
      "Убийства игроков",
      tbl(
        [
          { label: "От старта" },
          { label: "МСК" },
          { label: "Убийца" },
          { label: "Класс / клан" },
          { label: "Жертва" },
          { label: "Класс / клан" },
          { label: "X; Z" },
          { label: "Урон за 30 с" },
        ],
        deathRows,
        "Убийств игроков в событии нет.",
      ),
    ),
  ].join("");
}

function renderMapDetails(ctx: ChronicleDrillContext): string {
  const m = ctx.data.map;
  const coin = (t: number | null | undefined) => (t == null ? "—" : `${fmtClock(t - ctx.range.t0)} · ${wall(t)}`);
  const infoRows = [
    ["X", `${Math.round(m.min_x)} … ${Math.round(m.max_x)}`],
    ["Z", `${Math.round(m.min_z)} … ${Math.round(m.max_z)}`],
    ["Точек", exactNum(m.points)],
    ["Треков игроков", String(m.tracks.length)],
    ["Драконов на карте", String(m.dragons.length)],
    ["Машин на карте", String(m.machines.length)],
    ["Смертей на карте", String(m.deaths.length)],
    ["Ячеек тепла", String(m.heat.length)],
    ["Окон драконов", String(m.intervals.length)],
    ["Наблюдателей", String(m.observers?.length ?? 0)],
    ["Своих треков", String(m.self_tracks?.length ?? 0)],
    ["Периоды", (m.periods ?? []).join(", ") || "—"],
    ["Записывающий", `${m.recorder_nick || "—"}${m.recorder_id ? ` (#${m.recorder_id})` : ""}`],
  ].map(([a, b]) => [esc(a), esc(b)]);
  const intervalRows = (m.intervals ?? []).map((i) => [
    esc(i.name || "—"),
    esc(i.mob ? `0x${i.mob.toString(16)}` : "—"),
    esc(i.start ? coin(i.start) : "—"),
    esc(i.end ? coin(i.end) : "—"),
    esc(i.spawn ? coin(i.spawn) : "—"),
    esc(i.win ? coin(i.win) : "—"),
    esc(i.side || "—"),
    esc(exactNum(Math.max(0, i.end - i.start))),
  ]);
  const trackRows = m.tracks
    .slice()
    .sort((a, b) => b.points.length - a.points.length)
    .map((t) => [
      esc(t.nick || `#${t.id}`),
      esc(t.class || "—"),
      esc(t.guild || "—"),
      esc(String(t.id)),
      esc(String(t.stream)),
      esc(exactNum(t.points.length)),
      esc(t.points[0] ? coin(t.points[0][0]) : "—"),
      esc(t.points.length ? coin(t.points[t.points.length - 1][0]) : "—"),
    ]);
  const dragonRows = (m.dragons ?? []).map((t) => [
    esc(t.nick || `#${t.id}`),
    esc(String(t.id)),
    esc(exactNum(t.points.length)),
    esc(t.points[0] ? coin(t.points[0][0]) : "—"),
    esc(t.points.length ? coin(t.points[t.points.length - 1][0]) : "—"),
  ]);
  const machineRows = (m.machines ?? []).map((t) => [
    esc(t.nick || `#${t.id}`),
    esc(t.guild || "—"),
    esc(String(t.id)),
    esc(t.owner ? String(t.owner) : "—"),
    esc(exactNum(t.points.length)),
    esc(`${t.hp?.length ?? 0} / ${t.binds?.length ?? 0}`),
    esc(t.points[0] ? coin(t.points[0][0]) : "—"),
    esc(t.points.length ? coin(t.points[t.points.length - 1][0]) : "—"),
  ]);
  const observerRows = (m.observers ?? []).map((o) => [
    esc(String(o.stream)),
    esc(o.nick || "—"),
    esc(o.guild || "—"),
    esc(exactNum(o.points)),
    esc(String(o.players)),
    esc(exactNum(o.hits)),
    esc(exactNum(o.damage)),
    esc(String(o.chat)),
    esc(`${o.first}–${o.last}`),
  ]);
  const selfRows = (m.self_tracks ?? []).map((t) => [
    esc(t.nick || `#${t.id}`),
    esc(t.guild || "—"),
    esc(String(t.id)),
    esc(String(t.stream)),
    esc(exactNum(t.points.length)),
    esc(t.points[0] ? coin(t.points[0][0]) : "—"),
    esc(t.points.length ? coin(t.points[t.points.length - 1][0]) : "—"),
  ]);
  // Покрытие боя: где была активность (окна драконов) и где запись «молчит».
  const spans = (m.intervals ?? [])
    .map((i) => [Math.max(ctx.range.t0, i.start), Math.min(ctx.range.t1, i.end)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1] + 30) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  const covered = merged.reduce((n, [a, b]) => n + (b - a), 0);
  const gaps: [number, number][] = [];
  let cursor = ctx.range.t0;
  for (const [a, b] of merged) {
    if (a - cursor >= 60) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (ctx.range.t1 - cursor >= 60) gaps.push([cursor, ctx.range.t1]);
  const share = ctx.range.duration ? (100 * covered) / ctx.range.duration : 0;
  const longest = gaps.reduce((n, [a, b]) => Math.max(n, b - a), 0);
  const coverageRows = [
    ["Покрыто", `${fmtClock(covered)} · ${share.toFixed(1)}%`],
    ["Окон активности", String(merged.length)],
    ["Пропусков (≥ 1 мин)", String(gaps.length)],
    ["Самый длинный пропуск", longest ? fmtClock(longest) : "—"],
  ].map(([a, b]) => [esc(a), esc(b)]);
  const gapRows = gaps.map(([a, b]) => [
    esc(coin(a)),
    esc(coin(b)),
    esc(fmtClock(b - a)),
  ]);
  return [
    section("Параметры карты", tbl([{ label: "Параметр" }, { label: "Значение", num: true }], infoRows)),
    section(
      "Покрытие боя",
      tbl([{ label: "Метрика" }, { label: "Значение", num: true }], coverageRows) +
        (gaps.length
          ? tbl([{ label: "Пропуск с" }, { label: "по" }, { label: "Длит., с", num: true }], gapRows)
          : `<div class="chr-empty-mini">Пропусков больше минуты нет.</div>`),
      "где были окна активности, а где запись молчит",
    ),
    section(
      "Окна драконов",
      tbl(
        [
          { label: "Дракон" },
          { label: "WID" },
          { label: "Начало" },
          { label: "Конец" },
          { label: "Спавн" },
          { label: "Победа" },
          { label: "Сторона" },
          { label: "Длит., с", num: true },
        ],
        intervalRows,
        "Окон драконов нет.",
      ),
    ),
    section(
      "Треки игроков",
      tbl(
        [
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Клан" },
          { label: "ID" },
          { label: "Поток" },
          { label: "Точек", num: true },
          { label: "Первая" },
          { label: "Последняя" },
        ],
        trackRows,
        "Треков игроков нет.",
      ),
    ),
    section("Драконы на карте", tbl([{ label: "Дракон" }, { label: "WID" }, { label: "Точек", num: true }, { label: "Появился" }, { label: "Пропал" }], dragonRows, "Треков драконов нет.")),
    section(
      "Машины на карте",
      tbl(
        [{ label: "Машина" }, { label: "Клан" }, { label: "ID" }, { label: "Владелец" }, { label: "Точек", num: true }, { label: "HP / привязки", num: true }, { label: "Первая" }, { label: "Последняя" }],
        machineRows,
        "Машин на карте нет.",
      ),
    ),
    section(
      "Наблюдатели",
      tbl(
        [{ label: "Поток", num: true }, { label: "Ник" }, { label: "Клан" }, { label: "Точек", num: true }, { label: "Игроков", num: true }, { label: "Ударов", num: true }, { label: "Урон", num: true }, { label: "Чат", num: true }, { label: "Период" }],
        observerRows,
        "Сводки наблюдателей нет.",
      ),
    ),
    section(
      "Свои треки",
      tbl(
        [{ label: "Игрок" }, { label: "Клан" }, { label: "ID" }, { label: "Поток" }, { label: "Точек", num: true }, { label: "Первая" }, { label: "Последняя" }],
        selfRows,
        "Своих треков нет.",
      ),
    ),
  ].join("");
}

function renderStructures(ctx: ChronicleDrillContext): string {
  if (ctx.structuresLoading) {
    return `<div class="chr-empty-mini">Загружаю строения и машины события…</div>`;
  }
  const s = ctx.structures;
  if (!s) {
    return `<div class="chr-empty-mini">Данные по строениям ещё не загружены. Нажмите «Строения и машины» ещё раз.</div>`;
  }
  const seriesRows = [
    ...(s.series ?? []).map((x) => ({ group: "итог", ...x })),
    ...(s.map_series ?? []).map((x) => ({ group: "карта", ...x })),
  ].map((x) => {
    const vals = x.points.map((p) => p.v);
    const first = x.points[0];
    const last = x.points[x.points.length - 1];
    return [
      esc(x.group),
      `<span class="chr-clan-dot" style="--c:${x.color}"></span>${esc(x.label)}`,
      `<span class="chr-mono">0x${x.key.toString(16)}</span>`,
      esc(String(x.points.length)),
      esc(first ? `${fmtClock(first.t - ctx.range.t0)} · ${exactNum(first.v)}` : "—"),
      esc(last ? `${fmtClock(last.t - ctx.range.t0)} · ${exactNum(last.v)}` : "—"),
      esc(vals.length ? exactNum(Math.min(...vals)) : "—"),
      esc(vals.length ? exactNum(Math.max(...vals)) : "—"),
    ];
  });
  const totalsRows = (s.machine_totals ?? []).map((t) => [
    esc(t.nick || `#${t.player}`),
    esc(t.guild || "—"),
    esc(t.kind || "—"),
    esc(exactNum(t.seconds)),
    esc(String(t.windows)),
  ]);
  const ownerRows = (s.machines ?? []).map((x) => [
    `<span class="chr-mono">0x${x.machine.toString(16)}</span>`,
    esc(x.nick || `#${x.player}`),
    esc(x.guild || "—"),
    esc(x.kind || "—"),
    esc(fmtClock(x.start - ctx.range.t0)),
    esc(fmtClock(x.end - ctx.range.t0)),
    esc(exactNum(Math.max(0, x.end - x.start))),
  ]);
  const usageRows = (s.usage ?? []).map((x) => [
    esc(x.nick || `#${x.player}`),
    esc(x.guild || "—"),
    `<span class="chr-mono">0x${x.target.toString(16)}</span>`,
    esc(x.kind || "—"),
    esc(exactNum(x.max_hp)),
    esc(fmtClock(x.start - ctx.range.t0)),
    esc(fmtClock(x.end - ctx.range.t0)),
    esc(exactNum(Math.max(0, x.end - x.start))),
  ]);
  const controlRows = (s.controls ?? []).map((x) => [
    esc(fmtClock(x.t - ctx.range.t0)),
    esc(x.nick || `#${x.player}`),
    esc(x.guild || "—"),
    `<span class="chr-mono">0x${x.machine.toString(16)}</span>`,
    esc(exactNum(x.item)),
    esc(exactNum(x.cooldown)),
  ]);
  const lossRows = (s.losses ?? []).map((x) => [esc(fmtClock(x.t - ctx.range.t0)), esc(x.side), esc(String(x.count))]);
  const intervalRows = (s.intervals ?? []).map((i) => [
    esc(i.name || "—"),
    esc(i.mob ? `0x${i.mob.toString(16)}` : "—"),
    esc(fmtClock(i.start - ctx.range.t0)),
    esc(fmtClock(i.end - ctx.range.t0)),
    esc(i.side || "—"),
  ]);
  return [
    section(
      "Итоги строений и машин",
      tbl(
        [{ label: "Показатель" }, { label: "Значение", num: true }],
        [
          ["Серий HP (итог)", String(s.series?.length ?? 0)],
          ["Серий HP (башни/кристаллы)", String(s.map_series?.length ?? 0)],
          ["Окон владения машинами", String(s.machines?.length ?? 0)],
          ["Игроков за машинами", String(s.machine_totals?.length ?? 0)],
          ["Применений машин", String(s.controls?.length ?? 0)],
          ["Потерь машин", String(s.losses?.length ?? 0)],
          ["Периоды", (s.periods ?? []).join(", ") || "—"],
          ["Примечание", s.note || "—"],
        ].map(([a, b]) => [esc(a), esc(b)]),
      ),
    ),
    section(
      "История HP строений",
      tbl(
        [{ label: "Группа" }, { label: "Строение" }, { label: "Ключ" }, { label: "Точек", num: true }, { label: "Первое значение" }, { label: "Последнее значение" }, { label: "Мин.", num: true }, { label: "Макс.", num: true }],
        seriesRows,
        "В событии нет обновлений HP строений.",
      ),
    ),
    section(
      "Итоги по игрокам в машинах",
      tbl(
        [{ label: "Игрок" }, { label: "Клан" }, { label: "Машина" }, { label: "Секунд", num: true }, { label: "Окон", num: true }],
        totalsRows,
        "Игроки не садились в машины.",
      ),
    ),
    section(
      "Окна владения машинами",
      tbl(
        [{ label: "Машина" }, { label: "Игрок" }, { label: "Клан" }, { label: "Тип" }, { label: "Начало" }, { label: "Конец" }, { label: "Секунд", num: true }],
        ownerRows,
        "Нет окон владения машинами.",
      ),
    ),
    section(
      "Использование машин по целям",
      tbl(
        [{ label: "Игрок" }, { label: "Клан" }, { label: "Цель" }, { label: "Тип" }, { label: "Макс. HP", num: true }, { label: "Начало" }, { label: "Конец" }, { label: "Секунд", num: true }],
        usageRows,
        "Нет записей об использовании машин.",
      ),
    ),
    section(
      "Команды управления машинами",
      tbl(
        [{ label: "Время" }, { label: "Игрок" }, { label: "Клан" }, { label: "Машина" }, { label: "Предмет", num: true }, { label: "Перезарядка", num: true }],
        controlRows,
        "Нет команд управления машинами.",
      ),
    ),
    section(
      "Потери машин",
      tbl([{ label: "Время" }, { label: "Сторона" }, { label: "Количество", num: true }], lossRows, "Потерь машин нет."),
    ),
    section(
      "Окна драконов",
      tbl([{ label: "Дракон" }, { label: "WID" }, { label: "Начало" }, { label: "Конец" }, { label: "Сторона" }], intervalRows, "Окон драконов нет."),
    ),
  ].join("");
}

function renderPlayer(ctx: ChronicleDrillContext): string {
  const id = ctx.selectedPlayer;
  if (id == null) return `<div class="chr-empty-mini">Выберите игрока в созвездии или в таблице игроков.</div>`;
  const p = ctx.data.players.players.find((x) => x.id === id);
  const f = ctx.focus?.id === id ? ctx.focus : undefined;
  const baseRows = p
    ? [
        ["Игрок", `${p.nick || `#${p.id}`}`],
        ["Класс", p.class || "—"],
        ["Клан", p.guild || "—"],
        ["Урон по игрокам", exactNum(p.damage_out)],
        ["Получено урона", exactNum(p.damage_in)],
        ["Скриптовый урон", exactNum(p.script_damage ?? 0)],
        ["Лечение", exactNum(p.heal_out)],
        ["Получено лечения", exactNum(p.heal_in)],
        ["Убил / умер", `${p.kills} / ${p.deaths}`],
        ["Время в машинах", `${exactNum(p.machine_seconds)} с`],
        ["Окон в машинах", String(p.machine_windows)],
      ].map(([a, b]) => [esc(a), esc(b)])
    : [];
  const focusRows = f
    ? [
        ["Урон от него", exactNum(f.total_out)],
        ["Урон по нему", exactNum(f.total_in)],
        ["Скриптовый урон (исх./вх.)", `${exactNum(f.script_out ?? 0)} / ${exactNum(f.script_in ?? 0)}`],
        ["Удары (исх./вх.)", `${exactNum(f.hits_out)} / ${exactNum(f.hits_in)}`],
        ["Лечение (исх./вх.)", `${exactNum(f.heal_out ?? 0)} / ${exactNum(f.heal_in ?? 0)}`],
        ["Убийства / смерти", `${f.kills ?? 0} / ${f.deaths ?? 0}`],
        ["Машины", `${exactNum(f.machine_seconds ?? 0)} с · ${f.machine_count ?? 0} окон`],
      ].map(([a, b]) => [esc(a), esc(b)])
    : [];
  const peerTable = (title: string, list: GvgFocus["incoming"]) =>
    section(
      title,
      tbl(
        [
          { label: "Игрок" },
          { label: "Класс" },
          { label: "Клан" },
          { label: "Ударов", num: true },
          { label: "Урон", num: true },
          { label: "Доля", num: true },
          { label: "Топ-навык" },
          { label: "Машины, с", num: true },
          { label: "Убил / умер", num: true },
        ],
        list.map((x) => [
          esc(x.nick || `#${x.id}`),
          esc(x.class || "—"),
          esc(x.guild || "—"),
          esc(exactNum(x.hits)),
          esc(exactNum(x.damage)),
          esc(pct(x.share)),
          esc(x.top_skill || "—"),
          esc(exactNum(x.machine_seconds ?? 0)),
          esc(`${x.kills ?? 0} / ${x.deaths ?? 0}`),
        ]),
        "Нет данных.",
      ),
      `${list.length} игроков`,
    );
  const skillTable = (title: string, list: GvgFocus["incoming_skills"]) =>
    section(
      title,
      tbl(
        [{ label: "Иконка" }, { label: "Навык" }, { label: "Ударов", num: true }, { label: "Урон", num: true }, { label: "Доля", num: true }],
        list.map((x) => [skillIconHtml(x.id), esc(x.name || `#${x.id}`), esc(exactNum(x.hits)), esc(exactNum(x.damage)), esc(pct(x.share))]),
        "Нет данных.",
      ),
    );
  const supportSkills = f?.support_skills ?? [];
  const supportEvents = f?.support_events ?? [];
  // Кого персонаж убил и от кого умер, по времени от начала ГВГ.
  const deathList = ctx.data.deaths?.deaths?.length
    ? ctx.data.deaths.deaths
    : ctx.data.map?.deaths ?? [];
  const duels = deathList
    .flatMap((d) => {
      const out: { t: number; kill: boolean; nick: string; cls: string; clan: string }[] = [];
      if (d.killer === id) {
        out.push({
          t: d.time,
          kill: true,
          nick: d.victim_nick || `#${d.victim}`,
          cls: d.victim_class || "—",
          clan: d.victim_clan || "—",
        });
      }
      if (d.victim === id) {
        out.push({
          t: d.time,
          kill: false,
          nick: d.killer_nick || `#${d.killer}`,
          cls: d.killer_class || "—",
          clan: d.killer_clan || "—",
        });
      }
      return out;
    })
    .sort((a, b) => a.t - b.t || Number(a.kill) - Number(b.kill));
  return [
    section("Основные показатели", tbl([{ label: "Показатель" }, { label: "Значение", num: true }], baseRows, "Игрок не найден в сводке.")),
    section(
      "Убил / умер",
      tbl(
        [
          { label: "Время от старта" },
          { label: "Событие" },
          { label: "Противник" },
          { label: "Класс" },
          { label: "Клан" },
        ],
        duels.map((d) => [
          esc(fmtClock(d.t - ctx.range.t0)),
          d.kill
            ? `<b style="color:#8bf1df">убил</b>`
            : `<b style="color:#ff9b9b">умер</b>`,
          esc(d.nick || "—"),
          esc(d.cls),
          esc(d.clan),
        ]),
        "Нет убийств и смертей этого игрока.",
      ),
      `${duels.length} событий`,
    ),
    ctx.focusLoading && !f
      ? `<div class="chr-empty-mini">Загружаю полный разбор игрока…</div>`
      : f
        ? section("Фокус-разбор", tbl([{ label: "Показатель" }, { label: "Значение", num: true }], focusRows))
        : "",
    f ? peerTable("Кого бил игрок", f.outgoing) : "",
    f ? peerTable("Кто бил игрока", f.incoming) : "",
    f ? skillTable("Навыки игрока", f.outgoing_skills) : "",
    f ? skillTable("Навыки по игроку", f.incoming_skills) : "",
    f
      ? section(
          "Поддержка игрока",
          tbl(
            [{ label: "Направление" }, { label: "Навык" }, { label: "Тип" }, { label: "Срабатываний", num: true }, { label: "Сумма", num: true }, { label: "Целей", num: true }],
            supportSkills.map((s) => [
              esc(s.outgoing ? "применил" : "получил"),
              esc(s.name || `#${s.id}`),
              esc(s.kind || "—"),
              esc(exactNum(s.hits)),
              esc(exactNum(s.amount)),
              esc(String(s.targets)),
            ]),
            "Нет событий поддержки.",
          ),
        )
      : "",
    supportEvents.length
      ? section(
          "События поддержки",
          tbl(
            [{ label: "Время" }, { label: "Направление" }, { label: "Навык" }, { label: "Тип" }, { label: "С кем" }, { label: "Сумма", num: true }],
            supportEvents.map((e) => [
              esc(fmtClock(e.t)),
              esc(e.outgoing ? "применил" : "получил"),
              esc(e.name || `#${e.skill}`),
              esc(e.kind || "—"),
              esc(e.peer_name || `#${e.peer}`),
              esc(exactNum(e.amount)),
            ]),
          ),
        )
      : "",
  ].join("");
}
