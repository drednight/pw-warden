/** Иконки статусов из клиентского атласа state.webp.
 *
 * Две карты:
 *  - `state_icons.json` — ID навыка → кадры статусов (частичное сопоставление);
 *  - `team_states.json` — ID TeamState (из команды 125 `ICON_STATE_NOTIFY`) →
 *    название и кадр иконки клиента.
 */
import skillData from "./data/state_icons.json";
import teamData from "./data/team_states.json";

interface StateIconData {
  tile: number;
  columns: number;
  rows: number;
  icons: Record<string, number[]>;
}

interface TeamStateEntry {
  name: string;
  desc?: string;
  frame?: number;
}

interface TeamStateData {
  tile: number;
  columns: number;
  rows: number;
  states: Record<string, TeamStateEntry>;
}

const STATE_ICONS = skillData as StateIconData;
const TEAM_STATES = teamData as TeamStateData;
const ICON_PX = 16;

export interface TeamStateInfo {
  id: number;
  name: string;
  desc?: string;
  frame?: number;
}

function iconAt(tile: number, columns: number, rows: number, index: number, cls = "state-ico", title?: string): string {
  const scale = ICON_PX / tile;
  const size = tile * scale;
  const bg = `${columns * size}px ${rows * size}px`;
  const x = -(index % columns) * size;
  const y = -Math.floor(index / columns) * size;
  const titleAttr = title
    ? ` title="${title.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"`
    : "";
  return `<span class="${cls}"${titleAttr} aria-hidden="${title ? "false" : "true"}" style="background-size:${bg};background-position:${x}px ${y}px"></span>`;
}

/** Номера кадров атласа статусов для сетевого ID навыка; [] — иконки нет. */
export function stateIconFrames(id: number): number[] {
  if (!Number.isFinite(id) || id <= 0) return [];
  return STATE_ICONS.icons[String(id)] ?? [];
}

/** HTML-иконки статусов перед названием навыка; пустая строка, если пары нет. */
export function stateIconsHtml(id: number): string {
  return stateIconFrames(id)
    .map((index) => iconAt(STATE_ICONS.tile, STATE_ICONS.columns, STATE_ICONS.rows, index))
    .join("");
}

/** Иконка/название статуса из TeamState (команда 125); undefined — неизвестный ID. */
export function teamStateInfo(id: number): TeamStateInfo | undefined {
  if (!Number.isFinite(id) || id <= 0) return undefined;
  const e = TEAM_STATES.states[String(id)];
  if (!e) return undefined;
  return { id, name: e.name, desc: e.desc, frame: e.frame };
}

/** Человеческое имя статуса TeamState; для неизвестного — `статус N`. */
export function teamStateName(id: number): string {
  return teamStateInfo(id)?.name || `статус ${id}`;
}

/** Описание статуса TeamState из клиентских файлов; '' — описания нет. */
export function teamStateDesc(id: number): string {
  return teamStateInfo(id)?.desc || "";
}

/** Кадр иконки TeamState в state.webp; undefined — нет иконки. */
export function teamStateIconFrame(id: number): number | undefined {
  return teamStateInfo(id)?.frame;
}

/** HTML-иконка статуса TeamState; пустая строка, если иконки нет. */
export function teamStateIconHtml(id: number, title?: string): string {
  const frame = teamStateIconFrame(id);
  if (frame == null) return "";
  return iconAt(TEAM_STATES.tile, TEAM_STATES.columns, TEAM_STATES.rows, frame, "state-ico team-state-ico", title);
}
