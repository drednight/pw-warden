/** «Арена»: бои «Арены Авроры» — команды, счёт, участники, кланы и урон. */
import { arenaReport } from "../api";
import type { ArenaMatch, ArenaPlayer, ArenaReport, ArenaSkillDamage, PageResult } from "../types";
import { esc, num } from "../util";

function deltaText(v: number): string {
  return `${v > 0 ? "+" : ""}${num(v)}`;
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

function playerRow(p: ArenaPlayer, idx: number): string {
  return `<tr class="${p.local ? "arena-local" : ""} arena-pick" data-arena-pick="${idx}" style="cursor:pointer" title="Нажмите, чтобы увидеть урон по целям и навыкам">
    <td class="nm">${esc(p.name)}${p.local ? ` <span class="tag">вы</span>` : ""}</td>
    <td class="cl">${esc(p.clan || "—")}</td>
    <td class="cl">${esc(p.class || "—")}</td>
    <td>${p.kills} / ${p.deaths}</td>
    <td class="num">${num(p.rating)}</td>
    <td>${num(p.wins)} / ${num(p.games)}</td>
    <td class="num" title="${p.local ? "Итог из пакета результата: сервер не присылает наблюдателю собственные удары" : "Записанный в логе урон по игрокам; без ударов по наблюдателю"}">${num(p.damage_out)}</td>
    <td class="num" title="${p.local ? "Итог из пакета результата по наблюдателю" : "Записанный в логе полученный урон; без урона от наблюдателя"}">${num(p.damage_in)}</td>
  </tr>`;
}

function teamPanel(m: ArenaMatch, side: number): string {
  const players = m.participants
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.side === side);
  const name = m.teams[side - 1] ?? `Команда ${side}`;
  const won = m.status === "finished" && m.winner === side;
  return `<div class="arena-part">
    <div class="arena-part-hd"><b>${esc(name)}</b>${won ? ` <span class="tag">победа</span>` : ""}</div>
    <div class="arena-scroll"><table class="gvg-table arena-table">
      <thead><tr>
        <th>Игрок</th><th>Клан</th><th>Класс</th><th>У / С</th><th>Рейтинг</th><th>Поб. / Бои</th><th>Урон</th><th>Получено</th>
      </tr></thead>
      <tbody>${players.length ? players.map((x) => playerRow(x.p, x.i)).join("") : `<tr><td colspan="8" class="muted">нет участников</td></tr>`}</tbody>
    </table></div>
  </div>`;
}

function matrixHtml(m: ArenaMatch): string {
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
  return `<details class="arena-details" open>
    <summary>Урон игроков друг по другу · связей ${m.damage.length}</summary>
    <div class="arena-matrix-wrap"><table class="arena-matrix">
      <thead><tr><th>Атакующий ↓ / цель →</th>${head}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="muted arena-matrix-note">Вся собранная информация по урону: удары между игроками — из маркеров потока, строка и столбец наблюдателя — из команд 142/144 (часть автоатак может не входить; итог — в таблице участников из пакета 446). Нажмите на игрока в верхней таблице, чтобы увидеть его урон по целям и навыкам.</div>
  </details>`;
}

interface DamageRow {
  key: string;
  name: string;
  damage: number;
  hits: number;
  skills: ArenaSkillDamage[];
}

