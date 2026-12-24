/** «База»: персонажи, гильдии и мой клан; карточка объекта с вкладками. */
import { characters, deleteCharacter, deleteGuild, deleteHiddenEntity, guilds, hiddenEntities, myClan, playerLines, recordings, restoreEntity, saveCharacter, saveGuild, saveMyClan } from "../api";
import { mountGrid } from "../components/grid";
import type { Character, CharacterStats, Guild, PageResult, TableData } from "../types";
import { esc, mskTime } from "../util";

const CARD_TABS = ["Личность", "Снаряжение", "Предметы", "Чат", "Характеристики"] as const;

const CLASS_COLOR: Record<string, string> = {
  Воин: "#f87171", Маг: "#a78bfa", Шаман: "#fb923c", Друид: "#4ade80",
  Оборотень: "#facc15", Убийца: "#f43f5e", Лучник: "#38bdf8", Жрец: "#f0ba62",
  Страж: "#94a3b8", Мистик: "#60beb4", Призрак: "#9ea6b0", Жнец: "#a78bfa",
  Стрелок: "#38bdf8", Паладин: "#f0ba62", Странник: "#4ade80", Бард: "#fb923c",
  "Дух Крови": "#f87171", Гвардеец: "#22d3ee",
};

interface State {
  tab: "chars" | "stats" | "guilds" | "mine" | "hidden";
  sel: number;
  card: number;
  focus: boolean;
  mineName: string;
  mineCount: number;
}

