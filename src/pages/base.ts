/** «База»: персонажи, гильдии и мой клан; карточка объекта с вкладками. */
import { characters, guilds, playerLines } from "../api";
import { mountGrid } from "../components/grid";
import type { Character, Guild, PageResult, TableData } from "../types";
import { esc } from "../util";

const CARD_TABS = ["Личность", "Предметы", "Чат"] as const;
const MY_KEY = "pw:my-character";

const CLASS_COLOR: Record<string, string> = {
  Воин: "#f87171", Маг: "#a78bfa", Шаман: "#fb923c", Друид: "#4ade80",
  Оборотень: "#facc15", Убийца: "#f43f5e", Лучник: "#38bdf8", Жрец: "#f0ba62",
  Страж: "#94a3b8", Мистик: "#60beb4", Гост: "#9ea6b0", Жнец: "#a78bfa",
  Стрелок: "#38bdf8", Паладин: "#f0ba62", Странник: "#4ade80", Бард: "#fb923c",
  "Дух Крови": "#f87171",
};

interface State {
  tab: "chars" | "guilds" | "mine";
  sel: number;
  card: number;
  focus: boolean;
  myId: number;
}

export async function renderBase(): Promise<PageResult> {
  const [chars, guildList] = await Promise.all([characters(), guilds()]);
  const icons = await loadGuildIcons();
  const classIcons = await loadJson<Record<string, string>>("/class_icons.json", {});
  const byId = new Map(chars.map((c) => [c.id, c]));
  const saved = Number(localStorage.getItem(MY_KEY) ?? "");
  return {
    html: `
      <div class="title-row"><h1>База</h1><span class="sub">накопленные данные и происхождение значений</span></div>
      <div class="tabs"><button data-btab="chars" class="on">Персонажи · ${chars.length}</button><button data-btab="guilds">Гильдии · ${guildList.length}</button><button data-btab="mine">Мой клан</button>
        <span style="flex:1"></span><button data-focus title="Скрыть карточку">⇔ во всю ширину</button></div>
      <div class="ws">
        <div class="pane" id="b-pane" style="flex:1;min-width:0"></div>
        <aside class="inspector" id="b-insp"></aside>
      </div>`,
    mount: (root) => {
      const state: State = {
        tab: "chars", sel: 0, card: 0, focus: false,
        myId: Number.isFinite(saved) && byId.has(saved) ? saved : (chars.find((c) => c.guild_id)?.id ?? chars[0]?.id ?? 0),
      };
      const chats = new Map<number, TableData>();
      const insp = () => root.querySelector<HTMLElement>("#b-insp")!;
      const drawInspector = async () => {
        const el = insp();
        if (state.tab === "chars") {
          const c = chars[state.sel];
          if (!c) { el.innerHTML = ""; return; }
          if (state.card === 2 && !chats.has(c.id)) chats.set(c.id, await playerLines(c.nick));
          el.innerHTML = cardHtml(c, state.card, chats.get(c.id), classIcons);
        } else if (state.tab === "guilds") {
          const g = guildList[state.sel];
          el.innerHTML = g ? guildCard(g, icons, byId) : "";
        } else {
          const me = byId.get(state.myId);
          el.innerHTML = me ? myClanCard(me, chars, icons) : `<div class="muted">Выберите персонажа.</div>`;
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
            ["ID", "Ник", "Класс", "Клан", "ID клана", "Уровень", "Должность"],
            chars.map((x) => [String(x.id), x.nick, x.cls, x.guild, String(x.guild_id || ""), x.level, x.post]),
            (i) => { state.sel = i; state.card = 0; void drawInspector(); },
            state.sel);
        } else if (state.tab === "guilds") {
          pane.innerHTML = `<div data-gridbox="base-guilds"></div>`;
          mountGrid(pane, "base-guilds",
            ["ID", "Иконка клана", "Название", "Участников", "id Мастера", "Ник Мастера"],
            guildList.map((x) => [
              String(x.id),
              iconCell(x.id, icons),
              x.name, String(x.members), String(x.master),
              byId.get(x.master)?.nick ?? "",
            ]),
            (i) => { state.sel = i; void drawInspector(); },
            state.sel);
        } else {
          const options = [...chars].sort((a, b) => a.nick.localeCompare(b.nick));
          pane.innerHTML = `
            <div class="toolbar"><label class="muted" style="font-size:12px">Мой персонаж:</label>
              <select id="my-char">${options.map((c) => `<option value="${c.id}" ${c.id === state.myId ? "selected" : ""}>${esc(c.nick)} · ${esc(c.guild || "без клана")}</option>`).join("")}</select>
              <span class="grow"></span><span class="chip">${[...new Set(chars.filter((c) => c.guild_id).map((c) => c.guild_id))].length} кланов в базе</span></div>
            <div class="card" style="margin:0"><div class="hd"><span class="t">Участники клана</span></div>
              <div class="gridwrap" style="max-height:520px"><table class="grid">
                <thead><tr><th>ID</th><th>Ник</th><th>Класс</th><th>Должность</th></tr></thead>
                <tbody>${membersHtml(byId.get(state.myId), chars)}</tbody></table></div></div>`;
          pane.querySelector<HTMLSelectElement>("#my-char")?.addEventListener("change", (e) => {
            state.myId = Number((e.target as HTMLSelectElement).value);
            localStorage.setItem(MY_KEY, String(state.myId));
            void draw(); void drawInspector();
          });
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
  const file = icons[String(gid)]?.[0];
  return file ? `\u0001/guild_icons/${file}` : "";
}

function guildIcon(gid: number, icons: Record<string, string[]>): string {
  const file = icons[String(gid)]?.[0];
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

function membersHtml(me: Character | undefined, chars: Character[]): string {
  if (!me || !me.guild_id) return `<tr><td colspan="4" class="muted">У персонажа не определён клан.</td></tr>`;
  return chars
    .filter((c) => c.guild_id === me.guild_id)
    .map((c) => `<tr><td class="id">${c.id}</td><td class="nick">${esc(c.nick)}</td><td>${esc(c.cls)}</td><td>${esc(c.post)}</td></tr>`)
    .join("");
}

function clanLine(c: Character): string {
  if (!c.guild && !c.guild_id) return `<span class="tag none">клан не определён</span>`;
  return `${esc(c.guild || "неизвестно")} <span class="muted">(${c.guild_id || "ID ?"})</span>`;
}

function cardHtml(c: Character, tab: number, chat: TableData | undefined, classIcons: Record<string, string>): string {
  const panels = [
    `<div class="kv">
       <span class="k">ID</span><span class="v">${c.id}</span>
       <span class="k">Класс</span><span class="v">${esc(c.cls) || "—"}</span>
       <span class="k">Уровень</span><span class="v">${esc(c.level) || "—"}</span>
       <span class="k">ID клана</span><span class="v">${c.guild_id || "—"}</span>
       <span class="k">Клан</span><span class="v">${esc(c.guild) || "—"}</span>
       <span class="k">Должность</span><span class="v">${esc(c.post) || "—"}</span>
     </div>
     <div class="mini"><div class="t">Клан</div>
       <div class="row"><span>Сейчас</span><b>${clanLine(c)}</b></div>
       ${c.clan_history.length > 1 ? `<div class="row"><span>Были</span><b>${c.clan_history.filter((g) => g !== `${c.guild} (${c.guild_id})`).map(esc).join(", ")}</b></div>` : ""}
       ${c.prev_nicks.length ? `<div class="row"><span>Бывшие ники</span><b>${c.prev_nicks.map(esc).join(", ")}</b></div>` : ""}
     </div>`,
    `<div class="empty" style="padding:18px"><b>Предметы</b><span class="muted" style="font-size:12px">Здесь появятся предметы персонажа, когда ядро будет отдавать инвентарь.</span></div>`,
    chat && chat.rows.length
      ? `<div class="chatlines">${chat.rows.map((r) => `<div class="chatline"><span class="tm">${esc(r[0] ?? "")}</span>${esc(r[5] ?? r[r.length - 1] ?? "")}</div>`).join("")}</div>`
      : `<div class="muted" style="font-size:12px">Реплик этого игрока в записях нет.</div>`,
  ];
  return `
    <h3>Карточка персонажа</h3>
    <div class="insp-hd">${classBadge(c.cls, classIcons)}<div><div class="nm">${esc(c.nick)}</div>
      <div class="sub">ID ${c.id} · ${c.guild_id ? esc(c.guild) + " (" + c.guild_id + ")" : "без клана"}</div></div></div>
    <div class="tabs">${CARD_TABS.map((t, i) => `<button data-card="${i}" class="${i === tab ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="cardpanel">${panels[tab] ?? ""}</div>`;
}

function guildCard(g: Guild, icons: Record<string, string[]>, byId: Map<number, Character>): string {
  const variant = (icons[String(g.id)] ?? []).join(", ");
  return `
    <h3>Карточка гильдии</h3>
    <div class="insp-hd"><div class="badge-icon">${guildIcon(g.id, icons)}</div><div><div class="nm">${esc(g.name)}</div>
      <div class="sub">ID ${g.id} · ранг ${g.rank}</div></div></div>
    <div class="kv"><span class="k">Участников</span><span class="v">${g.members}</span>
      <span class="k">Единство</span><span class="v">${g.unity}</span>
      <span class="k">Мастер</span><span class="v">${esc(byId.get(g.master)?.nick ?? String(g.master))} (${g.master})</span></div>
    <div class="mini"><div class="t">Иконки</div><div class="row"><span>Атлас</span><b>iconlist_guild.dds</b></div>
      <div class="row"><span>Кадры</span><b>${variant || "нет"}</b></div></div>`;
}

function myClanCard(me: Character, chars: Character[], icons: Record<string, string[]>): string {
  const members = chars.filter((c) => me.guild_id && c.guild_id === me.guild_id);
  return `
    <h3>Мой клан</h3>
    <div class="insp-hd"><div class="badge-icon">${me.guild_id ? guildIcon(me.guild_id, icons) : "◈"}</div>
      <div><div class="nm">${esc(me.guild || "без клана")}</div><div class="sub">ID ${me.guild_id || "—"} · ${members.length} известно</div></div></div>
    <div class="kv"><span class="k">Персонаж</span><span class="v">${esc(me.nick)} (${me.id})</span>
      <span class="k">Класс</span><span class="v">${esc(me.cls) || "—"}</span>
      <span class="k">Должность</span><span class="v">${esc(me.post) || "—"}</span></div>`;
}
