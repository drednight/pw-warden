/** «Арена»: бои «Арены Авроры» — команды, счёт, участники, кланы, урон и разбивка. */
import { arenaPdf, arenaReport, captureStatus, saveHtmlPdf, saveTextFile } from "../api";
import type { CaptureStatus } from "../api";
import type { ArenaDeath, ArenaEffectEvent, ArenaHit, ArenaMatch, ArenaPlayer, ArenaReport, ArenaSkillDamage, ArenaStatusSnapshot, ArenaSummonDamage, ArenaObserverDamage, PageResult } from "../types";
import { esc, mskTime, num } from "../util";
import { skillIconHtml } from "../skill-icons";
import { teamStateDesc, teamStateIconHtml, teamStateName } from "../state-icons";
import {
  DEFAULT_ARENA_CONFIG,
  PERIOD_KINDS,
  PERIOD_LABELS,
  arenaSummaryCsv,
  characterTeams,
  filterArenaMatches,
  gearKind,
  gearLabel,
  outsideArenaWindow,
  periodBreakdown,
  skillKindTag,
  sortMatchesNewestFirst,
  supportRows,
  supportSkillEvents,
  summonKindName,
  teamSummary,
  uniqueCharacters,
  uniqueTeams,
  weekSummary,
  type ArenaConfig,
  type ArenaSupportRow,
  type GearKind,
  type PeriodKind,
  type PeriodRange,
  type SupportKind,
} from "./arena-logic";

const CONFIG_KEY = "pw-arena-config-v1";

function loadConfig(): ArenaConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_ARENA_CONFIG, periods: [] };
    const parsed = JSON.parse(raw) as Partial<ArenaConfig>;
    const team = typeof parsed.team === "string" ? parsed.team : "";
    let teams: string[] | undefined;
    if (Array.isArray(parsed.teams)) {
      teams = parsed.teams.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean);
    }
    // Старые настройки хранили одну команду: переносим её в список.
    if (!teams) teams = team.trim() ? [team.trim()] : [];
    const period = PERIOD_KINDS.includes(parsed.period as PeriodKind)
      ? (parsed.period as PeriodKind)
      : "all";
    const gear = parsed.gear === "own" || parsed.gear === "equal" ? parsed.gear : "all";
    return {
      team,
      character: typeof parsed.character === "string" ? parsed.character : "",
      teams,
      periods: Array.isArray(parsed.periods) ? parsed.periods : [],
      period,
      gear,
      rewardFights: Number(parsed.rewardFights) || 0,
      rewardWins: Number(parsed.rewardWins) || 0,
    };
  } catch {
    return { ...DEFAULT_ARENA_CONFIG, teams: [], periods: [] };
  }
}

function saveConfig(cfg: ArenaConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // настройки страницы не критичны для работы
  }
}

function deltaText(v: number): string {
  return `${v > 0 ? "+" : ""}${num(v)}`;
}

/** Секунды от начала боя → `ММ:СС`. */
function fmtClock(t: number | null | undefined): string {
  if (t == null || !Number.isFinite(t)) return "—";
  const total = Math.max(0, Math.floor(t));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ---------- активные статусы (команда 125) ----------

interface StatusStat {
  id: number;
  total: number;
  first: number;
  last: number;
  count: number;
}

interface StatusChange {
  t: number;
  added: number[];
  removed: number[];
}

/** Снимки команды 125 для выбранного участника. */
function statusSnapshotsFor(m: ArenaMatch, idx: number): ArenaStatusSnapshot[] {
  const name = m.participants[idx]?.name ?? "";
  return (m.status_events ?? []).filter(
    (s) => s.target === idx || (s.target == null && name && s.target_name === name),
  );
}

/** Снимки и агрегат по локальному (моему) персонажу боя. */
function localStatusData(m: ArenaMatch): { idx: number; snaps: ArenaStatusSnapshot[]; stats: StatusStat[] } | null {
  const idx = m.participants.findIndex((p) => p.local);
  if (idx < 0) return null;
  const snaps = statusSnapshotsFor(m, idx);
  if (!snaps.length) return null;
  return { idx, snaps, stats: statusStats(snaps, m.duration) };
}

/** Сколько времени каждый статус висел на персонаже по снимкам 125. */
function statusStats(snaps: ArenaStatusSnapshot[], duration: number): StatusStat[] {
  const list = snaps
    .map((s) => ({ t: Math.max(0, s.t ?? 0), ids: new Set(s.states.map((x) => x.id)) }))
    .sort((a, b) => a.t - b.t);
  const endAll = Math.max(duration || 0, ...list.map((x) => x.t), 0);
  const stats = new Map<number, StatusStat>();
  const add = (id: number, from: number, to: number) => {
    const cur = stats.get(id) ?? { id, total: 0, first: from, last: to, count: 0 };
    cur.total += Math.max(0, to - from);
    cur.first = Math.min(cur.first, from);
    cur.last = Math.max(cur.last, to);
    cur.count += 1;
    stats.set(id, cur);
  };
  const active = new Map<number, number>();
  for (const cur of list) {
    for (const [id, since] of [...active]) {
      if (!cur.ids.has(id)) {
        add(id, since, cur.t);
        active.delete(id);
      }
    }
    for (const id of cur.ids) {
      if (!active.has(id)) active.set(id, cur.t);
    }
  }
  for (const [id, since] of active) add(id, since, endAll);
  return [...stats.values()].sort((a, b) => b.total - a.total || a.first - b.first || a.id - b.id);
}

/** Изменения набора статусов между соседними снимками 125. */
function statusChanges(snaps: ArenaStatusSnapshot[]): StatusChange[] {
  const out: StatusChange[] = [];
  let prev = new Set<number>();
  for (const s of snaps) {
    const cur = new Set(s.states.map((x) => x.id));
    const added = [...cur].filter((id) => !prev.has(id));
    const removed = [...prev].filter((id) => !cur.has(id));
    if (out.length === 0 || added.length || removed.length) {
      out.push({ t: Math.max(0, s.t ?? 0), added, removed });
    }
    prev = cur;
  }
  return out;
}

function statusIconSpan(id: number, title?: string): string {
  const tip = title ?? statusTooltip(id);
  return teamStateIconHtml(id, tip) || `<span class="state-missing" title="${esc(tip)}">?</span>`;
}

function statusTooltip(id: number, extra?: string): string {
  const desc = teamStateDesc(id);
  return `${teamStateName(id)} (${id})${desc ? ` — ${desc}` : ""}${extra ? ` · ${extra}` : ""}`;
}

function statusPillHtml(id: number, suffix?: string, titleExtra?: string): string {
  const name = teamStateName(id);
  const title = statusTooltip(id, titleExtra);
  return `<span class="status-pill" title="${esc(title)}">${statusIconSpan(id, title)}<span>${esc(name)}</span>${suffix ? ` <span class="muted">${esc(suffix)}</span>` : ""}</span>`;
}

function localStatusStripHtml(m: ArenaMatch): string {
  const data = localStatusData(m);
  if (!data) return "";
  const ids = data.stats.map((s) => s.id);
  return `<div class="arena-status-strip">
    <span class="arena-status-strip-label">Мои статусы (125):</span>
    <span class="arena-status-icons">${data.stats
      .map((s) => statusIconSpan(s.id, statusTooltip(s.id, fmtClock(s.total))))
      .join("")}</span>
    <span class="muted">видов ${ids.length} · снимков ${data.snaps.length}</span>
  </div>`;
}

/** Сводка по моим статусам во всех попавших в выборку боях. */
function arenaStatusOverviewHtml(visible: { m: ArenaMatch; mi: number }[]): string {
  const rows = visible
    .map(({ m, mi }) => ({ m, mi, data: localStatusData(m) }))
    .filter((x): x is { m: ArenaMatch; mi: number; data: NonNullable<ReturnType<typeof localStatusData>> } => !!x.data);
  if (!rows.length) return "";
  return `<div class="card arena-status-overview">
    <div class="hd"><span class="t">Мои статусы по боям (иконки, пакет 125)</span>
      <span class="right"><span class="chip">боёв со статусами: ${rows.length}</span></span></div>
    <div class="bd">
      <div class="muted arena-matrix-note" style="margin:0 0 6px">Показаны все уникальные статусы, которые реально висели на моём персонаже в бою (снимки <b>ICON_STATE_NOTIFY</b>, команда 125). Наведите на иконку — будет название и суммарное время.</div>
      <div class="arena-status-matches">${rows
        .map(({ m, mi, data }) => {
          const date = m.started_at ? mskTime(m.started_at) : m.session;
          const title = `${m.teams[0] || "Команда 1"} vs ${m.teams[1] || "Команда 2"}`;
          const icons = data.stats.map((s) => statusIconSpan(s.id, statusTooltip(s.id, fmtClock(s.total)))).join("");
          return `<div class="arena-status-match">
            <div class="arena-status-match-hd">
              <b>${esc(date)}</b> <span class="muted">· ${esc(title)} · ${esc(m.session)} · поток ${m.stream}</span>
              <button class="btn sm" data-arena-open="${mi}" title="Открыть бой">Открыть бой</button>
            </div>
            <div class="arena-status-icons">${icons}</div>
            <details class="arena-details"><summary>Названия статусов · ${data.stats.length}</summary>
              <div class="status-pills">${data.stats.map((s) => statusPillHtml(s.id, fmtClock(s.total))).join("")}</div>
            </details>
          </div>`;
        })
        .join("")}</div>
    </div>
  </div>`;
}

/** Карточка активных статусов выбранного персонажа: таймлайн по снимкам 125. */
function statusTimelineHtml(m: ArenaMatch, idx: number): string {
  const snaps = statusSnapshotsFor(m, idx);
  const name = m.participants[idx]?.name ?? "";
  if (!snaps.length) {
    if (!m.participants[idx]?.local) return "";
    return `<div class="card effect-card"><div class="hd"><span class="t">Активные статусы (иконки, пакет 125) · ${esc(name)}</span><span class="right"><span class="chip">снимков 0</span></span></div>
      <div class="bd muted arena-matrix-note">Снимков команды 125 по этому персонажу в записи нет.</div></div>`;
  }
  const stats = statusStats(snaps, m.duration);
  const changes = statusChanges(snaps);
  const ts = snaps.map((s) => s.t).filter((x): x is number => x != null);
  const maxT = Math.max(0.1, m.duration || 0, ...ts);
  const first = snaps[0];
  const current = (first.states ?? []).map((s) => statusPillHtml(s.id, undefined, `с ${fmtClock(first.t)}`)).join("");
  return `<div class="card effect-card" data-status-card="${idx}">
    <div class="hd"><span class="t">Активные статусы (иконки, пакет 125) · ${esc(name)}</span>
      <span class="right"><span class="chip">снимков 125: ${snaps.length}</span><span class="chip" data-status-clock>${fmtClock(maxT)}</span></span></div>
    <div class="bd">
      <div class="effect-slider-row"><span class="muted">Время:</span><input type="range" min="0" max="${maxT.toFixed(2)}" step="0.5" value="${maxT.toFixed(2)}" data-status-slider /></div>
      <div class="status-current" data-status-current>${current || `<span class="muted">нет активных статусов</span>`}</div>
      <div class="status-all-title">Что было на персонаже за бой <span class="muted">· видов ${stats.length}</span></div>
      ${stats.length
        ? `<div class="status-pills">${stats
            .map((s) => statusPillHtml(s.id, `${fmtClock(s.first)}–${fmtClock(s.last)} · ${fmtClock(s.total)}`, `был ${fmtClock(s.total)}`))
            .join("")}</div>`
        : `<div class="muted">За бой статусов не было.</div>`}
      <div class="muted arena-matrix-note">Снимки 125 — полный список иконок персонажа, который сервер присылает при изменении. В отличие от событий 139, это не применения навыков, а фактический набор активных статусов на момент пакета.</div>
      <details class="arena-details"><summary>Описания статусов (${stats.filter((s) => teamStateDesc(s.id)).length} из ${stats.length})</summary>
        <div class="status-desc-list">${stats
          .map(
            (s) =>
              `<div class="status-desc-row">${statusIconSpan(s.id)}<b>${esc(teamStateName(s.id))}</b> <span class="muted">#${s.id}</span> — ${
                teamStateDesc(s.id) ? esc(teamStateDesc(s.id)) : `<span class="muted">описания нет в клиентских файлах</span>`
              }</div>`,
          )
          .join("")}</div>
      </details>
      <details class="arena-details"><summary>Изменения статусов по времени (${changes.length})</summary>
        <div class="status-log" data-status-log>${renderStatusLogHtml(changes)}</div>
      </details>
    </div>
  </div>`;
}

function renderStatusLogHtml(changes: StatusChange[]): string {
  if (!changes.length) return `<div class="muted">Изменений нет.</div>`;
  const items = (ids: number[], removed: boolean) =>
    ids
      .map(
        (id) =>
          `<span class="status-change-item${removed ? " status-removed" : ""}" title="${esc(statusTooltip(id))}">${statusIconSpan(id)}${esc(teamStateName(id))}</span>`,
      )
      .join(" ");
  return changes
    .map(
      (c) => `<div class="status-log-row"><span class="num muted">${fmtClock(c.t)}</span> ${
        c.added.length ? `<span class="muted">+</span> ${items(c.added, false)}` : ""
      }${c.added.length && c.removed.length ? " " : ""}${
        c.removed.length ? `<span class="muted">−</span> ${items(c.removed, true)}` : ""
      }</div>`,
    )
    .join("");
}

function renderStatusAt(root: HTMLElement, snaps: ArenaStatusSnapshot[], t: number): void {
  const cur = root.querySelector<HTMLElement>("[data-status-current]");
  const clock = root.querySelector<HTMLElement>("[data-status-clock]");
  if (clock) clock.textContent = fmtClock(t);
  if (!cur) return;
  let last: ArenaStatusSnapshot | undefined;
  for (const s of snaps) {
    if ((s.t ?? 0) <= t + 0.001) last = s;
  }
  if (!last) {
    cur.innerHTML = `<span class="muted">До первого снимка 125 статусов нет.</span>`;
    return;
  }
  cur.innerHTML = last.states.length
    ? last.states.map((s) => statusPillHtml(s.id, undefined, `с ${fmtClock(last?.t)}`)).join("")
    : `<span class="muted">На ${fmtClock(last.t)} активных статусов нет (снимок 125 пустой).</span>`;
}

function bindStatusTimeline(container: HTMLElement, m: ArenaMatch, idx: number): void {
  const card = container.querySelector<HTMLElement>("[data-status-card]");
  if (!card) return;
  const slider = card.querySelector<HTMLInputElement>("[data-status-slider]");
  if (!slider) return;
  const snaps = statusSnapshotsFor(m, idx);
  const apply = () => renderStatusAt(card, snaps, Number(slider.value) || 0);
  slider.oninput = apply;
  apply();
}

