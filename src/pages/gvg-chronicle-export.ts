/** Экспорт «Хроники ГВГ»: Markdown, печатный HTML → PDF, PNG-постер. */
import { esc } from "../util";
import { skillIconCss, skillIconHtml } from "../skill-icons";
import {
  chronicleClans,
  chronicleDragonClans,
  chronicleDragons,
  chronicleHealers,
  chronicleKpis,
  chronicleLinks,
  chronicleStem,
  clanColor,
  eventHeading,
  exactNum,
  fmtClock,
  journalKindColor,
  chronicleRange,
  shortNum,
  topJournalRows,
} from "./gvg-chronicle-core";
import type { ChronicleData } from "./gvg-chronicle-core";

function mdCell(v: unknown): string {
  return String(v ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|");
}

function mdTable(header: string[], rows: (string | number)[][]): string {
  const head = `| ${header.map(mdCell).join(" | ")} |`;
  const sep = `| ${header.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.map(mdCell).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

function mdClock(sec: number): string {
  return fmtClock(sec);
}

/** Время относительно дракона: ноль — первый удар, минус — до боя. */
function relativeDragonTime(t?: number | null): string {
  if (t == null) return "—";
  const sign = t < 0 ? "-" : "+";
  return `${sign}${Math.abs(t).toFixed(3).padStart(6, "0")}`;
}

function linkSourcesText(
  sources?: { id: number; nick: string; hits: number; transferred: number }[],
): string {
  return (
    (sources ?? [])
      .map((s) => `${s.nick || `#${s.id}`}×${s.hits}${s.transferred ? ` (${exactNum(s.transferred)})` : ""}`)
      .join("; ") || "—"
  );
}

export function buildChronicleMarkdown(data: ChronicleData): string {
  const kpi = chronicleKpis(data);
  const clans = chronicleClans(data);
  const dragons = chronicleDragons(data);
  const healers = chronicleHealers(data);
  const range = chronicleRange(data);
  const ev = data.event;
  const out: string[] = [];

  out.push(`# ГВГ · Хроника — ${eventHeading(ev)}`);
  out.push("");
  out.push(`Записей: ${ev.sessions.length}${ev.sessions_names?.length ? ` (${ev.sessions_names.join("; ")})` : ""}.`);
  out.push("");
  out.push("## Ключевые показатели");
  out.push("");
  out.push(
    mdTable(
      ["Показатель", "Значение"],
      [
        ["Урон по игрокам", exactNum(kpi.damage)],
        ["Получено урона", exactNum(kpi.damageIn)],
        ["Лечение", exactNum(kpi.heal)],
        ["Убийства / смерти", `${kpi.kills} / ${kpi.deaths}`],
        ["Игроков", kpi.players],
        ["Драконов", kpi.dragons],
        ["Скриптовый урон", exactNum(kpi.scripts)],
        ["Осадные машины, сек", exactNum(kpi.machineSeconds)],
        ["Строк журнала", kpi.journalRows],
      ],
    ),
  );
  out.push("");

  if (clans.length) {
    out.push("## Кланы");
    out.push("");
    out.push(
      mdTable(
        ["Клан", "Урон", "Игроков", "Доля"],
        clans.map((c) => [c.name, exactNum(c.damage), c.players, `${c.share.toFixed(1)}%`]),
      ),
    );
    out.push("");
  }

  if (dragons.length) {
    out.push("## Драконы");
    out.push("");
    for (const d of dragons) {
      out.push(`### ${d.title}${d.name !== "—" ? ` · ${d.name}` : ""}`);
      out.push("");
      out.push(
        `- Окно: ${d.event || "—"} · ${d.date || "—"}`,
      );
      out.push(`- Урон: ${exactNum(d.total)} · длительность: ${d.duration ? `${d.duration.toFixed(1)} с` : "—"}`);
      if (d.killer) out.push(`- Добил: ${d.killer}`);
      if (d.clans.length) {
        out.push("");
        out.push(
          mdTable(
            ["Клан", "Урон", "Игроков"],
            d.clans.map((c) => [c.name, exactNum(c.damage), c.players]),
          ),
        );
      }
      if (d.topPlayers.length) {
        out.push("");
        out.push(
          mdTable(
            ["Игрок", "Клан", "Урон"],
            d.topPlayers.map((p) => [p.nick, p.clan, exactNum(p.damage)]),
          ),
        );
      }
      out.push("");
    }
  }

  const links = chronicleLinks(data);
  if (links.length) {
    out.push("## Смертельная связь");
    out.push("");
    out.push(
      mdTable(
        ["Дракон", "Убийца", "Класс · клан", "Навык", "Получено", "Перенесено", "Ударов", "От кого", "Секунда"],
        links.map((x) => [
          x.dragon,
          x.nick,
          [x.class, x.clan].filter(Boolean).join(" · "),
          x.skill,
          exactNum(x.received),
          exactNum(x.transferred),
          x.hits,
          linkSourcesText(x.sources),
          x.at.toFixed(1),
        ]),
      ),
    );
    out.push("");
  }

  // Подробности драконов: павшие/в контроле и массовые навыки.
  const rawDragons = (data.report?.events ?? []).flatMap((e) => e.dragons ?? []);
  const detailDragons = rawDragons.filter(
    (d) => d.casualties?.length || d.controls?.length || d.mass?.length,
  );
  if (detailDragons.length) {
    out.push("## Дракон подробно");
    out.push("");
    for (const d of detailDragons) {
      out.push(`### ${d.title || d.name}`);
      out.push("");
      const casualties = (d.casualties ?? [])
        .slice()
        .sort(
          (a, b) =>
            (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY) ||
            (a.nick || "").localeCompare(b.nick || "", "ru"),
        );
      if (casualties.length) {
        out.push("#### Не смогли бить дракона");
        out.push("");
        out.push(
          mdTable(
            ["Время", "Игрок", "Класс · клан", "Убийца", "Урон по дракону", "Контроль"],
            casualties.map((x) => [
              relativeDragonTime(x.t),
              x.nick || `#${x.id}`,
              [x.class, x.clan].filter(Boolean).join(" · "),
              x.killer_nick,
              exactNum(x.damage),
              x.control,
            ]),
          ),
        );
        out.push("");
      }
      const controls = (d.controls ?? []).slice().sort((a, b) => a.from - b.from);
      if (controls.length) {
        out.push("#### Контроль");
        out.push("");
        out.push(
          mdTable(
            ["От", "По", "Навык", "Контроль", "С", "До", "Длит."],
            controls.map((c) => [
              c.source_nick || `#${c.source}`,
              c.target_nick || `#${c.target}`,
              c.skill_name || `#${c.skill}`,
              c.control,
              relativeDragonTime(c.from),
              relativeDragonTime(c.to),
              c.duration.toFixed(3),
            ]),
          ),
        );
        out.push("");
      }
      const links = (d.mass ?? [])
        .filter((x) => x.deadly)
        .slice()
        .sort((a, b) => a.at - b.at || (a.nick || "").localeCompare(b.nick || "", "ru") || a.skill - b.skill);
      if (links.length) {
        out.push("#### Смертельная связь");
        out.push("");
        out.push(
          mdTable(
            ["Секунда", "Убийца", "Класс · клан", "Навык", "Получено", "Перенесено", "Ударов", "От кого"],
            links.map((x) => [
              relativeDragonTime(x.at),
              x.nick || `#${x.id}`,
              [x.class, x.clan].filter(Boolean).join(" · "),
              x.skill_name || `#${x.skill}`,
              exactNum(x.link_received ?? 0),
              exactNum(x.link_damage ?? 0),
              x.link_hits ?? 0,
              linkSourcesText(x.link_sources),
            ]),
          ),
        );
        out.push("");
      }
      const mass = (d.mass ?? [])
        .filter((x) => !x.deadly)
        .slice()
        .sort((a, b) => a.at - b.at || (a.nick || "").localeCompare(b.nick || "", "ru") || a.skill - b.skill);
      if (mass.length) {
        out.push("#### Массовые навыки");
        out.push("");
        out.push(
          mdTable(
            ["Секунда", "Игрок", "Класс · клан", "Навык", "Целей", "Всплеск 2 с", "По дракону", "Источник"],
            mass.map((x) => [
              relativeDragonTime(x.at),
              x.nick || `#${x.id}`,
              [x.class, x.clan].filter(Boolean).join(" · "),
              x.skill_name || `#${x.skill}`,
              x.targets,
              x.burst,
              x.on_dragon ? "да" : "нет",
              x.source,
            ]),
          ),
        );
        out.push("");
      }
    }
  }

  const players = (data.players?.players ?? [])
    .slice()
    .sort((a, b) => b.damage_out - a.damage_out || a.nick.localeCompare(b.nick, "ru"));
  if (players.length) {
    out.push("## Игроки");
    out.push("");
    out.push(
      mdTable(
        ["#", "Ник", "Класс", "Клан", "Урон", "Получено", "Лечение", "Убийства", "Смерти", "Машины, с"],
        players.map((p, i) => [
          i + 1,
          p.nick || `#${p.id}`,
          p.class || "—",
          p.guild || "—",
          exactNum(p.damage_out),
          exactNum(p.damage_in),
          exactNum(p.heal_out),
          p.kills,
          p.deaths,
          exactNum(p.machine_seconds),
        ]),
      ),
    );
    out.push("");
  }

  if (healers.length) {
    out.push("## Лечение и поддержка");
    out.push("");
    out.push(`- Всего лечения: ${exactNum(kpi.heal)} · событий 602: ${data.heal.total_events}`);
    out.push(`- Применений 85: ${data.heal.total_casts} · эффектов 139: ${data.heal.total_effects}`);
    out.push("");
    out.push(
      mdTable(
        ["Игрок", "Клан", "Вылечил", "Получено", "Очищение", "Рассеивание", "Спасение", "Контроль", "Лучшая цель"],
        healers.map((p) => [
          p.nick,
          p.guild || "—",
          exactNum(p.heal_out),
          exactNum(p.heal_in),
          p.cleanse,
          p.dispel,
          p.save,
          p.control,
          p.topTarget ? `${p.topTarget} (${exactNum(p.topTargetAmount)})` : "—",
        ]),
      ),
    );
    out.push("");
    const pairs = (data.heal.pairs ?? []).slice().sort((a, b) => b.amount - a.amount).slice(0, 20);
    if (pairs.length) {
      out.push("### Кто кого лечил и поддерживал");
      out.push("");
      out.push(
        mdTable(
          ["Лекарь", "Цель", "Сумма", "Событий 602", "Применений 85", "Эффектов 139"],
          pairs.map((p) => [
            p.healer_nick,
            p.target_nick,
            exactNum(p.amount),
            p.events,
            p.casts,
            p.effects,
          ]),
        ),
      );
      out.push("");
    }
  }

  const journal = topJournalRows(data.journal).slice(0, 40);
  if (journal.length) {
    out.push("## Журнал событий");
    out.push("");
    out.push(
      mdTable(
        ["Тип", "Навык", "Игроков", "Целей", "Срабатываний", "Сумма", "Первое", "Последнее"],
        journal.map((r) => [
          r.kind,
          r.skill_name || `#${r.skill}`,
          r.actors,
          r.targets,
          r.hits,
          r.amount ? exactNum(r.amount) : "—",
          mdClock(r.first),
          mdClock(r.last),
        ]),
      ),
    );
    out.push("");
  }

  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => a.time - b.time);
  if (deaths.length) {
    out.push("## Смерти");
    out.push("");
    out.push(
      mdTable(
        ["Время", "Убийца", "Жертва", "Клан жертвы", "Ассисты"],
        deaths.slice(0, 60).map((d) => [
          fmtClock(d.time - range.t0),
          d.killer_nick || `#${d.killer}`,
          d.victim_nick || `#${d.victim}`,
          d.victim_clan || "—",
          (d.assists ?? []).map((a) => a.nick).join(", ") || "—",
        ]),
      ),
    );
    out.push("");
    if (data.deaths.clan_stats?.length) {
      out.push(
        mdTable(
          ["Клан", "Убийства", "Смерти", "K/D"],
          data.deaths.clan_stats.map((c) => [c.name, c.kills, c.deaths, c.kd.toFixed(2)]),
        ),
      );
      out.push("");
    }
  }

  const map = data.map;
  out.push("## Карта и видео");
  out.push("");
  out.push(`- Точек движения: ${map.points ?? 0} · треков игроков: ${map.tracks?.length ?? 0}`);
  out.push(`- Драконов на карте: ${map.dragons?.length ?? 0} · машин: ${map.machines?.length ?? 0} · смертей: ${map.deaths?.length ?? 0}`);
  out.push(`- Окно боя: ${fmtClock(range.duration)} · координаты X ${map.min_x.toFixed(0)}…${map.max_x.toFixed(0)}, Z ${map.min_z.toFixed(0)}…${map.max_z.toFixed(0)}`);
  out.push("- Экспорт мини-видео карты доступен в интерфейсе «ГВГ · Хроника» (WebM).");
  out.push("");
  out.push(`_Файл: ${chronicleStem(ev)}_`);
  out.push("");
  return out.join("\n");
}

