#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Собрать таблицы положительных/отрицательных статусов и навыков «Гвардейца».

Источники (актуальные файлы игры, распакованные из `element/configs.pck`):
  - configs/buff_str.txt        — статусы, цвет названия задаёт знак эффекта;
  - configs/skillstr.txt        — названия/описания навыков (ID × 10);
  - configs/profession_skills.txt — базовые навыки профессий, profession 17;
  - src/data/team_states.json   — рамки иконок state.webp для ID TeamState.

Запуск:
    python tools\\build_effects_tables.py <папка configs>
Без аргумента берётся `%TEMP%\\pw_configs_new\\configs`, а buff_str.txt при
отсутствии — из `Данные\\справочники\\buff_str.txt`.
"""
from __future__ import annotations

import csv
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIGS = Path(os.environ.get("TEMP", str(Path.home()))) / "pw_configs_new" / "configs"
BUFF_FALLBACK = ROOT / "Данные" / "справочники" / "buff_str.txt"
TEAM_STATES = ROOT / "src" / "data" / "team_states.json"
REF_DIR = ROOT / "Данные" / "справочники"
DOCS = ROOT / "docs"
OUT_DOC = DOCS / "эффекты_и_статусы_2026-12-24.md"

COLOR_RE = re.compile(r"\^[0-9a-fA-F]{6}")

CATEGORY = {
    "a6e3a6": ("positive", "положительный", "зелёный"),
    "ffa4a9": ("negative", "отрицательный", "красный"),
    "96f5ff": ("special", "особый", "голубой"),
    "ffccff": ("mixed", "смешанный", "сиреневый"),
    "": ("neutral", "нейтральный", "без цвета"),
}

# Основные навыки профессии 17 (Гвардеец): диапазон базовой ветки и
# божественные/демонические варианты 2026 года. Событийные копии
# (8985–8990, 9001–9010) в таблицу класса не включаем, только упоминаем.
GUARDIAN_RANGES = [(8736, 8897), (9027, 9034)]
EVENT_COPIES = [(8985, 8990), (9001, 9010)]

META_RE = re.compile(
    r"^(?:Дальность|Маг\. энергия|Подготовка|Применение|Перезарядка|"
    r"Получение ци|Оружие|Стоимость|Статус|Концентрация|Радиус|Цель|"
    r"Ограничения|Затраты|Требуется|Уровень умения|Длительность|"
    r"Расходуемые предметы)\s*:",
    re.I,
)


def clean(text: str) -> str:
    text = COLOR_RE.sub("", text).replace("%%", "%")
    return re.sub(r"\s+", " ", text).strip()


def read_entries(path: Path) -> dict[int, str]:
    text = path.read_bytes().decode("utf-16", errors="replace")
    return {
        int(m.group(1)): m.group(2)
        for m in re.finditer(r'(?m)^(\d+)\s+"((?:[^"\\]|\\.)*)"', text)
    }


def parse_statuses(path: Path) -> list[dict]:
    data: list[dict] = []
    for sid, raw in sorted(read_entries(path).items()):
        lines = raw.splitlines()
        first = lines[0] if lines else ""
        m = re.match(r"\^([0-9a-fA-F]{6})", first)
        color = m.group(1).lower() if m else ""
        code, label, color_name = CATEGORY.get(color, CATEGORY[""])
        name = clean(first)
        desc = clean(" ".join(lines[1:]))
        data.append({
            "id": sid,
            "category": code,
            "category_ru": label,
            "color": color,
            "color_ru": color_name,
            "name": name,
            "desc": desc,
        })
    return data


def skill_name_desc(skillstr: dict[int, str], sid: int) -> tuple[str, str]:
    raw_name = skillstr.get(sid * 10, "")
    raw_desc = skillstr.get(sid * 10 + 1, "")
    return clean(raw_name), raw_desc


def skill_status(raw_desc: str) -> str:
    plain = COLOR_RE.sub("", raw_desc)
    m = re.search(r"Статус:\s*([^\r\n]+)", plain)
    if not m:
        return ""
    value = m.group(1).strip()
    # Иногда после «Статус: X» на той же строке начинается текст эффекта.
    return value.split("  ")[0].strip()


def skill_effect(raw_desc: str) -> str:
    plain = COLOR_RE.sub("", raw_desc)
    parts: list[str] = []
    for line in plain.splitlines():
        line = line.strip()
        if not line or META_RE.match(line):
            continue
        parts.append(line)
    return re.sub(r"\s+", " ", " ".join(parts)).strip()


def compact_ids(ids: list[int]) -> str:
    if not ids:
        return ""
    ranges: list[str] = []
    start = prev = ids[0]
    for x in ids[1:]:
        if x == prev + 1:
            prev = x
            continue
        ranges.append(str(start) if start == prev else f"{start}–{prev}")
        start = prev = x
    ranges.append(str(start) if start == prev else f"{start}–{prev}")
    return ", ".join(ranges)


def truncate(text: str, limit: int) -> str:
    text = text.strip()
    if len(text) <= limit:
        return text
    cut = text[:limit].rstrip()
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut + "…"


def write_csv(path: Path, fields: list[str], rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, delimiter=";")
        w.writeheader()
        for row in rows:
            w.writerow({key: row.get(key, "") for key in fields})


def md_cell(value: str) -> str:
    return (value or "—").replace("|", "\\|").replace("\n", " ").strip()


def main() -> None:
    configs = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_CONFIGS
    buff_path = configs / "buff_str.txt"
    if not buff_path.is_file():
        buff_path = BUFF_FALLBACK
    skill_path = configs / "skillstr.txt"
    if not buff_path.is_file():
        raise SystemExit(f"не найден buff_str.txt: {buff_path}")
    if not skill_path.is_file():
        raise SystemExit(f"не найден skillstr.txt: {skill_path}")

    team = json.loads(TEAM_STATES.read_text(encoding="utf-8")).get("states", {})
    statuses = parse_statuses(buff_path)
    for row in statuses:
        info = team.get(str(row["id"]), {})
        row["frame"] = info.get("frame", "")
        row["in_team_states"] = "да" if info else "нет"

    # CSV по статусам
    fields = ["id", "category", "category_ru", "color", "color_ru", "name", "desc", "frame", "in_team_states"]
    write_csv(REF_DIR / "эффекты_статусы.csv", fields, statuses)
    for code, filename in [
        ("positive", "эффекты_положительные.csv"),
        ("negative", "эффекты_отрицательные.csv"),
    ]:
        write_csv(REF_DIR / filename, fields, [r for r in statuses if r["category"] == code])

    # Навыки Гвардейца
    skillstr = read_entries(skill_path)
    guard_ids = [
        sid
        for a, b in GUARDIAN_RANGES
        for sid in range(a, b + 1)
        if sid * 10 in skillstr
    ]
    guard_rows: list[dict] = []
    grouped: dict[str, dict] = {}
    for sid in guard_ids:
        name, raw_desc = skill_name_desc(skillstr, sid)
        status = skill_status(raw_desc)
        effect = skill_effect(raw_desc)
        guard_rows.append({
            "skill_id": sid,
            "name": name,
            "status": status,
            "effect": effect,
            "description": clean(COLOR_RE.sub("", raw_desc)),
        })
        g = grouped.setdefault(name, {"ids": [], "statuses": [], "effect": effect})
        g["ids"].append(sid)
        if status and status not in g["statuses"]:
            g["statuses"].append(status)
        if len(effect) > len(g["effect"]):
            g["effect"] = effect
    # Сохраняем порядок первого появления (он совпадает с порядком ID).
    write_csv(
        REF_DIR / "навыки_гвардеец.csv",
        ["skill_id", "name", "status", "effect", "description"],
        guard_rows,
    )

    event_copy_names = []
    for a, b in EVENT_COPIES:
        for sid in range(a, b + 1):
            if sid * 10 in skillstr:
                event_copy_names.append((sid, clean(skillstr[sid * 10])))

    counts = Counter(r["category"] for r in statuses)

    lines: list[str] = []
    lines.append("# Положительные и отрицательные эффекты (новые данные, 24.12.2026)")
    lines.append("")
    lines.append("Находка про активные статусы (`cmd 125`, `ICON_STATE_NOTIFY`) уже")
    lines.append("записана в [статусы_125_2026-12-24.md](статусы_125_2026-12-24.md).")
    lines.append("")
    lines.append("## Что в таблице")
    lines.append("")
    lines.append("- Статусы из актуального `configs.pck` → `configs/buff_str.txt`")
    lines.append("  (818 записей) с рамками иконок из `src/data/team_states.json`.")
    lines.append("- Знак эффекта берётся из цвета названия в самом клиенте:")
    lines.append("  зелёный `^a6e3a6` — положительный, красный `^ffa4a9` —")
    lines.append("  отрицательный. Голубые/сиреневые/бесцветные эффекты — особые,")
    lines.append("  смешанные или служебные (квесты, события, нейтральные статусы);")
    lines.append("  они не смешиваются с двумя основными таблицами.")
    lines.append("- Новый класс **«Гвардеец»** (`profession: 17` в обновлённом")
    lines.append("  `configs/profession_skills.txt`) и его навыки из `configs/skillstr.txt`.")
    lines.append("")
    lines.append("| Категория | Цвет названия | Статусов |")
    lines.append("|---|---|---:|")
    lines.append(f"| Положительные | зелёный `^a6e3a6` | {counts['positive']} |")
    lines.append(f"| Отрицательные | красный `^ffa4a9` | {counts['negative']} |")
    lines.append(f"| Особые | голубой `^96f5ff` | {counts['special']} |")
    lines.append(f"| Смешанные/условные | сиреневый `^ffccff` | {counts['mixed']} |")
    lines.append(f"| Нейтральные/служебные | без цвета | {counts['neutral']} |")
    lines.append("")
    lines.append("CSV: `Данные/справочники/эффекты_статусы.csv` (все 818),")
    lines.append("`эффекты_положительные.csv` (174), `эффекты_отрицательные.csv` (94);")
    lines.append("`навыки_гвардеец.csv` — все навыки класса по ID.")
    lines.append("")

    def add_status_section(title: str, intro: str, rows: list[dict]) -> None:
        lines.append(f"## {title} ({len(rows)})")
        lines.append("")
        if intro:
            lines.append(intro)
            lines.append("")
        lines.append("| ID | Кадр | Название | Описание |")
        lines.append("|---:|---:|---|---|")
        for r in rows:
            frame = r["frame"] if r["frame"] != "" else "—"
            lines.append(
                f"| {r['id']} | {frame} | {md_cell(r['name'])} | {md_cell(r['desc'])} |"
            )
        lines.append("")

    positive = [r for r in statuses if r["category"] == "positive"]
    negative = [r for r in statuses if r["category"] == "negative"]
    special = [r for r in statuses if r["category"] == "special"]
    mixed = [r for r in statuses if r["category"] == "mixed"]

    add_status_section(
        "Положительные эффекты",
        "Зелёные названия в `buff_str.txt`. Это баффы, щиты, иммунитеты, "
        "лечение/регенерация, усиление атаки/защиты и положительные особые эффекты.",
        positive,
    )
    lines.append("> Примечание: `#85 Возбуждение` в клиенте покрашен красным, хотя")
    lines.append("> описание даёт иммунитет к усыплению; оставлен в отрицательных по цвету")
    lines.append("> исходника. Это единственное заметное расхождение цвета и описания.")
    lines.append("")
    add_status_section(
        "Отрицательные эффекты",
        "Красные названия в `buff_str.txt`. Контроль (оглушение, сон, молчание, "
        "обездвиживание, паралич), DoT-эффекты, проклятия, снижение характеристик "
        "и отрицательные эффекты событий.",
        negative,
    )
    add_status_section(
        "Особые эффекты",
        "Голубые названия: облики, трансформации, специальные статусы умений "
        "(в том числе `Тень дракона` Гвардейца) и эффекты событий.",
        special,
    )
    add_status_section(
        "Смешанные и условные эффекты",
        "Сиреневые названия: эффекты с двойным действием или особыми условиями "
        "(например, повышают одну характеристику и снижают другую).",
        mixed,
    )
    lines.append("Нейтральные/бесцветные статусы (477 записей, в основном старые")
    lines.append("и сюжетные) полностью лежат в `эффекты_статусы.csv`.")
    lines.append("")

    lines.append("## Новый класс «Гвардеец» (`profession: 17`)")
    lines.append("")
    lines.append("В обновлённом `configs/profession_skills.txt` появилась профессия")
    lines.append("`17` (в комментарии исходника — `苍龙`), в русской локализации")
    lines.append("`fixed_msg.txt`/`item_ext_desc.txt` — **«Гвардеец»**. Базовые навыки")
    lines.append("профессии: `8736` и `8789`; оружие класса — **Меч полумесяца**.")
    lines.append("")
    lines.append(f"В `skillstr.txt` найдено {len(guard_rows)} навыков класса")
    lines.append(f"({len(grouped)} уникальных названий) в диапазонах")
    lines.append("`8736–8897` и `9027–9034` (светлые/тёмные/великие/божественные/")
    lines.append("демонические варианты). Ниже — по уникальным названиям; полные")
    lines.append("описания по каждому ID — в `Данные/справочники/навыки_гвардеец.csv`.")
    lines.append("")
    lines.append("| ID навыков | Название | Статус персонажа | Эффект |")
    lines.append("|---|---|---|---|")
    for name, g in grouped.items():
        status = ", ".join(g["statuses"]) or "—"
        lines.append(
            f"| {compact_ids(g['ids'])} | {md_cell(name)} | {md_cell(status)} | "
            f"{md_cell(truncate(g['effect'], 260))} |"
        )
    lines.append("")

    lines.append("### Связанные статусы TeamState")
    lines.append("")
    lines.append("По совпадению названий с `buff_str.txt` (не все эффекты класса")
    lines.append("имеют отдельную запись TeamState; `Пульс Тени` и `Три высших мира`")
    lines.append("в `buff_str.txt` отсутствуют):")
    lines.append("")
    lines.append("| ID | Название | Категория | Описание |")
    lines.append("|---:|---|---|---|")
    related_ids = [278, 279, 622, 625, 627, 631]
    by_id = {r["id"]: r for r in statuses}
    for sid in related_ids:
        r = by_id.get(sid)
        if not r:
            continue
        lines.append(
            f"| {sid} | {md_cell(r['name'])} | {r['category_ru']} | {md_cell(r['desc'])} |"
        )
    lines.append("")

    if event_copy_names:
        lines.append("### Умения с именами Гвардейца в событийном блоке")
        lines.append("")
        lines.append("В тех же новых файлах есть копии умений класса для события")
        lines.append("«Снежная гора 2026» / линии заступника — они не перечислены в")
        lines.append("`profession_skills` для профессии 17 и не включены в таблицу класса:")
        lines.append("")
        lines.append(", ".join(f"`{sid}` {name}" for sid, name in event_copy_names))
        lines.append("")

    lines.append("## Как пересобрать")
    lines.append("")
    lines.append("```powershell")
    lines.append("python tools\\build_effects_tables.py <путь к распакованному configs>")
    lines.append("```")
    lines.append("")
    lines.append("Скрипт перезаписывает CSV в `Данные/справочники/` и этот документ.")
    lines.append("")

    OUT_DOC.write_text("\n".join(lines), encoding="utf-8")
    print(f"{OUT_DOC}: positive={counts['positive']} negative={counts['negative']} "
          f"special={counts['special']} mixed={counts['mixed']} neutral={counts['neutral']}")
    print(f"Гвардеец: {len(guard_rows)} навыков, {len(grouped)} уникальных названий")


if __name__ == "__main__":
    main()
