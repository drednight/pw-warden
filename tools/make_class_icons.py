"""Собрать иконки классов из assets/class_icons в public/.

Запуск:
    python tools\\make_class_icons.py

Имя класса берётся из имени файла без расширения и без числового префикса:
"00_Воин.png" и "Воин.png" дают класс «Воин».
"""
from __future__ import annotations

import json
import os
import re
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
SRC = os.path.join(APP, "assets", "class_icons")
DST = os.path.join(APP, "public", "class_icons")


def main() -> int:
    os.makedirs(DST, exist_ok=True)
    manifest: dict[str, str] = {}
    if not os.path.isdir(SRC):
        print("нет папки", SRC)
        return 1
    for name in sorted(os.listdir(SRC)):
        stem, ext = os.path.splitext(name)
        if ext.lower() not in (".png", ".webp", ".jpg", ".jpeg"):
            continue
        cls = re.sub(r"^\d+[_\- ]*", "", stem).strip()
        if not cls:
            continue
        out = f"{cls}{ext.lower()}"
        shutil.copyfile(os.path.join(SRC, name), os.path.join(DST, out))
        manifest[cls] = out
    with open(os.path.join(APP, "public", "class_icons.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False)
    print(f"иконок классов: {len(manifest)} -> {DST}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
