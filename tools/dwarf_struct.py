# -*- coding: utf-8 -*-
"""Печатает DWARF-описание структур по подстроке имени."""
import sys

from elftools.elf.elffile import ELFFile

path = sys.argv[1]
needles = {n.strip().lower() for n in sys.argv[2].split(",")}
elf = ELFFile(open(path, "rb"))
dwarf = elf.get_dwarf_info()

names = {}
for cu in dwarf.iter_CUs():
    for die in cu.iter_DIEs():
        a = die.attributes.get("DW_AT_name")
        if a is not None:
            try:
                names[die.offset] = a.value.decode("utf-8", "replace")
            except Exception:
                pass


def type_name(die):
    ref = die.attributes.get("DW_AT_type")
    if ref is None:
        return "void"
    target = names.get(ref.value)
    if target is None:
        try:
            target = names.get(die.cu.cu_offset + ref.value)
        except Exception:
            target = None
    if target:
        return target
    return f"#{ref.value}"


count = 0
for cu in dwarf.iter_CUs():
    for die in cu.iter_DIEs():
        name = names.get(die.offset, "")
        if name.lower() not in needles:
            continue
        if die.tag not in ("DW_TAG_structure_type", "DW_TAG_class_type", "DW_TAG_union_type"):
            continue
        count += 1
        print(f"=== {name} ({die.tag}, {die.attributes.get('DW_AT_byte_size').value if die.attributes.get('DW_AT_byte_size') else '?'} байт)")
        for child in die.iter_children():
            if child.tag not in ("DW_TAG_member", "DW_TAG_inheritance"):
                continue
            cn = child.attributes.get("DW_AT_name")
            cn = cn.value.decode("utf-8", "replace") if cn else "?"
            off = child.attributes.get("DW_AT_data_member_location")
            off = off.value if off else 0
            print(f"  +{off:<5} {type_name(child):40} {cn}")
print("структур:", count)
