# -*- coding: utf-8 -*-
"""Сопоставить runtime worldtag с подписями локаций из чата.

Пакет 4 (enter world) содержит:
    +4  u8  0
    +5  u24 worldtag (big-endian)
    +12 u32 тип (little-endian): 3 — мир, 31/41 — инстансы

Клиент также пишет в чат служебные метки:
    <11><Регион·Зона (x, y)><...>

Скрипт идёт по записям, находит пакеты 4 и метки `<11>`, связывает каждую
метку с последним пакетом 4 до неё и печатает CSV:
    worldtag;type;locations;recordings
"""

from __future__ import annotations

import csv
import os
import struct
import sys
from collections import defaultdict
from pathlib import Path


def cuint(buf: bytes, i: int) -> tuple[int, int]:
    x = buf[i]
    if x < 0x80:
        return x, i + 1
    if x < 0xC0:
        return ((x & 0x3F) << 8) | buf[i + 1], i + 2
    if x < 0xE0:
        return (
            ((x & 0x1F) << 24)
            | (buf[i + 1] << 16)
            | (buf[i + 2] << 8)
            | buf[i + 3],
            i + 4,
        )
    return struct.unpack(">I", buf[i + 1 : i + 5])[0], i + 5


def stream(recording: Path) -> Path | None:
    for p in (
        recording / "расшифровка" / "s2c.bin",
        recording / "s2c.bin",
        recording / "s2c_plain.bin",
    ):
        if p.is_file() and p.stat().st_size:
            return p
    return None


def packet4(recording: Path) -> list[tuple[int, int, int]]:
    """(offset, worldtag, type) для верхнеуровневых пакетов 4."""
    p = stream(recording)
    if p is None:
        return []
    buf = p.read_bytes()
    out: list[tuple[int, int, int]] = []
    pos = 0
    while pos < len(buf):
        try:
            op, q = cuint(buf, pos)
            ln, q = cuint(buf, q)
        except (IndexError, struct.error):
            break
        end = q + ln
        if end > len(buf):
            break
        if op == 4 and ln >= 16:
            body = buf[q:end]
            tag = int.from_bytes(body[5:8], "big")
            typ = int.from_bytes(body[12:16], "little")
            out.append((pos, tag, typ))
        pos = end
    return out


def location_markers(recording: Path) -> list[tuple[int, str]]:
    p = recording / "чат_весь.csv"
    if not p.is_file():
        return []
    out: list[tuple[int, str]] = []
    with p.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.reader(f, delimiter=";"):
            if len(row) < 9:
                continue
            text = row[7]
            if "<11><" not in text:
                continue
            start = text.find("<11><") + 5
            end = text.find("><", start)
            if end < 0:
                continue
            body = text[start:end]
            label = body.split(">")[0]
            # Убираем координаты из подписи, оставляем «Регион·Зона».
            if " (" in label:
                label = label.split(" (", 1)[0]
            try:
                offset = int(row[8])
            except ValueError:
                continue
            out.append((offset, label.strip()))
    return out


def main() -> int:
    args = sys.argv[1:]
    json_path: Path | None = None
    if "--json" in args:
        i = args.index("--json")
        if i + 1 >= len(args):
            print("после --json нужен путь", file=sys.stderr)
            return 2
        json_path = Path(args[i + 1])
        del args[i : i + 2]
    roots = args or [str(Path(__file__).resolve().parent.parent / "Запись")]
    recordings: list[Path] = []
    for root in roots:
        p = Path(root)
        if p.is_dir() and (p / "чат_весь.csv").is_file():
            recordings.append(p)
            continue
        if p.is_dir():
            recordings.extend(
                d
                for d in p.iterdir()
                if d.is_dir() and not d.name.startswith("_") and (d / "запись.pcap").is_file()
            )
    recordings.sort()

    by_tag: dict[tuple[int, int], dict[str, set[str]]] = defaultdict(
        lambda: {"locations": set(), "recordings": set()}
    )
    for rec in recordings:
        p4 = packet4(rec)
        markers = location_markers(rec)
        if not p4 or not markers:
            continue
        for offset, label in markers:
            active = [x for x in p4 if x[0] <= offset]
            if not active:
                continue
            _, tag, typ = active[-1]
            key = (tag, typ)
            by_tag[key]["locations"].add(label)
            by_tag[key]["recordings"].add(rec.name)

    if json_path:
        import json

        data = {
            str(tag): {
                "type": typ,
                "locations": sorted(v["locations"]),
                "recordings": sorted(v["recordings"]),
            }
            for (tag, typ), v in sorted(by_tag.items())
        }
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        return 0

    w = csv.writer(sys.stdout, delimiter=";", lineterminator="\n")
    w.writerow(["worldtag", "type", "locations", "recordings"])
    for (tag, typ), v in sorted(by_tag.items()):
        w.writerow(
            [
                tag,
                typ,
                " | ".join(sorted(v["locations"])),
                " | ".join(sorted(v["recordings"])),
            ]
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