export async function renderBase(): Promise<PageResult> {
  const [chars, guildList, recs] = await Promise.all([characters(), guilds(), recordings().catch(() => [])]);
  const icons = await loadGuildIcons();
  const classIcons = await loadJson<Record<string, string>>("/class_icons.json", {});
  const byId = new Map(chars.map((c) => [c.id, c]));
  // Только персонажи, у которых открывали карточку с характеристиками (cmd 273).
  const statsChars = chars.filter((c) => c.stats);
  const analyzed = recs.filter((r) => r.in_db && !r.excluded);
  const latest = (analyzed.length ? analyzed : recs)
    .slice()
    .sort((a, b) => (b.started || b.modified || 0) - (a.started || a.modified || 0))[0];
  const latestStamp = latest ? latest.started || latest.modified || 0 : 0;
  const latestLabel = latest ? mskTime(latestStamp) || latest.name : "—";
  return {
    html: `
      <div class="title-row"><h1>База</h1><span class="sub">накопленные данные и происхождение значений · последняя запись разбора: ${esc(latestLabel)}${latest?.name && latestLabel !== latest.name ? ` · ${esc(latest.name)}` : ""}</span><span style="flex:1"></span><button data-focus title="Скрыть карточку">⇔ во всю ширину</button></div>
      <div class="tabs"><button data-btab="chars" class="on">Персонажи · ${chars.length}</button><button data-btab="stats">Характеристики · ${statsChars.length}</button><button data-btab="guilds">Гильдии · ${guildList.length}</button><button data-btab="mine">Мой клан</button><button data-btab="hidden">Скрытые</button></div>
      <div class="ws">
        <div class="pane" id="b-pane" style="flex:1;min-width:0"></div>
        <aside class="inspector" id="b-insp"></aside>
      </div>`,
    mount: (root) => {
      const state: State = { tab: "chars", sel: 0, card: 0, focus: false, mineName: "", mineCount: 0 };
      const chats = new Map<number, TableData>();
      const insp = () => root.querySelector<HTMLElement>("#b-insp")!;
      const drawInspector = async () => {
        const el = insp();
        if (state.tab === "chars") {
          const c = chars[state.sel];
          if (!c) { el.innerHTML = ""; return; }
          if (state.card === 2 && !chats.has(c.id)) chats.set(c.id, await playerLines(c.nick));
          el.innerHTML = cardHtml(c, state.card, chats.get(c.id), classIcons, icons);
        } else if (state.tab === "stats") {
          const c = statsChars[state.sel];
          if (!c) {
            el.innerHTML = "";
            return;
          }
          el.innerHTML = `<h3>Характеристики</h3>
            <div class="insp-hd"><div><div class="nm">${esc(c.nick)}</div>
              <div class="sub">${esc(c.cls || "класс неизвестен")}${c.guild ? ` · ${esc(c.guild)}` : ""} · ID ${c.id}</div></div></div>
            ${statsPanelHtml(c.stats)}`;
        } else if (state.tab === "guilds") {
          const g = guildList[state.sel];
          el.innerHTML = g ? guildCard(g, icons, byId) : "";
        } else if (state.tab === "hidden") {
          el.innerHTML = `<h3>Скрытые строки</h3><div class="muted" style="font-size:12px">Строки, убранные из «Базы». Их можно вернуть кнопкой в списке.</div>`;
        } else {
          const gid = guildList.find((g) => g.name === state.mineName)?.id ?? 0;
          el.innerHTML = `<h3>Мой клан</h3>
            <div class="insp-hd"><div class="badge-icon">${gid ? guildIcon(gid, icons) : "◈"}</div>
              <div><div class="nm">${esc(state.mineName || "без названия")}</div>
              <div class="sub">${state.mineCount} участников в списке</div></div></div>
            <div class="muted" style="font-size:12px">Список из clan.csv последней записи.</div>`;
        }
      };
      const draw = async () => {
        root.querySelectorAll<HTMLElement>("[data-btab]").forEach((b) => {
          b.classList.toggle("on", b.dataset.btab === state.tab);
        });
        root.querySelector(".ws")?.classList.toggle("focus", state.focus);
        const pane = root.querySelector<HTMLElement>("#b-pane")!;
        if (state.tab === "chars") {
          pane.innerHTML = `<div data-gridbox="base-chars"></div>`;
          mountGrid(pane, "base-chars",
            ["ID", "Ник", "Класс", "Уровень", "ID клана", "Иконка", "Название клана", "Должность", "Предыдущий ник", "Предыдущий класс", "Предыдущий клан"],
            chars.map((x) => [String(x.id), x.nick, x.cls, x.level, String(x.guild_id || ""), iconCell(x.guild_id, icons), x.guild, x.post, x.prev_nicks.join("; "), x.class_history.join("; "), x.clan_history.join("; ")]),
            {
              selected: state.sel,
              noEdit: [0, 5, 8, 9, 10],
              noFilter: [8, 9, 10],
              defaultWrap: true,
              selectFilters: {
                2: {
                  options: [
                    { label: "Все", value: "" },
                    ...Object.keys(CLASS_COLOR).map((c) => ({ label: c, value: c })),
                    { label: "Класс не определён", value: "__none" },
                  ],
                  match: (cell, v) => (v === "__none" ? !cell.trim() : cell === v),
                },
                5: {
                  options: [
                    { label: "Все", value: "" },
                    { label: "Есть иконка", value: "__yes" },
                    { label: "Нет иконки", value: "__no" },
                  ],
                  match: (cell, v) =>
                    v === "__yes" ? cell.startsWith("\u0001") : v === "__no" ? !cell.startsWith("\u0001") : true,
                },
                7: {
                  options: [
                    { label: "Все", value: "" },
                    { label: "Рядовой", value: "Рядовой" },
                    { label: "Капитан", value: "Капитан" },
                    { label: "Майор", value: "Майор" },
                    { label: "Маршал", value: "Маршал" },
                    { label: "Мастер", value: "Мастер" },
                    { label: "Без должности", value: "__none" },
                  ],
                  match: (cell, v) => (v === "__none" ? !cell.trim() : cell === v),
                },
              },
              onSelect: (i) => { state.sel = i; state.card = 0; void drawInspector(); },
              onEditCell: async (row, col, value) => {
                const c = chars[row];
                const field = ["", "nick", "cls", "level", "guild_id", "", "guild", "post"][col];
                if (!c || !field) return;
                if (field === "guild_id") c.guild_id = Number(value) || 0;
                else (c as unknown as Record<string, string>)[field] = value;
                await saveCharacter(c);
              },
              onDeleteRow: async (row) => {
                const c = chars[row];
                if (!c) return;
                await deleteCharacter(c.id);
                chars.splice(row, 1);
                state.sel = Math.max(0, Math.min(state.sel, chars.length - 1));
                await draw();
              },
            });
        } else if (state.tab === "stats") {
          pane.innerHTML = `<div data-gridbox="base-stats"></div>`;
          mountGrid(pane, "base-stats",
            ["Ник", "Класс", "Клан", "Уровень", "HP", "MP", "Пок. атаки", "Пок. защиты", "Крит %", "Физ. атака", "Маг. атака", "Физ. защита", "Меткость", "Уклонение", "Боевой дух", "Физ. пробивание", "Маг. пробивание", "Запись"],
            statsChars.map((c) => {
              const st = c.stats!;
              const pair = (a: number, b: number) => (a === b ? String(a) : `${a}–${b}`);
              return [c.nick, c.cls, c.guild, String(st.level), String(st.hp), String(st.mp), String(st.attack_level), String(st.defense_level), String(st.crit), pair(st.atk_min, st.atk_max), pair(st.matk_min, st.matk_max), String(st.phys_def), String(st.accuracy), String(st.dodge), String(st.combat_spirit), String(st.phys_pen), String(st.magic_pen), st.session.split("\\").slice(-2).join("\\")];
            }),
            {
              selected: state.sel,
              onSelect: (i) => { state.sel = i; void drawInspector(); },
            });
        } else if (state.tab === "guilds") {
          pane.innerHTML = `<div data-gridbox="base-guilds"></div>`;
          mountGrid(pane, "base-guilds",
            ["ID", "Иконка", "Название", "Участников", "id Мастера", "Ник Мастера"],
            guildList.map((x) => [
              String(x.id),
              iconCell(x.id, icons),
              x.name, String(x.members), String(x.master),
              byId.get(x.master)?.nick ?? "",
            ]),
            {
              selected: state.sel,
              noEdit: [0, 1],
              defaultWrap: true,
              onSelect: (i) => { state.sel = i; void drawInspector(); },
              onEditCell: async (row, col, value) => {
                const g = guildList[row];
                if (!g) return;
                if (col === 2) g.name = value;
                if (col === 3) g.members = Number(value) || 0;
                if (col === 4) g.master = Number(value) || 0;
                if (col === 2 || col === 3 || col === 4) await saveGuild(g);
              },
              onDeleteRow: async (row) => {
                const g = guildList[row];
                if (!g) return;
                await deleteGuild(g.id);
                guildList.splice(row, 1);
                state.sel = Math.max(0, Math.min(state.sel, guildList.length - 1));
                await draw();
              },
            });
        } else if (state.tab === "hidden") {
          const data = await hiddenEntities();
          pane.innerHTML = data.rows.length
            ? `<div class="card" style="margin:0"><div class="hd"><span class="t">Скрытые</span><span class="right"><span class="chip">${data.rows.length}</span></span></div>
                 <div class="bd"><div class="filelist">${data.rows
                   .map(
                     (r, i) => `<div class="file"><span>${r[0].endsWith("guild") ? "♜" : "◈"}</span>
                       <span class="nm">${esc(r[0].endsWith("guild") ? r[3] : r[2]) || "без имени"}</span>
                       <span class="sz">${esc(r[0])} · ${esc(r[1])}</span>
                       <button class="btn sm" data-restore-hidden="${i}">вернуть</button>
                       <button class="btn sm danger" data-delete-hidden="${i}" title="Удалить навсегда из базы (не вернётся при пересборке)">удалить</button></div>`,
                   )
                   .join("")}</div></div></div>`
            : `<div class="empty"><b>Скрытых строк нет</b>Удалённые персонажи и гильдии появятся здесь.</div>`;
          pane.querySelectorAll<HTMLElement>("[data-restore-hidden]").forEach((b) => {
            b.onclick = async () => {
              const r = data.rows[Number(b.dataset.restoreHidden)];
              if (!r) return;
              await restoreEntity(r[0], Number(r[1]));
              const [c2, g2] = await Promise.all([characters(), guilds()]);
              chars.splice(0, chars.length, ...c2);
              guildList.splice(0, guildList.length, ...g2);
              byId.clear();
              for (const c of chars) byId.set(c.id, c);
              await draw();
            };
          });
          pane.querySelectorAll<HTMLElement>("[data-delete-hidden]").forEach((b) => {
            b.onclick = async () => {
              const r = data.rows[Number(b.dataset.deleteHidden)];
              if (!r) return;
              const label = (r[0].endsWith("guild") ? r[3] : r[2]) || `#${r[1]}`;
              if (!confirm(`Удалить «${label}» навсегда из базы?\nВернуть будет нельзя.`)) return;
              await deleteHiddenEntity(r[0], Number(r[1]));
              const [c2, g2] = await Promise.all([characters(), guilds()]);
              chars.splice(0, chars.length, ...c2);
              guildList.splice(0, guildList.length, ...g2);
              byId.clear();
              for (const c of chars) byId.set(c.id, c);
              await draw();
            };
          });
        } else {
          const roster = await myClan().catch((): TableData => ({ header: [], rows: [] }));
          const ci = roster.header.indexOf("Клан");
          state.mineName = ci >= 0 ? (roster.rows.find((r) => r[ci])?.[ci] ?? "") : "";
          state.mineCount = roster.rows.length;
          pane.innerHTML = roster.header.length
            ? `<div class="card" style="margin:0"><div class="hd"><span class="t">Список клана</span><span class="right"><span class="chip">${roster.rows.length} строк</span></span></div>
                 <div data-gridbox="my-clan"></div></div>`
            : `<div class="empty"><b>Список клана не найден</b>В записях нет таблицы clan.csv.</div>`;
          if (roster.header.length) {
            mountGrid(pane, "my-clan", roster.header, roster.rows, {
              defaultWrap: true,
              onEditCell: async () => { await saveMyClan(roster.header, roster.rows); },
              onDeleteRow: async (i) => {
                roster.rows.splice(i, 1);
                await saveMyClan(roster.header, roster.rows);
                await draw();
              },
            });
          }
        }
        await drawInspector();
      };
      root.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest("[data-focus]")) { state.focus = !state.focus; void draw(); return; }
        const btab = t.closest<HTMLElement>("[data-btab]");
        if (btab) { state.tab = btab.dataset.btab as State["tab"]; state.sel = 0; state.card = 0; void draw(); return; }
        const ctab = t.closest<HTMLElement>("[data-card]");
        if (ctab) { state.card = Number(ctab.dataset.card); void drawInspector(); }
      });
      void draw();
    },
  };
}

