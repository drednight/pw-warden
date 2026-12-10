"""Нарезает игровые атласы .dds в один WebP и каталог имён для страницы ресурсов.

Запуск: python tools\\extract_atlases.py

Атласы остаются цельными: страница «Игровые ресурсы» показывает нужную
ячейку по координатам из iconlist_<kind>.txt. Так вместо десятков тысяч
файлов в public/ лежит по одному изображению на каталог.
"""
from __future__ import annotations

import json
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
SRC = r"C:\Projects\Клан-доблесть\PW-Tool\assets"
OUT = os.path.join(APP, "public", "atlases")

KINDS = {"guild": 16, "ivtrf": 32, "ivtrm": 32, "skill": 32, "state": 16}


def read_names(kind: str) -> list[str]:
    for suffix in (".utf8.txt", ".txt"):
        path = os.path.join(SRC, f"iconlist_{kind}{suffix}")
        if os.path.exists(path):
            with open(path, encoding="utf-8", errors="replace") as f:
                lines = f.read().splitlines()
            return [n.strip() for n in lines[4:]]
    return []


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    for kind, tile in KINDS.items():
        src = os.path.join(SRC, f"iconlist_{kind}.dds")
        if not os.path.exists(src):
            print(f"{kind}: нет {src}")
            continue
        img = Image.open(src).convert("RGBA")
        cols = img.width // tile
        rows = img.height // tile
        dst = os.path.join(OUT, f"{kind}.webp")
        img.save(dst, "WEBP", quality=90, method=4)
        names = read_names(kind)
        with open(os.path.join(OUT, f"{kind}.json"), "w", encoding="utf-8") as f:
            json.dump({"tile": tile, "columns": cols, "rows": rows, "names": names}, f, ensure_ascii=False)
        print(f"{kind}: {img.width}x{img.height}, тайл {tile}, имён {len(names)}, {os.path.getsize(dst) // 1024} КБ")


if __name__ == "__main__":
    main()
