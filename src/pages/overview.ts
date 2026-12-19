/** «Обзор»: живая сводка по записям, базе, ГВГ и состоянию приложения. */
import type { GvgEventRef, PageResult } from "../types";
import { arenaReport, characters, dbStats, decodeProgress, diskStats, guilds, gvgEvents, liveStatus, recentChat, recordings } from "../api";
import { bytes, esc, mskTime, num } from "../util";
import { eventHeading } from "./gvg-chronicle-core";

const TILE_KEYS = ["recordings", "characters", "guilds", "gvg", "database", "decode"] as const;

function tile(root: HTMLElement, key: (typeof TILE_KEYS)[number], value: string, sub: string): void {
  const el = root.querySelector<HTMLElement>(`[data-tile="${key}"]`);
  if (!el) return;
  const v = el.querySelector<HTMLElement>("[data-v]");
  const s = el.querySelector<HTMLElement>("[data-s]");
  if (v) v.textContent = value;
  if (s) s.textContent = sub;
}

function route(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>("[data-go]").forEach((el) => {
    el.onclick = () => {
      location.hash = `#${el.dataset.go}`;
    };
  });
}

function recStatus(r: { decoded: boolean; error?: string; busy?: boolean; incoming?: boolean; excluded?: boolean }): string {
  if (r.error) return `<span class="chip bad">ошибка</span>`;
  if (r.busy) return `<span class="chip warn">пишется</span>`;
  if (r.excluded) return `<span class="chip">исключена</span>`;
  if (r.decoded) return `<span class="chip good">расшифрована</span>`;
  if (r.incoming) return `<span class="chip warn">прислана</span>`;
  return `<span class="chip">без разбора</span>`;
}

function recRow(r: { name: string; size: number; started?: number; tables: string[]; decoded: boolean; error?: string; busy?: boolean; incoming?: boolean; excluded?: boolean }): string {
  const when = r.started ? `${mskTime(r.started)} МСК` : "время неизвестно";
  return `<div class="dash-row" data-go="summary">
    <span class="dash-row-ic">▧</span>
    <div class="dash-row-main">
      <div class="dash-row-t">${esc(r.name)}</div>
      <div class="dash-row-s">${esc(when)} · ${bytes(r.size)} · таблиц ${r.tables.length}</div>
    </div>
    ${recStatus(r)}
  </div>`;
}

function eventRow(e: GvgEventRef): string {
  return `<div class="dash-row" data-go="gvg">
    <span class="dash-row-ic">♞</span>
    <div class="dash-row-main">
      <div class="dash-row-t">${esc(eventHeading(e))}</div>
      <div class="dash-row-s">источников ${e.sessions.length} · смертей ${num(e.deaths)}</div>
    </div>
    <span class="chip">${e.sessions.length}</span>
  </div>`;
}

