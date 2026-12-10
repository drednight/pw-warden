"""Собрать манифест иконок классов из public/class_icons.

Запуск:
    python tools\\make_class_icons.py

Имя класса берётся из имени файла без расширения и без числового префикса:
"00_Воин.png" и "Воин.png" дают класс «Воин». Сами файлы остаются на месте -
приложение читает их прямо из public/class_icons.
"""
from __future__ import annotations

import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
DIR = os.path.join(APP, "public", "class_icons")


def main() -> int:
    if not os.path.isdir(DIR):
        print("нет папки", DIR)
        return 1
    manifest: dict[str, str] = {}
    for name in sorted(os.listdir(DIR)):
        stem, ext = os.path.splitext(name)
        if ext.lower() not in (".png", ".webp", ".jpg", ".jpeg"):
            continue
        cls = re.sub(r"^\d+[_\- ]*", "", stem).strip()
        if cls:
            manifest[cls] = name
    with open(os.path.join(APP, "public", "class_icons.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False)
    print(f"иконок классов: {len(manifest)} -> {os.path.join(APP, 'public', 'class_icons.json')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