function damageRows(
  m: ArenaMatch,
  idx: number,
  direction: "out" | "in",
): DamageRow[] {
  const rows = new Map<string, DamageRow>();
  for (const d of m.damage) {
    if (direction === "out" ? d.attacker !== idx : d.target !== idx) continue;
    const otherIdx = direction === "out" ? d.target : d.attacker;
    const other = m.participants[otherIdx];
    if (!other) continue;
    const key = `p:${otherIdx}`;
    const e = rows.get(key) ?? { key, name: other.name, damage: 0, hits: 0, skills: [] };
    e.damage += d.damage;
    e.hits += d.hits;
    e.skills.push(...(d.skills ?? []));
    rows.set(key, e);
  }
  const selected = m.participants[idx];
  if (selected?.local) {
    const extra = direction === "out" ? m.observer_out ?? [] : m.observer_in ?? [];
    for (const r of extra) {
      if (r.idx != null) continue;
      const key = `id:${r.id}`;
      const e = rows.get(key) ?? { key, name: r.name || `#${r.id}`, damage: 0, hits: 0, skills: [] };
      e.damage += r.damage;
      e.hits += r.hits;
      e.skills.push(...(r.skills ?? []));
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
  return combineSkills(skills)
    .map((s) => `${esc(s.name || `#${s.skill}`)} — ${num(s.damage)}${s.hits > 1 ? ` (${s.hits})` : ""}`)
    .join(", ");
}

function damageTable(title: string, rows: DamageRow[]): string {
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

function selectedDamagePanel(m: ArenaMatch, idx: number): string {
  const p = m.participants[idx];
  if (!p) return "";
  const out = damageRows(m, idx, "out");
  const inc = damageRows(m, idx, "in");
  const note = p.local
    ? `<div class="muted arena-matrix-note">Для наблюдателя — детализация из команд 142/144; итоговый урон в верхней таблице из пакета 446 и может немного отличаться (часть автоатак в 142/144 не входит).</div>`
    : "";
  return `<div class="arena-obs">
    <div class="arena-obs-title">Урон выбранного персонажа: <b>${esc(p.name)}</b></div>
    <div class="arena-parts">
      ${damageTable(`${p.name} бил по целям`, out)}
      ${damageTable(`По ${p.name} били`, inc)}
    </div>
    ${note}
  </div>`;
}

function matchCard(m: ArenaMatch, mi: number): string {
  const team1 = m.teams[0] || "Команда 1";
  const team2 = m.teams[1] || "Команда 2";
  const title = m.status === "finished"
    ? `${esc(team1)} <span class="muted">vs</span> ${esc(team2)}`
    : `${esc(team1)} <span class="muted">vs</span> ${esc(team2)}`;
  const chips = `<span class="chip">${esc(m.session)} · поток ${m.stream}</span> ${resultChip(m)}`;
  if (m.status !== "finished") {
    return `<div class="card arena-match" data-arena-match="${mi}">
      <div class="hd"><span class="t">${title}</span><span class="right">${chips}</span></div>
      <div class="bd"><div class="muted">${esc(m.note || "Бой начат, но итоговый пакет не записан.")}</div></div>
    </div>`;
  }
  const s1 = m.score[0] ?? 0;
  const s2 = m.score[1] ?? 0;
  const d1 = m.deaths[0] ?? 0;
  const d2 = m.deaths[1] ?? 0;
  const noFight = !m.damage.length && m.hits === 0 && m.team_damage.every((x) => x === 0);
  const summary = `<div class="arena-summary">
    <div class="arena-score" title="Счёт по убийствам">${s1} : ${s2}</div>
    <div class="arena-score-sub">убийства · смерти ${d1} : ${d2}</div>
    <div class="arena-teamstats">
      <span>Урон по игрокам: <b>${num(m.team_damage[0] ?? 0)}</b> — <b>${num(m.team_damage[1] ?? 0)}</b></span>
      <span>Рейтинг команд: <b>${num(m.team_rating[0] ?? 0)}</b> (${deltaText(m.team_rating_delta[0] ?? 0)}) — <b>${num(m.team_rating[1] ?? 0)}</b> (${deltaText(m.team_rating_delta[1] ?? 0)})</span>
      <span>Боёв команд: <b>${num(m.team_games[0] ?? 0)}</b> — <b>${num(m.team_games[1] ?? 0)}</b></span>
    </div>
  </div>`;
  const localNote = m.local_out != null || m.local_in != null
    ? `<div class="arena-localnote">Наблюдатель: нанесено <b>${num(m.local_out ?? 0)}</b>, получено <b>${num(m.local_in ?? 0)}</b> (итог из пакета 446).</div>`
    : "";
  const note = m.note ? `<div class="muted arena-note">${esc(m.note)}</div>` : "";
  return `<div class="card arena-match" data-arena-match="${mi}">
    <div class="hd"><span class="t">${title}</span><span class="right">${chips}</span></div>
    <div class="bd">
      ${summary}
      ${noFight ? `<div class="chip warn arena-noFight">бой без урона — соперник не появился / вышел</div>` : ""}
      <div class="arena-parts">${teamPanel(m, 1)}${teamPanel(m, 2)}</div>
      ${localNote}
      <div class="muted arena-pick-hint">Нажмите на игрока в таблице выше — появится его урон по целям и навыкам.</div>
      <div class="arena-detail" data-arena-detail></div>
      ${matrixHtml(m)}
      ${note}
    </div>
  </div>`;
}

export async function renderArena(): Promise<PageResult> {
  const report: ArenaReport = await arenaReport();
  const matches = report.matches ?? [];
  const finished = matches.filter((m) => m.status === "finished");
  const withFight = finished.filter((m) => m.damage.length > 0 || m.team_damage.some((x) => x > 0));
  const wins = finished.filter((m) => m.local_team && m.winner && m.local_team === m.winner).length;
  const losses = finished.filter((m) => m.local_team && m.winner && m.local_team !== m.winner).length;
  const totalDamage = finished.reduce((s, m) => s + (m.team_damage[0] ?? 0) + (m.team_damage[1] ?? 0), 0);
  const sessions = new Set(matches.map((m) => m.session_path)).size;
  const tiles = `
    <div class="tiles">
      <div class="tile"><div class="k">Боёв</div><div class="v">${finished.length}</div><div class="s">с уроном ${withFight.length} · без боя ${finished.length - withFight.length}</div></div>
      <div class="tile g"><div class="k">Победы / поражения</div><div class="v">${wins} / ${losses}</div><div class="s">по записям с наблюдателем</div></div>
      <div class="tile t"><div class="k">Урон по игрокам</div><div class="v">${num(totalDamage)}</div><div class="s">суммарно в завершённых боях</div></div>
      <div class="tile"><div class="k">Записей с ареной</div><div class="v">${sessions}</div><div class="s">расшифрованные потоки</div></div>
    </div>`;
  const body = matches.length
    ? matches.map((m, mi) => matchCard(m, mi)).join("")
    : `<div class="card"><div class="hd"><span class="t">Боёв Арены Авроры пока нет</span></div><div class="bd muted">В расшифрованных записях не найдено пакетов старта/итогов арены. Запишите бой и переразберите запись.</div></div>`;
  return {
    html: `
      <div class="title-row"><h1>Арена</h1><span class="sub">Арена Авроры · бои по записям · команды, кланы, урон</span></div>
      ${tiles}
      <div class="arena-list">${body}</div>
      <div class="muted arena-foot">${esc(report.note ?? "")}</div>`,
    mount: (root) => {
      const list = root.querySelector<HTMLElement>(".arena-list");
      list?.addEventListener("click", (e) => {
        const tr = (e.target as HTMLElement).closest<HTMLElement>("[data-arena-pick]");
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
      });
    },
  };
}
