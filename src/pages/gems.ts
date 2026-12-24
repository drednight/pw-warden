/** «Самоцветы»: учёт самоцветов грёз по своим персонажам из записей. */
import type { GemSnapshot, PageResult } from "../types";
import { gemsReport } from "../api";
import { mountGrid } from "../components/grid";
import { mskTime } from "../util";

function values(s: GemSnapshot): string[] {
  if (!s.has_inventory) return ["", "", "", "инвентарь не открывался"];
  return [
    String(s.weapon ?? 0),
    String(s.relic ?? 0),
    String(s.armor ?? 0),
    "",
  ];
}

export async function renderGems(): Promise<PageResult> {
  const snaps = await gemsReport().catch(() => []);
  const byChar = new Map<number, { id: number; name: string; list: GemSnapshot[] }>();
  for (const s of snaps) {
    let item = byChar.get(s.character_id);
    if (!item) {
      item = { id: s.character_id, name: s.character, list: [] };
      byChar.set(s.character_id, item);
    }
    if (s.character && !s.character.startsWith("#")) item.name = s.character;
    item.list.push(s);
  }

  const summaryRows: string[][] = [];
  const chars = Array.from(byChar.values()).sort((a, b) => {
    const ay = a.list.find((s) => s.has_inventory);
    const by = b.list.find((s) => s.has_inventory);
    return (by?.started ?? 0) - (ay?.started ?? 0) || a.name.localeCompare(b.name);
  });
  for (const c of chars) {
    const latest = c.list.find((s) => s.has_inventory);
    const total = latest ? (latest.weapon ?? 0) + (latest.relic ?? 0) + (latest.armor ?? 0) : null;
    summaryRows.push([
      c.name,
      String(c.id),
      latest ? String(latest.weapon ?? 0) : "",
      latest ? String(latest.relic ?? 0) : "",
      latest ? String(latest.armor ?? 0) : "",
      total !== null ? String(total) : "",
      latest ? `${mskTime(latest.started)} МСК` : "нет снимка",
      latest?.session ?? "",
      String(c.list.length),
    ]);
  }

  const historyRows: string[][] = snaps.map((s) => {
    const [w, r, a, note] = values(s);
    return [s.character, mskTime(s.started), s.session, w, r, a, note];
  });

  return {
    html: `
      <div class="title-row"><h1>Самоцветы</h1>
        <span class="sub">Самоцветы грёз по своим персонажам · снимки инвентаря (cmd 43)</span>
      </div>
      <div class="card"><div class="hd"><span class="t">Последние известные остатки</span>
        <span class="right"><span class="chip">${chars.length} персонажей</span></span></div>
        <div data-gridbox="gems-summary"></div></div>
      <div class="card" style="margin-top:12px"><div class="hd"><span class="t">История по записям</span>
        <span class="right"><span class="chip">${snaps.length} записей</span></span></div>
        <div data-gridbox="gems-history"></div></div>
      <div class="muted" style="font-size:11px;margin-top:8px">
        Учитываются свои записи из «Данные\\Записи\\Мои». Счётчики берутся из ближайшего снимка инвентаря:
        если инвентарь в записи не открывали, свежих чисел нет — в истории будет «инвентарь не открывался».
        ${snaps.length === 0 ? "Записей с владельцем пока нет." : ""}
      </div>`,
    mount: (root) => {
      mountGrid(
        root,
        "gems-summary",
        ["Персонаж", "ID", "Оружие", "Реликвия", "Доспех", "Всего", "Последний снимок", "Запись", "Записей"],
        summaryRows,
        { noFilter: [1, 6, 7], noEdit: [0, 1, 2, 3, 4, 5, 6, 7, 8], defaultWrap: true },
      );
      mountGrid(
        root,
        "gems-history",
        ["Персонаж", "Начало", "Запись", "Оружие", "Реликвия", "Доспех", "Примечание"],
        historyRows,
        { noFilter: [1, 2], noEdit: [0, 1, 2, 3, 4, 5, 6], defaultWrap: true },
      );
    },
  };
}
