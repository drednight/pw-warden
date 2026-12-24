/** «Арена · Live»: компактная live-сводка боёв Арены Авроры. */
import type { ArenaMatch, ArenaPlayer, PageResult } from "../types";
import { arenaReport, captureStatus } from "../api";
import { esc, mskTime, num } from "../util";

function kdText(p: ArenaPlayer): string {
  if (p.deaths > 0) return (p.kills / p.deaths).toFixed(2);
  return p.kills > 0 ? "∞" : "0.00";
}

/** Изменение личного рейтинга по предыдущему бою того же персонажа. */
function ratingDeltas(matches: ArenaMatch[]): Map<number, Map<number, number>> {
  const order = matches
    .map((m, i) => ({ m, i }))
    .filter((x) => x.m.status === "finished")
    .sort((a, b) => (a.m.started_at ?? 0) - (b.m.started_at ?? 0));
  const last = new Map<string, number>();
  const out = new Map<number, Map<number, number>>();
  for (const { m, i } of order) {
    const deltas = new Map<number, number>();
    m.participants.forEach((p, pi) => {
      const prev = last.get(p.name);
      if (prev !== undefined && prev > 0 && p.rating > 0) deltas.set(pi, p.rating - prev);
      if (p.rating > 0) last.set(p.name, p.rating);
    });
    out.set(i, deltas);
  }
  return out;
}

function deltaText(v: number | undefined): string {
  if (v === undefined) return "—";
  if (v > 0) return `+${v}`;
  return String(v);
}

