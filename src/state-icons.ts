/** Иконки статусов из клиентского атласа state.webp (карта ID навыка → кадры). */
import data from "./data/state_icons.json";

interface StateIconData {
  tile: number;
  columns: number;
  rows: number;
  icons: Record<string, number[]>;
}

const STATE_ICONS = data as StateIconData;
const ICON_PX = 16;

/** Номера кадров атласа статусов для сетевого ID навыка; [] — иконки нет. */
export function stateIconFrames(id: number): number[] {
  if (!Number.isFinite(id) || id <= 0) return [];
  return STATE_ICONS.icons[String(id)] ?? [];
}

/** HTML-иконки статусов перед названием навыка; пустая строка, если пары нет. */
export function stateIconsHtml(id: number): string {
  const scale = ICON_PX / STATE_ICONS.tile;
  const size = STATE_ICONS.tile * scale;
  const bg = `${STATE_ICONS.columns * size}px ${STATE_ICONS.rows * size}px`;
  return stateIconFrames(id)
    .map((index) => {
      const x = -(index % STATE_ICONS.columns) * size;
      const y = -Math.floor(index / STATE_ICONS.columns) * size;
      return `<span class="state-ico" aria-hidden="true" style="background-size:${bg};background-position:${x}px ${y}px"></span>`;
    })
    .join("");
}
