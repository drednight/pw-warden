# -*- coding: utf-8 -*-
"""Собрать все записи в один публикуемый набор.

Копирует только исходные pcap/pcapng и ключи:
  Данные/Записи/Мои/<запись>/*.pcap
  Данные/Записи/Мои/<запись>/ключи.txt
  Данные/ключи/keys.txt

Остальные файлы (база, расшифровка, таблицы, отчёты) не копируются
и остаются в .gitignore.

Запуск:
    python tools\\publish_recordings.py
    python tools\\publish_recordings.py --dry-run
    python tools\\publish_recordings.py --root "C:\\...\\Записи\\Мои"
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "Данные"
DEST = DATA / "Записи" / "Мои"
KEYS = DATA / "ключи" / "keys.txt"
PCAP_EXT = {".pcap", ".pcapng"}


def settings_roots() -> list[Path]:
    path = DATA / "настройки" / "settings.json"
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    out = []
    for raw in data.get("recording_dirs") or []:
        p = Path(raw)
        if p.is_dir():
            out.append(p)
    return out


def default_roots() -> list[Path]:
    roots = [
        DEST,
        DATA / "Записи" / "Присланные",
        *settings_roots(),
    ]
    out: list[Path] = []
    seen: set[str] = set()
    for p in roots:
        key = str(p.resolve()).lower()
        if key not in seen and p.is_dir():
            seen.add(key)
            out.append(p)
    return out


def pcaps_in(dir: Path) -> list[Path]:
    return sorted(
        p
        for p in dir.iterdir()
        if p.is_file() and p.suffix.lower() in PCAP_EXT
    )


def find_recordings(root: Path) -> list[Path]:
    found = []
    for dir in sorted(root.rglob("*")):
        if dir.is_dir() and pcaps_in(dir):
            found.append(dir)
    return found


def keys_from_file(path: Path) -> list[str]:
    if not path.is_file():
        return []
    return [
        line.strip()
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines()
        if line.strip().startswith("conn=")
    ]


def data_root_for_recording(dir: Path) -> Path | None:
    """Найти Данные для внешней папки записей."""
    for parent in [dir, *dir.parents]:
        if parent.name == "Данные":
            return parent
        if (parent / "ключи" / "keys.txt").is_file():
            return parent
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="Сбор pcap и ключей для публикации")
    ap.add_argument("--root", action="append", default=[], help="дополнительная папка записей")
    ap.add_argument("--dest", default=str(DEST), help="куда складывать записи")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    dest = Path(args.dest)
    roots = default_roots() + [Path(x) for x in args.root if Path(x).is_dir()]
    unique_roots, seen = [], set()
    for p in roots:
        key = str(p.resolve()).lower()
        if key not in seen:
            seen.add(key)
            unique_roots.append(p)

    all_keys: dict[str, str] = {}
    copied = skipped = records = 0
    copied_bytes = 0

    for data_root in [DATA, *[p for p in (data_root_for_recording(r) for r in unique_roots) if p]]:
        for line in keys_from_file(data_root / "ключи" / "keys.txt"):
            conn = line.split("|", 1)[0]
            all_keys.setdefault(conn, line)

    for root in unique_roots:
        if not root.is_dir():
            continue
        for src in find_recordings(root):
            name = src.name
            target = dest / name
            if target.exists():
                have = {p.name.lower() for p in pcaps_in(target)}
                want = {p.name.lower() for p in pcaps_in(src)}
                if want <= have:
                    skipped += 1
                    continue
                n = 2
                while (dest / f"{name} ({n})").exists():
                    n += 1
                target = dest / f"{name} ({n})"
            records += 1
            if not args.dry_run:
                target.mkdir(parents=True, exist_ok=True)
            for pcap in pcaps_in(src):
                out = target / pcap.name
                copied += 1
                copied_bytes += pcap.stat().st_size
                if not args.dry_run and not out.exists():
                    shutil.copy2(pcap, out)
            local = src / "ключи.txt"
            for line in keys_from_file(local):
                conn = line.split("|", 1)[0]
                all_keys.setdefault(conn, line)
            if local.is_file() and not args.dry_run:
                shutil.copy2(local, target / "ключи.txt")

    if not args.dry_run:
        dest.mkdir(parents=True, exist_ok=True)
        KEYS.parent.mkdir(parents=True, exist_ok=True)
        header = "# PWtool keys v1 | conn=IP:порт-IP:порт | kc,ks=ключ по 16 байт (hex)\n"
        KEYS.write_text(header + "\n".join(all_keys.values()) + "\n", encoding="utf-8")

    print(f"записей скопировано: {records}")
    print(f"пропущено (уже есть): {skipped}")
    print(f"pcap-файлов: {copied}, {copied_bytes / 1e9:.2f} ГБ")
    print(f"ключей: {len(all_keys)} -> {KEYS}")
    print(f"папка: {dest}")
    if args.dry_run:
        print("DRY-RUN: файлы не изменялись")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
