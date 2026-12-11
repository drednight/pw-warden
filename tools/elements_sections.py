# -*- coding: utf-8 -*-
"""Таблица секций elements.data: тип, записей, блок, смещение.

Формат заголовка и секций взят из docs/elements_data_план_2026-12-08.md.
Запуск: python tools/elements_sections.py <elements.data> [старая_таблица.csv]
"""
from __future__ import annotations

import csv
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent


def parse(path: Path):
    data = path.read_bytes()
    p = 0

    def u32():
        nonlocal p
        v = struct.unpack_from("<I", data, p)[0]
        p += 4
        return v

    version = u32()
    a = u32()
    count = u32()
    p += count
    b = u32()
    size1 = u32()
    p += size1
    c = u32()
    d = u32()
    size2 = u32()
    p += size2

    rows = []
    for t in range(1, 218):
        if t == 59:
            continue
        n = u32()
        if n == 0:
            rows.append((t, 0, 0, p))
            continue
        total = 0
        for _ in range(n):
            u32()
            total += struct.unpack_from("<H", data, p)[0]
            p += 2
        blen = u32()
        if blen != total:
            raise SystemExit(f"секция {t}: сумма {total} != блок {blen}")
        p += blen
        rows.append((t, n, blen, p))
    objects_at = p
    return dict(version=version, a=a, count=count, b=b, size1=size1, c=c, d=d,
                size2=size2, rows=rows, objects_at=objects_at, size=len(data), data=data)


def old_table(path: Path):
    out = {}
    with path.open(encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f, delimiter=";"):
            try:
                out[int(r["секция"])] = int(r["записей"])
            except (KeyError, ValueError):
                pass
    return out


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = Path(sys.argv[1])
    old = old_table(Path(sys.argv[2])) if len(sys.argv) > 2 else {}
    res = parse(path)
    print(f"файл: {path} ({res['size']} байт)")
    print(f"версия {res['version']:#x}, A {res['a']}, count {res['count']}, "
          f"size1 {res['size1']}, size2 {res['size2']}")
    print(f"секции до {res['objects_at']:#x}; непустых {sum(1 for r in res['rows'] if r[1])}")

    out = APP / "docs" / "elements_data_секции_2026-12-11.csv"
    with out.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["секция", "записей", "сжатый_блок", "конец_секции", "записей_в_старой_таблице", "разница"])
        for t, n, blen, end in res["rows"]:
            o = old.get(t, "")
            diff = (n - o) if o != "" else ""
            w.writerow([t, n, blen, end, o, diff])
    print("таблица:", out)

    diffs = [(t, n, old[t]) for t, n, _, _ in res["rows"] if t in old and n != old[t]]
    print(f"секций с другим числом записей: {len(diffs)}")
    for t, n, o in diffs[:15]:
        print(f"  {t}: было {o}, стало {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
