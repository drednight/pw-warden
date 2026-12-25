# -*- coding: utf-8 -*-
"""Аудит расшифровок и разборов по локальным записям.

Проходит по `Данные/Записи/**/разбор.json`, собирает метрики покрытия
(расшифровано/потеряно/известно/неизвестно), пробелы (gaps), версии парсера
и расхождения с `покрытие.csv`. Ничего не изменяет.

Запуск:
    python tools\\decode_audit.py
    python tools\\decode_audit.py --root "Данные\\Записи"
    python tools\\decode_audit.py --json "Данные\\Записи\\аудит_расшифровок.json"
    python tools\\decode_audit.py --stale-only
    python tools\\decode_audit.py --strict
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RECORDINGS = ROOT / "Данные" / "Записи"
PARSE_MOD_RS = ROOT / "src-tauri" / "src" / "parse" / "mod.rs"


def current_parser_version() -> str | None:
    """Версия парсера из исходника, чтобы не хранить её копию в скрипте."""
    try:
        text = PARSE_MOD_RS.read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r'PARSER_VERSION\s*:\s*&str\s*=\s*"([^"]+)"', text)
    return m.group(1) if m else None


def rel(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.as_posix()


def read_coverage_csv(path: Path) -> dict[str, dict[str, int]] | None:
    """Вернуть строки `покрытие.csv` по потокам или None, если файла нет."""
    if not path.is_file():
        return None
    try:
        with path.open("r", encoding="utf-8", newline="") as f:
            rows = list(csv.reader(f, delimiter=";"))
        if not rows:
            return {}
        # В старых записях покрытие.csv без строки заголовка: первая строка — уже s2c/c2s.
        start = 0
        if rows[0] and rows[0][0].strip() == "поток":
            start = 1
        out: dict[str, dict[str, int]] = {}
        for row in rows[start:]:
            if not row or not row[0].strip():
                continue
            name = row[0].strip()
            row = row + [""] * (7 - len(row))
            out[name] = {}
            for idx, dst in enumerate(("total", "covered", "lost", "known", "unknown", "packets"), start=1):
                try:
                    out[name][dst] = int(row[idx].strip() or 0)
                except ValueError:
                    out[name][dst] = 0
        return out
    except OSError:
        return None


def collect_one(report_path: Path, recordings_root: Path, cur_version: str | None) -> dict:
    session = report_path.parent
    item: dict = {
        "recording": rel(session, recordings_root),
        "session": session.as_posix(),
        "parser_version": None,
        "error": "",
        "gaps": 0,
        "total": 0,
        "covered": 0,
        "lost": 0,
        "known": 0,
        "unknown": 0,
        "packets": 0,
        "coverage_pct": 0.0,
        "unknown_pct": 0.0,
        "streams": {},
        "coverage_csv_diff": [],
        "flags": [],
    }
    try:
        data = json.loads(report_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - в отчёт нужно попадёт любая причина
        item["error"] = f"не читается разбор.json: {exc}"
        item["flags"].append("bad_report")
        return item

    item["parser_version"] = data.get("parser_version")
    item["error"] = str(data.get("error") or "")
    item["gaps"] = int(data.get("gaps") or 0)

    for stream_name in ("s2c", "c2s"):
        st = data.get(stream_name) or {}
        if not isinstance(st, dict):
            continue
        vals = {k: int(st.get(k) or 0) for k in ("total", "covered", "lost", "known", "unknown", "packets")}
        item["streams"][stream_name] = vals
        for k, v in vals.items():
            item[k] += v

    if item["total"] > 0:
        item["coverage_pct"] = item["covered"] * 100.0 / item["total"]
        item["unknown_pct"] = item["unknown"] * 100.0 / item["total"]

    # Сверяем JSON с человекочитаемым покрытие.csv: расхождение = сигнал о баге.
    csv_rows = read_coverage_csv(session / "покрытие.csv")
    if csv_rows is not None:
        for stream_name in ("s2c", "c2s"):
            js = item["streams"].get(stream_name)
            cs = csv_rows.get(stream_name)
            if js is None or cs is None:
                if js is not None or cs is not None:
                    item["coverage_csv_diff"].append(f"{stream_name}: нет в одном из файлов")
                continue
            for k in ("total", "covered", "lost", "known", "unknown", "packets"):
                if js.get(k) != cs.get(k):
                    item["coverage_csv_diff"].append(f"{stream_name}.{k}: json={js.get(k)} csv={cs.get(k)}")

    flags = item["flags"]
    if item["error"]:
        flags.append("parse_error")
    if item["gaps"] > 0:
        flags.append("gaps")
    if item["lost"] > 0:
        flags.append("lost")
    if item["packets"] == 0:
        flags.append("zero_packets")
    if cur_version and item["parser_version"] and item["parser_version"] != cur_version:
        flags.append("stale_parser")
    if item["total"] > 0 and item["coverage_pct"] < 99.9:
        flags.append("low_coverage")
    if item["total"] > 0 and item["unknown_pct"] > 10.0:
        flags.append("high_unknown")
    if item["coverage_csv_diff"]:
        flags.append("coverage_csv_mismatch")
    return item


def build_report(recordings_root: Path, stale_only: bool = False) -> dict:
    cur_version = current_parser_version()
    items = []
    for rp in sorted(recordings_root.rglob("разбор.json")):
        item = collect_one(rp, recordings_root, cur_version)
        if stale_only and "stale_parser" not in item["flags"]:
            continue
        items.append(item)

    parser_counts = Counter(it["parser_version"] or "нет" for it in items)
    flag_counts = Counter(flag for it in items for flag in it["flags"])
    summary = {
        "root": recordings_root.as_posix(),
        "current_parser": cur_version,
        "recordings": len(items),
        "parser_versions": dict(parser_counts),
        "flags": dict(flag_counts),
        "total_bytes": sum(it["total"] for it in items),
        "covered_bytes": sum(it["covered"] for it in items),
        "lost_bytes": sum(it["lost"] for it in items),
        "unknown_bytes": sum(it["unknown"] for it in items),
        "known_bytes": sum(it["known"] for it in items),
        "gaps": sum(it["gaps"] for it in items),
        "packets": sum(it["packets"] for it in items),
    }
    if summary["total_bytes"] > 0:
        summary["coverage_pct"] = summary["covered_bytes"] * 100.0 / summary["total_bytes"]
        summary["unknown_pct"] = summary["unknown_bytes"] * 100.0 / summary["total_bytes"]
    else:
        summary["coverage_pct"] = 0.0
        summary["unknown_pct"] = 0.0

    return {"summary": summary, "recordings": items}


def print_text(report: dict, stale_only: bool = False) -> None:
    s = report["summary"]
    items = report["recordings"]
    print(f"Корень: {s['root']}")
    print(f"Текущий парсер: {s['current_parser'] or 'не найден'}")
    print(f"Записей с разбором: {s['recordings']}")
    print(f"Парсеры: " + ", ".join(f"{k}={v}" for k, v in sorted(s["parser_versions"].items())))
    print(
        "Итого байт: "
        f"всего={s['total_bytes']:,} расшифровано={s['covered_bytes']:,} "
        f"известно={s['known_bytes']:,} неизвестно={s['unknown_bytes']:,} потеряно={s['lost_bytes']:,} "
        f"(покрытие {s['coverage_pct']:.2f}%, неизвестно {s['unknown_pct']:.2f}%)"
    )
    print(f"Gaps: {s['gaps']} | пакетов: {s['packets']:,}")
    print("Флаги: " + (", ".join(f"{k}={v}" for k, v in sorted(s["flags"].items())) or "нет"))
    print()

    flagged = [it for it in items if it["flags"]]
    if not flagged:
        print("Проблемных записей нет.")
        return

    print("Записи с замечаниями:")
    for it in sorted(flagged, key=lambda x: (-len(x["flags"]), x["recording"])):
        flags = ",".join(it["flags"])
        print(
            f"  [{flags}] {it['recording']}\n"
            f"    parser={it['parser_version']} total={it['total']:,} "
            f"cov={it['coverage_pct']:.2f}% unk={it['unknown_pct']:.1f}% "
            f"gaps={it['gaps']} lost={it['lost']} packets={it['packets']}"
        )
        if it["error"]:
            print(f"    error: {it['error'][:180]}")
        for diff in it["coverage_csv_diff"][:5]:
            print(f"    csv: {diff}")
    print()

    # Сводка «худших» отдельно, чтобы было видно, с чего начинать.
    def show(title: str, rows: list[dict]) -> None:
        if not rows:
            return
        print(title)
        for it in rows:
            print(
                f"  {it['recording']} | parser={it['parser_version']} "
                f"cov={it['coverage_pct']:.2f}% unk={it['unknown_pct']:.1f}% "
                f"gaps={it['gaps']} lost={it['lost']}"
            )

    show(
        "Худшее покрытие:",
        sorted([it for it in items if it["total"] > 0], key=lambda x: x["coverage_pct"])[:8],
    )
    show(
        "Наибольшая доля unknown (при total >= 10 000):",
        sorted([it for it in items if it["total"] >= 10_000], key=lambda x: -x["unknown_pct"])[:8],
    )
    show(
        "Наибольшие потери/gaps:",
        sorted([it for it in items if it["gaps"] or it["lost"]], key=lambda x: -x["lost"])[:8],
    )
    if stale_only:
        print("Показаны только записи со старым парсером (--stale-only).")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Аудит расшифровок PW Warden")
    ap.add_argument("--root", type=Path, default=DEFAULT_RECORDINGS, help="корень записей (по умолчанию Данные/Записи)")
    ap.add_argument("--json", type=Path, default=None, help="сохранить машинный отчёт в JSON")
    ap.add_argument("--stale-only", action="store_true", help="показать только записи со старой версией парсера")
    ap.add_argument("--strict", action="store_true", help="вернуть код 1, если есть записи с замечаниями")
    args = ap.parse_args(argv)

    root = args.root
    if not root.is_absolute():
        root = (Path.cwd() / root).resolve()
    if not root.is_dir():
        print(f"Нет каталога записей: {root}", file=sys.stderr)
        return 2

    report = build_report(root, stale_only=args.stale_only)
    print_text(report, stale_only=args.stale_only)
    if args.json:
        out = args.json
        if not out.is_absolute():
            out = Path.cwd() / out
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nJSON-отчёт: {out}")

    if args.strict and any(it["flags"] for it in report["recordings"]):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