export const PRINT_CSS = `
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #07101f; color: #e7edf8; font-family: 'Segoe UI', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { max-width: 186mm; margin: 0 auto; padding: 2mm 0; }
  .hero { position: relative; overflow: hidden; padding: 20px 22px; border-radius: 16px; background: linear-gradient(135deg, #0e1a33 0%, #0b152b 55%, #151a38 100%); border: 1px solid #2a3b61; margin-bottom: 14px; }
  .hero::after { content: ''; position: absolute; right: -50px; top: -80px; width: 260px; height: 260px; border-radius: 50%; background: radial-gradient(circle, rgba(110,231,208,.18), transparent 65%); }
  .kicker { font-size: 9px; letter-spacing: .22em; color: #6ee7d0; font-weight: 700; }
  h1 { margin: 7px 0 4px; font-size: 27px; line-height: 1.1; color: #fff; }
  .sub { color: #98a8c4; font-size: 11px; }
  .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 0; margin-top: 10px; }
  .chip { font-size: 10px; padding: 0; border: 0; border-radius: 0; background: none; color: #c3d1e8; }
  .chip + .chip::before { content: '·'; color: #5f7394; margin: 0 6px; }
  .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0 14px; }
  .kpi { background: linear-gradient(160deg, #101e39, #0c172c); border: 1px solid #26395d; border-radius: 11px; padding: 9px 11px; }
  .kpi .k { font-size: 9px; color: #8395b5; text-transform: uppercase; letter-spacing: .06em; }
  .kpi .v { font-size: 20px; font-weight: 800; color: #fff; margin-top: 2px; }
  .kpi .s { font-size: 9px; color: #6f82a2; margin-top: 1px; }
  .section { margin: 0 0 14px; break-inside: avoid; }
  .chr-drill-section { break-inside: avoid; page-break-inside: avoid; }
  .chr-table-title { break-after: avoid; page-break-after: avoid; break-inside: avoid; }
  .chr-table-block { break-before: avoid; page-break-before: avoid; }
  .dragon-detail h4 { break-after: avoid; page-break-after: avoid; }
  thead { display: table-header-group; }
  .section h2 { font-size: 13px; color: #fff; margin: 0 0 7px; padding-left: 9px; border-left: 3px solid #6ee7d0; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .card { background: #0c172c; border: 1px solid #26395d; border-radius: 11px; padding: 10px 12px; break-inside: avoid; }
  .bar-row { display: flex; align-items: center; gap: 8px; font-size: 10px; margin: 4px 0; }
  .bar-name { width: 105px; color: #d9e4f5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { flex: 1; height: 7px; background: rgba(255,255,255,.06); border-radius: 5px; overflow: hidden; }
  .bar-fill { display: block; height: 100%; border-radius: 5px; }
  .bar-val { width: 64px; text-align: right; font-family: Consolas, monospace; color: #c8d5ec; }
  .bar-note { width: 48px; text-align: right; color: #7f92b2; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
  th { text-align: left; color: #8aa2c8; font-weight: 600; padding: 4px 5px; border-bottom: 1px solid #2a3d63; background: rgba(255,255,255,.025); }
  td { padding: 3px 5px; border-bottom: 1px solid rgba(255,255,255,.05); color: #d3ddee; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .dragon { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,.06); }
  .dragon:last-child { border-bottom: 0; }
  .dragon b { color: #ffe1a0; font-size: 12px; }
  .dragon .meta { color: #8496b6; font-size: 10px; }
  .ribbon { display: flex; height: 7px; border-radius: 5px; overflow: hidden; width: 100%; margin-top: 4px; }
  .ribbon i { display: block; height: 100%; }
  .mapimg { width: 100%; border-radius: 11px; border: 1px solid #2a3f67; display: block; }
  .note { color: #7f92b2; font-size: 10px; margin-top: 6px; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 10px; font-size: 9px; background: rgba(110,231,208,.1); border: 1px solid rgba(110,231,208,.28); color: #a9f3e4; }
  .cols { display: grid; grid-template-columns: 1.15fr 1fr; gap: 10px; }
  .dragon-detail { border: 1px solid #26395d; border-radius: 11px; padding: 9px 11px; margin-bottom: 10px; background: #0c172c; break-inside: auto; }
  .dragon-detail h3 { margin: 0 0 6px; font-size: 12px; color: #ffe1a0; }
  .dragon-detail h4 { margin: 9px 0 4px; font-size: 9px; color: #9fb3d9; text-transform: uppercase; letter-spacing: .06em; }
  .detail-table { font-size: 8px; margin: 0 0 5px; }
  .detail-table th, .detail-table td { padding: 2px 4px; }
  .detail-table tr { break-inside: avoid; }
  .detail-empty { color: #7f92b2; font-size: 9px; }
  .chr-table-tools { display: none !important; }
  .chr-link { background: none; border: 0; padding: 0; color: inherit; font: inherit; cursor: default; }
  .chr-clan-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--c, #7c8ba3); margin-right: 5px; vertical-align: middle; }
  .chr-death-dmg { display: flex; flex-direction: column; gap: 2px; margin-top: 3px; }
  .chr-death-dmg-head { color: #8bf1df; font-size: 8px; }
  .chr-death-dmg > div { display: grid; grid-template-columns: minmax(70px, 1fr) minmax(80px, 1fr) auto; gap: 4px; font-size: 8px; color: #c8d6ee; }
  .chr-death-dmg b { color: #ffe1a0; }
  @media print { .page { max-width: none; } }
`;