function matchHtml(m: ArenaMatch, deltas: Map<number, number> | undefined): string {
  const teams = m.teams ?? [];
  const local = m.local_team === 1 || m.local_team === 2 ? m.local_team : 0;
  const mySide = local || 1;
  const oppSide = mySide === 1 ? 2 : 1;
  const myTeam = teams[mySide - 1] || (local ? "Твоя команда" : "Команда 1");
  const oppTeam = teams[oppSide - 1] || (local ? "Противник" : "Команда 2");
  const winnerText = local && m.winner
    ? (m.winner === local ? `<span class="chip good">Победа</span>` : `<span class="chip bad">Поражение</span>`)
    : m.winner && teams[m.winner - 1]
      ? `<span class="chip">Победила ${esc(teams[m.winner - 1])}</span>`
      : `<span class="chip warn">итог неизвестен</span>`;
  const score = m.score ?? [0, 0];
  const scoreText = local
    ? `${score[mySide - 1] ?? 0} : ${score[oppSide - 1] ?? 0}`
    : `${score[0] ?? 0} : ${score[1] ?? 0}`;
  const teamDelta = m.team_rating_delta ?? [0, 0];
  const teamRating = m.team_rating ?? [0, 0];
  const parts = m.participants
    .map((p, pi) => ({ p, pi }))
    .sort((a, b) => {
      const sa = a.p.side === mySide ? 0 : 1;
      const sb = b.p.side === mySide ? 0 : 1;
      return sa - sb || a.p.name.localeCompare(b.p.name);
    });
  const rows = parts
    .map(({ p, pi }) => {
      const sideName = p.side === mySide
        ? (local ? "Твоя" : "Команда 1")
        : (local ? "Противник" : "Команда 2");
      return `<tr class="${p.local ? "arena-local" : ""}">
        <td class="cl">${esc(sideName)}</td>
        <td class="nm">${esc(p.name)}</td>
        <td class="num">${p.kills} / ${p.deaths}</td>
        <td class="num">${esc(kdText(p))}</td>
        <td class="num">${num(p.rating)}</td>
        <td class="num">${esc(deltaText(deltas?.get(pi)))}</td>
      </tr>`;
    })
    .join("");
  const when = m.started_at ? `${mskTime(Math.trunc(m.started_at))} МСК` : m.session;
  return `<div class="card arena-live-card">
    <div class="hd">
      <span class="t">${esc(myTeam)} <span class="muted">против</span> ${esc(oppTeam)}</span>
      <span class="right">${winnerText}<span class="chip">${esc(when)}</span></span>
    </div>
    <div class="bd">
      <div class="arena-live-line">
        <span>Счёт: <b>${scoreText}</b></span>
        <span>Рейтинг команды: <b>${num(teamRating[mySide - 1] ?? 0)}</b> (${esc(deltaText(teamDelta[mySide - 1]))}) — <b>${num(teamRating[oppSide - 1] ?? 0)}</b> (${esc(deltaText(teamDelta[oppSide - 1]))})</span>
        ${m.duration ? `<span class="muted">длительность ${Math.round(m.duration)} с</span>` : ""}
      </div>
      ${parts.length ? `<div class="arena-scroll"><table class="gvg-table arena-table">
        <thead><tr><th>Команда</th><th>Персонаж</th><th>У / С</th><th>K/D</th><th>Рейтинг</th><th>Δ рейтинга</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : `<div class="muted">Участники не распознаны.</div>`}
    </div>
  </div>`;
}

function listHtml(matches: ArenaMatch[], deltas: Map<number, Map<number, number>>): string {
  const finished = matches
    .map((m, i) => ({ m, i }))
    .filter((x) => x.m.status === "finished")
    .slice(0, 20);
  if (!finished.length) {
    return `<div class="card"><div class="hd"><span class="t">Боёв пока нет</span></div>
      <div class="bd muted">Завершённые бои Арены появятся здесь автоматически во время записи.</div></div>`;
  }
  return finished.map(({ m, i }) => matchHtml(m, deltas.get(i))).join("");
}

export async function renderArenaLive(): Promise<PageResult> {
  const initial = await arenaReport().catch(() => null);
  let matches = initial?.matches ?? [];
  let deltas = ratingDeltas(matches);
  return {
    html: `
      <div class="title-row"><h1>Арена · Live</h1>
        <span class="sub">компактно: команды, победа, счёт, рейтинг и K/D</span>
        <span class="chip good" id="arena-live2-status" style="display:none"></span>
        <span style="flex:1"></span>
        <button class="btn sm" id="arena-live2-refresh" title="Перечитать бои из записей">⟳ Обновить</button>
      </div>
      <div id="arena-live2-list">${listHtml(matches, deltas)}</div>`,
    mount: (root) => {
      const list = root.querySelector<HTMLElement>("#arena-live2-list")!;
      const chip = root.querySelector<HTMLElement>("#arena-live2-status")!;
      const draw = () => {
        deltas = ratingDeltas(matches);
        list.innerHTML = listHtml(matches, deltas);
      };
      const updateChip = (running: boolean, decoded: number) => {
        if (running) {
          chip.style.display = "";
          chip.className = "chip good";
          chip.textContent = `● запись идёт · live · расшифровано ${decoded} пакетов`;
        } else {
          chip.style.display = "none";
        }
      };
      let wasRunning = false;
      let busy = false;
      let timer: number | undefined;
      const refresh = async (force = false) => {
        if (!root.isConnected || busy) return;
        busy = true;
        try {
          const st = await captureStatus();
          updateChip(st.running, st.decoded_packets ?? 0);
          if (st.running || wasRunning || force) {
            const report = await arenaReport();
            const fresh = report.matches ?? [];
            const digest = (list0: ArenaMatch[]) =>
              list0.map((m) => `${m.session}|${m.stream}|${m.status}|${m.started_at ?? ""}|${m.score.join(":")}|${m.team_rating_delta.join(":")}`).join("\n");
            if (force || digest(fresh) !== digest(matches)) {
              matches = fresh;
              draw();
            }
          }
          wasRunning = st.running;
        } catch {
          // обновление не должно ломать страницу
        } finally {
          busy = false;
        }
      };
      root.querySelector("#arena-live2-refresh")?.addEventListener("click", () => void refresh(true));
      timer = window.setInterval(() => {
        if (!root.isConnected) {
          if (timer) window.clearInterval(timer);
          timer = undefined;
          return;
        }
        void refresh(false);
      }, 3000);
      void refresh(false);
    },
  };
}