/** Прочитать JSON из public/ (при отсутствии - запасное значение). */
async function loadJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Манифест иконок гильдий из public/. */
function loadGuildIcons(): Promise<Record<string, string[]>> {
  return loadJson("/guild_icons.json", {});
}

function iconCell(gid: number, icons: Record<string, string[]>): string {
  const file = gid ? icons[String(gid)]?.[0] : undefined;
  return file ? `\u0001/guild_icons/${file}` : "";
}

function guildIcon(gid: number, icons: Record<string, string[]>): string {
  const file = gid ? icons[String(gid)]?.[0] : undefined;
  return file ? `<img class="ico16" src="/guild_icons/${esc(file)}" alt="" />` : `<span class="tag none">нет</span>`;
}

function classBadge(cls: string, icons: Record<string, string>): string {
  const file = icons[cls];
  if (file) {
    return `<img class="classicon" src="/class_icons/${esc(file)}" alt="${esc(cls)}" title="${esc(cls)}" />`;
  }
  const color = CLASS_COLOR[cls] ?? "#94a3b8";
  const letter = (cls || "?").slice(0, 1).toUpperCase();
  return `<span class="classbadge" style="background:${color}">${esc(letter)}</span>`;
}

function clanLine(c: Character, icons: Record<string, string[]>): string {
  if (!c.guild && !c.guild_id) return `<span class="tag none">клан не определён</span>`;
  return `${guildIcon(c.guild_id, icons)} ${esc(c.guild || "неизвестно")} <span class="muted">(${c.guild_id || "ID ?"})</span>`;
}

