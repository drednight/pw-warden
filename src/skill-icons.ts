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

const SKILL_ICON_BASE_CSS =
  ".skill-ico{display:inline-block;width:16px;height:16px;margin-right:4px;border-radius:3px;" +
  "vertical-align:-3px;background-repeat:no-repeat;image-rendering:pixelated}";

/** CSS автономного HTML/PDF: атлас skill.webp встраивается как data URL. */
export function skillIconCss(atlasUrl = ""): string {
  return atlasUrl
    ? `${SKILL_ICON_BASE_CSS}.skill-ico{background-image:url("${atlasUrl}")}`
    : `${SKILL_ICON_BASE_CSS}.skill-ico{display:none}`;
}

let skillAtlasDataUrl: string | undefined;

/** Загрузить атлас skill.webp как data URL (кэшируется на время сеанса). */
export async function loadSkillAtlasDataUrl(): Promise<string> {
  if (skillAtlasDataUrl !== undefined) return skillAtlasDataUrl;
  try {
    const r = await fetch("/atlases/skill.webp");
    if (!r.ok) throw new Error(String(r.status));
    const blob = await r.blob();
    skillAtlasDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    skillAtlasDataUrl = "";
  }
  return skillAtlasDataUrl;
}
