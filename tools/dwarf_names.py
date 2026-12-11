# -*- coding: utf-8 -*-
import re
import sys

from elftools.elf.elffile import ELFFile

path = sys.argv[1]
pat = re.compile(sys.argv[2], re.I)
elf = ELFFile(open(path, "rb"))
dwarf = elf.get_dwarf_info()
seen = {}
for cu in dwarf.iter_CUs():
    for die in cu.iter_DIEs():
        if die.tag not in ("DW_TAG_structure_type", "DW_TAG_class_type", "DW_TAG_union_type"):
            continue
        a = die.attributes.get("DW_AT_name")
        if a is None:
            continue
        name = a.value.decode("utf-8", "replace")
        if not pat.search(name):
            continue
        if any(x in name for x in ("std::", "__gnu", "allocator", "iterator", "_Rb_tree", "pair<", "vector<", "map<", "set<")):
            continue
        size = die.attributes.get("DW_AT_byte_size")
        seen.setdefault(name, size.value if size else -1)
for name in sorted(seen):
    print(f"{seen[name]:>6}  {name}")
print("всего", len(seen))