function barRows(
  rows: { name: string; value: number; max: number; color: string; note?: string }[],
): string {
  return rows
    .map(
      (r) =>
        `<div class="bar-row"><span class="bar-name">${esc(r.name)}</span><span class="bar-track"><i class="bar-fill" style="width:${Math.max(2, (100 * r.value) / (r.max || 1)).toFixed(1)}%;background:${r.color}"></i></span><span class="bar-val">${esc(shortNum(r.value))}</span>${r.note ? `<span class="bar-note">${esc(r.note)}</span>` : ""}</div>`,
    )
    .join("");
}

/** Разделы печатного отчёта хроники: их можно включать/выключать в PDF. */
export type ChronicleSection =
  | "kpi"
  | "clans"
  | "dragons"
  | "dragon_clans"
  | "links"
  | "dragon_details"
  | "players"
  | "heal"
  | "map"
  | "healers"
  | "journal"
  | "deaths";

/** Подписи разделов для выбора в выгрузку. */
export const CHRONICLE_SECTIONS: { id: ChronicleSection; label: string }[] = [
  { id: "kpi", label: "Ключевые показатели" },
  { id: "clans", label: "Кланы · вклад в урон" },
  { id: "dragons", label: "Драконы · дуэли за урон" },
  { id: "dragon_clans", label: "Драконы · урон по кланам" },
  { id: "links", label: "Смертельная связь · по драконам" },
  { id: "dragon_details", label: "Дракон подробно · павшие, контроль, массовые навыки" },
  { id: "players", label: "Игроки · топ по урону" },
  { id: "heal", label: "Лечение и поддержка" },
  { id: "map", label: "Карта ГВГ" },
  { id: "healers", label: "Лекари · подробно" },
  { id: "journal", label: "Поток навыков · журнал" },
  { id: "deaths", label: "Лента падений" },
];

