# -*- coding: utf-8 -*-
"""Распаковка строк elements.data (MPPC) и выгрузка в CSV.

Запуск:
    python tools\\elements_extract.py <elements.data> [--sections 1,98] [--out файл.csv]

MPPC-декодер повторяет логику клиента: битовый поток MSB-first, литералы
`0`+7 бит и `10`+7 бит (старший бит), совпадения с дистанциями 1–63/64–319/320+.
"""
from __future__ import annotations

import csv
import sys
from pathlib import Path

from elements_sections import parse


class Bits:
    def __init__(self, data: bytes):
        self.data = data
        self.at = 0

    @property
    def remaining(self) -> int:
        return len(self.data) * 8 - self.at

    def read(self, n: int) -> int:
        if n < 0 or n > 24 or n > self.remaining:
            raise ValueError("поток MPPC обрезан")
        v = 0
        for _ in range(n):
            v = (v << 1) | ((self.data[self.at // 8] >> (7 - self.at % 8)) & 1)
            self.at += 1
        return v

    def peek(self, n: int) -> int:
        at = self.at
        v = self.read(n)
        self.at = at
        return v

    def align(self) -> None:
        pad = (8 - self.at % 8) % 8
        if pad > self.remaining or (pad > 0 and self.read(pad) != 0):
            raise ValueError("неверное выравнивание MPPC")

    def rest_zero(self) -> bool:
        at = self.at
        ok = True
        while self.remaining > 0:
            if self.read(1) != 0:
                ok = False
                break
        self.at = at
        return ok


def mppc_decode_into(out: bytearray, packed: bytes) -> None:
    """Распаковать поток MPPC, дописав в `out`.

    Секции elements.data сжаты как последовательность потоков одной записи
    за другой, но история MPPC не сбрасывается между записями. Поэтому
    декодировать записи по отдельности нельзя: нужно передавать общий буфер.
    """
    bits = Bits(packed)
    while bits.remaining > 0:
        if bits.remaining <= 31 and bits.rest_zero():
            break
        if bits.remaining >= 10 and bits.peek(10) == 0x3C0:
            bits.read(10)
            bits.align()
            break
        if bits.read(1) == 0:
            out.append(bits.read(7))
            continue
        if bits.read(1) == 0:
            out.append(0x80 | bits.read(7))
            continue
        if bits.read(1) == 0:
            dist = 320 + bits.read(13)
        elif bits.read(1) == 0:
            dist = 64 + bits.read(8)
        else:
            dist = bits.read(6)
        if dist == 0:
            bits.align()
            continue
        ones = 0
        while bits.read(1) != 0:
            ones += 1
            if ones > 11:
                raise ValueError("неверный префикс длины MPPC")
        length = 3 if ones == 0 else (1 << (ones + 1)) + bits.read(ones + 1)
        if dist > 8191 or dist > len(out):
            raise ValueError(f"ссылка MPPC вне истории: {dist} при {len(out)}")
        for _ in range(length):
            out.append(out[-dist])


def mppc_decode(packed: bytes) -> bytes:
    """Распаковать один самостоятельный поток MPPC до конца."""
    out = bytearray()
    mppc_decode_into(out, packed)
    return bytes(out)


def utf16_strings(data: bytes) -> list[str]:
    """Все читаемые UTF-16LE строки из распакованного блока."""
    text = data.decode("utf-16le", "replace")
    out = []
    for part in text.split("\x00"):
        part = part.strip()
        if len(part) >= 2 and any(c.isalpha() for c in part) and all(c.isprintable() for c in part):
            out.append(part)
    return out


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = Path(sys.argv[1])
    only = None
    out_path = None
    i = 2
    while i < len(sys.argv):
        if sys.argv[i] == "--sections" and i + 1 < len(sys.argv):
            only = {int(x) for x in sys.argv[i + 1].split(",")}
            i += 2
        elif sys.argv[i] == "--out" and i + 1 < len(sys.argv):
            out_path = Path(sys.argv[i + 1])
            i += 2
        else:
            i += 1
    res = parse(path)
    data = res["data"]
    pos = 0
    # повторно идём по файлу: заголовок уже разобран в parse, секции читаем заново
    # (parse возвращает только смещения конца; проще пройти ещё раз).
    p = 0

    def u32():
        nonlocal p
        import struct
        v = struct.unpack_from("<I", data, p)[0]
        p += 4
        return v

    u32(); u32(); n = u32(); p += n
    u32(); s = u32(); p += s
    u32(); u32(); s = u32(); p += s

    rows = []
    for t in range(1, 218):
        if t == 59:
            continue
        count = u32()
        if count == 0:
            continue
        recs = []
        total = 0
        for _ in range(count):
            rid = u32()
            import struct
            csize = struct.unpack_from("<H", data, p)[0]
            p += 2
            recs.append((rid, csize))
            total += csize
        blen = u32()
        block = data[p:p + blen]
        p += blen
        if only is not None and t not in only:
            continue
        off = 0
        # История MPPC общая для всех записей секции.
        decoded = bytearray()
        for rid, csize in recs:
            chunk = block[off:off + csize]
            off += csize
            start = len(decoded)
            try:
                mppc_decode_into(decoded, chunk)
            except ValueError:
                continue
            raw = bytes(decoded[start:])
            names = utf16_strings(raw)
            if names:
                rows.append((t, rid, len(raw), names[0]))
    out = out_path or (Path(__file__).resolve().parent.parent / "docs" / "elements_data_строки_2026-12-11.csv")
    with out.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["секция", "id", "длина", "строка"])
        w.writerows(rows)
    print(f"строк: {len(rows)} -> {out}")
    for r in rows[:10]:
        print(" ", r)
    return 0


if __name__ == "__main__":
    sys.exit(main())
