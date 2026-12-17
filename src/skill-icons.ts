/** Иконки навыков из клиентского атласа skill.webp (карта ID → кадр). */
import data from "./data/skill_icons.json";

interface SkillIconData {
  tile: number;
  columns: number;
  rows: number;
  icons: Record<string, number>;
}

const SKILL_ICONS = data as SkillIconData;
const ICON_PX = 16;

/** Номер кадра атласа для сетевого ID навыка; undefined — иконки нет. */
export function skillIconFrame(id: number): number | undefined {
  if (!Number.isFinite(id) || id <= 0) return undefined;
  return SKILL_ICONS.icons[String(id)];
}

/** Небольшая html-иконка перед названием навыка; пустая строка, если пары нет. */
export function skillIconHtml(id: number): string {
  const index = skillIconFrame(id);
  if (index == null) return "";
  const scale = ICON_PX / SKILL_ICONS.tile;
  const size = SKILL_ICONS.tile * scale;
  const x = -(index % SKILL_ICONS.columns) * size;
  const y = -Math.floor(index / SKILL_ICONS.columns) * size;
  const bg = `${SKILL_ICONS.columns * size}px ${SKILL_ICONS.rows * size}px`;
  return `<span class="skill-ico" aria-hidden="true" style="background-size:${bg};background-position:${x}px ${y}px"></span>`;
}
