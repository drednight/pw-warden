"""Извлечь ресурсы из установленной игры в public/ приложения.

Запуск:
    python tools\\extract_assets.py

Что делает:
  * смайлы: читает surfaces.pck, достаёт Emotions<N>.dds и нарезает кадры
    каждого смайла по chat_smileys.csv (кадр и число кадров) в анимированные
    WebP: public/smileys/<набор>_<номер>.webp + public/smileys.json;
  * иконки гильдий: режет атлас iconlist_guild.dds по списку кадров и сохраняет
    PNG только для известных гильдий: public/guild_icons/<вариант>_<id>.png
    + public/guild_icons.json.

Зависимости: Pillow, а также файлы игры и проекта PWtool рядом.
"""
from __future__ import annotations

import csv
import io
import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
PWTOOL = r"C:\Projects\Клан-доблесть\PW-Tool"
GAME = r"C:\VK Play\Perfect World\element"
PUBLIC = os.path.join(APP, "public")

sys.path.insert(0, os.path.join(PWTOOL, "tools"))
import make_smileys as ms  # noqa: E402  (переиспользуем чтение .pck)

TILE = 32


def smileys() -> None:
    pck = os.path.join(GAME, "surfaces.pck")
    out = os.path.join(PUBLIC, "smileys")
    os.makedirs(out, exist_ok=True)
    buf = open(pck, "rb").read()
    entries = {e[0]: e for e in ms.read_directory(buf)}

    catalog: dict[tuple[int, int], tuple[str, int, int]] = {}
    csv_path = os.path.join(PWTOOL, "rust", "src", "data", "chat_smileys.csv")
    with open(csv_path, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f, delimiter=";"):
            catalog[(int(row["set"]), int(row["index"]))] = (
                row["name"],
                int(row["frame"]),
                int(row["frames"]),
            )

    manifest = []
    for n in range(32):
        key_txt = f"surfaces/ingame/emotions{n}.txt"
        key_dds = f"surfaces/ingame/emotions{n}.dds"
        if key_dds not in entries:
            continue
        blob = ms.read_entry(buf, entries[key_dds])
        if blob[:4] != b"DDS ":
            blob = ms.raw_to_dds(blob)
        try:
            sheet = Image.open(io.BytesIO(blob)).convert("RGBA")
        except Exception as e:  # noqa: BLE001
            print(f"набор {n}: DDS не открылся ({e})")
            continue
        cols = sheet.width // TILE
        available = cols * (sheet.height // TILE)
        for (s, idx), (name, start, count) in sorted(catalog.items()):
            if s != n or count <= 0 or start < 0 or start >= available:
                continue
            frames = []
            for k in range(min(count, available - start)):
                f = start + k
                tx, ty = f % cols, f // cols
                frames.append(
                    sheet.crop((tx * TILE, ty * TILE, tx * TILE + TILE, ty * TILE + TILE))
                )
            if not frames:
                continue
            path = os.path.join(out, f"{n}_{idx}.webp")
            try:
                frames[0].save(
                    path,
                    format="WEBP",
                    save_all=True,
                    append_images=frames[1:],
                    duration=200,
                    loop=0,
                )
            except Exception as e:  # noqa: BLE001
                print(f"набор {n} смайл {idx}: {e} (размер {frames[0].size}, кадров {len(frames)})")
                continue
            manifest.append(
                {"set": n, "index": idx, "name": name, "frames": count, "file": f"smileys/{n}_{idx}.webp"}
            )
    with open(os.path.join(PUBLIC, "smileys.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False)
    print(f"смайлов: {len(manifest)}")


def guild_icons() -> None:
    atlas_path = os.path.join(PWTOOL, "assets", "iconlist_guild.dds")
    list_path = os.path.join(PWTOOL, "assets", "iconlist_guild.txt")
    out = os.path.join(PUBLIC, "guild_icons")
    os.makedirs(out, exist_ok=True)
    atlas = Image.open(atlas_path).convert("RGBA")
    lines = open(list_path, encoding="utf-8", errors="replace").read().splitlines()
    files = lines[4:]
    known: set[int] = set()
    for r in csv.reader(
        open(os.path.join(PWTOOL, "PWtool", "База", "гильдии.csv"), encoding="utf-8-sig"),
        delimiter=";",
    ):
        if r and r[0].isdigit():
            known.add(int(r[0]))
    manifest: dict[str, list[str]] = {}
    for index, raw in enumerate(files):
        name = raw.strip()
        if "_" not in name or not name.lower().endswith(".dds"):
            continue
        left, right = name.rsplit("_", 1)
        num = right[:-4].strip()
        if not left.strip().isdigit() or not num.isdigit():
            continue
        gid = int(num)
        if gid not in known:
            continue
        row, col = index // 256, index % 256
        # Список кадров длиннее атласа: записи за его пределами пропускаем.
        if row >= atlas.height // 16 or col >= atlas.width // 16:
            continue
        tile = atlas.crop((col * 16, row * 16, col * 16 + 16, row * 16 + 16))
        fname = f"{left.strip()}_{gid}.png"
        tile.save(os.path.join(out, fname), "PNG")
        manifest.setdefault(str(gid), []).append(fname)
    with open(os.path.join(PUBLIC, "guild_icons.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False)
    print(f"гильдий с иконками: {len(manifest)}")


if __name__ == "__main__":
    os.makedirs(PUBLIC, exist_ok=True)
    smileys()
    guild_icons()
