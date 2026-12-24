# -*- coding: utf-8 -*-
"""Собрать src/data/team_states.json: ID TeamState → кадр иконки и русское имя.

Источники:
  - Y:/PW/Perfect World/element/x64/elementskill_64.dll — таблица TeamStateImp
    (ID, китайское имя/описание, имя .dds-иконки);
  - public/atlases/state.json — соответствие имени .dds → номер кадра state.webp;
  - Данные/справочники/buff_str.txt — русские названия/описания статусов.

Запуск: python tools/build_team_states.py
"""
from __future__ import annotations

import json
import re
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DLL = Path(r"Y:\PW\Perfect World\element\x64\elementskill_64.dll")
BUFF = ROOT / "Данные" / "справочники" / "buff_str.txt"
ATLAS = ROOT / "public" / "atlases" / "state.json"
OUT = ROOT / "src" / "data" / "team_states.json"

# Секции PE (RVA, file offset, raw size) для elementskill_64.dll 1.7.6.
SECTIONS = [
    (0x1000, 0x400, 0x59F200),
    (0x5A1000, 0x59F600, 0x433800),
    (0x9D5000, 0x9D2E00, 0x189000),
    (0xD5B000, 0xB5BE00, 0x4F800),
    (0xDAD000, 0xBABA00, 0x81600),
]
TABLE_OFFSET = 0x9D5A18
RECORD_SIZE = 32
IMAGE_BASE = 0x180000000


def file_offset(va: int) -> int | None:
    rva = va - IMAGE_BASE
    for vaddr, raw, size in SECTIONS:
        if vaddr <= rva < vaddr + size:
            return raw + (rva - vaddr)
    return None


def read_team_states(dll: bytes) -> dict[int, tuple[str, str]]:
    out: dict[int, tuple[str, str]] = {}
    off = TABLE_OFFSET
    for _ in range(5000):
        if off + RECORD_SIZE > len(dll):
            break
        sid = struct.unpack_from("<I", dll, off)[0]
        p_name, p_icon = struct.unpack_from("<QQ", dll, off + 4)
        zero = struct.unpack_from("<I", dll, off + 20)[0]
        o1, o2 = file_offset(p_name), file_offset(p_icon)
        if not (1 <= sid <= 20000 and o1 is not None and o2 is not None and zero == 0):
            break
        end = o1
        while end + 1 < len(dll) and not (dll[end] == 0 and dll[end + 1] == 0):
            end += 2
        name = dll[o1:end].decode("utf-16le", errors="replace")
        end = dll.find(b"\0", o2)
        icon = dll[o2:end].decode("gbk", errors="replace") if end >= 0 else ""
        out[sid] = (icon, name)
        off += RECORD_SIZE
    return out


def clean_buff_text(text: str) -> str:
    text = re.sub(r"\^[0-9a-fA-F]{6}", "", text)
    return re.sub(r"\s+", " ", text).strip()


def read_buff_names() -> dict[int, tuple[str, str]]:
    if not BUFF.is_file():
        return {}
    text = BUFF.read_bytes().decode("utf-16", errors="replace")
    out: dict[int, tuple[str, str]] = {}
    for m in re.finditer(r'(?m)^(\d+)\s+"([^"]*)"', text):
        sid = int(m.group(1))
        lines = m.group(2).splitlines()
        name = clean_buff_text(lines[0]) if lines else ""
        desc = clean_buff_text(" ".join(lines[1:])) if len(lines) > 1 else ""
        out[sid] = (name, desc)
    return out


def main() -> None:
    if not DLL.is_file():
        raise SystemExit(f"не найден {DLL}")
    dll = DLL.read_bytes()
    ru = read_buff_names()
    atlas = json.loads(ATLAS.read_text(encoding="utf-8"))
    frames = {name.lower(): i for i, name in enumerate(atlas["names"])}
    states = {}
    missing_frames = []
    for sid, (icon, cn) in sorted(read_team_states(dll).items()):
        frame = frames.get(icon.lower()) if icon else None
        if frame is None:
            missing_frames.append((sid, icon))
        cn_name, _, cn_desc = cn.partition("\r")
        ru_name, ru_desc = ru.get(sid, ("", ""))
        name = ru_name or clean_buff_text(cn_name)
        desc = ru_desc or clean_buff_text(cn_desc)
        if not desc:
            # Для части старых баффов в клиенте только имя без описания.
            desc = ""
        entry = {"name": name}
        if desc:
            entry["desc"] = desc
        if frame is not None:
            entry["frame"] = frame
        states[str(sid)] = entry
    data = {
        "tile": atlas["tile"],
        "columns": atlas["columns"],
        "rows": atlas["rows"],
        "states": states,
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{OUT}: {len(states)} статусов, без кадра {len(missing_frames)}")


if __name__ == "__main__":
    main()
