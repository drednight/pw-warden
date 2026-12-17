"""Собрать карту «сетевой ID навыка → кадр атласа skill.webp».

Источник: экспорт `ElementSkill_64.dll::ElementSkill::GetIcon(id)`, который
возвращает GBK-имя `.dds` из клиентского `iconlist_skill`. Имена сверяются с
`public/atlases/skill.json` без учёта регистра. Результат — `src/data/skill_icons.json`.

Запуск: python tools\\extract_skill_icons.py
"""
from __future__ import annotations

import ctypes
import json
import os
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
ATLAS_JSON = os.path.join(APP, "public", "atlases", "skill.json")
OUT = os.path.join(APP, "src", "data", "skill_icons.json")
DLL_CANDIDATES = [
    r"C:\VK Play\Perfect World\element\x64\ElementSkill_64.dll",
    r"C:\Games\Rampage\Rampage\Rampage\element\ElementSkill_64.dll",
]
MAX_SKILL_ID = 30000


def export_rvas(path: str) -> dict[str, int]:
    """RVA экспортов PE-библиотеки по именам."""
    b = open(path, "rb").read()
    pe = struct.unpack_from("<I", b, 0x3C)[0]
    opt = pe + 24
    opt_size = struct.unpack_from("<H", b, pe + 20)[0]
    nsec = struct.unpack_from("<H", b, pe + 6)[0]
    sections = []
    for i in range(nsec):
        off = opt + opt_size + i * 40
        vs, va, rs, rp = struct.unpack_from("<IIII", b, off + 8)
        sections.append((va, vs, rp, rs))

    def rva2off(rva: int) -> int | None:
        for va, vs, rp, rs in sections:
            if va <= rva < va + max(vs, rs):
                return rp + rva - va
        return None

    exp_rva, _ = struct.unpack_from("<II", b, opt + 112)
    eo = rva2off(exp_rva)
    if eo is None:
        raise RuntimeError("не найден каталог экспортов")
    fields = struct.unpack_from("<IIHHIIIIIII", b, eo)
    nnames, funcs_rva, names_rva, ords_rva = fields[7], fields[8], fields[9], fields[10]
    nso, fso, oso = rva2off(names_rva), rva2off(funcs_rva), rva2off(ords_rva)
    out: dict[str, int] = {}
    for i in range(nnames):
        nrva = struct.unpack_from("<I", b, nso + i * 4)[0]
        o = rva2off(nrva)
        name = b[o : b.find(b"\0", o)].decode("latin1") if o is not None else ""
        ordidx = struct.unpack_from("<H", b, oso + i * 2)[0]
        out[name] = struct.unpack_from("<I", b, fso + ordidx * 4)[0]
    return out


def main() -> None:
    dll_path = next((p for p in DLL_CANDIDATES if os.path.exists(p)), None)
    if not dll_path:
        raise SystemExit("не найден ElementSkill_64.dll")
    atlas = json.load(open(ATLAS_JSON, encoding="utf-8"))
    index = {name.lower(): i for i, name in enumerate(atlas["names"])}

    dll = ctypes.WinDLL(dll_path)
    rvas = export_rvas(dll_path)
    key = "?GetIcon@ElementSkill@GNET@@SAPEBDI@Z"
    get_icon = ctypes.CFUNCTYPE(ctypes.c_char_p, ctypes.c_uint)(dll._handle + rvas[key])

    icons: dict[str, int] = {}
    missing: set[str] = set()
    for sid in range(1, MAX_SKILL_ID + 1):
        raw = get_icon(sid)
        if not raw:
            continue
        name = raw.decode("gbk", "replace").lower()
        if not name.endswith(".dds"):
            continue
        idx = index.get(name)
        if idx is None:
            missing.add(name)
        else:
            icons[str(sid)] = idx

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(
            {
                "tile": atlas["tile"],
                "columns": atlas["columns"],
                "rows": atlas["rows"],
                "source": "ElementSkill_64.dll GetIcon(id)",
                "icons": icons,
            },
            f,
            ensure_ascii=False,
            separators=(",", ":"),
        )
    print(
        f"навыков с иконкой: {len(icons)}, уникальных кадров: {len(set(icons.values()))}, "
        f"нет в атласе: {len(missing)} имён, файл: {OUT}"
    )


if __name__ == "__main__":
    main()