/** Блок характеристик из карточки игрока (cmd 273). */
function statsPanelHtml(s: CharacterStats | undefined): string {
  if (!s) {
    return `<div class="empty" style="padding:18px"><b>Характеристик нет</b><span class="muted" style="font-size:12px">Карточка игрока (cmd 273) в записях не открывалась.</span></div>`;
  }
  const when = s.time
    ? new Date((s.time + 3 * 3600) * 1000).toISOString().slice(0, 16).replace("T", " ")
    : "—";
  const rows: [string, string][] = [
    ["Уровень", String(s.level)],
    ["Здоровье", String(s.hp)],
    ["Мана", String(s.mp)],
    ["Показатель атаки", String(s.attack_level)],
    ["Показатель защиты", String(s.defense_level)],
    ["Шанс крита", `${s.crit}%`],
    ["Физ. атака", `${s.atk_min}–${s.atk_max}`],
    ["Маг. атака", `${s.matk_min}–${s.matk_max}`],
    ["Физ. защита", String(s.phys_def)],
    ["Защита: металл", String(s.def_metal)],
    ["Защита: дерево", String(s.def_wood)],
    ["Защита: вода", String(s.def_water)],
    ["Защита: огонь", String(s.def_fire)],
    ["Защита: земля", String(s.def_earth)],
    ["Меткость", String(s.accuracy)],
    ["Уклонение", String(s.dodge)],
    ["Боевой дух", String(s.combat_spirit)],
    ["Физ. пробивание", String(s.phys_pen)],
    ["Маг. пробивание", String(s.magic_pen)],
  ];
  return `<div class="kv">
      ${rows.map(([k, v]) => `<span class="k">${esc(k)}</span><span class="v">${esc(v)}</span>`).join("")}
    </div>
    <div class="muted" style="font-size:11px;margin-top:6px">Из карточки игрока (cmd 273) · ${esc(when)} МСК · ${esc(s.session)}</div>`;
}