export function buildChroniclePrintHtml(
  data: ChronicleData,
  mapPngBase64?: string,
  sections?: Iterable<ChronicleSection>,
  skillAtlasUrl = "",
): string {
  const chosen = sections ? new Set(sections) : null;
  const on = (id: ChronicleSection) => !chosen || chosen.has(id);
  const kpi = chronicleKpis(data);
  const clans = chronicleClans(data);
  const dragons = chronicleDragons(data);
  const dragonClans = chronicleDragonClans(data);
  const links = chronicleLinks(data);
  const healers = chronicleHealers(data);
  const players = (data.players?.players ?? []).slice().sort((a, b) => b.damage_out - a.damage_out);
  const topPlayers = players.slice(0, 15);
  const topHealers = healers.slice(0, 10);
  const journal = topJournalRows(data.journal).slice(0, 18);
  const deaths = (data.deaths?.deaths ?? []).slice().sort((a, b) => a.time - b.time).slice(0, 18);
  const range = chronicleRange(data);
  const ev = data.event;
  const maxClan = Math.max(1, ...clans.map((c) => c.damage));

  const kpiCards = [
    ["Урон по игрокам", shortNum(kpi.damage), `получено ${shortNum(kpi.damageIn)}`],
    ["Лечение", shortNum(kpi.heal), `событий 602: ${exactNum(data.heal.total_events)}`],
    ["Убийства / смерти", `${kpi.kills} / ${kpi.deaths}`, "по PLAYER_DEAD"],
    ["Драконов", exactNum(kpi.dragons), `игроков: ${kpi.players}`],
    ["Скриптовый урон", shortNum(kpi.scripts), "команда 603"],
    ["Осадные машины", `${Math.round(kpi.machineSeconds)} с`, "суммарно по игрокам"],
  ]
    .map(([k, v, s]) => `<div class="kpi"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`)
    .join("");

  const clanBars = barRows(
    clans.slice(0, 8).map((c) => ({
      name: c.name,
      value: c.damage,
      max: maxClan,
      color: c.color,
      note: `${c.players} игр.`,
    })),
  );

  const playerRows = topPlayers
    .map(
      (p, i) => `<tr><td class="num">${i + 1}</td><td>${esc(p.nick || `#${p.id}`)}</td><td>${esc(p.class || "—")}</td><td>${esc(p.guild || "—")}</td><td class="num">${esc(exactNum(p.damage_out))}</td><td class="num">${esc(exactNum(p.damage_in))}</td><td class="num">${esc(exactNum(p.heal_out))}</td><td class="num">${p.kills}</td><td class="num">${p.deaths}</td><td class="num">${Math.round(p.machine_seconds)}</td></tr>`,
    )
    .join("");

  const dragonHtml = dragons.length
    ? dragons
        .slice(0, 6)
        .map((d) => {
          const total = d.clans.reduce((n, c) => n + c.damage, 0) || d.total || 1;
          const ribbon = d.clans
            .slice(0, 6)
            .map((c) => `<i style="width:${((100 * c.damage) / total).toFixed(2)}%;background:${clanColor(c.name)}"></i>`)
            .join("");
          const top = d.topPlayers
            .slice(0, 3)
            .map((p) => `${p.nick} ${shortNum(p.damage)}`)
            .join(" · ");
          return `<div class="dragon"><div style="flex:1;min-width:0"><b>${esc(d.title)}${d.name !== "—" ? ` · ${esc(d.name)}` : ""}</b><div class="meta">${esc(d.date)} · ${esc(d.event)} · урон ${esc(exactNum(d.total))}${d.killer ? ` · добил ${esc(d.killer)}` : ""}</div>${top ? `<div class="meta">${esc(top)}</div>` : ""}${ribbon ? `<div class="ribbon">${ribbon}</div>` : ""}</div></div>`;
        })
        .join("")
    : `<div class="note">Данных по драконам нет.</div>`;

  const healerBars = barRows(
    topHealers.slice(0, 8).map((h) => ({
      name: h.nick,
      value: h.heal_out,
      max: Math.max(1, ...topHealers.map((x) => x.heal_out)),
      color: h.color,
      note: `+${h.cleanse + h.dispel + h.save + h.control}`,
    })),
  );

  const healerRows = topHealers
    .slice(0, 10)
    .map(
      (h) => `<tr><td>${esc(h.nick)}</td><td>${esc(h.class || "—")}</td><td>${esc(h.guild || "—")}</td><td class="num">${esc(exactNum(h.heal_out))}</td><td class="num">${esc(exactNum(h.heal_in))}</td><td class="num">${h.cleanse}</td><td class="num">${h.dispel}</td><td class="num">${h.save}</td><td class="num">${h.control}</td></tr>`,
    )
    .join("");

  const journalRows = journal
    .map(
      (r) => `<tr><td><span class="pill" style="border-color:${journalKindColor(r.kind)}55;color:${journalKindColor(r.kind)}">${esc(r.kind)}</span></td><td>${skillIconHtml(r.skill)}${esc(r.skill_name || `#${r.skill}`)}</td><td class="num">${r.actors}</td><td class="num">${r.targets}</td><td class="num">${r.hits}</td><td class="num">${r.amount ? esc(exactNum(r.amount)) : "—"}</td><td class="num">${esc(fmtClock(r.first))}–${esc(fmtClock(r.last))}</td></tr>`,
    )
    .join("");

  const deathRows = deaths
    .map((d) => {
      const assists = d.assists ?? [];
      const assistText = assists.length
        ? `${assists.length}: ${assists.slice(0, 3).map((a) => a.nick).join(", ")}${assists.length > 3 ? "…" : ""}`
        : "—";
      return `<tr><td class="num">${esc(fmtClock(d.time - range.t0))}</td><td>${esc(d.killer_nick || `#${d.killer}`)}</td><td>${esc(d.victim_nick || `#${d.victim}`)}</td><td>${esc(d.victim_clan || "—")}</td><td>${esc(assistText)}</td></tr>`;
    })
    .join("");

  // Дракон подробно: павшие, контроль по парам и массовые навыки (кто масил).
  const detailTable = (
    headers: { label: string; num?: boolean }[],
    rows: string[][],
    empty: string,
  ): string => `<table class="detail-table"><thead><tr>${headers
    .map((h) => `<th class="${h.num ? "num" : ""}">${esc(h.label)}</th>`)
    .join("")}</tr></thead><tbody>${
    rows.length
      ? rows
          .map(
            (r) =>
              `<tr>${r
                .map((cell, i) => `<td class="${headers[i]?.num ? "num" : ""}">${cell}</td>`)
                .join("")}</tr>`,
          )
          .join("")
      : `<tr><td class="detail-empty" colspan="${headers.length}">${esc(empty)}</td></tr>`
  }</tbody></table>`;

  const detailDragons = (data.report?.events ?? [])
    .flatMap((e) => e.dragons ?? [])
    .filter((d) => d.casualties?.length || d.controls?.length || d.mass?.length);
  const dragonDetailsHtml = detailDragons
    .map((d) => {
      const chunks: string[] = [];
      const casualties = (d.casualties ?? [])
        .slice()
        .sort(
          (a, b) =>
            (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY) ||
            (a.nick || "").localeCompare(b.nick || "", "ru"),
        );
      if (casualties.length) {
        const rows = casualties.map((x) => [
          esc(relativeDragonTime(x.t)),
          esc(x.nick || `#${x.id}`),
          esc([x.class, x.clan].filter(Boolean).join(" · ") || "—"),
          esc([x.killer_nick, x.killer_class, x.killer_clan].filter(Boolean).join(" · ") || "—"),
          esc(exactNum(x.damage)),
          esc(exactNum(x.hits)),
          esc(x.control || "—"),
        ]);
        chunks.push(
          `<h4>Не смогли бить дракона</h4>${detailTable(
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
          )}`,
        );
      }
      const controls = (d.controls ?? []).slice().sort((a, b) => a.from - b.from);
      if (controls.length) {
        const rows = controls.map((c) => [
          esc(c.source_nick || `#${c.source}`),
          esc(c.target_nick || `#${c.target}`),
          `${skillIconHtml(c.skill)}${esc(c.skill_name || `#${c.skill}`)}`,
          esc(c.control || "—"),
          esc(relativeDragonTime(c.from)),
          esc(relativeDragonTime(c.to)),
          esc(c.duration.toFixed(3)),
        ]);
        chunks.push(
          `<h4>Контроль</h4>${detailTable(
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
          )}`,
        );
      }
      const links = (d.mass ?? [])
        .filter((x) => x.deadly)
        .slice()
        .sort((a, b) => a.at - b.at || (a.nick || "").localeCompare(b.nick || "", "ru") || a.skill - b.skill);
      if (links.length) {
        const rows = links.map((x) => [
          esc(relativeDragonTime(x.at)),
          esc(x.nick || `#${x.id}`),
          esc([x.class, x.clan].filter(Boolean).join(" · ") || "—"),
          `${skillIconHtml(x.skill)}${esc(x.skill_name || `#${x.skill}`)}`,
          esc(exactNum(x.link_received ?? 0)),
          esc(exactNum(x.link_damage ?? 0)),
          esc(exactNum(x.link_hits ?? 0)),
          esc(linkSourcesText(x.link_sources)),
        ]);
        chunks.push(
          `<h4>Смертельная связь</h4>${detailTable(
            [
              { label: "Время", num: true },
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
          )}`,
        );
      }
      const mass = (d.mass ?? [])
        .filter((x) => !x.deadly)
        .slice()
        .sort((a, b) => a.at - b.at || (a.nick || "").localeCompare(b.nick || "", "ru") || a.skill - b.skill);
      if (mass.length) {
        const rows = mass.map((x) => [
          esc(relativeDragonTime(x.at)),
          esc(x.nick || `#${x.id}`),
          esc([x.class, x.clan].filter(Boolean).join(" · ") || "—"),
          `${skillIconHtml(x.skill)}${esc(x.skill_name || `#${x.skill}`)}`,
          esc(exactNum(x.targets)),
          esc(exactNum(x.burst)),
          esc(x.on_dragon ? "да" : "нет"),
          esc(x.source || "—"),
        ]);
        chunks.push(
          `<h4>Массовые навыки · кто масил</h4>${detailTable(
            [
              { label: "Время", num: true },
              { label: "Игрок" },
              { label: "Класс · клан" },
              { label: "Навык" },
              { label: "Целей", num: true },
              { label: "Всплеск 2 с", num: true },
              { label: "По дракону" },
              { label: "Источник" },
            ],
            rows,
            "Нет массовых навыков.",
          )}`,
        );
      }
      return `<div class="dragon-detail"><h3>${esc(d.title || d.name)}</h3>${chunks.join("")}</div>`;
    })
    .join("");

  const mapBlock = mapPngBase64
    ? `<img class="mapimg" alt="Карта ГВГ" src="data:image/png;base64,${mapPngBase64}">`
    : `<div class="card note">Снимок карты не передан.</div>`;

  const blocks: string[] = [];
  if (on("kpi")) {
    blocks.push(`<div class="kpis">${kpiCards}</div>`);
  }
  const pair = (cards: (string | false)[], cls = "two") => {
    const items = cards.filter((x): x is string => Boolean(x));
    if (!items.length) return;
    blocks.push(`<div class="section${items.length === 2 ? ` ${cls}` : ""}">${items.join("")}</div>`);
  };
  pair([
    on("clans") && `<div class="card"><h2>Кланы · вклад в урон</h2>${clanBars || `<div class="note">Нет данных по кланам.</div>`}</div>`,
    on("dragons") && `<div class="card"><h2>Драконы · дуэли за урон</h2>${dragonHtml}</div>`,
  ]);
  if (on("dragon_clans")) {
    const max = Math.max(1, ...dragonClans.map((c) => c.damage));
    const rows = dragonClans.slice(0, 10).map((c) => ({
      name: c.name,
      value: c.damage,
      max,
      color: c.color,
      note: `${c.dragons} др. · ${c.share.toFixed(1)}%`,
    }));
    blocks.push(`<div class="section"><h2>Драконы · урон по кланам</h2><div class="card">${
      rows.length ? barRows(rows) : `<div class="note">Нет данных по драконам.</div>`
    }</div></div>`);
  }
  if (on("links")) {
    const rows = links
      .map(
        (x) =>
          `<tr><td>${esc(x.dragon)}</td><td>${esc(x.nick)}</td><td>${esc([x.class, x.clan].filter(Boolean).join(" · ") || "—")}</td><td>${skillIconHtml(x.skillId)}${esc(x.skill)}</td><td class="num">${esc(exactNum(x.received))}</td><td class="num">${esc(exactNum(x.transferred))}</td><td class="num">${x.hits}</td><td>${esc(linkSourcesText(x.sources))}</td><td class="num">${x.at.toFixed(1)}</td></tr>`,
      )
      .join("");
    blocks.push(`<div class="section"><h2>Смертельная связь · по драконам</h2><div class="card" style="padding:0;overflow:hidden">
      <table><thead><tr><th>Дракон</th><th>Убийца</th><th>Класс · клан</th><th>Навык</th><th class="num">Получено</th><th class="num">Перенесено</th><th class="num">Ударов</th><th>От кого</th><th class="num">Секунда</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="9">Связь не применялась.</td></tr>`}</tbody></table>
    </div></div>`);
  }
  if (on("dragon_details")) {
    blocks.push(`<div class="section"><h2>Дракон подробно · павшие, контроль и массовые навыки</h2>${
      dragonDetailsHtml || `<div class="card note">Подробностей по драконам нет.</div>`
    }</div>`);
  }
  if (on("players")) {
    blocks.push(`<div class="section">
    <h2>Игроки · топ по урону</h2>
    <div class="card" style="padding:0;overflow:hidden">
      <table><thead><tr><th class="num">#</th><th>Ник</th><th>Класс</th><th>Клан</th><th class="num">Урон</th><th class="num">Получено</th><th class="num">Лечение</th><th class="num">Убил</th><th class="num">Умер</th><th class="num">Машины, с</th></tr></thead>
      <tbody>${playerRows || `<tr><td colspan="10">Нет данных.</td></tr>`}</tbody></table>
    </div>
  </div>`);
  }
  pair([
    on("heal") && `<div class="card"><h2>Лечение и поддержка</h2>${healerBars || `<div class="note">Нет данных по лечению.</div>`}<div class="note">+ в правой колонке — сумма очищения, рассеивания, спасения и контроля.</div></div>`,
    on("map") && `<div class="card"><h2>Карта ГВГ</h2>${mapBlock}<div class="note">Точек: ${data.map.points ?? 0} · треков: ${data.map.tracks?.length ?? 0} · драконов: ${data.map.dragons?.length ?? 0} · машин: ${data.map.machines?.length ?? 0}. Мини-видео карты выгружается в интерфейсе (WebM).</div></div>`,
  ]);
  if (on("healers")) {
    blocks.push(`<div class="section">
    <h2>Лекари · подробно</h2>
    <div class="card" style="padding:0;overflow:hidden">
      <table><thead><tr><th>Игрок</th><th>Класс</th><th>Клан</th><th class="num">Вылечил</th><th class="num">Получено</th><th class="num">Очищ.</th><th class="num">Рассеив.</th><th class="num">Спас.</th><th class="num">Контроль</th></tr></thead>
      <tbody>${healerRows || `<tr><td colspan="9">Нет данных.</td></tr>`}</tbody></table>
    </div>
  </div>`);
  }
  pair(
    [
      on("journal") && `<div class="card"><h2>Поток навыков · журнал</h2>
      <table><thead><tr><th>Тип</th><th>Навык</th><th class="num">Игр.</th><th class="num">Цел.</th><th class="num">Удары</th><th class="num">Сумма</th><th class="num">Время</th></tr></thead>
      <tbody>${journalRows || `<tr><td colspan="7">Нет данных журнала.</td></tr>`}</tbody></table>
    </div>`,
      on("deaths") && `<div class="card"><h2>Лента падений</h2>
      <table><thead><tr><th class="num">Время</th><th>Убийца</th><th>Жертва</th><th>Клан</th><th>Ассисты</th></tr></thead>
      <tbody>${deathRows || `<tr><td colspan="5">Смертей нет.</td></tr>`}</tbody></table>
    </div>`,
    ],
    "cols",
  );

  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>ГВГ · Хроника — ${esc(eventHeading(ev))}</title><style>${PRINT_CSS}${skillIconCss(skillAtlasUrl)}</style></head>
<body><div class="page">
  <div class="hero">
    <div class="kicker">PW WARDEN · ГВГ · ХРОНИКА СРАЖЕНИЯ</div>
    <h1>${esc(eventHeading(ev))}</h1>
    <div class="sub">Новый взгляд на бой: карта, ритм, игроки, поддержка и события в одном отчёте.</div>
    <div class="chips">
      <span class="chip">записей: ${ev.sessions.length}</span>
      <span class="chip">игроков: ${kpi.players}</span>
      <span class="chip">драконов: ${kpi.dragons}</span>
      <span class="chip">окно боя: ${esc(fmtClock(range.duration))}</span>
      <span class="chip">${esc((ev.sessions_names ?? []).join(" · ") || "объединённая запись")}</span>
    </div>
  </div>

${blocks.join("\n")}
  <div class="note">Сформировано PW Warden · ${esc(new Date().toLocaleString("ru-RU"))}</div>
</div></body></html>`;
  return html;
}

/** Печатный HTML одной или нескольких таблиц в едином стиле хроники. */
export function buildTablePrintHtml(title: string, sub: string, body: string, foot = "", skillAtlasUrl = ""): string {
  // Кнопки «PDF» и служебные подписи таблиц не должны попадать в сам PDF.
  const cleanBody = body.replace(/<div class="chr-table-tools">[\s\S]*?<\/div>/g, "");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${PRINT_CSS}${skillIconCss(skillAtlasUrl)}
  .chr-table-title { display: flex; justify-content: space-between; gap: 10px; margin: 12px 0 5px; break-after: avoid; page-break-after: avoid; break-inside: avoid; }
  .chr-table-title b { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: #cfe0f8; }
  .chr-table-title span { font-size: 10px; color: #7f92b2; }
  .chr-empty-mini { color: #7f92b2; font-size: 10px; }
  table { margin: 2px 0 10px; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  .page-foot { margin-top: 10px; padding-top: 6px; border-top: 1px solid #2a3d63; color: #7f92b2;
               font-size: 9px; letter-spacing: .06em; text-transform: uppercase; }
</style></head><body><div class="page">
  <div class="hero">
    <div class="kicker">PW WARDEN · ГВГ · ХРОНИКА</div>
    <h1>${esc(title)}</h1>
    <div class="sub">${esc(sub)}</div>
  </div>
${cleanBody}
  ${foot ? `<div class="page-foot">${esc(foot)}</div>` : ""}
</div></body></html>`;
}

function posterRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function posterText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  maxWidth?: number,
  align: CanvasTextAlign = "left",
): void {
  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  let line = text;
  if (maxWidth) {
    while (line.length > 1 && ctx.measureText(line).width > maxWidth) line = line.slice(0, -2) + "…";
  }
  ctx.fillText(line, x, y);
  ctx.restore();
}

function posterBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  ratio: number,
  color: string,
): void {
  ctx.fillStyle = "rgba(255,255,255,.06)";
  posterRoundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = color;
  posterRoundRect(ctx, x, y, Math.max(3, w * Math.min(1, Math.max(0, ratio))), h, h / 2);
  ctx.fill();
}

/** Нарисовать PNG-постер текущей хроники (без префикса data:). */
export function renderChroniclePosterPng(data: ChronicleData, mapCanvas?: HTMLCanvasElement | null): string | null {
  const canvas = document.createElement("canvas");
  const W = 1600;
  const H = 1280;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const kpi = chronicleKpis(data);
  const clans = chronicleClans(data);
  const dragons = chronicleDragons(data);
  const healers = chronicleHealers(data);
  const players = (data.players?.players ?? []).slice().sort((a, b) => b.damage_out - a.damage_out).slice(0, 10);
  const maxDamage = Math.max(1, ...players.map((p) => p.damage_out));
  const maxClan = Math.max(1, ...clans.map((c) => c.damage));
  const maxHeal = Math.max(1, ...healers.map((h) => h.heal_out));
  const pad = 54;

  // Фон и световые пятна.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#060b17");
  bg.addColorStop(0.5, "#0a1428");
  bg.addColorStop(1, "#10152f");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  for (const [cx, cy, r, col] of [
    [W * 0.1, H * 0.08, W * 0.52, "rgba(83,130,255,.16)"],
    [W * 0.9, H * 0.2, W * 0.4, "rgba(110,231,208,.1)"],
    [W * 0.55, H * 0.96, W * 0.5, "rgba(240,186,98,.08)"],
  ] as const) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, col);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Шапка.
  posterText(ctx, "PW WARDEN  ·  ГВГ  ·  ХРОНИКА СРАЖЕНИЯ", pad, 54, "700 12px 'Segoe UI', sans-serif", "#6ee7d0");
  posterText(ctx, "ХРОНИКА СРАЖЕНИЯ", pad, 108, "800 46px 'Segoe UI', sans-serif", "#f8fafc");
  posterText(ctx, eventHeading(data.event), pad, 141, "600 18px 'Segoe UI', sans-serif", "#b7c5dd");
  posterText(
    ctx,
    `игроков ${kpi.players}  ·  драконов ${kpi.dragons}  ·  окно ${fmtClock(chronicleRange(data).duration)}`,
    W - pad,
    54,
    "600 14px 'Segoe UI', sans-serif",
    "#91a4c4",
    W * 0.5,
    "right",
  );
  posterRoundRect(ctx, W - pad - 250, 78, 250, 36, 12);
  ctx.fillStyle = "rgba(110,231,208,.1)";
  ctx.fill();
  ctx.strokeStyle = "rgba(110,231,208,.35)";
  ctx.stroke();
  posterText(ctx, "единый срез боя", W - pad - 125, 102, "700 13px 'Segoe UI', sans-serif", "#a9f3e4", 220, "center");

  // KPI.
  const kpiData: [string, string, string][] = [
    ["УРОН", shortNum(kpi.damage), `получено ${shortNum(kpi.damageIn)}`],
    ["ЛЕЧЕНИЕ", shortNum(kpi.heal), `событий ${exactNum(data.heal.total_events)}`],
    ["УБИЙСТВА / СМЕРТИ", `${kpi.kills} / ${kpi.deaths}`, "PLAYER_DEAD"],
    ["ДРАКОНЫ", String(kpi.dragons), "окна ГВГ"],
    ["СКРИПТ-УРОН", shortNum(kpi.scripts), "команда 603"],
    ["МАШИНЫ", `${Math.round(kpi.machineSeconds)}с`, "суммарно"],
  ];
  const kgap = 12;
  const kw = (W - pad * 2 - kgap * 5) / 6;
  kpiData.forEach(([label, value, sub], i) => {
    const x = pad + i * (kw + kgap);
    posterRoundRect(ctx, x, 170, kw, 98, 16);
    ctx.fillStyle = "rgba(14, 27, 52, .88)";
    ctx.fill();
    ctx.strokeStyle = "rgba(64, 96, 150, .55)";
    ctx.lineWidth = 1;
    ctx.stroke();
    posterText(ctx, label, x + 15, 197, "700 10px 'Segoe UI', sans-serif", "#8297ba");
    posterText(ctx, value, x + 15, 235, "800 27px 'Segoe UI', sans-serif", "#ffffff", kw - 26);
    posterText(ctx, sub, x + 15, 255, "600 10px 'Segoe UI', sans-serif", "#7086a8", kw - 26);
  });

  // Левая карточка: созвездие силы (топ игроков).
  const leftX = pad;
  const topY = 292;
  const leftW = 744;
  const cardH = 474;
  posterRoundRect(ctx, leftX, topY, leftW, cardH, 18);
  ctx.fillStyle = "rgba(11, 22, 43, .9)";
  ctx.fill();
  ctx.strokeStyle = "rgba(64,96,150,.5)";
  ctx.stroke();
  posterText(ctx, "СОЗВЕЗДИЕ СИЛЫ", leftX + 20, topY + 32, "700 11px 'Segoe UI', sans-serif", "#6ee7d0");
  posterText(ctx, "топ-10 игроков по урону", leftX + 20, topY + 54, "600 12px 'Segoe UI', sans-serif", "#7f94b6");
  players.forEach((p, i) => {
    const y = topY + 84 + i * 36;
    const color = clanColor(p.guild || "");
    posterText(ctx, String(i + 1).padStart(2, "0"), leftX + 20, y + 4, "700 11px 'Consolas', monospace", "#62789b");
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(leftX + 52, y, 4, 0, Math.PI * 2);
    ctx.fill();
    posterText(ctx, p.nick || `#${p.id}`, leftX + 64, y + 4, "600 12px 'Segoe UI', sans-serif", "#e6edf9", 170);
    posterBar(ctx, leftX + 244, y - 12, leftW - 244 - 140 - 20, 8, p.damage_out / maxDamage, color);
    posterText(ctx, shortNum(p.damage_out), leftX + leftW - 20, y + 4, "700 12px 'Consolas', monospace", "#dbe7fa", 110, "right");
  });

  // Правая карточка: снимок карты.
  const rightX = pad + leftW + 20;
  const rightW = W - pad - rightX;
  posterRoundRect(ctx, rightX, topY, rightW, cardH, 18);
  ctx.fillStyle = "rgba(11, 22, 43, .9)";
  ctx.fill();
  ctx.strokeStyle = "rgba(64,96,150,.5)";
  ctx.stroke();
  posterText(ctx, "КАРТА БОЯ", rightX + 20, topY + 32, "700 11px 'Segoe UI', sans-serif", "#6ee7d0");
  posterText(ctx, "тактическая сцена · мини-видео доступно в интерфейсе", rightX + 20, topY + 54, "600 12px 'Segoe UI', sans-serif", "#7f94b6");
  const mapX = rightX + 18;
  const mapY = topY + 68;
  const mapW = rightW - 36;
  const mapH = cardH - 90;
  ctx.save();
  posterRoundRect(ctx, mapX, mapY, mapW, mapH, 14);
  ctx.clip();
  if (mapCanvas) {
    ctx.drawImage(mapCanvas, mapX, mapY, mapW, mapH);
  } else {
    ctx.fillStyle = "#0b1730";
    ctx.fillRect(mapX, mapY, mapW, mapH);
    posterText(ctx, "снимок карты недоступен", mapX + mapW / 2, mapY + mapH / 2, "600 14px 'Segoe UI', sans-serif", "#7c91b3", mapW - 40, "center");
  }
  ctx.restore();
  posterRoundRect(ctx, mapX, mapY, mapW, mapH, 14);
  ctx.strokeStyle = "rgba(106,160,240,.35)";
  ctx.stroke();

  // Нижний ряд: кланы, драконы, поддержка.
  const bottomY = 786;
  const bottomH = 426;
  const gaps = 18;
  const cw = (W - pad * 2 - gaps * 2) / 3;
  const drawBottomCard = (idx: number, title: string, subtitle: string): number => {
    const x = pad + idx * (cw + gaps);
    posterRoundRect(ctx, x, bottomY, cw, bottomH, 18);
    ctx.fillStyle = "rgba(11, 22, 43, .9)";
    ctx.fill();
    ctx.strokeStyle = "rgba(64,96,150,.5)";
    ctx.stroke();
    posterText(ctx, title, x + 18, bottomY + 30, "700 11px 'Segoe UI', sans-serif", "#6ee7d0");
    posterText(ctx, subtitle, x + 18, bottomY + 50, "600 11px 'Segoe UI', sans-serif", "#7f94b6");
    return x;
  };

  // Кланы.
  const cx0 = drawBottomCard(0, "КЛАНЫ", "вклад в урон по драконам");
  const topClans = clans.slice(0, 6);
  topClans.forEach((c, i) => {
    const y = bottomY + 84 + i * 51;
    posterText(ctx, c.name, cx0 + 18, y, "700 13px 'Segoe UI', sans-serif", c.color, cw - 40);
    posterBar(ctx, cx0 + 18, y + 8, cw - 36 - 96, 9, c.damage / maxClan, c.color);
    posterText(ctx, shortNum(c.damage), cx0 + cw - 18, y + 17, "700 12px 'Consolas', monospace", "#dbe7fa", 78, "right");
    posterText(ctx, `${c.players} игр. · ${c.share.toFixed(1)}%`, cx0 + 18, y + 34, "600 10px 'Segoe UI', sans-serif", "#7488aa");
  });
  if (!topClans.length) posterText(ctx, "нет данных", cx0 + 18, bottomY + 96, "600 12px 'Segoe UI', sans-serif", "#7488aa");

  // Драконы.
  const dx0 = drawBottomCard(1, "ДРАКОНЫ", "дуэли за урон и добивание");
  dragons.slice(0, 4).forEach((d, i) => {
    const y = bottomY + 88 + i * 78;
    posterText(ctx, `${d.title} · ${d.name}`, dx0 + 18, y, "700 13px 'Segoe UI', sans-serif", "#ffe1a0", cw - 36);
    posterText(ctx, `${d.event} · урон ${shortNum(d.total)}${d.killer ? ` · добил ${d.killer}` : ""}`, dx0 + 18, y + 18, "600 10px 'Segoe UI', sans-serif", "#8196b9", cw - 36);
    const total = d.clans.reduce((n, c) => n + c.damage, 0) || 1;
    let bx = dx0 + 18;
    const bw = cw - 36;
    if (d.clans.length) {
      d.clans.slice(0, 6).forEach((c) => {
        const w = Math.max(2, (bw * c.damage) / total);
        ctx.fillStyle = clanColor(c.name);
        ctx.fillRect(bx, y + 28, w, 10);
        bx += w;
      });
    } else {
      ctx.fillStyle = "#f0ba62";
      posterRoundRect(ctx, dx0 + 18, y + 28, bw, 10, 5);
      ctx.fill();
    }
  });
  if (!dragons.length) posterText(ctx, "нет данных", dx0 + 18, bottomY + 96, "600 12px 'Segoe UI', sans-serif", "#7488aa");

  // Поддержка.
  const hx0 = drawBottomCard(2, "ПОДДЕРЖКА", "лечение и очищение/контроль");
  healers.slice(0, 6).forEach((h, i) => {
    const y = bottomY + 86 + i * 51;
    posterText(ctx, h.nick, hx0 + 18, y, "700 12px 'Segoe UI', sans-serif", "#e6edf9", cw - 119);
    posterBar(ctx, hx0 + 18, y + 9, cw - 36 - 88, 8, h.heal_out / maxHeal, h.color);
    posterText(ctx, shortNum(h.heal_out), hx0 + cw - 18, y + 17, "700 12px 'Consolas', monospace", "#dbe7fa", 72, "right");
    posterText(
      ctx,
      `очищ. ${h.cleanse} · рассеив. ${h.dispel} · спас. ${h.save} · контр. ${h.control}`,
      hx0 + 18,
      y + 33,
      "600 9.5px 'Segoe UI', sans-serif",
      "#7d91b3",
      cw - 36,
    );
  });
  if (!healers.length) posterText(ctx, "нет данных", hx0 + 18, bottomY + 96, "600 12px 'Segoe UI', sans-serif", "#7488aa");

  // Подвал.
  posterText(
    ctx,
    `PW Warden · ${data.event.sessions_names?.join(" · ") || "объединённая запись"} · ${new Date().toLocaleString("ru-RU")}`,
    pad,
    H - 26,
    "600 11px 'Segoe UI', sans-serif",
    "#6f84a6",
    W - pad * 2,
  );

  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}

export function chronicleExportStem(data: ChronicleData): string {
  return chronicleStem(data.event);
}