function timelineHtml(m: ArenaMatch): string {
  if (m.status !== "finished") return "";
  const deaths: ArenaDeath[] = m.death_events ?? [];
  const dur = m.duration > 0 ? m.duration : 0;
  const marks = deaths
    .map((d) => {
      const pct = dur > 0 && d.t != null ? Math.max(0, Math.min(100, (d.t / dur) * 100)) : 0;
      const title = `${fmtClock(d.t)} — ${d.killer_name} убил ${d.victim_name}`;
      return `<span class="arena-death-mark side-${d.victim_side || 0}" style="left:${pct.toFixed(2)}%" title="${esc(title)}"></span>`;
    })
    .join("");
  const list = deaths.length
    ? `<div class="arena-timeline-list">${deaths
        .map(
          (d) =>
            `<span class="arena-death-item"><b class="arena-death-time">${fmtClock(d.t)}</b> <span class="side-${d.killer_side || 0}">${esc(d.killer_name)}</span> <span class="muted">→</span> <span class="side-${d.victim_side || 0}">${esc(d.victim_name)}</span>${
              (d.assists ?? []).length
                ? ` <span class="muted">· ассист:</span> ${(d.assists ?? []).map((a) => `<span class="side-${a.side || 0}">${esc(a.name)}</span>`).join(", ")}`
                : ""
            }</span>`,
        )
        .join("")}</div>`
    : `<div class="muted arena-timeline-empty">Смертей в записи не найдено.</div>`;
  return `<div class="arena-timeline">
    <div class="arena-timeline-hd"><b>Таймлайн боя</b> <span class="muted">00:00 – ${fmtClock(dur)} · смертей: ${deaths.length}</span></div>
    <div class="arena-timeline-track">
      <div class="arena-timeline-bar">${marks}</div>
      <div class="arena-timeline-ticks"><span>00:00</span><span>${fmtClock(dur)}</span></div>
    </div>
    ${list}
  </div>`;
}

function resultChip(m: ArenaMatch): string {
  if (m.status !== "finished") return `<span class="chip warn">нет итогов</span>`;
  if (m.winner && m.local_team) {
    return m.winner === m.local_team
      ? `<span class="chip good"><span class="dot ok"></span> победа</span>`
      : `<span class="chip bad"><span class="dot bad"></span> поражение</span>`;
  }
  if (m.winner) {
    const name = m.teams[m.winner - 1] ?? "";
    return `<span class="chip">победа: ${esc(name)}</span>`;
  }
  return `<span class="chip warn">не определено</span>`;
}

function playerRow(p: ArenaPlayer, idx: number, healOut = 0, healIn = 0): string {
  return `<tr class="${p.local ? "arena-local" : ""} arena-pick" data-arena-pick="${idx}" style="cursor:pointer" title="Нажмите, чтобы увидеть урон, лечение и бафы/дебафы">
    <td class="nm">${esc(p.name)}${p.local ? ` <span class="tag">вы</span>` : ""}</td>
    <td class="cl">${esc(p.clan || "—")}</td>
    <td class="cl">${esc(p.class || "—")}</td>
    <td>${p.kills} / ${p.deaths}${p.assists ? ` / ${p.assists}` : ""}</td>
    <td class="num">${num(p.rating)}</td>
    <td>${num(p.wins)} / ${num(p.games)}</td>
    <td class="num" title="${p.local ? "Итог из пакета результата по наблюдателю" : "Записанный в логе урон по игрокам, включая урон призывов с известным владельцем"}">${num(p.damage_out)}</td>
    <td class="num" title="${p.local ? "Итог из пакета результата по наблюдателю" : "Записанный в логе полученный урон, включая урон призывов"}">${num(p.damage_in)}</td>
    <td class="num" title="Вылечил сам: сумма восстановленного здоровья из команды 602, где источник — этот персонаж (включая тики и срабатывания)">${healOut ? num(healOut) : "—"}</td>
    <td class="num" title="Получено лечения: сумма восстановленного здоровья из команды 602, где цель — этот персонаж">${healIn ? num(healIn) : "—"}</td>
  </tr>`;
}

function teamPanel(m: ArenaMatch, side: number): string {
  const players = m.participants
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.side === side);
  const healOut = new Map<number, number>();
  const healIn = new Map<number, number>();
  for (const h of m.heal_events ?? []) {
    if (h.caster != null) healOut.set(h.caster, (healOut.get(h.caster) ?? 0) + h.amount);
    if (h.target != null) healIn.set(h.target, (healIn.get(h.target) ?? 0) + h.amount);
  }
  const name = m.teams[side - 1] ?? `Команда ${side}`;
  const won = m.status === "finished" && m.winner === side;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(name)}</b>${won ? ` <span class="tag">победа</span>` : ""}</div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr>
        <th>Игрок</th><th>Клан</th><th>Класс</th><th>У / С</th><th>Рейтинг</th><th>Поб. / Бои</th><th>Урон</th><th>Получено урона</th><th title="Сумма лечения (602), где источник — этот персонаж">Вылечил</th><th title="Сумма лечения (602), где цель — этот персонаж">Получено лечения</th>
      </tr></thead>
      <tbody>${players.length ? players.map((x) => playerRow(x.p, x.i, healOut.get(x.i) ?? 0, healIn.get(x.i) ?? 0)).join("") : `<tr><td colspan="10" class="muted">нет участников</td></tr>`}</tbody>
    </table></div>
  </div>`;
}

function matrixHtml(m: ArenaMatch, forExport = false): string {
  if (!m.damage.length) return "";
  const by = new Map<string, number>();
  for (const d of m.damage) by.set(`${d.attacker}-${d.target}`, d.damage);
  const head = m.participants
    .map((p) => `<th title="${esc(p.name)}">${esc(p.name)}</th>`)
    .join("");
  const rows = m.participants
    .map((a, ai) => {
      const cells = m.participants
        .map((t, ti) => {
          if (a.side === t.side) return `<td class="diag">·</td>`;
          const d = by.get(`${ai}-${ti}`) ?? 0;
          return `<td class="${d ? "has" : "zero"}" title="${esc(a.name)} → ${esc(t.name)}">${d ? num(d) : "·"}</td>`;
        })
        .join("");
      return `<tr><td class="nm">${esc(a.name)}</td>${cells}</tr>`;
    })
    .join("");
  const note = forExport
    ? "Удары между игроками (включая урон призывов с известным владельцем) — из маркеров потока; строка и столбец наблюдателя — из команд 142/144 (часть автоатак может не входить; итог — в таблице участников из пакета 446)."
    : "Вся собранная информация по урону: удары между игроками и призывов (засчитаны владельцу) — из маркеров потока, строка и столбец наблюдателя — из команд 142/144 (часть автоатак может не входить; итог — в таблице участников из пакета 446). Нажмите на игрока в верхней таблице, чтобы увидеть его урон по целям и навыкам.";
  return `<details class="arena-details" open>
    <summary>Урон игроков друг по другу · связей ${m.damage.length}</summary>
    <div class="arena-matrix-wrap"><table class="arena-matrix">
      <thead><tr><th>Атакующий ↓ / цель →</th>${head}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="muted arena-matrix-note">${note}</div>
  </details>`;
}

interface DamageRow {
  key: string;
  name: string;
  damage: number;
  hits: number;
  skills: ArenaSkillDamage[];
  events: ArenaHit[];
}

function damageRows(m: ArenaMatch, idx: number, direction: "out" | "in"): DamageRow[] {
  const rows = new Map<string, DamageRow>();
  for (const d of m.damage) {
    if (direction === "out" ? d.attacker !== idx : d.target !== idx) continue;
    const otherIdx = direction === "out" ? d.target : d.attacker;
    const other = m.participants[otherIdx];
    if (!other) continue;
    const key = `p:${otherIdx}`;
    const e = rows.get(key) ?? { key, name: other.name, damage: 0, hits: 0, skills: [], events: [] };
    e.damage += d.damage;
    e.hits += d.hits;
    e.skills.push(...(d.skills ?? []));
    e.events.push(...(d.events ?? []));
    rows.set(key, e);
  }
  const selected = m.participants[idx];
  if (selected?.local) {
    const extra: ArenaObserverDamage[] = direction === "out" ? m.observer_out ?? [] : m.observer_in ?? [];
    for (const r of extra) {
      if (r.idx != null) continue;
      const key = `id:${r.id}`;
      const e = rows.get(key) ?? { key, name: r.name || `#${r.id}`, damage: 0, hits: 0, skills: [], events: [] };
      e.damage += r.damage;
      e.hits += r.hits;
      e.skills.push(...(r.skills ?? []));
      e.events.push(...(r.events ?? []));
      rows.set(key, e);
    }
  }
  return [...rows.values()].sort((a, b) => b.damage - a.damage || a.name.localeCompare(b.name, "ru"));
}

function combineSkills(skills: ArenaSkillDamage[]): ArenaSkillDamage[] {
  const map = new Map<number, ArenaSkillDamage>();
  for (const s of skills) {
    const e = map.get(s.skill);
    if (e) {
      e.damage += s.damage;
      e.hits += s.hits;
    } else {
      map.set(s.skill, { ...s });
    }
  }
  return [...map.values()].sort((a, b) => b.damage - a.damage || a.skill - b.skill);
}

function skillText(skills: ArenaSkillDamage[]): string {
  const lines = combineSkills(skills).map((s) => {
    const name = s.name || `#${s.skill}`;
    const tag = skillKindTag(s.skill, name);
    const script = (s.script_hits ?? 0) > 0 ? ` <span class="skill-tag skill-script" title="Урон пришёл скриптовой командой 603">скрипт${s.hits > 1 ? ` ×${s.script_hits}` : ""}</span>` : "";
    return `<div class="skill-line">${skillIconHtml(s.skill)}${esc(name)}${tag ? ` <span class="skill-tag">${tag}</span>` : ""}${script} — ${num(s.damage)}${s.hits > 1 ? ` (${s.hits})` : ""}</div>`;
  });
  return lines.length ? `<div class="skill-lines">${lines.join("")}</div>` : "";
}