function cardHtml(
  c: Character,
  tab: number,
  chat: TableData | undefined,
  classIcons: Record<string, string>,
  icons: Record<string, string[]>,
): string {
  const panels = [
    `<div class="kv">
       <span class="k">ID</span><span class="v">${c.id}</span>
       <span class="k">Класс</span><span class="v">${esc(c.cls) || "—"}</span>
       <span class="k">Уровень</span><span class="v">${esc(c.level) || "—"}</span>
       <span class="k">ID клана</span><span class="v">${c.guild_id || "—"}</span>
       <span class="k">Клан</span><span class="v">${clanLine(c, icons)}</span>
       <span class="k">Должность</span><span class="v">${esc(c.post) || "—"}</span>
     </div>
     <div class="mini"><div class="t">История</div>
       <div class="row"><span>Клан сейчас</span><b>${esc(c.guild || "неизвестно")}${c.guild_id ? " (" + c.guild_id + ")" : ""}</b></div>
       ${c.clan_history.length ? `<div class="row"><span>Предыдущие кланы</span><b>${c.clan_history.map(esc).join("; ")}</b></div>` : ""}
       ${c.class_history.length ? `<div class="row"><span>Предыдущие классы</span><b>${c.class_history.map(esc).join("; ")}</b></div>` : ""}
       ${c.prev_nicks.length ? `<div class="row"><span>Предыдущие ники</span><b>${c.prev_nicks.map(esc).join("; ")}</b></div>` : ""}
     </div>`,
    (() => {
      const list = c.equipment ?? [];
      if (!list.length) {
        return `<div class="empty" style="padding:18px"><b>Экипировки нет</b><span class="muted" style="font-size:12px">В записях не было карточки 30504 этого персонажа.</span></div>`;
      }
      return `<div class="equip-head">Экипировка · ${esc(list[0].session)}</div>
        <div class="equip-grid">${list
          .map((e) => {
            // Прочность на проводе в сотых: 28600 = 286.00.
            const dur = `${(e.durability / 100).toFixed(2)}/${(e.max_durability / 100).toFixed(2)}`;
            const pct = e.max_durability ? Math.round((100 * e.durability) / e.max_durability) : 0;
            const stones = e.stones ?? [];
            return `<div class="equip-cell">
              <div class="equip-icon" title="Слот ${e.slot}">${e.slot}</div>
              <div class="equip-body">
                <div class="equip-title">ID ${e.item}</div>
                <div class="equip-dur"><span class="muted">прочность</span> ${dur} <span class="muted">(${pct}%)</span></div>
                ${stones.length
                  ? `<div class="equip-stones">${stones
                      .map(
                        (s, k) =>
                          `<span class="stone" title="Гнездо ${k + 1} · ID камня ${s.id}"><i>${k + 1}.</i> ${esc(s.name || "#" + s.id)}</span>`,
                      )
                      .join("")}</div>`
                  : ""}
              </div>
            </div>`;
          })
          .join("")}</div>
        <div class="muted" style="font-size:11px;margin-top:6px">Из карточки 30504. Иконки предметов и названия пока не сопоставлены: в записи есть ID, прочность и камни.</div>`;
    })(),
    `<div class="empty" style="padding:18px"><b>Предметы</b><span class="muted" style="font-size:12px">Инвентарь появится, когда ядро будет его разбирать.</span></div>`,
    chat && chat.rows.length
      ? `<div class="chatlines">${chat.rows.map((r) => `<div class="chatline"><span class="tm">${esc(r[0] ?? "")}</span>${esc(r[7] ?? r[5] ?? r[r.length - 1] ?? "")}</div>`).join("")}</div>`
      : `<div class="muted" style="font-size:12px">Реплик этого игрока в записях нет.</div>`,
    statsPanelHtml(c.stats),
  ];
  return `
    <h3>Карточка персонажа</h3>
    <div class="insp-hd">${classBadge(c.cls, classIcons)}<div><div class="nm">${esc(c.nick)}</div>
      <div class="sub">ID ${c.id} · ${c.guild_id ? esc(c.guild) + " (" + c.guild_id + ")" : "без клана"}</div></div></div>
    <div class="tabs">${CARD_TABS.map((t, i) => `<button data-card="${i}" class="${i === tab ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="cardpanel">${panels[tab] ?? ""}</div>`;
}

