/** Каркас окна: шапка, меню, состояние и переключение страниц. */
import type { PageResult } from "./types";
import { renderAnalysis } from "./pages/analysis";
import { renderGvgChronicle } from "./pages/gvg-chronicle";
import { renderGvgDeck } from "./pages/gvg-deck";
import { renderGvgEditorial } from "./pages/gvg-editorial";
import { renderGvgStories } from "./pages/gvg-stories";
import { renderArena } from "./pages/arena";
import { renderBase } from "./pages/base";
import { renderChat } from "./pages/chat";
import { renderMerit } from "./pages/merit";
import { renderCapture } from "./pages/capture";
import { renderDecode } from "./pages/decode";
import { renderOverview } from "./pages/overview";
import { renderResources } from "./pages/resources";
import { renderSettings } from "./pages/settings";

interface NavItem {
  id: string;
  icon: string;
  title: string;
  hint: string;
  render: () => PageResult | Promise<PageResult>;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    title: "Работа",
    items: [
      { id: "overview", icon: "⌂", title: "Обзор", hint: "все возможности на одной странице", render: renderOverview },
      { id: "capture", icon: "◉", title: "Захват", hint: "запись порта 29000", render: renderCapture },
      { id: "decode", icon: "✧", title: "Расшифровка", hint: "pcap/pcapng и ключи", render: renderDecode },
      { id: "summary", icon: "▧", title: "Разборы", hint: "любой разбор записи", render: renderAnalysis },
    ],
  },
  {
    title: "ГВГ",
    items: [
      {
        id: "gvg",
        icon: "♞",
        title: "ГВГ",
        hint: "драконы, строения, карта, игроки, ассист и отчёты",
        render: () => renderAnalysis({ gvgOnly: true }),
      },
      {
        id: "gvg_chronicle",
        icon: "✦",
        title: "ГВГ · Хроника",
        hint: "новый концепт: живая история боя, карта, экспорт PDF/PNG/MD/видео",
        render: renderGvgChronicle,
      },
      {
        id: "gvg_deck",
        icon: "⌘",
        title: "ГВГ · Пульт",
        hint: "командный монитор боя: телеметрия, карта и сканер целей",
        render: renderGvgDeck,
      },
      {
        id: "gvg_editorial",
        icon: "▤",
        title: "ГВГ · Репортаж",
        hint: "журнальный разбор боя на светлом фоне",
        render: renderGvgEditorial,
      },
      {
        id: "gvg_stories",
        icon: "◉",
        title: "ГВГ · Истории",
        hint: "вертикальная лента карточек боя",
        render: renderGvgStories,
      },
    ],
  },
  {
    title: "Арена",
    items: [
      { id: "arena", icon: "⚔", title: "Арена", hint: "бои Арены Авроры", render: renderArena },
    ],
  },
  {
    title: "Данные",
    items: [
      { id: "base", icon: "◈", title: "База", hint: "персонажи, гильдии, события", render: renderBase },
      { id: "chat", icon: "✉", title: "Чат", hint: "сообщения из записей", render: renderChat },
      { id: "merit", icon: "★", title: "Доблесть", hint: "доблесть клана и единство", render: renderMerit },
      { id: "assets", icon: "▦", title: "Игровые ресурсы", hint: "атласы иконок и справочники", render: renderResources },
      { id: "settings", icon: "⚙", title: "Настройки", hint: "окно, таблицы, пути", render: renderSettings },
    ],
  },
];

const TITLES: Record<string, string> = {
  overview: "Обзор", capture: "Захват", decode: "Расшифровка", summary: "Разборы",
  gvg: "ГВГ", gvg_chronicle: "ГВГ · Хроника", gvg_deck: "ГВГ · Пульт", gvg_editorial: "ГВГ · Репортаж", gvg_stories: "ГВГ · Истории",
  arena: "Арена",
  base: "База", chat: "Чат", merit: "Доблесть", assets: "Игровые ресурсы", settings: "Настройки",
};

function findNav(id: string): NavItem {
  for (const g of NAV) for (const it of g.items) if (it.id === id) return it;
  return NAV[0].items[0];
}

function currentRoute(): string {
  const hash = location.hash.replace(/^#\/?/, "");
  return hash || "summary";
}

export function renderShell(root: HTMLElement): void {
  root.innerHTML = `
    <div class="app">
      <header class="top">
        <span class="logo"><span class="mark">◆</span> PW Warden</span>
        <span class="sep"></span>
        <span class="crumb" id="crumb"></span>
        <span class="right">
          <span class="chip good"><span class="dot ok"></span> готово</span>
          <button class="btn ghost" id="zoom-reset">100%</button>
        </span>
      </header>
      <div class="body">
        <nav class="nav" id="nav"></nav>
        <main class="main">
          <div class="content" id="content"></div>
        </main>
      </div>
      <footer class="statusbar">
        <span class="dot ok"></span><span id="status">готов к работе</span>
        <span class="grow"></span>
        <span>PW Warden 0.1</span>
      </footer>
    </div>`;

  const nav = root.querySelector<HTMLElement>("#nav")!;
  nav.innerHTML = NAV.map(
    (g) => `
      <div class="cap">${g.title.toUpperCase()}</div>
      ${g.items
        .map(
          (it) =>
            `<button data-route="${it.id}"><span class="ic">${it.icon}</span>${it.title}</button>`,
        )
        .join("")}`,
  ).join("");
  nav.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-route]");
    if (b) location.hash = b.dataset.route!;
  });

  window.addEventListener("hashchange", () => void show(root));
  void show(root);
}

async function show(root: HTMLElement): Promise<void> {
  const route = currentRoute();
  const nav = findNav(route.startsWith("analysis") ? "summary" : route);
  const content = root.querySelector<HTMLElement>("#content")!;
  content.classList.toggle("fill", route === "base");
  const crumb = root.querySelector<HTMLElement>("#crumb")!;
  crumb.innerHTML = `<b>${TITLES[nav.id] ?? nav.title}</b>`;
  root.querySelectorAll<HTMLElement>("#nav button").forEach((b) => {
    b.classList.toggle("on", b.dataset.route === nav.id);
  });
  content.innerHTML = `<div class="empty">загрузка…</div>`;
  try {
    const page = await nav.render();
    content.innerHTML = page.html;
    page.mount?.(content);
  } catch (err) {
    content.innerHTML = `<div class="empty"><b>Не удалось открыть страницу</b>${String(err)}</div>`;
  }
}