function hitTableHtml(events: ArenaHit[]): string {
  if (!events.length) {
    return `<div class="muted arena-hit-empty">Нет записанных ударов по времени.</div>`;
  }
  const sorted = events
    .slice()
    .sort((a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY));
  const rows = sorted
    .map(
      (e) => `<tr>
        <td class="num">${fmtClock(e.t)}</td>
        <td>${skillIconHtml(e.skill)}${esc(e.name || (e.skill === 0 ? "авто" : `#${e.skill}`))}${e.script ? ` <span class="skill-tag skill-script">скрипт</span>` : ""}</td>
        <td class="num">${num(e.damage)}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-hit-wrap"><table class="gvg-table arena-table arena-hit-table">
    <thead><tr><th>Время от начала боя</th><th>Навык</th><th>Урон</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function supportKindHtml(kind: SupportKind): string {
  const color = kind === "лечение" ? "var(--good)" : kind === "бафф" ? "var(--accent)" : "var(--bad)";
  return `<span class="skill-tag" style="color:${color}">${kind}</span>`;
}

function supportSkillsText(row: ArenaSupportRow): string {
  const by = new Map<number, { skill: number; name: string; count: number; amount: number }>();
  for (const e of row.events) {
    const x = by.get(e.skill) ?? { skill: e.skill, name: e.name, count: 0, amount: 0 };
    x.count += 1;
    x.amount += e.amount;
    by.set(e.skill, x);
  }
  return [...by.values()]
    .sort((a, b) => b.amount - a.amount || b.count - a.count || a.name.localeCompare(b.name, "ru"))
    .slice(0, 6)
    .map((x) => `<span data-arena-support-skill="${x.skill}" title="Показать, кто и когда применял навык" style="cursor:pointer;text-decoration:underline dotted">${skillIconHtml(x.skill)}${esc(x.name)}${x.amount ? ` ${num(x.amount)}` : ""}${x.count > 1 ? ` ×${x.count}` : ""}</span>`)
    .join(", ");
}

function supportHitTableHtml(events: ArenaSupportRow["events"]): string {
  if (!events.length) {
    return `<div class="muted arena-hit-empty">Нет записанных событий поддержки.</div>`;
  }
  const rows = events
    .slice()
    .sort((a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY))
    .map(
      (e) => `<tr>
        <td class="num">${fmtClock(e.t)}</td>
        <td>${skillIconHtml(e.skill)}${esc(e.name)}</td>
        <td>${supportKindHtml(e.kind)}</td>
        <td class="num">${e.amount ? num(e.amount) : "—"}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-hit-wrap"><table class="gvg-table arena-table arena-hit-table">
    <thead><tr><th>Время от начала боя</th><th>Навык</th><th>Тип</th><th>Сумма</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

/** Подробности одного навыка поддержки: время, направление, игрок, тип и сумма. */
function supportSkillTableHtml(events: ReturnType<typeof supportSkillEvents>): string {
  if (!events.length) {
    return `<div class="muted" style="font-size:12px">Событий нет.</div>`;
  }
  const rows = events
    .map(
      (e) => `<tr>
        <td class="num">${fmtClock(e.t)}</td>
        <td>${e.outgoing ? "применил" : "получил"}</td>
        <td>${esc(e.peer)}</td>
        <td>${supportKindHtml(e.kind)}</td>
        <td class="num">${e.amount ? num(e.amount) : "—"}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-hit-wrap"><table class="gvg-table arena-table arena-hit-table">
    <thead><tr><th>Время от начала боя</th><th>Направление</th><th>Игрок</th><th>Тип</th><th>Сумма</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function supportTable(title: string, rows: ArenaSupportRow[], direction: "out" | "in"): string {
  const heal = rows.reduce((s, r) => s + r.heal, 0);
  const buffs = rows.reduce((s, r) => s + r.buffs, 0);
  const debuffs = rows.reduce((s, r) => s + r.debuffs, 0);
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr class="arena-pair" data-arena-support-pair="${direction}:${esc(r.key)}" style="cursor:pointer" title="Нажмите, чтобы увидеть время событий">
            <td class="nm">${esc(r.name)} <span class="arena-pair-arrow">▸</span></td>
            <td class="num">${r.heal ? num(r.heal) : "—"}</td>
            <td class="num">${r.buffs || "—"}</td>
            <td class="num">${r.debuffs || "—"}</td>
            <td class="cl">${supportSkillsText(r) || "—"}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="muted">нет записанных событий</td></tr>`;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">${heal ? `— лечение ${num(heal)} · ` : "— "}баффы ${buffs} · дебаффы ${debuffs}</span></div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Игрок</th><th>Лечение</th><th>Баффы</th><th>Дебаффы</th><th>Навыки</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </div>`;
}

function damageTable(title: string, rows: DamageRow[], direction: "out" | "in"): string {
  const total = rows.reduce((s, r) => s + r.damage, 0);
  const hits = rows.reduce((s, r) => s + r.hits, 0);
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr class="arena-pair" data-arena-pair="${direction}:${esc(r.key)}" style="cursor:pointer" title="Нажмите, чтобы увидеть время ударов">
            <td class="nm">${esc(r.name)} <span class="arena-pair-arrow">▸</span></td>
            <td class="num">${num(r.damage)}</td>
            <td>${r.hits}</td>
            <td class="cl">${skillText(r.skills) || "—"}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="muted">нет записанного урона</td></tr>`;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">— ${num(total)} · ${hits} уд.</span></div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Игрок</th><th>Урон</th><th>Удары</th><th>Навыки</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </div>`;
}

interface HealSkillStat {
  skill: number;
  name: string;
  amount: number;
  events: number;
  casts: number;
}

interface HealRow {
  key: string;
  name: string;
  amount: number;
  events: number;
  casts: number;
  skills: HealSkillStat[];
  timeline: { t: number | null; skill: number; name: string; amount: number; cast: boolean }[];
}

function healRows(m: ArenaMatch, idx: number, direction: "out" | "in"): HealRow[] {
  const rows = new Map<string, HealRow>();
  const entryFor = (otherIdx: number | null, otherName: string, eventName: string): HealRow => {
    const key = otherIdx != null ? `p:${otherIdx}` : `n:${otherName || eventName}`;
    let e = rows.get(key);
    if (!e) {
      const name = otherIdx != null ? m.participants[otherIdx]?.name ?? otherName : otherName || eventName;
      e = { key, name, amount: 0, events: 0, casts: 0, skills: [], timeline: [] };
      rows.set(key, e);
    }
    return e;
  };
  const addSkill = (row: HealRow, skillId: number, name: string, amount: number, events: number, casts: number) => {
    let s = row.skills.find((x) => x.skill === skillId);
    if (!s) {
      s = { skill: skillId, name, amount: 0, events: 0, casts: 0 };
      row.skills.push(s);
    }
    s.amount += amount;
    s.events += events;
    s.casts += casts;
  };
  for (const h of m.heal_events ?? []) {
    if (direction === "out" ? h.caster !== idx : h.target !== idx) continue;
    const otherIdx = direction === "out" ? h.target : h.caster;
    const otherName = direction === "out" ? h.target_name : h.caster_name;
    // чужой / неизвестный ID не в составе: показываем по имени/ID
    const row = entryFor(otherIdx, otherName, `#${direction === "out" ? h.target ?? 0 : h.caster ?? 0}`);
    row.amount += h.amount;
    row.events += 1;
    addSkill(row, h.skill, h.name, h.amount, 1, 0);
    row.timeline.push({ t: h.t, skill: h.skill, name: h.name, amount: h.amount, cast: false });
  }
  for (const c of m.heal_casts ?? []) {
    if (direction === "out" ? c.caster !== idx : c.target !== idx) continue;
    const otherIdx = direction === "out" ? c.target : c.caster;
    const otherName = direction === "out" ? c.target_name : c.caster_name;
    const row = entryFor(otherIdx, otherName, `#${direction === "out" ? c.target ?? 0 : c.caster ?? 0}`);
    row.casts += 1;
    addSkill(row, c.skill, c.name, 0, 0, 1);
    row.timeline.push({ t: c.t, skill: c.skill, name: c.name, amount: 0, cast: true });
  }
  for (const r of rows.values()) {
    r.skills.sort((a, b) => b.amount - a.amount || b.events - a.events || b.casts - a.casts || a.skill - b.skill);
    r.timeline.sort((a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY));
  }
  return [...rows.values()].sort((a, b) => b.amount - a.amount || b.events - a.events || a.name.localeCompare(b.name, "ru"));
}

function healSkillLines(skills: HealSkillStat[]): string {
  if (!skills.length) return "—";
  return `<div class="skill-lines">${skills
    .map((s) => {
      const tag = skillKindTag(s.skill, s.name);
      const bits: string[] = [];
      if (s.amount) bits.push(num(s.amount));
      if (s.events) bits.push(`${s.events} событ.`);
      if (s.casts) bits.push(`${s.casts} прим.`);
      return `<div class="skill-line">${skillIconHtml(s.skill)}${esc(s.name || `#${s.skill}`)}${tag ? ` <span class="skill-tag">${tag}</span>` : ""} — ${bits.join(" · ") || "—"}</div>`;
    })
    .join("")}</div>`;
}

function healTable(title: string, rows: HealRow[], direction: "out" | "in"): string {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const events = rows.reduce((s, r) => s + r.events, 0);
  const casts = rows.reduce((s, r) => s + r.casts, 0);
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr class="arena-heal-pair" data-arena-heal-pair="${direction}:${esc(r.key)}" style="cursor:pointer" title="Нажмите, чтобы увидеть время лечения">
            <td class="nm">${esc(r.name)} <span class="arena-pair-arrow">▸</span></td>
            <td class="num">${r.amount ? num(r.amount) : "—"}</td>
            <td class="num">${r.events || "—"}</td>
            <td class="num">${r.casts || "—"}</td>
            <td class="cl">${healSkillLines(r.skills)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="muted">нет записанного лечения</td></tr>`;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">— ${num(total)} · ${events} событ. · ${casts} прим.</span></div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Игрок</th><th>Лечение</th><th>Событий (602)</th><th>Применений (85)</th><th>Навыки</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </div>`;
}

function healTimelineHtml(events: HealRow["timeline"]): string {
  if (!events.length) return `<div class="muted arena-hit-empty">Нет записанных событий лечения.</div>`;
  const rows = events
    .map(
      (e) => `<tr>
        <td class="num">${fmtClock(e.t)}</td>
        <td>${skillIconHtml(e.skill)}${esc(e.name || `#${e.skill}`)}</td>
        <td>${e.cast ? "применение (85)" : "событие (602)"}</td>
        <td class="num">${e.amount ? num(e.amount) : "—"}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-hit-wrap"><table class="gvg-table arena-table arena-hit-table">
    <thead><tr><th>Время от начала боя</th><th>Навык</th><th>Тип</th><th>Лечение</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

/** Таймлайн бафов/дебафов выбранного персонажа (события 139). */
function effectTimelineHtml(m: ArenaMatch, idx: number): string {
  const all = (m.effects ?? []).filter((e) => e.target === idx);
  if (!all.length) {
    return `<div class="card effect-card"><div class="hd"><span class="t">Бафы и дебафы · ${esc(m.participants[idx]?.name ?? "")}</span><span class="right"><span class="chip">событий 0</span></span></div>
      <div class="bd muted arena-matrix-note">Событий эффектов (команда 139) по этому персонажу в записи нет. Активные статусы с иконками показаны в карточке команды 125 выше; здесь — только подтверждённые применения эффектов.</div></div>`;
  }
  const ts = all.map((e) => e.t).filter((x): x is number => x != null);
  const dur = Math.max(m.duration || 0, ...ts, 0);
  const maxT = dur > 0 ? dur : Math.max(1, ...ts);
  return `<div class="card effect-card" data-effect-card="${idx}">
    <div class="hd"><span class="t">Бафы и дебафы · ${esc(m.participants[idx]?.name ?? "")}</span>
      <span class="right"><span class="chip">событий 139: ${all.length}</span><span class="chip" data-effect-clock>${fmtClock(maxT)}</span></span></div>
    <div class="bd">
      <div class="effect-slider-row"><span class="muted">Время:</span><input type="range" min="0" max="${Math.max(0.1, maxT).toFixed(2)}" step="0.5" value="${maxT.toFixed(2)}" data-effect-slider /></div>
      <div class="effect-status" data-effect-status></div>
      <div class="muted arena-matrix-note">События — команда 139 (применения навыков). Фактический список активных иконок — в карточке команды 125 выше. Здесь длительность взята из описания навыка; при неизвестной длительности эффект остаётся в последнем состоянии (в том числе если персонаж пропал из обзора наблюдателя). Очищение/рассеивание/лечение показаны в журнале событий.</div>
      <details class="arena-details"><summary>Все полученные эффекты до выбранного времени</summary>
        <div class="effect-log" data-effect-log></div>
      </details>
    </div>
  </div>`;
}

function renderEffectStatus(root: HTMLElement, events: ArenaEffectEvent[], t: number): void {
  const status = root.querySelector<HTMLElement>("[data-effect-status]");
  const log = root.querySelector<HTMLElement>("[data-effect-log]");
  const clock = root.querySelector<HTMLElement>("[data-effect-clock]");
  if (clock) clock.textContent = fmtClock(t);
  const upTo = events.filter((e) => e.t == null || e.t <= t + 0.001);
  const active = new Map<string, { e: ArenaEffectEvent; since: number }>();
  const persistentKinds = new Set(["бафф", "дебафф", "контроль", "спасение"]);
  for (const e of upTo) {
    if (!persistentKinds.has(e.kind)) continue;
    const since = e.t ?? 0;
    if (e.duration > 0 && t > since + e.duration) continue;
    const key = `${e.caster_name}\u0001${e.skill}`;
    const prev = active.get(key);
    if (!prev || since >= prev.since) active.set(key, { e, since });
  }
  if (status) {
    const buffs = [...active.values()].filter((x) => x.e.kind === "бафф" || x.e.kind === "спасение");
    const debuffs = [...active.values()].filter((x) => x.e.kind === "дебафф" || x.e.kind === "контроль");
    const chip = (x: { e: ArenaEffectEvent; since: number }) => {
      const until = x.e.duration > 0 ? ` · до ${fmtClock(x.since + x.e.duration)}` : " · до конца (длительность неизвестна)";
      return `<div class="effect-line"><span class="skill-tag">${esc(x.e.kind)}</span> ${skillIconHtml(x.e.skill)}<b>${esc(x.e.name)}</b> <span class="muted">от ${esc(x.e.caster_name || "—")} · ${fmtClock(x.since)}${until}</span></div>`;
    };
    const list = (items: { e: ArenaEffectEvent; since: number }[], fn: (x: { e: ArenaEffectEvent; since: number }) => string) =>
      items.slice().sort((a, b) => b.since - a.since).slice(0, 60).map(fn).join("") +
      (items.length > 60 ? `<div class="muted">… ещё ${items.length - 60}</div>` : "");
    status.innerHTML = active.size
      ? `<div class="effect-group"><div class="effect-group-title">Баффы / спасение · ${buffs.length}</div>${list(buffs, chip) || `<div class="muted">нет</div>`}</div>
         <div class="effect-group"><div class="effect-group-title">Дебаффы / контроль · ${debuffs.length}</div>${list(debuffs, chip) || `<div class="muted">нет</div>`}</div>`
      : `<div class="muted">На это время активных бафов/дебафов нет.</div>`;
  }
  if (log) {
    const rows = upTo
      .slice()
      .sort((a, b) => (a.t ?? 0) - (b.t ?? 0))
      .slice(-500)
      .map(
        (e) => `<tr><td class="num">${fmtClock(e.t)}</td><td>${skillIconHtml(e.skill)}${esc(e.name)}</td><td>${esc(e.kind)}</td><td>${esc(e.caster_name || "—")}</td><td>${e.duration > 0 ? `${e.duration.toFixed(1)} с` : "—"}</td></tr>`,
      )
      .join("");
    log.innerHTML = rows
      ? `<table class="gvg-table arena-table"><thead><tr><th>Время</th><th>Эффект</th><th>Тип</th><th>Источник</th><th>Длит.</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="muted">Событий до этого времени нет.</div>`;
  }
}

function bindEffectTimeline(container: HTMLElement, events: ArenaEffectEvent[]): void {
  container.querySelectorAll<HTMLElement>("[data-effect-card]").forEach((card) => {
    const slider = card.querySelector<HTMLInputElement>("[data-effect-slider]");
    if (!slider) return;
    const apply = () => renderEffectStatus(card, events, Number(slider.value) || 0);
    slider.oninput = apply;
    apply();
  });
}

function selectedDamagePanel(m: ArenaMatch, idx: number): string {
  const p = m.participants[idx];
  if (!p) return "";
  const out = damageRows(m, idx, "out");
  const inc = damageRows(m, idx, "in");
  const healOut = healRows(m, idx, "out");
  const healIn = healRows(m, idx, "in");
  const hasHeal = healOut.length > 0 || healIn.length > 0;
  const timeline = m.duration > 0 ? ` <span class="muted">· бой 00:00–${fmtClock(m.duration)}</span>` : "";
  const note = p.local
    ? `<div class="muted arena-matrix-note">Для наблюдателя — детализация из команд 142/144; итоговый урон в верхней таблице из пакета 446 и может немного отличаться (часть автоатак в 142/144 не входит). Нажмите на строку цели/атакующего, чтобы раскрыть время ударов. Бафф/дебафф в таблицах поддержки определяется по стороне цели (союзник или сам — бафф, противник — дебафф), точный статус в трафике не расшифрован.</div>`
    : `<div class="muted arena-matrix-note">Нажмите на строку цели/атакующего, чтобы раскрыть время ударов. Бафф/дебафф в таблицах поддержки определяется по стороне цели (союзник или сам — бафф, противник — дебафф), точный статус в трафике не расшифрован.</div>`;
  return `<div class="arena-obs" data-arena-player="${idx}">
    <div class="arena-obs-title">Урон выбранного персонажа: <b>${esc(p.name)}</b>${timeline}
      <button class="btn sm no-share" data-arena-detail-pdf title="Выгрузить детализацию в PDF">⇩ PDF</button>
    </div>
    <div class="arena-parts">
      ${damageTable(`${p.name} бил по целям`, out, "out")}
      ${damageTable(`По ${p.name} били`, inc, "in")}
    </div>
    <div class="arena-parts arena-detail-parts">
      ${supportTable(`Поддержка от ${p.name}`, supportRows(m, idx, "out"), "out")}
      ${supportTable(`Поддержка по ${p.name}`, supportRows(m, idx, "in"), "in")}
    </div>
    ${note}
    ${hasHeal
      ? `<div class="arena-obs-title" style="margin-top:8px">Лечение выбранного персонажа: <b>${esc(p.name)}</b></div>
         <div class="arena-parts">
           ${healTable(`${p.name} лечил цели`, healOut, "out")}
           ${healTable(`Лечили ${p.name}`, healIn, "in")}
         </div>
         <div class="muted arena-matrix-note">Нажмите на строку цели/источника лечения, чтобы раскрыть время событий 602 и применений 85.</div>`
      : ""}
    ${statusTimelineHtml(m, idx)}
    ${effectTimelineHtml(m, idx)}
  </div>`;
}

/** PDF детализации выбранного игрока Арены. */
function exportArenaPanelPdf(m: ArenaMatch, idx: number, panel: HTMLElement): Promise<string | null> {
  const p = m.participants[idx];
  const clone = panel.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-arena-detail-pdf]").forEach((x) => x.remove());
  const title = `Арена · ${m.teams[0] || "Команда 1"} vs ${m.teams[1] || "Команда 2"}`;
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)} · ${esc(p?.name ?? "")}</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1b1b1b; font-size: 11px; }
  h1 { font-size: 18px; margin: 0 0 2px; } .sub { color: #666; margin-bottom: 10px; }
  .arena-obs-title { font-size: 13px; margin: 12px 0 6px; }
  .arena-parts { margin-bottom: 8px; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0 10px; }
  th, td { border: 1px solid #cfcfcf; padding: 3px 5px; text-align: left; }
  th { background: #efefef; }
  td.num, th.num { text-align: right; }
  .muted { color: #777; }
</style></head><body>
<h1>${esc(title)}</h1>
<div class="sub">${esc(p?.name ?? "")}${m.started_at ? ` · ${esc(mskTime(m.started_at))} МСК` : ""} · бой ${fmtClock(m.duration)}</div>
${clone.innerHTML}
</body></html>`;
  return saveHtmlPdf(html, `Арена · ${p?.name ?? "игрок"}`);
}

function summonTotal(m: ArenaMatch, side: number): number {
  return (m.summon_damage ?? [])
    .filter((s) => s.side === side)
    .reduce((sum, s) => sum + s.damage, 0);
}

function summonSummaryHtml(m: ArenaMatch): string {
  const list = m.summon_damage ?? [];
  if (!list.length) return "";
  const part = (side: number) => {
    const items = list.filter((s) => s.side === side);
    if (!items.length) return "—";
    const details = items
      .map((s) => `${esc(summonKindName(s))}: ${num(s.damage)} / ${s.hits} уд.`)
      .join(", ");
    return `${num(summonTotal(m, side))} <span class="muted">(${details})</span>`;
  };
  return `<div class="arena-localnote arena-summonnote">Урон призывов и питомцев (учтён у владельца, а без владельца — по стороне): <b>${esc(m.teams[0] || "Команда 1")}</b> — ${part(1)}; <b>${esc(m.teams[1] || "Команда 2")}</b> — ${part(2)}.</div>`;
}

function ownerCell(s: ArenaSummonDamage): string {
  return s.owner_name ? esc(s.owner_name) : `<span class="muted">не определён</span>`;
}

function summonDetailsHtml(m: ArenaMatch): string {
  const list = m.summon_damage ?? [];
  if (!list.length) return "";
  const rows = list
    .map(
      (s) => `<tr>
        <td class="nm">${esc(m.teams[s.side - 1] || `Команда ${s.side}`)}</td>
        <td class="nm">${ownerCell(s)}</td>
        <td class="nm">${esc(summonKindName(s))} <span class="muted">#${s.id}</span></td>
        <td class="num">${num(s.damage)}</td>
        <td>${s.hits}</td>
        <td class="cl">${skillText(s.skills) || "—"}</td>
      </tr>`,
    )
    .join("");
  return `<details class="arena-details"><summary>Урон призывов по существам · ${list.length}</summary>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Сторона</th><th>Владелец</th><th>Призыв</th><th>Урон</th><th>Удары</th><th>Навыки</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="muted arena-matrix-note">Владелец призыва берётся из пакета появления существа (команда 16); его урон уже входит в урон игрока и матрицу. Если пакета появления в записи нет, сторона определяется по цели удара.</div>
  </details>`;
}

function castSummaryHtml(m: ArenaMatch, open = false): string {
  const heals = m.heal_casts ?? [];
  const healEvents = m.heal_events ?? [];
  const summons = m.summon_casts ?? [];
  const supportCastsAll = m.support_casts ?? [];
  if (!heals.length && !healEvents.length && !summons.length && !supportCastsAll.length) return "";
  const healMap = new Map<
    string,
    { caster: string; skillId: number; skill: string; amount: number; events: number; casts: number; targets: Set<string> }
  >();
  const healEntry = (caster: string, skillId: number, name: string) => {
    const key = `${caster}\u0001${skillId}`;
    let e = healMap.get(key);
    if (!e) {
      e = { caster, skillId, skill: name, amount: 0, events: 0, casts: 0, targets: new Set<string>() };
      healMap.set(key, e);
    }
    return e;
  };
  for (const h of healEvents) {
    const e = healEntry(h.caster_name, h.skill, h.name);
    e.amount += h.amount;
    e.events += 1;
    e.targets.add(h.target_name || `#${h.target ?? 0}`);
  }
  for (const h of heals) {
    const e = healEntry(h.caster_name, h.skill, h.name);
    e.casts += 1;
    e.targets.add(h.target_name || `#${h.target ?? 0}`);
  }
  const healRows = [...healMap.values()].sort(
    (a, b) => b.amount - a.amount || b.events - a.events || b.casts - a.casts
      || a.caster.localeCompare(b.caster, "ru") || a.skill.localeCompare(b.skill, "ru"),
  );
  const totalHeal = healRows.reduce((sum, r) => sum + r.amount, 0);
  const summonMap = new Map<string, { caster: string; kind: string; skillId: number; skill: string; count: number }>();
  for (const s of summons) {
    const key = `${s.caster_name}\u0001${s.skill}`;
    const e = summonMap.get(key) ?? { caster: s.caster_name, kind: s.kind, skillId: s.skill, skill: s.name, count: 0 };
    e.count += 1;
    summonMap.set(key, e);
  }
  const summonRows = [...summonMap.values()].sort(
    (a, b) => b.count - a.count || a.caster.localeCompare(b.caster, "ru"),
  );
  // Пары «кто → кого» лечил: сумма, события 602, применения 85, навыки столбиком.
  const pairMap = new Map<
    string,
    { caster: string; target: string; amount: number; events: number; casts: number; skills: Map<number, HealSkillStat> }
  >();
  const pairEntry = (caster: string, target: string) => {
    const key = `${caster}\u0001${target}`;
    let e = pairMap.get(key);
    if (!e) {
      e = { caster, target, amount: 0, events: 0, casts: 0, skills: new Map() };
      pairMap.set(key, e);
    }
    return e;
  };
  const addPairSkill = (e: { skills: Map<number, HealSkillStat> }, skillId: number, name: string, amount: number, events: number, casts: number) => {
    let s = e.skills.get(skillId);
    if (!s) {
      s = { skill: skillId, name, amount: 0, events: 0, casts: 0 };
      e.skills.set(skillId, s);
    }
    s.amount += amount;
    s.events += events;
    s.casts += casts;
  };
  for (const h of healEvents) {
    const e = pairEntry(h.caster_name || `#${h.caster ?? 0}`, h.target_name || `#${h.target ?? 0}`);
    e.amount += h.amount;
    e.events += 1;
    addPairSkill(e, h.skill, h.name, h.amount, 1, 0);
  }
  for (const h of heals) {
    const e = pairEntry(h.caster_name || `#${h.caster ?? 0}`, h.target_name || `#${h.target ?? 0}`);
    e.casts += 1;
    addPairSkill(e, h.skill, h.name, 0, 0, 1);
  }
  const pairRows = [...pairMap.values()].sort(
    (a, b) => b.amount - a.amount || b.events - a.events || a.caster.localeCompare(b.caster, "ru") || a.target.localeCompare(b.target, "ru"),
  );
  const supportCasts = (m.support_casts ?? []).filter((c) => c.kind !== "лечение");
  const supportMap = new Map<
    string,
    { caster: string; kind: string; count: number; targets: Set<string>; skills: Map<number, HealSkillStat> }
  >();
  for (const c of supportCasts) {
    const key = `${c.caster_name}\u0001${c.kind}`;
    let e = supportMap.get(key);
    if (!e) {
      e = { caster: c.caster_name || `#${c.caster ?? 0}`, kind: c.kind, count: 0, targets: new Set(), skills: new Map() };
      supportMap.set(key, e);
    }
    e.count += 1;
    e.targets.add(c.target_name || `#${c.target ?? 0}`);
    addPairSkill(e, c.skill, c.name, 0, 0, 1);
  }
  const supportRows = [...supportMap.values()].sort(
    (a, b) => b.count - a.count || a.caster.localeCompare(b.caster, "ru") || a.kind.localeCompare(b.kind, "ru"),
  );
  const healHtml = healRows.length
    ? `<div class="arena-part-hd"><b>Лечение по игрокам и навыкам</b> <span class="muted">— сумма ${num(totalHeal)} · срабатываний ${healEvents.length} · применений ${heals.length}</span></div>
      <div class="arena-scroll"><table class="gvg-table arena-table">
        <thead><tr><th>Игрок</th><th>Навык</th><th>Сумма лечения</th><th>Событий</th><th>Применений</th><th>Целей</th></tr></thead>
        <tbody>${healRows.map((r) => `<tr><td class="nm">${esc(r.caster)}</td><td class="cl">${skillIconHtml(r.skillId)}${esc(r.skill)}</td><td class="num">${r.amount ? num(r.amount) : "—"}</td><td class="num">${r.events || "—"}</td><td class="num">${r.casts || "—"}</td><td class="num">${r.targets.size}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";
  const pairHtml = pairRows.length
    ? `<div class="arena-part-hd" style="margin-top:8px"><b>Лечение по целям · кто → кого</b> <span class="muted">— пар ${pairRows.length}</span></div>
      <div class="arena-scroll"><table class="gvg-table arena-table">
        <thead><tr><th>Лекарь</th><th>Цель</th><th>Сумма лечения</th><th>Событий (602)</th><th>Применений (85)</th><th>Навыки</th></tr></thead>
        <tbody>${pairRows.map((r) => `<tr><td class="nm">${esc(r.caster)}</td><td class="nm">${esc(r.target)}</td><td class="num">${r.amount ? num(r.amount) : "—"}</td><td class="num">${r.events || "—"}</td><td class="num">${r.casts || "—"}</td><td class="cl">${healSkillLines([...r.skills.values()])}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";
  const supportHtml = supportRows.length
    ? `<div class="arena-part-hd" style="margin-top:8px"><b>Очищение / рассеивание / спасение / контроль</b> <span class="muted">— применений ${supportCasts.length}</span></div>
      <div class="arena-scroll"><table class="gvg-table arena-table">
        <thead><tr><th>Игрок</th><th>Тип</th><th>Применений (85)</th><th>Целей</th><th>Навыки</th></tr></thead>
        <tbody>${supportRows.map((r) => `<tr><td class="nm">${esc(r.caster)}</td><td><span class="skill-tag">${esc(r.kind)}</span></td><td class="num">${r.count}</td><td class="num">${r.targets.size}</td><td class="cl">${healSkillLines([...r.skills.values()])}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";
  const summonHtml = summonRows.length
    ? `<div class="arena-part-hd"><b>Призывы</b></div>
      <div class="arena-scroll"><table class="gvg-table arena-table">
        <thead><tr><th>Игрок</th><th>Призыв</th><th>Навык</th><th>Применений</th></tr></thead>
        <tbody>${summonRows.map((r) => `<tr><td class="nm">${esc(r.caster)}</td><td class="cl">${esc(r.kind)}</td><td class="cl">${skillIconHtml(r.skillId)}${esc(r.skill)}</td><td class="num">${r.count}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";
  return `<details class="arena-details"${open ? " open" : ""}><summary>Лечение и призывы${totalHeal ? ` · лечение ${num(totalHeal)}` : ""}${heals.length ? ` · применений ${heals.length}` : ""}${supportCasts.length ? ` · поддержка ${supportCasts.length}` : ""}${summons.length ? ` · призывы ${summons.length}` : ""}</summary>
    ${healHtml}
    ${pairHtml}
    ${supportHtml}
    ${summonHtml}
    <div class="muted arena-matrix-note">Сумма лечения — из команды 602 (фактические срабатывания, включая тики и щиты); применения — из команды 85; эффекты на цели — из команды 139. В команде 602 есть и другие эффекты, поэтому учтены только известные лечащие навыки.</div>
  </details>`;
}

function matchCoreHtml(m: ArenaMatch, forExport = false): string {
  const title = `${esc(m.teams[0] || "Команда 1")} <span class="muted">vs</span> ${esc(m.teams[1] || "Команда 2")}`;
  if (m.status !== "finished") {
    return `<div class="arena-match-title">${title}</div>
      <div class="muted">${esc(m.note || "Бой начат, но итоговый пакет не записан.")}</div>`;
  }
  const s1 = m.score[0] ?? 0;
  const s2 = m.score[1] ?? 0;
  const d1 = m.deaths[0] ?? 0;
  const d2 = m.deaths[1] ?? 0;
  const noFight = !m.damage.length && m.hits === 0 && m.team_damage.every((x) => x === 0);
  const summary = `<div class="arena-summary">
    <div class="arena-score" title="Счёт по убийствам">${s1} : ${s2}</div>
    <div class="arena-score-sub">убийства · смерти ${d1} : ${d2}${m.duration > 0 ? ` · бой ${fmtClock(m.duration)}` : ""}</div>
    <div class="arena-teamstats">
      <span>Урон по игрокам: <b>${num(m.team_damage[0] ?? 0)}</b> — <b>${num(m.team_damage[1] ?? 0)}</b></span>
      <span>Рейтинг команд: <b>${num(m.team_rating[0] ?? 0)}</b> (${deltaText(m.team_rating_delta[0] ?? 0)}) — <b>${num(m.team_rating[1] ?? 0)}</b> (${deltaText(m.team_rating_delta[1] ?? 0)})</span>
      <span>Боёв команд: <b>${num(m.team_games[0] ?? 0)}</b> — <b>${num(m.team_games[1] ?? 0)}</b></span>
      ${(m.script_damage ?? 0) > 0 ? `<span title="Урон скриптовых эффектов (команда 603), уже входит в общий урон">Скрипт-урон: <b>${num(m.script_damage ?? 0)}</b> (${m.script_hits ?? 0} уд.)</span>` : ""}
    </div>
  </div>`;
  const localNote = m.local_out != null || m.local_in != null
    ? `<div class="arena-localnote">Наблюдатель: нанесено <b>${num(m.local_out ?? 0)}</b>, получено <b>${num(m.local_in ?? 0)}</b> (итог из пакета 446).</div>`
    : "";
  const note = m.note ? `<div class="muted arena-note">${esc(m.note)}</div>` : "";
  return `${summary}
    ${noFight ? `<div class="chip warn arena-noFight">бой без урона — соперник не появился / вышел</div>` : ""}
    ${timelineHtml(m)}
    <div class="arena-parts">${teamPanel(m, 1)}${teamPanel(m, 2)}</div>
    ${localNote}
    ${localStatusStripHtml(m)}
    ${summonSummaryHtml(m)}
    ${forExport
      ? ""
      : `<div class="muted arena-pick-hint">Нажмите на игрока в таблице выше — появится его урон по целям и навыкам; внутри детализации нажмите на цель/атакующего для времени ударов.</div>
         <div class="arena-detail" data-arena-detail></div>`}
    ${matrixHtml(m, forExport)}
    ${forExport ? "" : summonDetailsHtml(m)}
    ${forExport ? "" : castSummaryHtml(m)}
    ${note}`;
}

function matchHead(m: ArenaMatch, mi: number, withButtons: boolean): string {
  const title = `${esc(m.teams[0] || "Команда 1")} <span class="muted">vs</span> ${esc(m.teams[1] || "Команда 2")}`;
  const date = m.started_at ? mskTime(m.started_at) : "";
  const gear = gearKind(m.started_at);
  const merged = m.merged_sessions ?? [];
  const chips = [
    date ? `<span class="chip">${esc(date)} МСК</span>` : "",
    outsideArenaWindow(m.started_at) ? `<span class="chip warn">вне окна 19:00–23:30</span>` : "",
    gear ? `<span class="chip">${gearLabel(gear)}</span>` : "",
    `<span class="chip">${esc(m.session)} · поток ${m.stream}</span>`,
    merged.length
      ? `<span class="chip" title="Объединены дубли: ${esc(merged.join("; "))}">склеено копий: ${merged.length}</span>`
      : "",
    resultChip(m),
  ].filter(Boolean).join(" ");
  const buttons = withButtons
    ? `<span class="arena-card-btns">
        <button class="btn sm" data-arena-open="${mi}">Открыть бой</button>
        <button class="btn sm" data-arena-export-html="${mi}" title="Выгрузить этот бой в HTML">⇩ HTML</button>
        <button class="btn sm" data-arena-export-pdf="${mi}" title="Сохранить этот бой в PDF">⇩ PDF</button>
      </span>`
    : "";
  return `<div class="hd"><span class="t">${title}</span><span class="right arena-card-actions">${chips}${buttons}</span></div>`;
}

function matchCard(m: ArenaMatch, mi: number): string {
  return `<div class="card arena-match" data-arena-match="${mi}">
    ${matchHead(m, mi, true)}
    <div class="bd">${matchCoreHtml(m)}</div>
  </div>`;
}

function bindArenaClicks(container: HTMLElement, matches: ArenaMatch[]): void {
  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const healPairTr = target.closest<HTMLElement>("[data-arena-heal-pair]");
    if (healPairTr) {
      const wrap = healPairTr.closest<HTMLElement>(".arena-match");
      const detail = healPairTr.closest<HTMLElement>("[data-arena-detail]");
      const playerEl = healPairTr.closest<HTMLElement>("[data-arena-player]");
      if (!wrap || !detail || !playerEl) return;
      const m = matches[Number(wrap.dataset.arenaMatch)];
      const idx = Number(playerEl.dataset.arenaPlayer);
      const raw = healPairTr.dataset.arenaHealPair || "";
      const colon = raw.indexOf(":");
      const direction = raw.slice(0, colon) as "out" | "in";
      const key = raw.slice(colon + 1);
      if (!m) return;
      const next = healPairTr.nextElementSibling;
      if (next?.classList.contains("arena-hit-row")) {
        next.remove();
        healPairTr.classList.remove("arena-pair-open");
        return;
      }
      const row = healRows(m, idx, direction).find((r) => r.key === key);
      const tr = document.createElement("tr");
      tr.className = "arena-hit-row";
      tr.innerHTML = `<td colspan="5">${healTimelineHtml(row?.timeline ?? [])}</td>`;
      healPairTr.after(tr);
      healPairTr.classList.add("arena-pair-open");
      return;
    }
    const skillEl = target.closest<HTMLElement>("[data-arena-support-skill]");
    if (skillEl) {
      const card = skillEl.closest<HTMLElement>(".arena-match");
      const playerEl = skillEl.closest<HTMLElement>("[data-arena-player]");
      if (!card || !playerEl) return;
      const m = matches[Number(card.dataset.arenaMatch)];
      const idx = Number(playerEl.dataset.arenaPlayer);
      if (!m) return;
      const sid = Number(skillEl.dataset.arenaSupportSkill) || 0;
      const events = supportSkillEvents(m, idx, sid);
      const name = events[0]?.name ?? `#${sid}`;
      openArenaDialog(
        `${esc(name)} <span class="muted">· событий ${events.length}</span>`,
        supportSkillTableHtml(events),
      );
      return;
    }
    const supTr = target.closest<HTMLElement>("[data-arena-support-pair]");
    if (supTr) {
      const wrap = supTr.closest<HTMLElement>(".arena-match");
      const detail = supTr.closest<HTMLElement>("[data-arena-detail]");
      const playerEl = supTr.closest<HTMLElement>("[data-arena-player]");
      if (!wrap || !detail || !playerEl) return;
      const m = matches[Number(wrap.dataset.arenaMatch)];
      const idx = Number(playerEl.dataset.arenaPlayer);
      const raw = supTr.dataset.arenaSupportPair || "";
      const colon = raw.indexOf(":");
      const direction = raw.slice(0, colon) as "out" | "in";
      const key = raw.slice(colon + 1);
      if (!m) return;
      const next = supTr.nextElementSibling;
      if (next?.classList.contains("arena-hit-row")) {
        next.remove();
        supTr.classList.remove("arena-pair-open");
        return;
      }
      const row = supportRows(m, idx, direction).find((r) => r.key === key);
      const tr = document.createElement("tr");
      tr.className = "arena-hit-row";
      tr.innerHTML = `<td colspan="5">${supportHitTableHtml(row?.events ?? [])}</td>`;
      supTr.after(tr);
      supTr.classList.add("arena-pair-open");
      return;
    }
    const pairTr = target.closest<HTMLElement>("[data-arena-pair]");
    if (pairTr) {
      const wrap = pairTr.closest<HTMLElement>(".arena-match");
      const detail = pairTr.closest<HTMLElement>("[data-arena-detail]");
      const playerEl = pairTr.closest<HTMLElement>("[data-arena-player]");
      if (!wrap || !detail || !playerEl) return;
      const m = matches[Number(wrap.dataset.arenaMatch)];
      const idx = Number(playerEl.dataset.arenaPlayer);
      const raw = pairTr.dataset.arenaPair || "";
      const colon = raw.indexOf(":");
      const direction = raw.slice(0, colon) as "out" | "in";
      const key = raw.slice(colon + 1);
      if (!m) return;
      const next = pairTr.nextElementSibling;
      if (next?.classList.contains("arena-hit-row")) {
        next.remove();
        pairTr.classList.remove("arena-pair-open");
        return;
      }
      const row = damageRows(m, idx, direction).find((r) => r.key === key);
      const tr = document.createElement("tr");
      tr.className = "arena-hit-row";
      tr.innerHTML = `<td colspan="4">${hitTableHtml(row?.events ?? [])}</td>`;
      pairTr.after(tr);
      pairTr.classList.add("arena-pair-open");
      return;
    }
    const pdfBtn = target.closest<HTMLElement>("[data-arena-detail-pdf]");
    if (pdfBtn) {
      const panel = pdfBtn.closest<HTMLElement>("[data-arena-player]");
      const card = pdfBtn.closest<HTMLElement>(".arena-match");
      if (!panel || !card) return;
      const pi = Number(card.dataset.arenaMatch);
      const pidx = Number(panel.dataset.arenaPlayer);
      const mm = matches[pi];
      if (!mm) return;
      pdfBtn.textContent = "…";
      exportArenaPanelPdf(mm, pidx, panel)
        .then((path) => {
          pdfBtn.textContent = path ? "PDF ✓" : "PDF";
        })
        .catch(() => {
          pdfBtn.textContent = "PDF";
        });
      return;
    }
    const tr = target.closest<HTMLElement>("[data-arena-pick]");
    if (!tr) return;
    const card = tr.closest<HTMLElement>(".arena-match");
    if (!card) return;
    const mi = Number(card.dataset.arenaMatch);
    const idx = Number(tr.dataset.arenaPick);
    const m = matches[mi];
    const detail = card.querySelector<HTMLElement>("[data-arena-detail]");
    if (!m || !detail) return;
    const same = card.dataset.arenaSelected === String(idx);
    card.querySelectorAll<HTMLElement>(".arena-pick-selected").forEach((el) => {
      el.classList.remove("arena-pick-selected");
      el.querySelectorAll<HTMLElement>("td").forEach((td) => (td.style.background = ""));
    });
    if (same) {
      card.dataset.arenaSelected = "";
      detail.innerHTML = "";
      return;
    }
    card.dataset.arenaSelected = String(idx);
    tr.classList.add("arena-pick-selected");
    tr.querySelectorAll<HTMLElement>("td").forEach((td) => (td.style.background = "rgba(106,160,240,.22)"));
    detail.innerHTML = selectedDamagePanel(m, idx);
    bindStatusTimeline(detail, m, idx);
    bindEffectTimeline(detail, m.effects ?? []);
  });
}

// ---------- модальные окна ----------

interface Dialog {
  overlay: HTMLElement;
  body: HTMLElement;
  actions: HTMLElement;
  close: () => void;
}

function openArenaDialog(title: string, bodyHtml: string, actionsHtml = ""): Dialog {
  const overlay = document.createElement("div");
  overlay.className = "arena-modal";
  overlay.innerHTML = `<div class="arena-modal-panel">
    <div class="arena-modal-head">
      <b class="arena-modal-title">${title}</b>
      <span class="arena-modal-btns">${actionsHtml}<button class="btn sm" data-arena-close>Закрыть</button></span>
    </div>
    <div class="arena-modal-body">${bodyHtml}</div>
  </div>`;
  document.body.append(overlay);
  const close = () => {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelectorAll<HTMLElement>("[data-arena-close]").forEach((b) => b.addEventListener("click", close));
  return {
    overlay,
    body: overlay.querySelector<HTMLElement>(".arena-modal-body")!,
    actions: overlay.querySelector<HTMLElement>(".arena-modal-btns")!,
    close,
  };
}

function openMatchModal(m: ArenaMatch, mi: number, matches: ArenaMatch[]): void {
  const date = m.started_at ? mskTime(m.started_at) : "";
  const copies = m.merged_sessions?.length ? ` <span class="muted">· склеено копий: ${m.merged_sessions.length}</span>` : "";
  const title = `${esc(m.teams[0] || "Команда 1")} <span class="muted">vs</span> ${esc(m.teams[1] || "Команда 2")}${date ? ` <span class="muted">· ${esc(date)} МСК</span>` : ""}${copies}`;
  const actions = `<button class="btn sm" data-modal-export-html>⇩ HTML</button><button class="btn sm" data-modal-export-pdf>⇩ PDF</button>`;
  const dialog = openArenaDialog(title, `<div class="arena-match arena-modal-match" data-arena-match="${mi}">${matchCoreHtml(m)}</div>`, actions);
  bindArenaClicks(dialog.body, matches);
  dialog.actions.querySelector<HTMLElement>("[data-modal-export-html]")?.addEventListener("click", () => void exportArenaReport([m], matchExportTitle(m), false));
  dialog.actions.querySelector<HTMLElement>("[data-modal-export-pdf]")?.addEventListener("click", () => void exportArenaReport([m], matchExportTitle(m), true));
}

function openArenaConfigDialog(cfg: ArenaConfig, onSave: () => void): void {
  const draft: PeriodRange[] = cfg.periods.map((p) => ({ ...p }));
  const rowsHtml = () =>
    draft
      .map(
        (p, i) => `<div class="arena-period-row" data-period-row="${i}">
          <select data-p-kind>
            ${PERIOD_KINDS.map((k) => `<option value="${k}"${p.kind === k ? " selected" : ""}>${PERIOD_LABELS[k]}</option>`).join("")}
          </select>
          <input type="date" data-p-from value="${esc(p.from)}" />
          <span class="muted">—</span>
          <input type="date" data-p-to value="${esc(p.to)}" />
          <button class="btn sm" data-p-del title="Удалить интервал">×</button>
        </div>`,
      )
      .join("") || `<div class="muted" style="font-size:11px">Интервалы не заданы. Добавьте, например: Сезон 01.12.2026–31.12.2026.</div>`;
  const dialog = openArenaDialog(
    "Периоды и награды Арены",
    `<div class="muted" style="font-size:11px;margin-bottom:8px">Даты по МСК. Интервалы задают, какие бои относятся к Сезону, Активности или Межсезонью. Неделя наград считается со среды по вторник; пороги можно оставить нулями, тогда показываются только счётчики.</div>
    <div data-periods-rows>${rowsHtml()}</div>
    <div style="margin:8px 0 12px"><button class="btn sm" data-p-add>+ Добавить интервал</button></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end">
      <label class="arena-field">Награда: боёв за неделю<input type="number" min="0" data-reward-fights value="${cfg.rewardFights}" style="width:90px" /></label>
      <label class="arena-field">Награда: побед за неделю<input type="number" min="0" data-reward-wins value="${cfg.rewardWins}" style="width:90px" /></label>
      <button class="btn pri" data-config-save>Сохранить</button>
    </div>`,
  );
  const rowsEl = dialog.body.querySelector<HTMLElement>("[data-periods-rows]")!;
  const readRows = () => {
    draft.length = 0;
    rowsEl.querySelectorAll<HTMLElement>("[data-period-row]").forEach((row) => {
      draft.push({
        kind: row.querySelector<HTMLSelectElement>("[data-p-kind]")!.value as PeriodKind,
        from: row.querySelector<HTMLInputElement>("[data-p-from]")!.value,
        to: row.querySelector<HTMLInputElement>("[data-p-to]")!.value,
      });
    });
  };
  const redrawRows = () => {
    rowsEl.innerHTML = rowsHtml();
  };
  rowsEl.addEventListener("click", (e) => {
    const del = (e.target as HTMLElement).closest<HTMLElement>("[data-p-del]");
    if (!del) return;
    readRows();
    const row = del.closest<HTMLElement>("[data-period-row]");
    const i = Number(row?.dataset.periodRow);
    if (Number.isFinite(i)) draft.splice(i, 1);
    redrawRows();
  });
  dialog.body.querySelector("[data-p-add]")?.addEventListener("click", () => {
    readRows();
    draft.push({ kind: "season", from: "", to: "" });
    redrawRows();
  });
  dialog.body.querySelector("[data-config-save]")?.addEventListener("click", () => {
    readRows();
    cfg.periods = draft.filter((p) => p.from || p.to);
    cfg.rewardFights = Math.max(0, Math.round(Number(dialog.body.querySelector<HTMLInputElement>("[data-reward-fights]")?.value) || 0));
    cfg.rewardWins = Math.max(0, Math.round(Number(dialog.body.querySelector<HTMLInputElement>("[data-reward-wins]")?.value) || 0));
    saveConfig(cfg);
    dialog.close();
    onSave();
  });
}

// ---------- экспорт ----------

const EXPORT_CSS = `
@page{size:A4 landscape;margin:8mm}
:root{--bg:#14161a;--nav:#1b1e23;--card:#22262c;--tile:#2b2f36;--border:#3a3f47;--border-strong:#525861;--accent:#6aa0f0;--accent2:#60beb4;--good:#5cc896;--warn:#f0ba62;--bad:#f05a60;--heading:#f0f2f5;--text:#d6dbe2;--muted:#9ea6b0;--faint:#78808a}
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--text);font:13px/1.45 "Segoe UI",Inter,system-ui,sans-serif;padding:18px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1{font-size:21px;color:var(--heading);margin:0 0 4px}
.muted{color:var(--muted)}.faint{color:var(--faint)}.num{font-variant-numeric:tabular-nums}
.card{background:var(--card);border:1px solid var(--border);border-radius:10px;margin:12px 0;overflow:visible}
.card>.hd{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 11px;border-bottom:1px solid var(--border);background:var(--nav);break-inside:avoid}
.card>.hd .t{font-weight:700;color:var(--heading);font-size:13.5px}
.card>.bd{padding:9px 11px}
.chip{display:inline-block;font-size:10.5px;padding:2px 7px;border-radius:20px;background:var(--tile);border:1px solid var(--border);color:var(--muted);white-space:nowrap;margin-left:4px}
.chip.good{color:var(--good);border-color:rgba(92,200,150,.5)}.chip.warn{color:var(--warn);border-color:rgba(240,186,98,.5)}.chip.bad{color:var(--bad);border-color:rgba(240,90,96,.5)}
.tag{font-size:10px;padding:2px 6px;border-radius:20px;background:rgba(106,160,240,.16);color:var(--accent)}
.gvg-table{border-collapse:collapse;width:100%;font-size:11px}
.gvg-table th{background:var(--nav);color:var(--accent);font-weight:600;text-align:right;padding:4px 6px;border-bottom:1px solid var(--border);vertical-align:bottom}
.gvg-table th:first-child,.gvg-table td.nm,.gvg-table td.cl{text-align:left}
.gvg-table td{padding:3px 6px;text-align:right;border-bottom:1px solid rgba(255,255,255,.05);font-variant-numeric:tabular-nums;vertical-align:top}
.gvg-table td.cl{color:var(--muted)}
.arena-summary{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin:0 0 9px;break-inside:avoid}
.arena-score{font-size:23px;font-weight:800;color:var(--heading);letter-spacing:.04em}
.arena-score-sub{font-size:11px;color:var(--faint)}
.arena-teamstats{display:flex;flex-wrap:wrap;gap:5px 13px;margin-left:auto;font-size:11px;color:var(--muted)}
.arena-teamstats b{color:var(--text)}
.arena-parts{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:10px;margin-bottom:8px;align-items:start}
.arena-detail-parts{grid-template-columns:repeat(auto-fit,minmax(340px,1fr))}
.arena-part{min-width:0;background:var(--tile);border:1px solid var(--border);border-radius:8px;overflow:hidden;break-inside:avoid}
.arena-part-hd{padding:5px 8px;font-size:11.5px;color:var(--heading);border-bottom:1px solid var(--border);background:var(--nav)}
.arena-scroll{overflow-x:auto}
.arena-table{width:100%;font-size:11px}
.arena-table th{background:var(--nav);color:var(--accent)}
.arena-table td,.arena-table th{white-space:normal}
.arena-table td.num{white-space:nowrap}
.arena-table td.nm,.arena-table td.cl{overflow-wrap:break-word}
.skill-lines{display:flex;flex-direction:column;gap:1px;align-items:flex-start}
.skill-line{display:block;white-space:nowrap}
.arena-table td.cl{color:var(--muted)}
.arena-table td.nm{color:var(--heading);font-weight:600}
.arena-table tr.arena-local td{background:rgba(106,160,240,.12)}
.arena-table td.num{color:var(--text)}
.arena-detail-parts .arena-table{table-layout:fixed}
.arena-detail-parts .arena-table th:nth-child(1),.arena-detail-parts .arena-table td:nth-child(1){width:24%}
.arena-detail-parts .arena-table th:nth-child(2),.arena-detail-parts .arena-table td:nth-child(2){width:12%}
.arena-detail-parts .arena-table th:nth-child(3),.arena-detail-parts .arena-table td:nth-child(3){width:9%}
.arena-noFight{margin:0 0 8px}
.arena-localnote{font-size:11px;color:var(--muted);margin:4px 0 7px;break-inside:avoid}
.arena-localnote b{color:var(--heading)}
.arena-timeline{margin:0 0 8px;padding:6px 9px;background:var(--tile);border:1px solid var(--border);border-radius:8px;break-inside:avoid}
.arena-timeline-hd{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;font-size:11.5px;color:var(--heading);margin-bottom:5px}
.arena-timeline-track{position:relative;padding-bottom:13px}
.arena-timeline-bar{position:relative;height:12px;background:var(--nav);border:1px solid var(--border);border-radius:7px}
.arena-death-mark{position:absolute;top:50%;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;border:1px solid var(--bg);box-sizing:border-box}
.arena-death-mark.side-1{background:var(--accent)}.arena-death-mark.side-2{background:var(--warn)}.arena-death-mark.side-0{background:var(--muted)}
.arena-timeline-ticks{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;font-size:9px;color:var(--faint)}
.arena-timeline-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:2px 10px;font-size:10.5px}
.arena-death-item{white-space:normal;overflow-wrap:break-word}
.arena-death-time{color:var(--heading);font-variant-numeric:tabular-nums}
.arena-timeline-list .side-1{color:var(--accent)}.arena-timeline-list .side-2{color:var(--warn)}.arena-timeline-list .side-0{color:var(--muted)}
.arena-timeline-empty{font-size:10px;color:var(--muted)}
.arena-note{font-size:11px;margin-top:6px}
.arena-details{margin-top:8px;border-top:1px solid var(--border);padding-top:6px}
.arena-details summary{cursor:pointer;font-size:12px;color:var(--muted)}
.arena-matrix-wrap{overflow-x:auto;margin-top:7px;border:1px solid var(--border);border-radius:8px}
.arena-matrix{border-collapse:collapse;font-size:10px;width:100%;table-layout:fixed}
.arena-matrix th{background:var(--nav);color:var(--muted);font-weight:600;padding:4px 5px;border-bottom:1px solid var(--border);border-right:1px solid var(--border);text-align:right;vertical-align:bottom;white-space:normal;overflow-wrap:break-word}
.arena-matrix th:first-child{text-align:left;width:130px}
.arena-matrix td{padding:3px 5px;text-align:right;border-bottom:1px solid rgba(58,63,71,.45);border-right:1px solid rgba(58,63,71,.3);font-variant-numeric:tabular-nums;white-space:normal;overflow-wrap:break-word}
.arena-matrix td.has,.arena-matrix td.zero,.arena-matrix td.diag{white-space:nowrap}
.arena-matrix td.nm,.arena-matrix td:first-child{text-align:left;color:var(--heading);font-weight:600}
.arena-matrix td.diag,.arena-matrix td.zero{color:var(--faint)}
.arena-matrix td.has{color:var(--accent2);font-weight:600}
.arena-matrix-note{font-size:10.5px;margin-top:5px}
.arena-export-extra{margin-top:10px;border-top:1px solid var(--border);padding-top:8px}
.arena-export-extra details{margin:6px 0}
.arena-export-extra summary{cursor:pointer;color:var(--muted);font-size:12px}
.arena-export-section-title{font-size:13px;font-weight:700;color:var(--heading);margin:8px 0 6px;break-after:avoid}
.arena-player-block{break-inside:avoid;margin:7px 0 10px}
.arena-player-title{font-size:11px;color:var(--muted);margin-bottom:4px}
.arena-player-title b{color:var(--heading)}
.skill-tag{display:inline-block;font-size:8.5px;line-height:1.2;padding:1px 4px;border-radius:8px;border:1px solid var(--border);color:var(--accent);vertical-align:1px;white-space:nowrap}
.skill-script{color:var(--warn);border-color:rgba(240,186,98,.55)}
.skill-lines{display:flex;flex-direction:column;gap:1px;align-items:flex-start}
.skill-line{display:block;white-space:nowrap}
.skill-ico{display:inline-block;width:16px;height:16px;margin-right:4px;border-radius:3px;vertical-align:-3px;background-repeat:no-repeat;image-rendering:pixelated}
.state-ico{display:inline-block;width:16px;height:16px;margin-right:4px;border-radius:3px;vertical-align:-3px;background-repeat:no-repeat;image-rendering:pixelated}
.effect-card{margin-top:8px}
.arena-status-match{border:1px solid var(--border);border-radius:8px;padding:5px 7px;background:var(--tile);margin-bottom:6px;break-inside:avoid}
.arena-status-match-hd{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--heading);margin-bottom:4px}
.arena-status-strip{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin:4px 0 8px;padding:5px 7px;background:var(--tile);border:1px solid var(--border);border-radius:8px;font-size:11px;break-inside:avoid}
.arena-status-strip-label{color:var(--muted);font-size:11px}
.arena-status-icons{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px}
.arena-status-icons .state-ico,.status-pills .state-ico,.status-change-item .state-ico{margin-right:0}
.status-current{min-height:34px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;background:var(--tile);border:1px solid var(--border);border-radius:8px;padding:5px 7px;margin-bottom:6px}
.status-all-title{font-size:11.5px;color:var(--heading);margin:7px 0 3px}
.status-pills{display:flex;flex-wrap:wrap;gap:4px 5px;margin:3px 0 5px}
.status-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 6px 1px 3px;border:1px solid var(--border);border-radius:10px;background:var(--nav);font-size:10.5px;line-height:1.35;max-width:100%;white-space:normal;overflow-wrap:anywhere}
.status-pill .state-ico{margin-right:0;flex:none}
.status-log{max-height:260px;overflow:auto;margin-top:4px;font-size:10.5px}
.status-log-row{padding:2px 0;border-bottom:1px solid rgba(255,255,255,.05);white-space:normal;overflow-wrap:anywhere}
.status-desc-list{max-height:260px;overflow:auto;margin-top:4px;font-size:10.5px;line-height:1.4}
.status-desc-row{padding:3px 0;border-bottom:1px solid rgba(255,255,255,.05);white-space:normal;overflow-wrap:anywhere}
.status-change-item{display:inline-flex;align-items:center;gap:2px;margin:1px 3px 1px 0}
.status-removed{opacity:.62;text-decoration:line-through}
.state-missing{display:inline-block;width:16px;height:16px;line-height:16px;text-align:center;border:1px solid var(--border);border-radius:3px;font-size:10px;color:var(--muted);vertical-align:-3px}
.effect-card{margin-top:8px}
.effect-slider-row{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.effect-slider-row input[type=range]{flex:1;min-width:120px;accent-color:var(--accent)}
.effect-status{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:6px}
.effect-group{background:var(--tile);border:1px solid var(--border);border-radius:8px;padding:5px 7px;min-width:0}
.effect-group-title{font-size:10.5px;color:var(--muted);margin-bottom:4px}
.effect-line{font-size:11px;line-height:1.35;margin:2px 0;white-space:normal}
.effect-log{max-height:260px;overflow:auto;margin-top:5px}
.arena-match-title{font-weight:700;color:var(--heading);margin-bottom:6px}
@media print{
  body{padding:0}
  h1{font-size:19px;margin-bottom:2px}
  .card{margin:8px 0}
  .arena-match + .arena-match{break-before:page;page-break-before:always}
  .arena-export-extra{break-before:page;page-break-before:always}
  .card>.hd,.card>.bd{padding:5px 7px}
  .arena-summary{margin-bottom:4px}
  .arena-score{font-size:20px}
  .arena-timeline{margin-bottom:5px;padding:3px 6px}
  .arena-timeline-hd{font-size:9.5px;margin-bottom:2px}
  .arena-timeline-track{padding-bottom:10px}
  .arena-timeline-list{grid-template-columns:repeat(4,1fr);font-size:8px;line-height:1.25;gap:0 7px}
  .arena-timeline-empty{font-size:9px}
  .arena-parts{grid-template-columns:1fr 1fr !important;gap:6px;margin-bottom:6px}
  .arena-detail-parts{grid-template-columns:1fr 1fr !important}
  .arena-part{break-inside:avoid;page-break-inside:avoid}
  thead{display:table-header-group}
  tr{break-inside:avoid;page-break-inside:avoid}
  .arena-matrix-wrap,.arena-scroll,.arena-hit-wrap{overflow:visible !important;max-height:none !important}
  .arena-matrix{font-size:8.5px}
  .arena-matrix th,.arena-matrix td{padding:1px 2px}
  .arena-matrix th:first-child,.arena-matrix td:first-child{width:104px}
  .arena-table{font-size:9px}
  .arena-table th,.arena-table td{padding:1px 3px}
  .arena-localnote{margin:2px 0 4px}
  .arena-matrix-note{font-size:9px;margin-top:3px}
}
`;

function staticDamageTable(title: string, rows: DamageRow[]): string {
  const total = rows.reduce((s, r) => s + r.damage, 0);
  const hits = rows.reduce((s, r) => s + r.hits, 0);
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr>
            <td class="nm">${esc(r.name)}</td>
            <td class="num">${num(r.damage)}</td>
            <td>${r.hits}</td>
            <td class="cl">${skillText(r.skills) || "—"}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="muted">нет записанного урона</td></tr>`;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">— ${num(total)} · ${hits} уд.</span></div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Игрок</th><th>Урон</th><th>Удары</th><th>Навыки</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </div>`;
}

function staticHealTable(title: string, rows: HealRow[]): string {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const events = rows.reduce((s, r) => s + r.events, 0);
  const casts = rows.reduce((s, r) => s + r.casts, 0);
  if (!rows.length) {
    return `<div class="arena-part"><div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">— нет лечения</span></div></div>`;
  }
  const body = rows
    .map(
      (r) => `<tr>
        <td class="nm">${esc(r.name)}</td>
        <td class="num">${r.amount ? num(r.amount) : "—"}</td>
        <td class="num">${r.events || "—"}</td>
        <td class="num">${r.casts || "—"}</td>
        <td class="cl">${healSkillLines(r.skills)}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(title)}</b> <span class="muted">— ${num(total)} · ${events} событ. · ${casts} прим.</span></div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Игрок</th><th>Лечение</th><th>Событий (602)</th><th>Применений (85)</th><th>Навыки</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </div>`;
}

function exportTimelineHtml(m: ArenaMatch): string {
  if (m.status !== "finished") return "";
  const items: { t: number | null; attacker: string; target: string; skillId: number; skill: string; damage: number }[] = [];
  for (const d of m.damage) {
    const a = m.participants[d.attacker]?.name ?? `#${d.attacker}`;
    const t = m.participants[d.target]?.name ?? `#${d.target}`;
    for (const e of d.events ?? []) {
      items.push({ t: e.t, attacker: a, target: t, skillId: e.skill, skill: e.name || (e.skill === 0 ? "авто" : `#${e.skill}`), damage: e.damage });
    }
  }
  const local = m.participants.find((p) => p.local);
  if (local) {
    for (const r of m.observer_out ?? []) {
      if (r.idx != null) continue;
      for (const e of r.events ?? []) {
        items.push({ t: e.t, attacker: local.name, target: r.name, skillId: e.skill, skill: e.name || (e.skill === 0 ? "авто" : `#${e.skill}`), damage: e.damage });
      }
    }
    for (const r of m.observer_in ?? []) {
      if (r.idx != null) continue;
      for (const e of r.events ?? []) {
        items.push({ t: e.t, attacker: r.name, target: local.name, skillId: e.skill, skill: e.name || (e.skill === 0 ? "авто" : `#${e.skill}`), damage: e.damage });
      }
    }
  }
  if (!items.length) return "";
  items.sort((a, b) => (a.t ?? Number.POSITIVE_INFINITY) - (b.t ?? Number.POSITIVE_INFINITY));
  const rows = items
    .map(
      (e) => `<tr>
        <td class="num">${fmtClock(e.t)}</td>
        <td>${esc(e.attacker)}</td>
        <td>${esc(e.target)}</td>
        <td>${skillIconHtml(e.skillId)}${esc(e.skill)}</td>
        <td class="num">${num(e.damage)}</td>
      </tr>`,
    )
    .join("");
  return `<details><summary>Таймлайн ударов · ${items.length}</summary>
    <div class="arena-scroll" style="max-height:420px;overflow:auto"><table class="gvg-table arena-table">
      <thead><tr><th>Время</th><th>Атакующий</th><th>Цель</th><th>Навык</th><th>Урон</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </details>`;
}

function exportSummonHtml(m: ArenaMatch): string {
  const list = m.summon_damage ?? [];
  if (!list.length) return "";
  const rows = list
    .map(
      (s) => `<tr>
        <td class="nm">${esc(m.teams[s.side - 1] || `Команда ${s.side}`)}</td>
        <td class="nm">${ownerCell(s)}</td>
        <td class="nm">${esc(summonKindName(s))} <span class="muted">#${s.id}</span></td>
        <td class="num">${num(s.damage)}</td>
        <td>${s.hits}</td>
        <td class="cl">${skillText(s.skills) || "—"}</td>
      </tr>`,
    )
    .join("");
  return `<div class="arena-export-extra-summon">
    <div class="arena-export-section-title">Урон призывов и питомцев</div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr><th>Сторона</th><th>Владелец</th><th>Призыв</th><th>Урон</th><th>Удары</th><th>Навыки</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
}

function exportDetailsHtml(m: ArenaMatch, forPdf: boolean): string {
  if (m.status !== "finished") return "";
  const blocks = m.participants
    .map((p, idx) => {
      const out = damageRows(m, idx, "out");
      const inc = damageRows(m, idx, "in");
      const healOut = healRows(m, idx, "out");
      const healIn = healRows(m, idx, "in");
      const healBlock = healOut.length || healIn.length
        ? `<div class="arena-parts arena-detail-parts">${staticHealTable(`${p.name} лечил цели`, healOut)}${staticHealTable(`Лечили ${p.name}`, healIn)}</div>`
        : "";
      const supportBlock = `<div class="arena-parts arena-detail-parts">${supportTable(`Поддержка от ${p.name}`, supportRows(m, idx, "out"), "out")}${supportTable(`Поддержка по ${p.name}`, supportRows(m, idx, "in"), "in")}</div>`;
      const inner = `<div class="arena-parts arena-detail-parts">${staticDamageTable(`${p.name} бил по целям`, out)}${staticDamageTable(`По ${p.name} били`, inc)}</div>${healBlock}${supportBlock}`;
      if (forPdf) {
        return `<div class="arena-player-block">
          <div class="arena-player-title"><b>${esc(p.name)}</b>${p.local ? " (вы)" : ""} — нанёс ${num(p.damage_out)}, получил ${num(p.damage_in)}</div>
          ${inner}
        </div>`;
      }
      return `<details><summary><b>${esc(p.name)}</b>${p.local ? " (вы)" : ""} — нанёс ${num(p.damage_out)}, получил ${num(p.damage_in)}</summary>${inner}</details>`;
    })
    .join("");
  const casts = castSummaryHtml(m, true);
  if (forPdf) {
    return `<div class="arena-export-extra">
      ${exportSummonHtml(m)}
      ${casts}
      <div class="arena-export-section-title">Детализация урона по игрокам (${m.participants.length})</div>
      ${blocks}
    </div>`;
  }
  return `<div class="arena-export-extra">
    ${exportTimelineHtml(m)}
    ${casts}
    <details><summary>Детализация урона по игрокам (${m.participants.length})</summary>${blocks}</details>
    ${exportSummonHtml(m)}
  </div>`;
}

function exportMatchBlock(m: ArenaMatch, mi: number, forPdf: boolean): string {
  const head = matchHead(m, mi, false);
  if (m.status !== "finished") {
    return `<div class="card arena-match">${head}<div class="bd"><div class="muted">${esc(m.note || "Бой начат, но итоговый пакет не записан.")}</div></div></div>`;
  }
  return `<div class="card arena-match">${head}<div class="bd">
    ${matchCoreHtml(m, true)}
    ${exportDetailsHtml(m, forPdf)}
  </div></div>`;
}

function exportArenaHtml(matches: ArenaMatch[], title: string, forPdf = false, atlasUrl = "", stateAtlasUrl = ""): string {
  const finished = matches.filter((m) => m.status === "finished");
  const totalDamage = finished.reduce((s, m) => s + (m.team_damage[0] ?? 0) + (m.team_damage[1] ?? 0), 0);
  const iconCss = `${atlasUrl
    ? `.skill-ico{background-image:url("${atlasUrl}")}`
    : ".skill-ico{display:none}"}${stateAtlasUrl
    ? `.state-ico{background-image:url("${stateAtlasUrl}")}`
    : ".state-ico{display:none}"}`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${EXPORT_CSS}${iconCss}</style></head><body>
    <h1>${esc(title)}</h1>
    <div class="muted" style="font-size:12px">Сформировано ${esc(mskTime(Date.now() / 1000))} МСК · боёв: ${matches.length} (завершённых ${finished.length}) · суммарный урон по игрокам: ${num(totalDamage)}</div>
    ${matches.map((m, mi) => exportMatchBlock(m, mi, forPdf)).join("")}
  </body></html>`;
}

function matchExportTitle(m: ArenaMatch): string {
  const date = m.started_at ? mskTime(m.started_at) : m.session;
  return `Арена · ${date} · ${m.teams[0] || "Команда 1"} vs ${m.teams[1] || "Команда 2"}`;
}

function fileStem(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120);
}

async function exportHtml(html: string, name: string): Promise<void> {
  try {
    const path = await saveTextFile(html, name, "html");
    if (path) alert("Сохранено:\n" + path);
  } catch (e) {
    alert(String(e));
  }
}

async function exportPdf(html: string, name: string): Promise<void> {
  try {
    const path = await arenaPdf(html, name);
    if (path) alert("PDF готов:\n" + path);
  } catch (e) {
    alert(String(e));
  }
}

let skillAtlasDataUrl: string | undefined;
let stateAtlasDataUrl: string | undefined;

/** Атлас (skill.webp/state.webp) как data URL для автономного HTML/PDF-экспорта. */
async function loadAtlasDataUrl(path: string, cached: string | undefined): Promise<string> {
  if (cached !== undefined) return cached;
  try {
    const r = await fetch(path);
    if (!r.ok) throw new Error(String(r.status));
    const blob = await r.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}

async function loadSkillAtlasDataUrl(): Promise<string> {
  if (skillAtlasDataUrl === undefined) skillAtlasDataUrl = await loadAtlasDataUrl("/atlases/skill.webp", undefined);
  return skillAtlasDataUrl;
}

async function loadStateAtlasDataUrl(): Promise<string> {
  if (stateAtlasDataUrl === undefined) stateAtlasDataUrl = await loadAtlasDataUrl("/atlases/state.webp", undefined);
  return stateAtlasDataUrl;
}

async function exportArenaReport(matches: ArenaMatch[], title: string, forPdf: boolean): Promise<void> {
  const html = exportArenaHtml(matches, title, forPdf, await loadSkillAtlasDataUrl(), await loadStateAtlasDataUrl());
  const name = fileStem(title);
  if (forPdf) await exportPdf(html, name);
  else await exportHtml(html, name);
}

async function exportCsv(text: string, name: string): Promise<void> {
  try {
    const path = await saveTextFile("\uFEFF" + text, name, "csv");
    if (path) alert("Сохранено:\n" + path);
  } catch (e) {
    alert(String(e));
  }
}

// ---------- страница ----------

export async function renderArena(): Promise<PageResult> {
  const report: ArenaReport = await arenaReport();
  const matches: ArenaMatch[] = sortMatchesNewestFirst(report.matches ?? []);
  const teams = uniqueTeams(matches);
  const characters = uniqueCharacters(matches);
  const cfg = loadConfig();
  const state = {
    period: cfg.period,
    gear: cfg.gear,
  };

  return {
    html: `
      <div class="title-row"><h1>Арена</h1><span class="sub">Арена Авроры · бои по записям · команды, кланы, урон</span>
        <span class="chip good" id="arena-live-status" style="display:none"></span>
        <span style="flex:1"></span>
        <button class="btn sm" id="arena-refresh" title="Перечитать бои из записей (автообновление каждые 3 с во время записи)">⟳ Обновить</button>
        <button class="btn sm" id="arena-export-html" title="Выгрузить весь разбор Арены в HTML">⇩ Весь разбор HTML</button>
        <button class="btn sm" id="arena-export-pdf" title="Сохранить весь разбор Арены в PDF">⇩ Весь разбор PDF</button>
      </div>
      <div class="card arena-controls"><div class="bd">
        <div class="arena-filter-row">
          <label class="arena-field">Команда / поиск
            <span style="display:flex;gap:4px">
              <input id="arena-team" list="arena-teams" placeholder="название команды" value="${esc(cfg.team)}" style="width:210px" />
              <button class="btn sm" id="arena-team-add" title="Сохранить команду в список моих команд (или Enter)">＋ В команды</button>
            </span>
          </label>
          <datalist id="arena-teams">${teams.map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist>
          <label class="arena-field">Персонаж
            <input id="arena-character" list="arena-chars" placeholder="ник персонажа" value="${esc(cfg.character)}" style="width:170px" />
          </label>
          <datalist id="arena-chars">${characters.map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>
          <label class="arena-field">Период
            <select id="arena-period">
              <option value="all">Все бои</option>
              ${PERIOD_KINDS.map((k) => `<option value="${k}">${PERIOD_LABELS[k]}</option>`).join("")}
            </select>
          </label>
          <label class="arena-field">Шмот
            <select id="arena-gear">
              <option value="all">Все бои</option>
              <option value="own">Свой шмот (Ср, Пт, Вс, Пн)</option>
              <option value="equal">Равный шмот (Чт, Сб, Вт)</option>
            </select>
          </label>
          <button class="btn sm" id="arena-periods-btn" title="Настроить интервалы Сезон/Активность/Межсезонье и пороги наград">Периоды и награды…</button>
          <button class="btn sm" id="arena-reset-filters" title="Сбросить команду, персонажа, период и шмот (сохранённые команды и периоды останутся)">Сбросить фильтры</button>
          <span style="flex:1"></span>
          <button class="btn sm" id="arena-export-filter-html" title="Выгрузить только бои, попавшие под текущие фильтры">⇩ Выборка HTML</button>
          <button class="btn sm" id="arena-export-filter-pdf" title="Сохранить только бои, попавшие под текущие фильтры, в PDF">⇩ Выборка PDF</button>
          <button class="btn sm" id="arena-export-filter-csv" title="Выгрузить сводку выборки (команды, игроки, недели, бои) в CSV для Excel">⇩ Выборка CSV</button>
        </div>
        <div class="arena-team-bar" id="arena-team-bar"></div>
        <div class="muted" style="font-size:11px;margin-top:6px">Бои Арены идут 19:00–23:30 МСК. Свой шмот: Среда, Пятница, Воскресенье, Понедельник. Равный шмот: Четверг, Суббота, Вторник. Неделя наград считается со среды. Можно сохранить несколько своих команд и переключаться между ними.</div>
      </div></div>
      <div id="arena-content"></div>
      <div class="muted arena-foot">${esc(report.note ?? "")}</div>`,
    mount: (root) => {
      const content = root.querySelector<HTMLElement>("#arena-content")!;
      const teamInput = root.querySelector<HTMLInputElement>("#arena-team")!;
      const charInput = root.querySelector<HTMLInputElement>("#arena-character")!;
      const teamBar = root.querySelector<HTMLElement>("#arena-team-bar")!;
      const periodSelect = root.querySelector<HTMLSelectElement>("#arena-period")!;
      const gearSelect = root.querySelector<HTMLSelectElement>("#arena-gear")!;
      if (periodSelect && state.period !== "all" && !cfg.periods.some((p) => p.kind === state.period)) {
        state.period = "all";
        cfg.period = "all";
        saveConfig(cfg);
      }
      if (periodSelect) periodSelect.value = state.period;
      if (gearSelect) gearSelect.value = state.gear;

      const sameTeam = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
      const pickTeam = (name: string) => {
        cfg.team = name;
        teamInput.value = name;
        saveConfig(cfg);
        draw();
      };
      const addTeam = () => {
        const v = teamInput.value.trim();
        if (!v) return;
        if (!cfg.teams.some((t) => sameTeam(t, v))) cfg.teams.push(v);
        cfg.team = v;
        saveConfig(cfg);
        draw();
      };
      const removeTeam = (name: string) => {
        cfg.teams = cfg.teams.filter((t) => !sameTeam(t, name));
        if (sameTeam(cfg.team, name)) {
          cfg.team = "";
          teamInput.value = "";
        }
        saveConfig(cfg);
        draw();
      };
      let currentVisible: ArenaMatch[] = [];
      const selectionTitle = () => {
        const parts: string[] = [];
        if (cfg.team.trim()) parts.push(`команда «${cfg.team.trim()}»`);
        if (cfg.character.trim()) parts.push(`персонаж «${cfg.character.trim()}»`);
        if (state.period !== "all") parts.push(PERIOD_LABELS[state.period]);
        if (state.gear !== "all") parts.push(gearLabel(state.gear));
        return `Арена — выборка${parts.length ? " · " + parts.join(" · ") : ""}`;
      };

      const draw = () => {
        const teamBase = filterArenaMatches(matches, cfg, { team: cfg.team, character: cfg.character, period: "all", gear: state.gear });
        const filtered = state.period === "all"
          ? teamBase
          : filterArenaMatches(matches, cfg, { team: cfg.team, character: cfg.character, period: state.period, gear: state.gear });

        teamBar.innerHTML = `<span class="muted">Мои команды:</span>${cfg.teams.length
          ? cfg.teams.map((t) => `<span class="arena-team-chip${sameTeam(cfg.team, t) ? " on" : ""}"><button data-team-pick="${esc(t)}" title="Открыть статистику команды">${esc(t)}</button><button data-team-del="${esc(t)}" title="Убрать команду из списка">×</button></span>`).join("")
          : `<span class="muted">пока нет — введите название и нажмите «＋ В команды»</span>`}`;
        const visibleSet = new Set(filtered);
        const visible = matches.map((m, mi) => ({ m, mi })).filter((x) => visibleSet.has(x.m));
        currentVisible = visible.map((x) => x.m);
        const finished = filtered.filter((m) => m.status === "finished");
        const withFight = finished.filter((m) => m.damage.length > 0 || m.team_damage.some((x) => x > 0));
        const wins = finished.filter((m) => m.local_team && m.winner && m.local_team === m.winner).length;
        const losses = finished.filter((m) => m.local_team && m.winner && m.local_team !== m.winner).length;
        const totalDamage = finished.reduce((s, m) => s + (m.team_damage[0] ?? 0) + (m.team_damage[1] ?? 0), 0);
        const sessions = new Set(filtered.map((m) => m.session_path)).size;
        const tiles = `<div class="tiles">
          <div class="tile"><div class="k">Боёв</div><div class="v">${finished.length}</div><div class="s">с уроном ${withFight.length} · без боя ${finished.length - withFight.length}${filtered.length !== finished.length ? ` · всего найдено ${filtered.length}` : ""}</div></div>
          <div class="tile g"><div class="k">Победы / поражения</div><div class="v">${wins} / ${losses}</div><div class="s">по записям с наблюдателем</div></div>
          <div class="tile t"><div class="k">Урон по игрокам</div><div class="v">${num(totalDamage)}</div><div class="s">суммарно в завершённых боях</div></div>
          <div class="tile"><div class="k">Записей с ареной</div><div class="v">${sessions}</div><div class="s">расшифрованные потоки</div></div>
        </div>`;

        const savedTeamsHtml = cfg.teams.length
          ? `<div class="card"><div class="hd"><span class="t">Мои команды</span><span class="right"><span class="chip">команд: ${cfg.teams.length}</span></span></div><div class="bd">
              <div class="arena-scroll"><table class="gvg-table arena-table">
                <thead><tr><th>Команда</th><th>Боёв</th><th>Победы</th><th>Поражения</th><th>Игроков</th><th>Лидер по боям</th><th></th></tr></thead>
                <tbody>${cfg.teams.map((t) => {
                  const ms = filterArenaMatches(matches, cfg, { team: t, character: cfg.character, period: state.period, gear: state.gear });
                  const s = teamSummary(ms, t);
                  if (!s) return "";
                  const best = s.players[0];
                  const active = sameTeam(cfg.team, t);
                  return `<tr class="${active ? "arena-team-active" : ""}">
                    <td class="nm"><button class="arena-team-link" data-team-pick="${esc(t)}" title="Показать статистику команды">${esc(t)}</button></td>
                    <td class="num">${s.matches}</td>
                    <td class="num" style="color:var(--good)">${s.wins}</td>
                    <td class="num" style="color:var(--bad)">${s.losses}</td>
                    <td class="num">${s.players.length}</td>
                    <td class="cl">${best ? `${esc(best.name)} — ${best.games} б.` : "—"}</td>
                    <td style="white-space:nowrap"><button class="btn sm" data-team-pick="${esc(t)}">${active ? "Выбрана" : "Выбрать"}</button> <button class="btn sm" data-team-del="${esc(t)}" title="Убрать из моих команд">×</button></td>
                  </tr>`;
                }).join("")}</tbody>
              </table></div>
              <div class="muted arena-matrix-note">Сводка по сохранённым командам за выбранные период и тип шмота. Нажмите на команду, чтобы открыть её полную статистику и бои.</div>
            </div></div>`
          : "";

        const charQuery = cfg.character.trim();
        const charScope = charQuery
          ? filterArenaMatches(matches, cfg, { team: "", character: charQuery, period: state.period, gear: state.gear })
          : [];
        const charStats = charQuery ? characterTeams(charScope, charQuery) : [];
        const charHtml = charQuery
          ? `<div class="card"><div class="hd"><span class="t">Персонаж «${esc(charQuery)}»</span><span class="right"><span class="chip">боёв: <b>${charScope.filter((m) => m.status === "finished").length}</b></span><span class="chip">команд: <b>${charStats.length}</b></span></span></div><div class="bd">
              ${charStats.length
                ? `<div class="arena-char-teams">${charStats.map((t) => `<button class="chip arena-char-team" data-team-pick="${esc(t.team)}" title="Выбрать команду (поиск по персонажу останется)"><b>${esc(t.team)}</b> — ${t.matches} б. · ${t.wins} поб. / ${t.losses} пор.${t.lastTs ? ` · последний бой ${esc(mskTime(t.lastTs))}` : ""}</button>`).join("")}</div>`
                : `<div class="muted">В выбранных боях персонаж не найден.</div>`}
              <div class="muted arena-matrix-note">Команды, в которых встречался персонаж (по всем записям, с учётом выбранных периода и шмота). Нажмите на команду, чтобы выбрать её; поиск по персонажу остаётся, его можно очистить в поле «Персонаж».</div>
            </div></div>`
          : "";

        const ts = teamSummary(filtered, cfg.team);
        const teamHtml = ts
          ? `<div class="card"><div class="hd"><span class="t">Команда «${esc(ts.team)}»</span><span class="right"><span class="chip">боёв: <b>${ts.matches}</b></span><span class="chip good">побед: <b>${ts.wins}</b></span><span class="chip bad">поражений: <b>${ts.losses}</b></span></span></div>
            <div class="bd">
              ${ts.players.length
                ? `<div class="arena-scroll"><table class="gvg-table arena-table">
                    <thead><tr><th>Игрок</th><th>Клан</th><th>Класс</th><th>Боёв</th><th>Побед / поражений</th><th>% побед</th><th>У / С</th><th>Рейтинг</th><th>Урон</th><th>Получено</th></tr></thead>
                    <tbody>${ts.players.map((p) => `<tr>
                      <td class="nm">${esc(p.name)}</td>
                      <td class="cl">${esc(p.clan || "—")}</td>
                      <td class="cl">${esc(p.cls || "—")}</td>
                      <td class="num">${p.games}</td>
                      <td class="num">${p.wins} / ${p.losses}</td>
                      <td class="num">${Math.round(p.winRate * 100)}%</td>
                      <td>${p.kills} / ${p.deaths}</td>
                      <td class="num">${num(p.rating)}</td>
                      <td class="num">${num(p.damageOut)}</td>
                      <td class="num">${num(p.damageIn)}</td>
                    </tr>`).join("")}</tbody>
                  </table></div>`
                : `<div class="muted">В выбранных боях нет записей игроков этой команды.</div>`}
              <div class="muted arena-matrix-note">Статистика по всем выбранным боям с участием команды (с учётом фильтра периода и шмота). Если название команды не указано — введите его в поле выше или выберите из списка.</div>
            </div>
          </div>`
          : `<div class="card"><div class="hd"><span class="t">Моя команда</span></div><div class="bd muted">Укажите название команды в поле «Команда / поиск» — появится подсчёт боёв и полная статистика по каждому игроку команды, а также поиск всех боёв с этой командой. Нажмите «＋ В команды» или Enter, чтобы сохранить команду и потом переключаться между несколькими командами.</div></div>`;

        const pb = periodBreakdown(teamBase, cfg.team, cfg.periods);
        const hasPeriods = cfg.periods.length > 0;
        const periodHtml = hasPeriods
          ? `<div class="card"><div class="hd"><span class="t">Разбивка по периодам</span><span class="right"><button class="btn sm" data-open-periods>Изменить периоды…</button></span></div><div class="bd">
              <div class="arena-period-chips">${pb.map((p) => `<span class="chip">${PERIOD_LABELS[p.kind]}: боёв <b>${p.matches}</b> · побед <b>${p.wins}</b> · поражений <b>${p.losses}</b></span>`).join("")}</div>
              <div class="muted arena-matrix-note">${cfg.periods.map((r) => `${PERIOD_LABELS[r.kind]}: ${r.from || "…"} — ${r.to || "…"}`).map(esc).join(" · ")}</div>
            </div></div>`
          : `<div class="card"><div class="hd"><span class="t">Разбивка по периодам</span><span class="right"><button class="btn sm" data-open-periods>Настроить периоды…</button></span></div><div class="bd muted">Задайте интервалы дат для «Сезон / Активность / Межсезонье» кнопкой «Периоды и награды…» — бои разложатся по категориям, а фильтр «Период» покажет статистику выбранной категории.</div></div>`;

        const weeks = weekSummary(filtered, cfg.team);
        const weekHtml = weeks.length
          ? `<div class="card"><div class="hd"><span class="t">Недели и награды (среда–вторник)</span><span class="right"><span class="chip">недель: ${weeks.length}</span>${cfg.rewardFights > 0 ? `<span class="chip">награда: ${cfg.rewardFights} боёв</span>` : ""}${cfg.rewardWins > 0 ? `<span class="chip">награда: ${cfg.rewardWins} побед</span>` : ""}</span></div><div class="bd">
              <div class="arena-scroll"><table class="gvg-table arena-table">
                <thead><tr><th>Неделя</th><th>Боёв</th><th>Свой шмот</th><th>Равный шмот</th><th>Победы</th><th>Поражения</th>${cfg.rewardFights > 0 ? "<th>Награда за бои</th>" : ""}${cfg.rewardWins > 0 ? "<th>Награда за победы</th>" : ""}</tr></thead>
                <tbody>${weeks.map((w) => `<tr>
                  <td class="nm">${esc(w.label)}</td>
                  <td class="num">${w.matches}</td>
                  <td class="num">${w.own}</td>
                  <td class="num">${w.equal}</td>
                  <td class="num" style="color:var(--good)">${w.wins}</td>
                  <td class="num" style="color:var(--bad)">${w.losses}</td>
                  ${cfg.rewardFights > 0 ? `<td class="num">${w.matches} / ${cfg.rewardFights}${w.matches >= cfg.rewardFights ? " ✓" : ""}</td>` : ""}
                  ${cfg.rewardWins > 0 ? `<td class="num">${w.wins} / ${cfg.rewardWins}${w.wins >= cfg.rewardWins ? " ✓" : ""}</td>` : ""}
                </tr>`).join("")}</tbody>
              </table></div>
              <div class="muted arena-matrix-note">Победы/поражения считаются по выбранной команде, а если она не указана — по команде наблюдателя. Пороги наград настраиваются в «Периоды и награды…».</div>
            </div></div>`
          : "";

        const body = visible.length
          ? visible.map(({ m, mi }) => matchCard(m, mi)).join("")
          : `<div class="card"><div class="hd"><span class="t">${matches.length ? "По фильтру боёв нет" : "Боёв Арены Авроры пока нет"}</span></div><div class="bd muted">${matches.length ? "Измените команду, период или тип шмота." : "В расшифрованных записях не найдено пакетов старта/итогов арены. Запишите бой и переразберите запись."}</div></div>`;

        const statusOverview = arenaStatusOverviewHtml(visible);
        content.innerHTML = `${tiles}${charHtml}${savedTeamsHtml}${teamHtml}${statusOverview}${periodHtml}${weekHtml}<div class="arena-list">${body}</div>`;
      };

      bindArenaClicks(content, matches);

      teamInput.addEventListener("input", () => {
        cfg.team = teamInput.value;
        saveConfig(cfg);
        draw();
      });
      charInput.addEventListener("input", () => {
        cfg.character = charInput.value;
        saveConfig(cfg);
        draw();
      });
      teamInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addTeam();
        }
      });
      root.querySelector("#arena-team-add")?.addEventListener("click", addTeam);
      teamBar.addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        const pick = target.closest<HTMLElement>("[data-team-pick]");
        if (pick) {
          pickTeam(pick.dataset.teamPick || "");
          return;
        }
        const del = target.closest<HTMLElement>("[data-team-del]");
        if (del) removeTeam(del.dataset.teamDel || "");
      });
      periodSelect.addEventListener("change", () => {
        state.period = periodSelect.value as PeriodKind | "all";
        cfg.period = state.period;
        saveConfig(cfg);
        draw();
      });
      gearSelect.addEventListener("change", () => {
        state.gear = gearSelect.value as GearKind | "all";
        cfg.gear = state.gear;
        saveConfig(cfg);
        draw();
      });
      const openConfig = () => openArenaConfigDialog(cfg, () => {
        teamInput.value = cfg.team;
        if (state.period !== "all" && !cfg.periods.some((p) => p.kind === state.period)) {
          state.period = "all";
          cfg.period = "all";
          saveConfig(cfg);
          periodSelect.value = "all";
        }
        draw();
      });
      root.querySelector("#arena-reset-filters")?.addEventListener("click", () => {
        cfg.team = "";
        cfg.character = "";
        cfg.period = "all";
        cfg.gear = "all";
        state.period = "all";
        state.gear = "all";
        teamInput.value = "";
        charInput.value = "";
        periodSelect.value = "all";
        gearSelect.value = "all";
        saveConfig(cfg);
        draw();
      });
      root.querySelector("#arena-periods-btn")?.addEventListener("click", openConfig);
      content.addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        if (target.closest("[data-open-periods]")) {
          openConfig();
          return;
        }
        const pick = target.closest<HTMLElement>("[data-team-pick]");
        if (pick) {
          pickTeam(pick.dataset.teamPick || "");
          return;
        }
        const del = target.closest<HTMLElement>("[data-team-del]");
        if (del) {
          removeTeam(del.dataset.teamDel || "");
          return;
        }
        const openBtn = target.closest<HTMLElement>("[data-arena-open]");
        if (openBtn) {
          const mi = Number(openBtn.dataset.arenaOpen);
          const m = matches[mi];
          if (m) openMatchModal(m, mi, matches);
          return;
        }
        const htmlBtn = target.closest<HTMLElement>("[data-arena-export-html]");
        if (htmlBtn) {
          const m = matches[Number(htmlBtn.dataset.arenaExportHtml)];
          if (m) void exportArenaReport([m], matchExportTitle(m), false);
          return;
        }
        const pdfBtn = target.closest<HTMLElement>("[data-arena-export-pdf]");
        if (pdfBtn) {
          const m = matches[Number(pdfBtn.dataset.arenaExportPdf)];
          if (m) void exportArenaReport([m], matchExportTitle(m), true);
        }
      });
      root.querySelector("#arena-export-html")?.addEventListener("click", () => {
        void exportArenaReport(matches, "Арена — весь разбор", false);
      });
      root.querySelector("#arena-export-pdf")?.addEventListener("click", () => {
        void exportArenaReport(matches, "Арена — весь разбор", true);
      });
      const exportSelection = (pdf: boolean) => {
        if (!currentVisible.length) {
          alert("По текущим фильтрам нет боёв для выгрузки.");
          return;
        }
        void exportArenaReport(currentVisible, selectionTitle(), pdf);
      };
      root.querySelector("#arena-export-filter-html")?.addEventListener("click", () => exportSelection(false));
      root.querySelector("#arena-export-filter-pdf")?.addEventListener("click", () => exportSelection(true));
      root.querySelector("#arena-export-filter-csv")?.addEventListener("click", () => {
        if (!currentVisible.length) {
          alert("По текущим фильтрам нет боёв для выгрузки.");
          return;
        }
        const title = selectionTitle();
        void exportCsv(arenaSummaryCsv(currentVisible, cfg, title), fileStem(title));
      });

      draw();

      // Живое обновление: пока идёт запись, декодер сразу пишет потоки в
      // `расшифровка\`, а страница подтягивает завершённые бои без перезахода.
      let liveWasRunning = false;
      let liveBusy = false;
      let liveTimer: number | undefined;
      const matchDigest = (list: ArenaMatch[]) =>
        list
          .map((m) => `${m.session}|${m.stream}|${m.status}|${m.started_at ?? ""}|${m.duration}|${m.hits}|${m.score.join(":")}|${m.team_damage.join(":")}`)
          .join("\n");
      const updateLiveChip = (st: CaptureStatus) => {
        const el = root.querySelector<HTMLElement>("#arena-live-status");
        if (!el) return;
        if (st.running) {
          el.style.display = "";
          el.className = "chip good";
          el.textContent = `● запись идёт · live · расшифровано ${st.decoded_packets ?? 0} пакетов`;
          el.title = "Во время записи расшифрованные потоки пишутся сразу; завершённые бои подгружаются автоматически";
        } else {
          el.style.display = "none";
        }
      };
      const refreshMatches = async (force = false) => {
        if (!root.isConnected || liveBusy) return;
        liveBusy = true;
        try {
          const st = await captureStatus();
          updateLiveChip(st);
          if (st.running || liveWasRunning || force) {
            const freshReport = await arenaReport();
            const fresh = sortMatchesNewestFirst(freshReport.matches ?? []);
            if (force || matchDigest(fresh) !== matchDigest(matches)) {
              matches.splice(0, matches.length, ...fresh);
              const teamList = root.querySelector<HTMLDataListElement>("#arena-teams");
              if (teamList) {
                teamList.innerHTML = uniqueTeams(matches).map((t) => `<option value="${esc(t)}"></option>`).join("");
              }
              const charList = root.querySelector<HTMLDataListElement>("#arena-chars");
              if (charList) {
                charList.innerHTML = uniqueCharacters(matches).map((n) => `<option value="${esc(n)}"></option>`).join("");
              }
              draw();
            }
          }
          liveWasRunning = st.running;
        } catch {
          // Автообновление не должно мешать работе страницы.
        } finally {
          liveBusy = false;
        }
      };
      root.querySelector("#arena-refresh")?.addEventListener("click", () => void refreshMatches(true));
      liveTimer = window.setInterval(() => {
        if (!root.isConnected) {
          if (liveTimer) window.clearInterval(liveTimer);
          liveTimer = undefined;
          return;
        }
        void refreshMatches(false);
      }, 3000);
      void refreshMatches(false);
    },
  };
}