async function loadOverview(root: HTMLElement): Promise<void> {
  if (!root.isConnected) return;
  const status = root.querySelector<HTMLElement>("[data-dash-status]");
  if (status) status.textContent = "обновляю…";
  const [recs, chars, gs, events, storage, progress, live, dbText, chat] = await Promise.all([
    recordings().catch(() => []),
    characters().catch(() => []),
    guilds().catch(() => []),
    gvgEvents().catch(() => []),
    diskStats().catch(() => null),
    decodeProgress().catch(() => null),
    liveStatus().catch(() => null),
    dbStats().catch(() => ""),
    recentChat(8).catch(() => null),
  ]);
  if (!root.isConnected) return;

  const decoded = recs.filter((r) => r.decoded).length;
  const incoming = recs.filter((r) => r.incoming).length;
  const errors = recs.filter((r) => r.error).length;
  const busy = recs.filter((r) => r.busy).length;
  const excluded = recs.filter((r) => r.excluded).length;
  const sortedEvents = events.slice().sort((a, b) => b.date.localeCompare(a.date));

  const title = root.querySelector<HTMLElement>("[data-hero-title]");
  const sub = root.querySelector<HTMLElement>("[data-hero-sub]");
  const chips = root.querySelector<HTMLElement>("[data-hero-chips]");
  if (title) title.textContent = progress?.running ? "Идёт расшифровка" : "Готов к работе";
  if (sub) {
    sub.textContent = `${recs.length} записей · ${chars.length} персонажей · ${gs.length} гильдий · ${sortedEvents.length} событий ГВГ`;
  }
  if (chips) {
    chips.innerHTML = [
      live ? `<span class="chip good">● живая ссылка</span>` : `<span class="chip">локальный режим</span>`,
      errors ? `<span class="chip bad">ошибок ${errors}</span>` : `<span class="chip good">ошибок нет</span>`,
      busy ? `<span class="chip warn">входящие обрабатываются</span>` : "",
      progress?.running ? `<span class="chip warn">расшифровка · ${esc(progress.name || "")}</span>` : "",
    ]
      .filter(Boolean)
      .join("");
  }

  tile(root, "recordings", String(recs.length), `${decoded} расшифровано · ${incoming} прислано`);
  tile(root, "characters", String(chars.length), "в базе");
  tile(root, "guilds", String(gs.length), "с именами и событиями");
  tile(root, "gvg", String(sortedEvents.length), sortedEvents[0] ? `последнее: ${sortedEvents[0].date}` : "событий пока нет");
  tile(root, "database", storage ? bytes(storage.database) : "…", storage ? `всего на диске ${bytes(storage.total)}` : "считаю размер…");
  tile(
    root,
    "decode",
    progress?.running ? "идёт" : "готово",
    progress ? `очередь ${progress.queued ?? 0}${progress.name ? ` · ${progress.name}` : ""}` : "нет данных",
  );

  const eventsBox = root.querySelector<HTMLElement>("[data-gvg-events]");
  if (eventsBox) {
    eventsBox.innerHTML = sortedEvents.length
      ? sortedEvents.slice(0, 7).map(eventRow).join("")
      : `<div class="dash-empty">Событий ГВГ пока нет: запишите бой или откройте раздел ГВГ.</div>`;
  }

  const recsBox = root.querySelector<HTMLElement>("[data-recs]");
  if (recsBox) {
    const sorted = recs.slice().sort((a, b) => (b.started ?? b.modified ?? 0) - (a.started ?? a.modified ?? 0));
    recsBox.innerHTML = sorted.length
      ? sorted.slice(0, 7).map(recRow).join("")
      : `<div class="dash-empty">Записей нет: начните захват или добавьте pcap в «Присланные».</div>`;
  }

  const activity = root.querySelector<HTMLElement>("[data-activity]");
  const activityCount = root.querySelector<HTMLElement>("[data-activity-count]");
  if (activity) {
    const day = 86_400;
    const now = Date.now() / 1000;
    const days = Array.from({ length: 14 }, (_, k) => {
      const ts = now - (13 - k) * day;
      const d = new Date((ts + 3 * 3600) * 1000);
      return {
        key: d.toISOString().slice(0, 10),
        label: `${d.getUTCDate()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
        n: 0,
      };
    });
    const byDay = new Map(days.map((d) => [d.key, d]));
    for (const r of recs) {
      const ts = r.started ?? r.modified ?? 0;
      if (!ts) continue;
      const key = new Date((ts + 3 * 3600) * 1000).toISOString().slice(0, 10);
      const d = byDay.get(key);
      if (d) d.n += 1;
    }
    const max = Math.max(1, ...days.map((d) => d.n));
    activity.innerHTML = `<div class="dash-bars">${days
      .map(
        (d) =>
          `<div class="dash-bar" style="height:${Math.max(3, Math.round((d.n / max) * 66))}px" title="${d.key}: ${d.n} записей"></div>`,
      )
      .join("")}</div>
      <div class="dash-bar-labels">${days.map((d, i) => `<span>${i % 2 === 0 ? d.label : ""}</span>`).join("")}</div>`;
    if (activityCount) activityCount.textContent = `${days.reduce((n, d) => n + d.n, 0)} записей`;
  }

  const chatBox = root.querySelector<HTMLElement>("[data-chat]");
  if (chatBox) {
    chatBox.innerHTML =
      chat && chat.rows.length
        ? chat.rows
            .map((r) => {
              const text = (r[4] || "")
                .replace(/\ue000<[^>]*>/g, "")
                .replace(/\ue001<[^>]*>/g, "");
              const short = text.length > 150 ? text.slice(0, 150) + "…" : text;
              return `<div class="dash-row"><span class="dash-row-ic">✉</span><div class="dash-row-main"><div class="dash-row-t">${esc(r[3] || "система")}: ${esc(short)}</div><div class="dash-row-s">${esc(r[0])} · канал ${esc(r[2])} · ${esc(r[1])} с</div></div></div>`;
            })
            .join("")
        : `<div class="dash-empty">Сообщений в базе нет.</div>`;
  }

  const health = root.querySelector<HTMLElement>("[data-health]");
  if (health) {
    const rows: [string, string][] = [
      ["База", dbText || "нет данных"],
      ["Расшифровка", progress ? `${progress.running ? "идёт" : "готова"} · очередь ${progress.queued ?? 0}` : "нет данных"],
      ["Живая ссылка", live ? live : "выключена"],
      ["Не расшифровано", String(recs.filter((r) => !r.decoded && !r.excluded).length)],
      ["С ошибкой", String(errors)],
      ["Исключено", String(excluded)],
      ["Занято входящими", busy ? "да" : "нет"],
    ];
    if (storage) {
      rows.push(["Диск", `записи ${bytes(storage.own)} · входящие ${bytes(storage.incoming)} · отчёты ${bytes(storage.reports)} · бэкапы ${bytes(storage.backups)}`]);
    }
    health.innerHTML = rows
      .map(([k, v]) => `<div class="dash-health-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`)
      .join("");
  }

  route(root);
  if (status) status.textContent = `обновлено ${mskTime(Date.now() / 1000)} МСК`;
}

async function loadArena(root: HTMLElement): Promise<void> {
  const box = root.querySelector<HTMLElement>("[data-arena]");
  if (!box) return;
  box.innerHTML = `<div class="dash-empty">считаю бои Арены…</div>`;
  try {
    const r = await arenaReport();
    const ms = r.matches
      .filter((m) => m.status === "finished")
      .sort((a, b) => (b.started_at ?? 0) - (a.started_at ?? 0));
    box.innerHTML = ms.length
      ? ms
          .slice(0, 6)
          .map(
            (m) => `<div class="dash-row" data-go="arena">
              <span class="dash-row-ic">⚔</span>
              <div class="dash-row-main">
                <div class="dash-row-t">${esc(m.teams[0] || "Команда 1")} vs ${esc(m.teams[1] || "Команда 2")}</div>
                <div class="dash-row-s">${m.started_at ? esc(mskTime(m.started_at)) + " МСК · " : ""}${m.score[0]}:${m.score[1]}${m.duration ? ` · ${Math.round(m.duration)} с` : ""}</div>
              </div>
              <span class="chip">${m.winner ? `победа ${m.winner}` : "без итога"}</span>
            </div>`,
          )
          .join("")
      : `<div class="dash-empty">Боёв Арены пока нет.</div>`;
    route(root);
  } catch {
    box.innerHTML = `<div class="dash-empty">Не удалось прочитать Арену.</div>`;
  }
}

export function renderOverview(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Обзор</h1><span class="sub">всё, что уже распознано, в одном месте</span><span style="flex:1"></span><span class="muted" style="font-size:11px" data-dash-status>загружаю…</span><button class="btn sm" data-refresh>Обновить</button></div>
      <div class="dash-hero">
        <div>
          <div class="dash-kicker">PW WARDEN · ЦЕНТР ДАННЫХ</div>
          <div class="dash-title" data-hero-title>Готов к работе</div>
          <div class="dash-sub" data-hero-sub>Собираю состояние записей и базы…</div>
          <div class="dash-chips" data-hero-chips></div>
        </div>
        <div class="dash-hero-actions">
          <button class="btn pri" data-go="capture">◉ Начать захват</button>
          <button class="btn" data-go="decode">✧ Расшифровать</button>
          <button class="btn" data-go="gvg">♞ Открыть ГВГ</button>
        </div>
      </div>
      <div class="tiles">
        <div class="tile" data-tile="recordings"><div class="k">Записи</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
        <div class="tile g" data-tile="characters"><div class="k">Персонажи</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
        <div class="tile t" data-tile="guilds"><div class="k">Гильдии</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
        <div class="tile w" data-tile="gvg"><div class="k">События ГВГ</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
        <div class="tile" data-tile="database"><div class="k">База</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
        <div class="tile" data-tile="decode"><div class="k">Расшифровка</div><div class="v" data-v>…</div><div class="s" data-s></div></div>
      </div>
      <div class="dash-cols">
        <div class="dash-col">
          <div class="card"><div class="hd"><span class="t">Последние события ГВГ</span><span class="right"><button class="btn sm" data-go="gvg">Все →</button></span></div><div class="bd" data-gvg-events><div class="dash-empty">загрузка…</div></div></div>
          <div class="card"><div class="hd"><span class="t">Записи</span><span class="right"><button class="btn sm" data-go="summary">Открыть →</button></span></div><div class="bd" data-recs><div class="dash-empty">загрузка…</div></div></div>
        </div>
        <div class="dash-col">
          <div class="card"><div class="hd"><span class="t">Активность · 14 дней</span><span class="right"><span class="chip" data-activity-count>…</span></span></div><div class="bd"><div data-activity><div class="dash-empty">загрузка…</div></div></div></div>
          <div class="card"><div class="hd"><span class="t">Состояние</span><span class="right"><span class="chip">локальные данные</span></span></div><div class="bd"><div class="dash-health" data-health><div class="dash-empty">загрузка…</div></div></div></div>
          <div class="card"><div class="hd"><span class="t">Быстрый переход</span></div><div class="bd dash-links">
            <button class="dash-link" data-go="capture"><span class="ic">◉</span>Захват</button>
            <button class="dash-link" data-go="decode"><span class="ic">✧</span>Расшифровка</button>
            <button class="dash-link" data-go="summary"><span class="ic">▧</span>Разборы</button>
            <button class="dash-link" data-go="gvg"><span class="ic">♞</span>ГВГ</button>
            <button class="dash-link" data-go="arena"><span class="ic">⚔</span>Арена</button>
            <button class="dash-link" data-go="base"><span class="ic">◈</span>База</button>
            <button class="dash-link" data-go="chat"><span class="ic">✉</span>Чат</button>
            <button class="dash-link" data-go="merit"><span class="ic">★</span>Доблесть</button>
            <button class="dash-link" data-go="assets"><span class="ic">▦</span>Ресурсы</button>
            <button class="dash-link" data-go="settings"><span class="ic">⚙</span>Настройки</button>
          </div></div>
        </div>
      </div>
      <div class="dash-cols">
        <div class="dash-col">
          <div class="card"><div class="hd"><span class="t">Последние сообщения</span><span class="right"><button class="btn sm" data-go="chat">Чат →</button></span></div><div class="bd" data-chat><div class="dash-empty">загрузка…</div></div></div>
        </div>
        <div class="dash-col">
          <div class="card"><div class="hd"><span class="t">Арена</span><span class="right"><button class="btn sm" data-go="arena">Открыть →</button></span></div><div class="bd" data-arena><button class="btn sm" data-arena-load>Показать последние бои</button></div></div>
        </div>
      </div>`,
    mount: (root) => {
      route(root);
      root.querySelector<HTMLElement>("[data-refresh]")?.addEventListener("click", () => void loadOverview(root));
      root.querySelector<HTMLElement>("[data-arena-load]")?.addEventListener("click", () => void loadArena(root));
      void loadOverview(root);
    },
  };
}