function guildCard(g: Guild, icons: Record<string, string[]>, byId: Map<number, Character>): string {
  const variants = icons[String(g.id)] ?? [];
  const variant = variants.join(", ");
  const gallery = variants
    .map((f) => `<img class="ico16" style="width:22px;height:22px" src="/guild_icons/${esc(f)}" alt="" title="${esc(f)}" />`)
    .join(" ");
  return `
    <h3>Карточка гильдии</h3>
    <div class="insp-hd"><div class="badge-icon">${guildIcon(g.id, icons)}</div><div><div class="nm">${esc(g.name)}</div>
      <div class="sub">ID ${g.id} · ранг ${g.rank}</div></div></div>
    <div class="kv"><span class="k">Участников</span><span class="v">${g.members}</span>
      <span class="k">Единство</span><span class="v">${g.unity}</span>
      <span class="k">Мастер</span><span class="v">${esc(byId.get(g.master)?.nick ?? String(g.master))} (${g.master})</span></div>
    <div class="mini"><div class="t">Иконки</div><div class="row"><span>Атлас</span><b>iconlist_guild.dds</b></div>
      <div class="row"><span>Кадры</span><b>${variant || "нет"}</b></div>
      ${gallery ? `<div class="row"><span>Варианты</span><span>${gallery}</span></div>` : ""}
      <div class="row"><span>Какой выбирает клиент</span><b>не установлено</b></div></div>`;
}
