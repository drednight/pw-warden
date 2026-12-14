#!/usr/bin/env python3
"""ГВГ: разбор урона по драконам из записи PWtool.

Берёт папку записи (PWtool\\Записи\\<запись>\\), где лежат расшифрованный поток
`s2c.bin` и карта времени `s2c_time.csv`, и строит раздел «ГВГ» рядом с ними:

    <запись>\\ГВГ\\ГВГ_разбор.md                  читаемый разбор (по каждому дракону)
    <запись>\\ГВГ\\ГВГ_сводка.csv                 сводка по драконам
    <запись>\\ГВГ\\ГВГ_дракон_N_<имя>.csv         все игроки дракона: урон, записи, навыки
    <запись>\\ГВГ\\ГВГ_навыки_дракон_N_<имя>.csv  урон по навыкам
    <запись>\\ГВГ\\ГВГ_разбор.pdf                 то же в PDF (нужны reportlab и matplotlib;
                                                 иначе используется tools\\md_to_pdf.py)

Вкладка «Разборы» программы находит эти файлы сама: Markdown и CSV открываются
внутри программы, PDF — системным просмотрщиком.

Что берётся откуда:
  * удары: две записи урона в s2c (0x78 — обычная атака, 0x8f — навык);
  * появление дракона, победа и сторона-победитель: системные сообщения чата в s2c;
  * время: s2c_time.csv (секунды от начала записи) + время начала записи из имени папки;
  * ники, классы, состав Eternals, названия навыков, ХП монстров: pwtool.db.

Запуск:
    python tools\\gvg_report.py "PWtool\\Записи\\2026-12-06_20-17-10"
    python tools\\gvg_report.py <запись> --location "20:00=Фенрир,22:00=..." --icons <папка_иконок>

Только стандартная библиотека; для PDF дополнительно: pip install reportlab matplotlib
"""
from __future__ import annotations

import argparse
import bisect
import collections
import csv
import datetime
import html
import os
import re
import sqlite3
import struct
import subprocess
import sys
from pathlib import Path

CAP = 100000                       # потолок урона по дракону
OUR_CLAN, ENEMY_CLAN = "Eternals", "Aura"
MSK = datetime.timezone(datetime.timedelta(hours=3))
AUTO = "Автоатака"
SECTION = "ГВГ"                    # имя папки раздела внутри записи

# Форматы записей урона внутри пакета 0x22 (GamedataSend): (подпись, смещение урона, смещение навыка)
SIGS = {
    "0x78": (re.compile(re.escape(b"\x22\x18\x17\x78\x00")), 13, None),
    "0x8f": (re.compile(re.escape(b"\x22\x1d\x1c\x8f\x00")), 17, 13),
}
CLASS_STD = {0: "Воин", 1: "Маг", 2: "Шаман", 3: "Друид", 4: "Оборотень", 5: "Убийца",
             6: "Лучник", 7: "Жрец", 8: "Страж", 9: "Мистик", 10: "Гост", 11: "Жнец",
             14: "Странник", 16: "Дух Крови"}
PLAYER_REC = re.compile(rb"\x5c([\x80-\xbf][\x00-\xff])\x00\x00\x00\x00\x7b\x60\xe1\x30\x00\x0a\x99\x65\x01")
UTF16_TEXT = re.compile(rb"(?:[\x20-\x7e]\x00|[\x00-\xff]\x04){6,}")


# ---------------------------------------------------------------- вспомогательное
def fmt(n) -> str:
    return f"{int(round(n)):,}".replace(",", " ")


def kk(n) -> str:
    return f"{n / 1e6:.2f}кк"


def nick_ok(name: str) -> bool:
    """ник правдоподобен: 1–20 символов латиницы, кириллицы, цифр и ASCII-знаков"""
    return 1 <= len(name) <= 20 and all((ord(c) < 0x80 and c.isprintable()) or "\u0400" <= c <= "\u04ff" for c in name)


def is_nonplayer(pid: int) -> bool:
    """семейство id мобов/питомцев/призывов вида ?7f0xxxxx"""
    return ((pid & 0x1FFFFFFF) >> 20) == 0x7F


def safe_name(s: str) -> str:
    return re.sub(r"[^\w\-]+", "_", s, flags=re.UNICODE).strip("_")


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig")


# ---------------------------------------------------------------- время
class TimeMap:
    """смещение в s2c -> секунды от начала записи (s2c_time.csv: «offset;seconds»)"""

    def __init__(self, rec: Path, pc_tz: float | None):
        self.offsets: list[int] = []
        self.secs: list[float] = []
        f = rec / "s2c_time.csv"
        if f.exists():
            for i, line in enumerate(read_text(f).splitlines()):
                if i == 0 or not line.strip():
                    continue
                p = line.split(";")
                try:
                    self.offsets.append(int(p[0]))
                    self.secs.append(float(p[1].replace(",", ".")))
                except (ValueError, IndexError):
                    continue
        self.exact = len(self.offsets) >= 2
        self.start = self._start(rec, pc_tz)

    @staticmethod
    def _start(rec: Path, pc_tz: float | None) -> datetime.datetime:
        """момент начала записи: имя папки `ГГГГ-ММ-ДД_чч-мм-сс` — это местное время ПК"""
        try:
            naive = datetime.datetime.strptime(rec.name, "%Y-%m-%d_%H-%M-%S")
        except ValueError:
            return datetime.datetime.fromtimestamp(rec.stat().st_mtime, MSK)
        if pc_tz is None:
            return naive.astimezone().astimezone(MSK)             # часовой пояс этого ПК
        return naive.replace(tzinfo=datetime.timezone(datetime.timedelta(hours=pc_tz))).astimezone(MSK)

    def at(self, off: int) -> datetime.datetime:
        """московское время блока, в котором лежит смещение"""
        if not self.offsets:
            return self.start
        k = max(bisect.bisect_right(self.offsets, off) - 1, 0)
        return self.start + datetime.timedelta(seconds=self.secs[k])


def stamp(t: datetime.datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M:%S.") + f"{t.microsecond // 1000:03d}"


# ---------------------------------------------------------------- справочники (pwtool.db)
class Book:
    def __init__(self, db: Path | None, rec_name: str, pc_tz: float | None):
        self.nick: dict[int, str] = {}
        self.cls: dict[int, str] = {}
        self.eternals: set[int] = set()
        self.skill: dict[int, tuple[str, bool]] = {}
        self.icon: dict[int, str] = {}
        self.clan_ids = {OUR_CLAN: 1613, ENEMY_CLAN: 93015}
        self.con: sqlite3.Connection | None = None
        self.session: int | None = None
        if not db or not db.exists():
            return
        self.con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        q = self.con.execute
        for i, n, c in q("select id, nickname, class from characters"):
            self.nick[i] = n
            self.cls[i] = c
        row = q("select id from sessions where name=?", (rec_name,)).fetchone()
        self.session = row[0] if row else None
        if self.session is not None:
            s = (self.session,)
            for k, v in q("select entity_key, value from observations where session_id=? and entity='character' and field='Никнейм'", s):
                if k.isdigit(): self.nick[int(k)] = v
            for k, v in q("select entity_key, value from observations where session_id=? and entity='character_candidate' and field='ID сущности в пакете'", s):
                if v.isdigit(): self.nick.setdefault(int(v), k)
            for k, v in q("select entity_key, value from observations where session_id=? and entity='character' and field='Класс'", s):
                if k.isdigit(): self.cls[int(k)] = v
            for (k,) in q("select entity_key from observations where session_id=? and field='Клан' and value=?", (self.session, OUR_CLAN)):
                if k.isdigit(): self.eternals.add(int(k))
        for i, name, status, prio in q("select id, name, status, priority from skill_names order by priority"):
            self.skill[i] = (name, status == "точно")           # с наибольшим приоритетом — последним
        for i, ic in q("select id, icon from skills where icon != ''"):
            self.icon[i] = ic
        for gid, name in q("select id, name from guilds where name in (?, ?)", (OUR_CLAN, ENEMY_CLAN)):
            self.clan_ids[name] = gid
        self.guild: dict[int, str] = {}
        try:
            for cid, gname in q("select c.id, coalesce(g.name,'') from characters c "
                                "left join guilds g on g.id=c.guild_id"):
                self.guild[cid] = gname
        except sqlite3.OperationalError:
            pass

    def machines(self):
        """Владение осадными машинами: пары machine ← player из machine_binds."""
        if not self.con or self.session is None:
            return []
        try:
            rows = self.con.execute(
                "select machine, player, time from machine_binds "
                "where session_id=? and time is not null order by time",
                (self.session,)).fetchall()
        except sqlite3.OperationalError:
            return []
        cur: dict[int, list] = {}
        spans = []
        for machine, player, t in rows:
            if player not in self.nick:
                continue
            c = cur.get(player)
            if c and c[0] == machine and t - c[2] <= 60:
                c[2] = t
                continue
            if c:
                spans.append((c[0], player, c[1], c[2]))
            cur[player] = [machine, t, t]
        for player, c in cur.items():
            spans.append((c[0], player, c[1], c[2]))
        spans.sort(key=lambda x: x[2])
        return [dict(machine=m, player=p, nick=self.nick.get(p, ""),
                     guild=self.guild.get(p, ""), start=datetime.datetime.fromtimestamp(a, MSK),
                     end=datetime.datetime.fromtimestamp(b, MSK))
                for m, p, a, b in spans]

    def skill_name(self, k) -> str:
        if k is None or k == "авто":
            return AUTO
        n = self.skill.get(k)
        if not n:
            return f"id {k}"
        return n[0]

    def monster_hp(self, name: str):
        """ХП и ID шаблонов монстра по названию (боевые шаблоны с наибольшим ХП)"""
        if not self.con:
            return None
        rows = self.con.execute("select id, hp from monsters where name=?", (name,)).fetchall()
        if not rows:
            return None
        top = max(h for _, h in rows)
        return top, [i for i, h in rows if h == top]


# ---------------------------------------------------------------- разбор потока
def scan_players(data: bytes) -> dict[int, tuple[str, int | None]]:
    """записи игроков (опкод 0x5c): id (big-endian), ник UTF-16LE, код класса (байт +7 после ника)"""
    out: dict[int, tuple[str, int | None]] = {}
    for m in PLAYER_REC.finditer(data):
        ln = ((m.group(1)[0] << 8) | m.group(1)[1]) & 0x3FFF
        pay = data[m.start() + 3: m.start() + 3 + ln]
        if len(pay) < 19:
            continue
        pid = struct.unpack(">I", pay[13:17])[0]
        n = pay[17]
        name = pay[18:18 + n].decode("utf-16le", "replace")
        rest = pay[18 + n:]
        out.setdefault(pid, (name if nick_ok(name) else "", rest[7] if len(rest) > 7 else None))
    return out


def scan_hits(data: bytes):
    """все записи урона: (смещение, атакующий, цель, урон, навык, формат)"""
    out = []
    for kind, (rx, doff, soff) in SIGS.items():
        for m in rx.finditer(data):
            j = m.start()
            att, tgt, dmg = (struct.unpack_from("<I", data, j + o)[0] for o in (5, 9, doff))
            skill = struct.unpack_from("<H", data, j + soff)[0] if soff else None
            out.append((j, att & 0x7FFFFFFF, tgt, dmg, skill, kind))   # старший бит атакующего — флаг события
    out.sort()
    return out


def scan_messages(data: bytes):
    """системные сообщения о драконах: появление и победа стороны"""
    spawns, wins = [], []
    for m in UTF16_TEXT.finditer(data):
        try:
            s = m.group().decode("utf-16le")
        except UnicodeDecodeError:
            continue
        mm = re.search(r"((?:Дракон|Древний дракон|Дракон бездны)[^!]*?) появился в своем логове", s) or \
            re.search(r"([А-Яа-я ]*[Дд]ракон[А-Яа-я ]*?) появился в своем логове", s)
        if "появился в своем логове" in s:
            name = (mm.group(1) if mm else s.split(" появился")[0]).strip()
            name = re.sub(r"^[^А-ЯЁ]+", "", name)
            spawns.append((m.start(), name))
        elif "победили дракона" in s:
            side = "защитники" if "Защитники победили дракона" in s else "атакующие" if "Атакующие победили дракона" in s else None
            if side:
                wins.append((m.start(), side))
    return spawns, wins


LOC_RE = re.compile(r"<11><([^>]*?) \((\d+),\s*(\d+)\)>")


def scan_locations(rec: Path):
    """позиционные отметки клиента из чата: <11><Регион·Зона (x, y)><...>"""
    p = rec / "чат_весь.csv"
    out = []
    if not p.exists():
        return out
    with p.open(encoding="utf-8-sig", errors="replace", newline="") as f:
        for row in csv.DictReader(f, delimiter=";"):
            m = LOC_RE.search(row.get("текст") or "")
            if not m:
                continue
            try:
                off = int(row.get("смещение") or 0)
            except ValueError:
                continue
            out.append(dict(off=off, name=m.group(1).strip(), x=int(m.group(2)), y=int(m.group(3))))
    out.sort(key=lambda l: l["off"])
    return out


# ---------------------------------------------------------------- модель отчёта
class Dragon:
    pass


def build(rec: Path, db: Path | None, pc_tz, locations: dict[str, str]):
    data = (rec / "s2c.bin").read_bytes()
    tmap = TimeMap(rec, pc_tz)
    book = Book(db, rec.name, pc_tz)
    players = scan_players(data)
    hits_all = scan_hits(data)
    spawns, wins = scan_messages(data)
    locs = scan_locations(rec)

    caps = collections.Counter(h[2] for h in hits_all if h[3] == CAP and h[2] & 0x80000000)
    mobs = sorted((t for t, c in caps.items() if c >= 20), key=lambda t: min(h[0] for h in hits_all if h[2] == t and h[3] == CAP))
    roster = set(book.eternals)
    god_ids = {k for k, (name, _) in book.skill.items() if name == "Покров света"}

    # коды классов из пакета -> названия, сверка по персонажам Eternals из базы
    vote = collections.defaultdict(collections.Counter)
    for pid, (_, code) in players.items():
        if code is not None and pid in book.cls:
            vote[code][book.cls[pid]] += 1
    code_cls = dict(CLASS_STD)
    for code, c in vote.items():
        code_cls[code] = c.most_common(1)[0][0]

    def info(pid: int):
        nick0, code = players.get(pid, ("", None))
        nick = book.nick.get(pid) or nick0
        cls = book.cls.get(pid) or (code_cls.get(code, "") if code is not None else "")
        if is_nonplayer(pid):
            clan = "Не игрок"
        elif pid in roster:
            clan = OUR_CLAN
        else:
            clan = ENEMY_CLAN                      # в бою два клана: не Eternals = Aura
        return nick, cls, clan

    dragons: list[Dragon] = []
    for mob in mobs:
        rs = [h for h in hits_all if h[2] == mob and 0 <= h[3] <= CAP and not is_nonplayer(h[1])]
        cap_offs = [h[0] for h in rs if h[3] == CAP]
        t_lo = tmap.at(min(cap_offs)) - datetime.timedelta(seconds=3)
        t_hi = tmap.at(max(cap_offs)) + datetime.timedelta(seconds=3)
        hits = [dict(off=o, t=tmap.at(o), att=a, dmg=d, skill=s, kind=k) for o, a, _, d, s, k in rs]
        hits = [h for h in hits if t_lo <= h["t"] <= t_hi]
        cnt = collections.Counter(h["att"] for h in hits)
        sure = set(players) | roster | set(book.nick)
        hits = [h for h in hits if cnt[h["att"]] >= 3 or h["att"] in sure]      # шум: одиночные ложные id

        per = collections.defaultdict(lambda: dict(recs=0, pos=0, zero=0, dmg=0, caps=0, skills=collections.Counter()))
        for h in hits:
            d = per[h["att"]]
            d["recs"] += 1
            d["pos"] += h["dmg"] > 0
            d["zero"] += h["dmg"] == 0
            d["dmg"] += h["dmg"]
            d["caps"] += h["dmg"] == CAP
            if h["dmg"] > 0:
                d["skills"]["авто" if h["skill"] is None else h["skill"]] += 1
        rows = []
        for pid, d in per.items():
            nick, cls, clan = info(pid)
            rows.append(dict(id=pid, nick=nick, cls=cls, clan=clan, **d))
        rows.sort(key=lambda r: -r["dmg"])
        total = sum(r["dmg"] for r in rows)
        for i, r in enumerate(rows, 1):
            r["rank"] = i
            r["share"] = 100 * r["dmg"] / total if total else 0
        byclan = collections.defaultdict(lambda: [0, 0, 0])
        for r in rows:
            c = byclan[r["clan"]]
            c[0] += r["dmg"]; c[1] += r["pos"]; c[2] += 1
        pos_hits = [h for h in hits if h["dmg"] > 0]
        god_seen = set()
        gods = collections.Counter()
        for h in hits:
            if h["skill"] in god_ids and h["att"] not in god_seen:
                god_seen.add(h["att"])
                gods[info(h["att"])[2]] += 1

        dr = Dragon()
        dr.mob, dr.hits, dr.rows, dr.total, dr.byclan = mob, hits, rows, total, dict(byclan)
        dr.gods = gods
        dr.pos, dr.zero, dr.caps = len(pos_hits), len(hits) - len(pos_hits), sum(r["caps"] for r in rows)
        dr.first = min(h["t"] for h in hits)
        dr.last_hit = max(h["t"] for h in pos_hits or hits)
        dr.first_off = min(h["off"] for h in hits)
        before = [l for l in locs if l["off"] < dr.first_off]
        dr.loc = dict(before[-1], time=tmap.at(before[-1]["off"])) if before else None
        dr.killer = (pos_hits or hits)[-1]["att"]
        dr.kinds = {k: [sum(1 for h in pos_hits if h["kind"] == k), sum(h["dmg"] for h in pos_hits if h["kind"] == k)] for k in SIGS}
        sk8 = collections.defaultdict(lambda: [0, 0])
        for h in pos_hits:
            if h["kind"] == "0x8f":
                sk8[h["skill"]][0] += 1; sk8[h["skill"]][1] += h["dmg"]
        dr.top8 = sorted(((k, v[0], v[1]) for k, v in sk8.items()), key=lambda x: -x[2])[:3]
        sp = [s for s in spawns if s[0] < dr.first_off]
        dr.name = sp[-1][1] if sp else f"0x{mob:08x}"
        dr.spawn_off = sp[-1][0] if sp else None
        nxt = min([s[0] for s in spawns if s[0] > dr.first_off] or [len(data)])
        wn = [w for w in wins if dr.first_off < w[0] < nxt]
        dr.win_off, dr.side = (wn[0][0], wn[0][1]) if wn else (None, None)
        dr.spawn = tmap.at(dr.spawn_off) if dr.spawn_off is not None else None
        dr.win = tmap.at(dr.win_off) if dr.win_off is not None else None
        hp = book.monster_hp(dr.name)
        dr.hp = hp
        dr.skillagg = collections.defaultdict(lambda: [0, 0])
        for h in pos_hits:
            k = "авто" if h["skill"] is None else h["skill"]
            dr.skillagg[k][0] += 1; dr.skillagg[k][1] += h["dmg"]
        e, a = dr.byclan.get(OUR_CLAN, [0, 0, 0]), dr.byclan.get(ENEMY_CLAN, [0, 0, 0])
        dr.winner_clan = OUR_CLAN if e[0] >= a[0] else ENEMY_CLAN       # сторона-победитель = клан с наибольшим уроном
        dragons.append(dr)

    other = lambda c: ENEMY_CLAN if c == OUR_CLAN else OUR_CLAN
    events = collections.OrderedDict()
    for i, d in enumerate(dragons, 1):
        d.n = i
        d.event = f"{d.first.hour:02d}:00"
        d.date = d.first.strftime("%d.%m.%Y")
        d.start = d.first.strftime("%H:%M:%S")
        d.title = f"Дракон {i} ({d.name})"
        ev = events.setdefault(d.event, dict(event=d.event, date=d.date, dragons=[], votes=collections.Counter(),
                                              location=locations.get(d.event) or (d.loc["name"] if d.loc else ""),
                                              coords=(f'{d.loc["x"]}, {d.loc["y"]}' if d.loc else "")))
        ev["dragons"].append(d)
        if d.side:
            ev["votes"][d.winner_clan if d.side == "защитники" else other(d.winner_clan)] += 1     # голос за клан-защитник
    for ev in events.values():
        ev["defender"] = ev["votes"].most_common(1)[0][0] if ev["votes"] else None
        ev["attacker"] = other(ev["defender"]) if ev["defender"] else None
        for d in ev["dragons"]:
            d.defender = ev["defender"]

    # статистика за все ГВГ: только те, кто нанёс урон хотя бы одному дракону
    agg = {}
    for d in dragons:
        for r in d.rows:
            if r["dmg"] <= 0:
                continue
            a = agg.setdefault(r["id"], dict(id=r["id"], nick=r["nick"], cls=r["cls"], clan=r["clan"],
                                             by={}, total=0, dragons=0))
            a["by"][d.n] = a["by"].get(d.n, 0) + r["dmg"]
            a["total"] += r["dmg"]
    for a in agg.values():
        a["dragons"] = sum(1 for v in a["by"].values() if v > 0)
    summary = {c: sorted((a for a in agg.values() if a["clan"] == c),
                         key=lambda r: (-r["total"], r["nick"] or str(r["id"])))
               for c in (OUR_CLAN, ENEMY_CLAN)}
    totals = {c: sum(a["total"] for a in summary[c]) for c in summary}
    summary_dragons = [dict(n=d.n, name=d.name, title=d.title, event=d.event, date=d.date) for d in dragons]
    return dict(rec=rec, dragons=dragons, events=list(events.values()), summary=summary, totals=totals,
                summary_dragons=summary_dragons, info=info, book=book, tmap=tmap,
                machines=book.machines())


# ---------------------------------------------------------------- текст дракона (формат из задания)
def role(ev, clan) -> str:
    if not ev.get("defender"):
        return ""
    return "защитник" if ev["defender"] == clan else "атакующий"


def loc_label(name: str) -> str:
    """«Поле битвы·Поле боя Поселок ветров» -> «Поле Битвы • Поселок ветров»."""
    region, sep, zone = name.partition("·")
    if not sep:
        return name.strip()
    region = region.strip().title()
    zone = zone.strip()
    if zone.startswith("Поле боя "):
        zone = zone[len("Поле боя "):]
    return f"{region} • {zone}"


def who_md(pid, nick) -> str:
    return f"**{nick}** ({pid})" if nick else f"(id {pid})"


def info_lines(R, d) -> list[str]:
    book = R["book"]
    lines = []
    if getattr(d, "loc", None):
        lines.append(f"Локация: {loc_label(d.loc['name'])}.")
    else:
        lines.append("Локация: нет позиционной отметки до боя (запись началась раньше входа в зону).")
    if d.spawn and d.win:
        dur = (d.win - d.spawn).total_seconds()
        lines.append(f"Появление: {stamp(d.spawn)}; победа стороны {d.side}: {stamp(d.win)} (по системному чату, длительность {dur:.3f} с).")
    lines.append(f"Удары с положительным уроном: {fmt(d.pos)}; нулевых записей: {fmt(d.zero)}; ровно 100 000: {fmt(d.caps)}; сумма записанного урона: {fmt(d.total)}.")
    span = (d.hits and (max(h['t'] for h in d.hits) - min(h['t'] for h in d.hits)).total_seconds()) or 0
    k78, k8f = d.kinds["0x78"], d.kinds["0x8f"]
    lines.append(f"Время попаданий по карте записи: {stamp(min(h['t'] for h in d.hits))} — {stamp(max(h['t'] for h in d.hits))} ({span:.3f} с); "
                 f"уникальных атакующих: {len(d.rows)}. Автоатака: {fmt(k78[0])} попаданий / {fmt(k78[1])} Урона; Навыки: {fmt(k8f[0])} / {fmt(k8f[1])} Урона.")
    if d.top8:
        lines.append("Топ навыков: " + "; ".join(f"{book.skill_name(k)} — {n} / {fmt(dm)} Урона" for k, n, dm in d.top8) + ".")
    e, a = d.byclan.get(OUR_CLAN, [0, 0, 0]), d.byclan.get(ENEMY_CLAN, [0, 0, 0])
    lines.append(f"{OUR_CLAN}: {fmt(e[0])} урона / {fmt(e[1])} попаданий; {ENEMY_CLAN}: {fmt(a[0])} / {fmt(a[1])}.")
    parts = ", ".join(f"{c}: {d.gods.get(c, 0)} персонажей" for c in (OUR_CLAN, ENEMY_CLAN))
    lines.append(f"Было использовано богов: {parts}.")
    return lines


NOTES = [
    "Статистика записана по Московскому времени (UTC+3).",
    "Появление, победа и сторона-победитель взяты из системного чата записи; ХП драконов — из таблицы монстров базы. Роли «защитник/атакующий» "
    "выведены так: победившая сторона по сообщению = клан, нанёсший наибольшее кол-во урона.",
    "Нулевые записи урона — удары, пришедшие уже после смерти дракона. Урон считается по двум форматам записей (0x78 и 0x8f).",
]


def skills_rows(R, d):
    book = R["book"]
    tot = d.total or 1
    out = []
    for k, (c, s) in sorted(d.skillagg.items(), key=lambda x: -x[1][1]):
        out.append([book.skill_name(k), "" if k == "авто" else k, c, s, round(s / c), f"{100 * s / tot:.1f}%"])
    return out


def player_rows(R, d):
    book = R["book"]
    rows = []
    for r in d.rows:
        sk = "; ".join(f"{book.skill_name(k)}×{v}" for k, v in r["skills"].most_common(3))
        rows.append([r["rank"], r["nick"] or f"id {r['id']}", r["id"], r["cls"], r["clan"], r["recs"], r["pos"], r["zero"], r["dmg"], f"{r['share']:.1f}%", r["caps"], sk])
    return rows


PLAYER_HEAD = ["№", "Игрок", "ID", "Класс", "Клан", "Записей урона", "Попадание", "Нулевых", "Урон", "Доля", "×100 000", "Навыки"]
SKILL_HEAD = ["Навык", "ID навыка", "Ударов", "Урон", "Средний", "Доля урона"]


# ---------------------------------------------------------------- Markdown и CSV
def md_table(head, rows) -> str:
    esc = lambda c: str(c).replace("|", "\\|").replace("\n", " ")
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(esc(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def write_markdown(R, path: Path):
    book = R["book"]
    L = [f"# ГВГ · {R['dragons'][0].date if R['dragons'] else ''}", "", f"Запись: `{R['rec'].name}`", ""]
    for ev in R["events"]:
        L += [f"## ГВГ {ev['event']} МСК · {OUR_CLAN} vs {ENEMY_CLAN}", ""]
        roles = " · ".join(f"{c} — {role(ev, c)}" for c in (OUR_CLAN, ENEMY_CLAN) if role(ev, c))
        L += [f"{roles + ' · ' if roles else ''}{ev['date']} · {ev['event']} МСК · Локация: {loc_label(ev['location']) if ev['location'] else '—'} · Убито драконов: {len(ev['dragons'])}", ""]
        for d in ev["dragons"]:
            e, a = d.byclan.get(OUR_CLAN, [0, 0, 0]), d.byclan.get(ENEMY_CLAN, [0, 0, 0])
            tot = (e[0] + a[0]) or 1
            lead, share = (OUR_CLAN, e[0] / tot) if e[0] >= a[0] else (ENEMY_CLAN, a[0] / tot)
            L += [f"### {d.title}", "",
                  f"ГВГ {d.event} МСК · начало убийства {d.start}"
                  + (f" · Локация: {loc_label(d.loc['name'])}" if getattr(d, "loc", None) else ""), ""]
            if d.hp:
                L += [f"**ХП дракона: {fmt(d.hp[0])}**", ""]
            L += [f"**{OUR_CLAN}** {kk(e[0])} ({100 * e[0] / tot:.0f}%) · бивших {e[2]}  vs  **{ENEMY_CLAN}** {kk(a[0])} ({100 * a[0] / tot:.0f}%) · бивших {a[2]} — **{lead} впереди · {share * 100:.0f}%**", ""]
            L += [f"- {x}" for x in info_lines(R, d)]
            L += ["", "#### Игроки", "",
                  md_table(PLAYER_HEAD[:2] + PLAYER_HEAD[3:], [[r[0], r[1]] + r[3:8] + [fmt(r[8])] + r[9:] for r in player_rows(R, d)]), "", "#### Навыки (топ-25 по урону)", "",
                  md_table(SKILL_HEAD, [[r[0], r[1], fmt(r[2]), fmt(r[3]), fmt(r[4]), r[5]] for r in skills_rows(R, d)[:25]]), ""]
    ros = R["summary"]
    L += ["## Урон по драконам за все ГВГ", "",
          f"{OUR_CLAN}: {len(ros[OUR_CLAN])} игроков · {ENEMY_CLAN}: {len(ros[ENEMY_CLAN])} игроков. "
          "Только те, кто нанёс урон хотя бы одному дракону; нулевые удары и не бившие убраны. Урон — по каждому дракону.", ""]
    legend = " · ".join(f"Д{d['n']} — {d['name']} ({d['event']} МСК)" for d in R["summary_dragons"])
    L += [f"Обозначения: {legend}.", ""]
    head = ["№", "Игрок", "Класс"] + [f"Д{d['n']}" for d in R["summary_dragons"]] + ["Драконов", "Всего"]
    for clan in (OUR_CLAN, ENEMY_CLAN):
        rows = []
        for r in ros[clan]:
            rows.append([who_md(r["id"], r["nick"]), r["cls"]] + [fmt(r["by"].get(d["n"], 0)) if r["by"].get(d["n"]) else "—" for d in R["summary_dragons"]] + [r["dragons"], fmt(r["total"])])
        L += [f"### {clan}", "", md_table(head, [[i] + row for i, row in enumerate(rows, 1)]), ""]
    if R.get("machines"):
        L += ["## Осадные машины", ""]
        agg = {}
        for m in R["machines"]:
            sec = max(0, (m["end"] - m["start"]).total_seconds())
            e = agg.setdefault(m["player"], dict(nick=m["nick"], guild=m["guild"], total=0.0, n=0))
            e["total"] += sec
            e["n"] += 1
        L += ["### Итоги по игрокам", "", "| Игрок | Клан | В машине | Посадок |", "|---|---|---|---|"]
        for pid, e in sorted(agg.items(), key=lambda kv: -kv[1]["total"]):
            sec = e["total"]
            L.append(f"| {who_md(pid, e['nick'])} | {e['guild']} | {int(sec // 60)}:{int(sec % 60):02d} | {e['n']} |")
        L += ["", "### Все окна владения", "", "| Машина | Тип | Игрок | Клан | Начало | Конец | Время |", "|---|---|---|---|---|---|---|"]
        for m in R["machines"]:
            sec = max(0, (m["end"] - m["start"]).total_seconds())
            L.append(f"| 0x{m['machine']:08x} | {m.get('kind', '')} | {who_md(m['player'], m['nick'])} | {m['guild']} | "
                     f"{m['start'].strftime('%H:%M:%S')} | {m['end'].strftime('%H:%M:%S')} | "
                     f"{int(sec // 60)}:{int(sec % 60):02d} |")
        L += ["", "Время — по пакету привязки игрока к осадной машине.", ""]
        if R.get("machine_losses"):
            L += ["### Уничтожение машин", "", "| Время | Сторона | Машин |", "|---|---|---|"]
            for l in R["machine_losses"]:
                L.append(f"| {l['t'].strftime('%H:%M:%S')} | машины {l['side']} | {l['count']} |")
            L.append("")
    L += ["## Примечания", ""] + [f"- {n}" for n in NOTES] + [""]
    path.write_text("\n".join(L), encoding="utf-8")


def write_csv(path: Path, head, rows):
    with path.open("w", newline="", encoding="utf-8-sig") as f:         # BOM и «;» — как у остальных CSV программы
        w = csv.writer(f, delimiter=";", lineterminator="\n")
        w.writerow(head)
        w.writerows(rows)


def write_tables(R, out: Path) -> list[Path]:
    files = []
    p = out / "ГВГ_сводка.csv"
    write_csv(p, ["Событие", "Дракон", "Начало убийства", "Убит", "Длительность, с", "Записей урона", "Удары с уроном", "Нулевых", "Урон", "Игроков", "Eternals, урон", "Aura, урон", "Локация", "Координаты", "Последний удар"],
              [[f"ГВГ {d.event}", d.title, d.start, d.last_hit.strftime("%H:%M:%S"), f"{(d.last_hit - d.first).total_seconds():.1f}", len(d.hits), d.pos, d.zero, d.total, len(d.rows),
                d.byclan.get(OUR_CLAN, [0])[0], d.byclan.get(ENEMY_CLAN, [0])[0],
                (loc_label(d.loc["name"]) if getattr(d, "loc", None) else ""),
                (f'{d.loc["x"]}, {d.loc["y"]}' if getattr(d, "loc", None) else ""),
                R["info"](d.killer)[0] or f"id {d.killer}"] for d in R["dragons"]])
    files.append(p)
    for d in R["dragons"]:
        tag = f"{d.n}_{safe_name(d.name)}"
        p = out / f"ГВГ_дракон_{tag}.csv"
        write_csv(p, PLAYER_HEAD, player_rows(R, d)); files.append(p)
        p = out / f"ГВГ_навыки_дракон_{tag}.csv"
        write_csv(p, SKILL_HEAD, skills_rows(R, d)); files.append(p)
    p = out / "ГВГ_урон_по_драконам.csv"
    head = (["Клан", "№", "Игрок", "ID", "Класс"]
            + [f"Дракон {d['n']} ({d['name']}, {d['event']})" for d in R["summary_dragons"]]
            + ["Драконов", "Всего"])
    rows = []
    for clan in (OUR_CLAN, ENEMY_CLAN):
        for i, r in enumerate(R["summary"][clan], 1):
            rows.append([clan, i, r["nick"] or f"id {r['id']}", r["id"], r["cls"]]
                        + [r["by"].get(d["n"], 0) for d in R["summary_dragons"]]
                        + [r["dragons"], r["total"]])
    write_csv(p, head, rows); files.append(p)
    if R.get("machines"):
        p = out / "ГВГ_машины.csv"
        write_csv(p, ["Запись", "Машина", "Тип", "Игрок", "ID", "Клан", "Начало", "Конец", "Секунд"],
                  [[R["rec"].name, f"0x{m['machine']:08x}", m.get("kind", ""), m["nick"] or f"id {m['player']}", m["player"], m["guild"],
                    m["start"].strftime("%H:%M:%S"), m["end"].strftime("%H:%M:%S"),
                    f"{(m['end'] - m['start']).total_seconds():.1f}"] for m in R["machines"]])
        files.append(p)
    return files


# ---------------------------------------------------------------- PDF (reportlab, тёмный стиль)
def write_pdf(R, path: Path, icons_dir: Path | None) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    from matplotlib.colors import LinearSegmentedColormap, to_rgb
    from matplotlib.patches import FancyBboxPatch
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import (BaseDocTemplate, Flowable, Frame, Image, PageBreak, PageTemplate, Paragraph, Spacer, Table, TableStyle)

    book, info = R["book"], R["info"]
    T = dict(page="#0E1420", card="#17202F", fg="#E6EBF3", mut="#8FA0B8", acc="#F2B84B", acc2="#4FC3F7", th_bg="#1F2C43", th_fg="#F2B84B", zebra="#121B2A", line="#26344B",
             c_eter="#FF7A70", c_aura="#5AA9FF", c_other="#7C8BA3", band="#F2B84B", band_fg="#0E1420")
    C = lambda k: colors.HexColor(T[k])
    # шрифты: Fira Sans / Carlito / Segoe UI / Arial / DejaVu — что найдётся (нужна кириллица)
    cands = [("FiraSans-Regular.ttf", "FiraSans-Bold.ttf"), ("segoeui.ttf", "segoeuib.ttf"), ("calibri.ttf", "calibrib.ttf"), ("arial.ttf", "arialbd.ttf"),
             ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf")]
    dirs = ["C:/Windows/Fonts", "/usr/share/fonts/truetype/google-fonts/ofl/firasans", "/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/crosextra",
            "/Library/Fonts", "/System/Library/Fonts/Supplemental", os.path.expanduser("~/.fonts")]
    reg = bold = None
    for a, b in cands:
        fa = next((os.path.join(d, a) for d in dirs if os.path.exists(os.path.join(d, a))), None)
        fb = next((os.path.join(d, b) for d in dirs if os.path.exists(os.path.join(d, b))), None)
        if fa and fb:
            reg, bold = fa, fb
            break
    if not reg:
        raise RuntimeError("не найден шрифт с кириллицей (Segoe UI, Arial или DejaVu)")
    pdfmetrics.registerFont(TTFont("F", reg))
    pdfmetrics.registerFont(TTFont("FB", bold))
    import logging
    logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)
    plt.rcParams["font.family"] = ["Fira Sans", "Segoe UI", "Arial", "DejaVu Sans"]

    S = lambda **k: ParagraphStyle("x", **k)
    H1 = S(fontName="FB", fontSize=22, leading=26, textColor=C("acc"))
    H2 = S(fontName="FB", fontSize=12.5, leading=16, textColor=C("acc"), spaceBefore=10, spaceAfter=6)
    P = S(fontName="F", fontSize=9.5, leading=13, textColor=C("fg"))
    MUT = S(fontName="F", fontSize=8.5, leading=11, textColor=C("mut"))
    SMALL = S(fontName="F", fontSize=8, leading=10, textColor=C("fg"))
    INFO = S(fontName="F", fontSize=8.2, leading=11, textColor=C("fg"), leftIndent=9, bulletIndent=0, spaceAfter=2.4)
    esc = lambda x: html.escape(str(x))
    clan_col = lambda c: T["c_eter"] if c == OUR_CLAN else (T["c_aura"] if c == ENEMY_CLAN else T["c_other"])
    label = lambda pid, nick: nick or f"id {pid}"

    def who(pid, nick, size=8):
        if nick:
            return f'<b>{esc(nick)}</b> <font size="{size - 1.5}" color="{T["acc"]}">({pid})</font>'
        return f'<font color="{T["acc"]}">(id {pid})</font>'

    class Bar(Flowable):
        def __init__(self, text, frac, w, color):
            super().__init__(); self.text, self.frac, self.w, self.color, self.h = text, max(0, min(1, frac)), w, color, 11
        def wrap(self, aw, ah): return self.w, self.h
        def draw(self):
            c = self.canv
            c.setFillColor(colors.Color(*C("line").rgb(), alpha=0.55)); c.roundRect(0, 0, self.w, self.h, 2, stroke=0, fill=1)
            c.setFillColor(colors.Color(*colors.HexColor(self.color).rgb(), alpha=0.85)); c.roundRect(0, 0, max(self.w * self.frac, 3), self.h, 2, stroke=0, fill=1)
            c.setFillColor(C("fg")); c.setFont("FB", 8); c.drawRightString(self.w - 3, 3, self.text)

    class EventHeader(Flowable):
        def __init__(self, ev, w=273 * mm):
            super().__init__(); self.ev, self.w, self.h = ev, w, 30 * mm
        def wrap(self, aw, ah): return self.w, self.h
        def draw(self):
            c, ev, cx, top = self.canv, self.ev, self.w / 2, self.h
            c.setFillColor(C("card")); c.roundRect(0, 0, self.w, self.h, 4, stroke=0, fill=1)
            c.setFillColor(C("acc")); c.rect(0, 0, 2.5, self.h, stroke=0, fill=1)
            c.setFont("FB", 25)
            c.setFillColor(C("c_eter")); c.drawRightString(cx - 20 * mm, top - 12 * mm, OUR_CLAN)
            c.setFillColor(C("c_aura")); c.drawString(cx + 20 * mm, top - 12 * mm, ENEMY_CLAN)
            c.setFillColor(C("mut")); c.setFont("FB", 12); c.drawCentredString(cx, top - 11.5 * mm, "VS")
            for clan, right in ((OUR_CLAN, True), (ENEMY_CLAN, False)):
                r = role(ev, clan)
                if not r:
                    continue
                tw = pdfmetrics.stringWidth(r.upper(), "FB", 7) + 8
                x = cx - 20 * mm - tw if right else cx + 20 * mm
                col = C("c_eter") if clan == OUR_CLAN else C("c_aura")
                c.setStrokeColor(col); c.setLineWidth(0.8); c.roundRect(x, top - 19 * mm, tw, 4.4 * mm, 2.2, stroke=1, fill=0)
                c.setFillColor(col); c.setFont("FB", 7); c.drawCentredString(x + tw / 2, top - 17.6 * mm, r.upper())
            c.setFillColor(C("fg")); c.setFont("F", 10.5)
            loc = loc_label(ev["location"]) if ev["location"] else "—"
            c.drawCentredString(cx, 4.5 * mm, f'{ev["date"]}  ·  {ev["event"]} МСК     Локация: {loc}     Убито драконов: {len(ev["dragons"])}')

    def clan_battle(d, ev, path_png):
        e = d.byclan.get(OUR_CLAN, [0, 0, 0]); a = d.byclan.get(ENEMY_CLAN, [0, 0, 0])
        tot = (e[0] + a[0]) or 1; fe = e[0] / tot; cE, cA = T["c_eter"], T["c_aura"]
        fig = plt.figure(figsize=(12.5, 3.3), dpi=150); fig.patch.set_facecolor(T["page"])
        YY = lambda y: (y * 3.0 + 0.3) / 3.3
        txt = lambda x, y, s_, **k: fig.text(x, y, s_, **k)
        txt(0.006, YY(0.975), OUR_CLAN, color=cE, fontsize=15, fontweight="bold", va="top")
        txt(0.994, YY(0.975), ENEMY_CLAN, color=cA, fontsize=15, fontweight="bold", va="top", ha="right")
        if role(ev, OUR_CLAN): txt(0.006, YY(0.855), role(ev, OUR_CLAN), color=T["mut"], fontsize=7.5, va="top")
        if role(ev, ENEMY_CLAN): txt(0.994, YY(0.855), role(ev, ENEMY_CLAN), color=T["mut"], fontsize=7.5, va="top", ha="right")
        txt(0.006, YY(0.805), kk(e[0]), color=T["fg"], fontsize=24, fontweight="bold", va="top")
        txt(0.994, YY(0.805), kk(a[0]), color=T["fg"], fontsize=24, fontweight="bold", va="top", ha="right")
        txt(0.006, YY(0.655), f"бивших {e[2]} · {fmt(e[1])} ударов", color=T["mut"], fontsize=8, va="top")
        txt(0.994, YY(0.655), f"бивших {a[2]} · {fmt(a[1])} ударов", color=T["mut"], fontsize=8, va="top", ha="right")
        lead, share = (OUR_CLAN, fe) if e[0] >= a[0] else (ENEMY_CLAN, 1 - fe)
        txt(0.5, YY(0.965), f"{lead} впереди", color=T["fg"], fontsize=12, fontweight="bold", va="top", ha="center")
        txt(0.5, YY(0.855), f"на {abs(e[0] - a[0]) / 1e6:.2f}кк больше  ·  всего {kk(e[0] + a[0])}", color=T["mut"], fontsize=8, va="top", ha="center")
        if d.hp:
            txt(0.5, YY(0.70), f"ХП дракона  {fmt(d.hp[0])}", color=T["acc"], fontsize=11, fontweight="bold", va="top", ha="center")
        W, Hh = 12.4, 0.46
        axb = fig.add_axes([0.006, YY(0.40), 0.988, Hh / 3.3]); axb.set_xlim(0, W); axb.set_ylim(0, Hh); axb.axis("off")
        shell = FancyBboxPatch((0, 0), W, Hh, boxstyle=f"round,pad=0,rounding_size={Hh / 2}", fc="none", ec="none"); axb.add_patch(shell)
        def grad(col):
            r, g, b = to_rgb(col)
            return LinearSegmentedColormap.from_list("g", [(min(1, r + .22), min(1, g + .22), min(1, b + .22)), (r, g, b), (r * .72, g * .72, b * .72)])
        for x0, x1, col in ((0, W * fe, cE), (W * fe, W, cA)):
            im = axb.imshow(np.linspace(0, 1, 64).reshape(-1, 1), extent=(x0, x1, 0, Hh), aspect="auto", cmap=grad(col), origin="upper", zorder=1)
            im.set_clip_path(shell)
        axb.plot([W * fe, W * fe], [-0.04, Hh + 0.04], color=T["page"], linewidth=3, zorder=3)
        axb.set_xlim(0, W); axb.set_ylim(-0.12, Hh)
        for x0, x1, v in ((0, W * fe, fe), (W * fe, W, 1 - fe)):
            if x1 - x0 > 1.1:
                axb.text((x0 + x1) / 2, Hh / 2, f"{v * 100:.0f}%", color="#FFFFFF", fontsize=16, fontweight="bold", ha="center", va="center", zorder=4)
        t0 = d.first; T1 = (d.last_hit - t0).total_seconds() + 0.5; step = 0.25; xs = np.arange(0, T1 + step, step)
        def cum(clan):
            y = np.zeros(len(xs))
            for h in d.hits:
                if h["dmg"] > 0 and info(h["att"])[2] == clan:
                    i = min(int((h["t"] - t0).total_seconds() / step), len(xs) - 1)
                    if i >= 0: y[i] += h["dmg"]
            return np.cumsum(y) / 1e6
        ce, ca = cum(OUR_CLAN), cum(ENEMY_CLAN)
        axr = fig.add_axes([0.045, 0.15, 0.935, 0.27]); axr.set_facecolor(T["card"])
        axr.fill_between(xs, ce, ca, where=ce >= ca, color=cE, alpha=.20, interpolate=True, linewidth=0)
        axr.fill_between(xs, ce, ca, where=ce < ca, color=cA, alpha=.20, interpolate=True, linewidth=0)
        axr.plot(xs, ce, color=cE, linewidth=2.4); axr.plot(xs, ca, color=cA, linewidth=2.4)
        axr.scatter([xs[-1], xs[-1]], [ce[-1], ca[-1]], s=26, color=[cE, cA], zorder=5)
        kx = (d.last_hit - t0).total_seconds()
        axr.axvline(kx, color=T["mut"], linestyle=(0, (3, 3)), linewidth=0.9)
        kn = info(d.killer)[0] or f"id {d.killer}"
        axr.text(kx - 0.08, axr.get_ylim()[1] * 0.04, f"последний удар: {kn}", color=T["mut"], fontsize=7.5, ha="right", va="bottom")
        for sp in axr.spines.values(): sp.set_color(T["line"])
        axr.spines["top"].set_visible(False); axr.spines["right"].set_visible(False)
        axr.tick_params(colors=T["mut"], labelsize=7); axr.grid(color=T["line"], alpha=.6, linewidth=.6); axr.set_axisbelow(True)
        axr.set_xlim(0, xs[-1] + 0.05); axr.set_ylabel("накопленный урон, кк", color=T["mut"], fontsize=7.5); axr.set_xlabel("секунды от первого удара", color=T["mut"], fontsize=7.5)
        fig.savefig(path_png, dpi=150, facecolor=T["page"]); plt.close(fig)

    def table(data, widths, fs=8, align_right=(), pad=4.6):
        t = Table(data, colWidths=widths, repeatRows=1)
        st = [("FONT", (0, 0), (-1, -1), "F", fs), ("TEXTCOLOR", (0, 0), (-1, -1), C("fg")), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
              ("TOPPADDING", (0, 0), (-1, -1), pad), ("BOTTOMPADDING", (0, 0), (-1, -1), pad), ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
              ("LINEBELOW", (0, 0), (-1, -1), 0.3, C("line")), ("BACKGROUND", (0, 0), (-1, 0), C("th_bg")), ("TEXTCOLOR", (0, 0), (-1, 0), C("th_fg")),
              ("FONT", (0, 0), (-1, 0), "FB", fs), ("LINEBELOW", (0, 0), (-1, 0), 1.2, C("acc"))]
        st += [("BACKGROUND", (0, i), (-1, i), C("zebra")) for i in range(2, len(data), 2)]
        st += [("ALIGN", (c, 0), (c, -1), "RIGHT") for c in align_right]
        t.setStyle(TableStyle(st)); return t

    def cards(items, total_w=273 * mm, gap=4 * mm):
        n = len(items); w = (total_w - gap * (n - 1)) / n; row = []
        for i, (big, small, col) in enumerate(items):
            t = Table([[Paragraph(f'<font size=17 color="{col}"><b>{esc(big)}</b></font>', S(fontName="FB", leading=21))], [Paragraph(esc(small), MUT)]], colWidths=[w])
            t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), C("card")), ("LEFTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 5),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("LINEBEFORE", (0, 0), (0, -1), 2.2, C("acc"))]))
            row.append(t)
            if i < n - 1: row.append(Spacer(gap, 1))
        outer = Table([row], colWidths=sum(([w, gap] for _ in range(n)), [])[:-1])
        outer.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0)]))
        return outer

    def info_block(d):
        lines = [html.escape(x).replace(f"{OUR_CLAN}:", f'<font color="{T["c_eter"]}"><b>{OUR_CLAN}</b></font>:', 1).replace(f"{ENEMY_CLAN}:", f'<font color="{T["c_aura"]}"><b>{ENEMY_CLAN}</b></font>:', 1)
                 for x in info_lines(R, d)]
        t = Table([[[Paragraph(l, INFO, bulletText="•") for l in lines]]], colWidths=[273 * mm])
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), C("card")), ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                               ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
        return t

    def deco(canvas, doc):
        canvas.saveState(); w, h = landscape(A4)
        canvas.setFillColor(C("page")); canvas.rect(0, 0, w, h, stroke=0, fill=1)
        canvas.setFillColor(C("band")); canvas.rect(0, h - 9 * mm, w, 9 * mm, stroke=0, fill=1)
        canvas.setFillColor(C("band_fg")); canvas.setFont("FB", 9); canvas.drawString(12 * mm, h - 6.2 * mm, "РАЗБОР ГВГ  ·  УРОН ПО ДРАКОНАМ")
        canvas.setFillColor(C("mut")); canvas.setFont("F", 7.5); canvas.drawString(12 * mm, 6 * mm, R["rec"].name); canvas.drawRightString(w - 12 * mm, 6 * mm, f"стр. {doc.page}")
        canvas.restoreState()

    def mpl_style(fig, axes):
        fig.patch.set_facecolor(T["page"])
        for ax in axes:
            ax.set_facecolor(T["card"])
            for sp in ax.spines.values(): sp.set_color(T["line"])
            ax.tick_params(colors=T["mut"], labelsize=7); ax.title.set_color(T["fg"]); ax.xaxis.label.set_color(T["mut"])
            ax.grid(color=T["line"], alpha=.7, linewidth=.6); ax.set_axisbelow(True)

    tmpdir = path.parent
    doc = BaseDocTemplate(str(path), pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm, topMargin=16 * mm, bottomMargin=12 * mm, title="Разбор ГВГ: драконы", author="PWtool")
    doc.addPageTemplates([PageTemplate(id="p", frames=[Frame(12 * mm, 12 * mm, 273 * mm, 182 * mm, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)], onPage=deco)])
    story, tmp = [], []
    for ei, ev in enumerate(R["events"]):
        if ei: story.append(PageBreak())
        story += [EventHeader(ev), Spacer(1, 6)]
        for di, d in enumerate(ev["dragons"]):
            if di: story.append(PageBreak())
            dur = max((d.last_hit - d.first).total_seconds(), 0.1)
            where = f" · Локация: {loc_label(d.loc['name'])}" if getattr(d, "loc", None) else ""
            story += [Paragraph(esc(d.title), H1), Paragraph(esc(f"ГВГ {d.event} МСК · начало убийства {d.start}{where}"), MUT), Spacer(1, 3)]
            png0 = tmpdir / f"_c{d.n}.png"; tmp.append(png0); clan_battle(d, ev, str(png0))
            story += [Image(str(png0), width=273 * mm, height=273 * mm * 3.3 / 12.5), Spacer(1, 4)]
            story.append(cards([(kk(d.total), "урон (записано)", T["acc"]), (f"{dur:.1f} с", "длительность боя", T["acc2"]), (fmt(d.pos), "ударов с уроном", T["acc"]),
                                (str(len(d.rows)), "игроков", T["acc2"]), (fmt(d.total / dur), "урон в секунду", T["acc"])]))
            story += [Spacer(1, 5), info_block(d), PageBreak()]
            t0 = d.first; nb = int((d.last_hit - t0).total_seconds()) + 2; series = [0] * nb
            for h in d.hits: series[min(int((h["t"] - t0).total_seconds()), nb - 1)] += h["dmg"]
            top = d.rows[:15]
            fig, ax = plt.subplots(1, 2, figsize=(12.5, 3.0), gridspec_kw={"width_ratios": [1.1, 1]})
            ax[0].bar(range(nb), [x / 1e6 for x in series], color=T["acc"], alpha=.85, width=.72)
            ax[0].set_title("Урон по секундам боя, млн", fontsize=10, loc="left", color=T["fg"]); ax[0].set_xlabel("секунда от первого удара (время по блокам TCP)", fontsize=7.5)
            ax[1].barh([label(r["id"], r["nick"])[:18] for r in top][::-1], [r["dmg"] / 1e6 for r in top][::-1], color=[clan_col(r["clan"]) for r in top][::-1], height=.7)
            ax[1].set_title("Топ-15 по урону, млн", fontsize=10, loc="left", color=T["fg"]); ax[1].tick_params(axis="y", labelsize=7); ax[1].grid(axis="y", alpha=0)
            mpl_style(fig, ax); plt.tight_layout(); png = tmpdir / f"_d{d.n}.png"; tmp.append(png); fig.savefig(str(png), dpi=140); plt.close(fig)
            story += [Spacer(1, 6), Image(str(png), width=273 * mm, height=273 * mm * 3.0 / 12.5), Paragraph("Все игроки, ударившие дракона", H2)]
            mx = max((r["dmg"] for r in d.rows), default=1)
            hdr = lambda t_, right=False: Paragraph(t_, S(fontName="FB", fontSize=8, leading=9.6, textColor=C("th_fg"), alignment=2 if right else 0))
            data = [[hdr("№"), hdr("Игрок"), hdr("Класс"), hdr("Клан"), hdr("Записей<br/>урона", 1), hdr("Попадание", 1), hdr("Нулевых", 1), hdr("Урон"), hdr("Доля", 1), hdr("×100 000", 1), hdr("Навыки")]]
            for r in d.rows:
                rk = f'<font color="{T["acc"]}"><b>{r["rank"]}</b></font>' if r["rank"] <= 3 else str(r["rank"])
                sk = "; ".join(f"{book.skill_name(k)}×{v}" for k, v in r["skills"].most_common(3))
                data.append([Paragraph(rk, SMALL), Paragraph(who(r["id"], r["nick"]), SMALL), r["cls"], Paragraph(f'<font color="{clan_col(r["clan"])}"><b>{esc(r["clan"])}</b></font>', SMALL),
                             r["recs"], r["pos"], r["zero"] or "—", Bar(fmt(r["dmg"]), r["dmg"] / mx, 30 * mm, clan_col(r["clan"])), f'{r["share"]:.1f}%', r["caps"], Paragraph(esc(sk), SMALL)])
            story.append(table(data, [9 * mm, 52 * mm, 19 * mm, 17 * mm, 17 * mm, 19 * mm, 16 * mm, 33 * mm, 13 * mm, 18 * mm, 60 * mm], align_right=(4, 5, 6, 8, 9)))
            sk_rows = skills_rows(R, d)[:25]
            def icon(k):
                if not icons_dir: return None
                key = -1 if k == "авто" else k
                for nm in (str(key), book.icon.get(key, "")):
                    for ext in (".png", ".jpg"):
                        f = icons_dir / (nm + ext)
                        if nm and f.exists(): return str(f)
                return None
            ks = list(sorted(d.skillagg.items(), key=lambda x: -x[1][1]))[:25]
            icos = [icon(k) for k, _ in ks]; has = any(icos)
            sd = [(([""]) if has else []) + ["Навык", "Ударов", "Урон", "Средний", "Доля урона"]]
            for (k, _), ic, r in zip(ks, icos, sk_rows):
                sd.append((([Image(ic, width=6 * mm, height=6 * mm) if ic else ""]) if has else []) + [r[0] + ("" if k == "авто" else f"  (id {k})"), r[2], fmt(r[3]), fmt(r[4]), r[5]])
            story += [Paragraph("Навыки (топ-25 по урону)", H2), table(sd, ([10 * mm] if has else []) + [90 * mm, 26 * mm, 38 * mm, 32 * mm, 32 * mm], fs=8.3, align_right=tuple(range(1 + has, 5 + has)))]
    # урон по драконам за все ГВГ: клан слева, клан справа, место внутри клана
    story.append(PageBreak())
    ds = R["summary_dragons"]
    det = 0 < len(ds) <= 4                       # точные колонки по драконам, пока влезают
    left_rows, right_rows = R["summary"][OUR_CLAN], R["summary"][ENEMY_CLAN]
    tot_l = R["totals"][OUR_CLAN] or 1
    tot_r = R["totals"][ENEMY_CLAN] or 1
    story += [Paragraph("Урон по драконам за все ГВГ", H1),
              Paragraph("Только те, кто нанёс урон хотя бы одному дракону; нулевые удары и не бившие убраны. "
                        "Слева и справа — место игрока внутри своего клана.", MUT), Spacer(1, 2),
              Paragraph(" · ".join(f'Д{d["n"]} — {esc(d["name"])} ({d["event"]} МСК)' for d in ds), MUT), Spacer(1, 4),
              Paragraph(f'<font color="{T["c_eter"]}"><b>{esc(OUR_CLAN)}</b></font>: {len(left_rows)} игроков · {kk(tot_l)}'
                        f'&nbsp;&nbsp;&nbsp;·&nbsp;&nbsp;&nbsp;<font color="{T["c_aura"]}"><b>{esc(ENEMY_CLAN)}</b></font>: '
                        f'{len(right_rows)} игроков · {kk(tot_r)}', MUT), Spacer(1, 6)]

    def nb(v):
        return fmt(v).replace(" ", "\u00a0")       # не даём числу переноситься по пробелам

    hdr2 = lambda t_, right=False: Paragraph(t_, S(fontName="FB", fontSize=7.6, leading=9.2, textColor=C("th_fg"), alignment=2 if right else 0))
    small_c = S(fontName="F", fontSize=7.6, leading=9.6, textColor=C("fg"))
    small_r = S(fontName="F", fontSize=7.6, leading=9.6, textColor=C("fg"), alignment=2)

    def row_cells(i, r):
        rk = f'<font color="{T["acc"]}"><b>{i + 1}</b></font>' if i < 3 else str(i + 1)
        out = [Paragraph(rk, small_r), Paragraph(who(r["id"], r["nick"], 7.2), small_c), Paragraph(esc(r["cls"]), small_c)]
        if det:
            for d in ds:
                v = r["by"].get(d["n"], 0)
                out.append(Paragraph(nb(v) if v else "—", small_r))
        out.append(Paragraph(nb(r["total"]), small_r))
        return out

    def head_cells(clan):
        out = [hdr2("№", 1), hdr2(f'<font color="{clan_col(clan)}">{esc(clan)}</font>'), hdr2("Класс")]
        if det:
            out += [hdr2(f"Д{d['n']}", 1) for d in ds]
        out.append(hdr2("Всего", 1))
        return out

    spacer_w = 6 * mm
    side_w = (273 * mm - spacer_w) / 2
    fixed = (7 + 13 + 18) * mm
    per = min(18 * mm, max((side_w - fixed - 34 * mm) / len(ds), 13 * mm)) if det else 0
    pw = side_w - fixed - per * len(ds)
    side_widths = [7 * mm, pw, 13 * mm] + ([per] * len(ds) if det else []) + [18 * mm]
    left_n = len(side_widths)
    right_start = left_n + 1
    widths = side_widths + [spacer_w] + side_widths

    blank = [""] * left_n
    data = [head_cells(OUR_CLAN) + [""] + head_cells(ENEMY_CLAN)]
    for i in range(max(len(left_rows), len(right_rows))):
        data.append((row_cells(i, left_rows[i]) if i < len(left_rows) else blank)
                    + [""] + (row_cells(i, right_rows[i]) if i < len(right_rows) else blank))
    t = Table(data, colWidths=widths, repeatRows=1)
    st = [("FONT", (0, 0), (-1, -1), "F", 7.6), ("TEXTCOLOR", (0, 0), (-1, -1), C("fg")),
          ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
          ("TOPPADDING", (0, 0), (-1, -1), 3.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.2),
          ("LEFTPADDING", (0, 0), (-1, -1), 2), ("RIGHTPADDING", (0, 0), (-1, -1), 2),
          ("BACKGROUND", (0, 0), (left_n - 1, 0), C("th_bg")), ("BACKGROUND", (right_start, 0), (-1, 0), C("th_bg")),
          ("LINEBELOW", (0, 0), (left_n - 1, 0), 1.1, C("acc")), ("LINEBELOW", (right_start, 0), (-1, 0), 1.1, C("acc"))]
    for i in range(2, len(data), 2):
        st += [("BACKGROUND", (0, i), (left_n - 1, i), C("zebra")), ("BACKGROUND", (right_start, i), (-1, i), C("zebra"))]
    st += [("LINEBELOW", (0, 1), (left_n - 1, -1), 0.3, C("line")), ("LINEBELOW", (right_start, 1), (-1, -1), 0.3, C("line"))]
    t.setStyle(TableStyle(st))
    story.append(t)
    # сводка и примечания
    story += [PageBreak(), Paragraph("Сводка", H1), Spacer(1, 6)]
    rows = [["Событие", "Дракон", "Появление", "Убит", "Длит., с", "Записей", "Урон (записано)", "Игроков", "Последний удар"]]
    for ev in R["events"]:
        for d in ev["dragons"]:
            rows.append([f"ГВГ {d.event}", d.title, (d.spawn or d.first).strftime("%H:%M:%S"), d.last_hit.strftime("%H:%M:%S"), f"{(d.last_hit - d.first).total_seconds():.1f}", fmt(len(d.hits)), fmt(d.total), len(d.rows),
                         Paragraph(who(d.killer, info(d.killer)[0]), SMALL)])
    story.append(table(rows, [22 * mm, 56 * mm, 24 * mm, 22 * mm, 18 * mm, 20 * mm, 36 * mm, 18 * mm, 57 * mm], align_right=(4, 5, 6, 7)))
    if R.get("machines"):
        story += [Spacer(1, 12), Paragraph("Осадные машины", H1), Spacer(1, 6)]
        agg = {}
        for m in R["machines"]:
            sec = max(0, (m["end"] - m["start"]).total_seconds())
            e = agg.setdefault(m["player"], dict(nick=m["nick"], guild=m["guild"], total=0.0, n=0))
            e["total"] += sec
            e["n"] += 1
        rows = [["Игрок", "Клан", "В машине", "Посадок"]]
        for pid, e in sorted(agg.items(), key=lambda kv: -kv[1]["total"]):
            sec = e["total"]
            rows.append([Paragraph(who(pid, e["nick"]), SMALL),
                         e["guild"], f"{int(sec // 60)}:{int(sec % 60):02d}", str(e["n"])])
        story.append(table(rows, [80 * mm, 42 * mm, 32 * mm, 25 * mm], align_right=(2, 3)))
        clan_sec = collections.Counter()
        for e in agg.values():
            clan_sec[e["guild"]] += e["total"]
        story += [Spacer(1, 3), Paragraph(
            " · ".join(f"{k or 'неизвестно'}: {int(v // 60)}:{int(v % 60):02d}" for k, v in clan_sec.most_common()), SMALL),
            Spacer(1, 10), Paragraph("Все окна владения", H2), Spacer(1, 4)]
        rows = [["Машина", "Тип", "Игрок", "Клан", "Начало", "Конец", "Время"]]
        for m in R["machines"][:40]:
            sec = max(0, (m["end"] - m["start"]).total_seconds())
            rows.append([f"0x{m['machine']:08x}", m.get("kind", ""), Paragraph(who(m["player"], m["nick"]), SMALL),
                         m["guild"], m["start"].strftime("%H:%M:%S"), m["end"].strftime("%H:%M:%S"),
                         f"{int(sec // 60)}:{int(sec % 60):02d}"])
        story.append(table(rows, [28 * mm, 46 * mm, 54 * mm, 26 * mm, 22 * mm, 22 * mm, 20 * mm], align_right=(6,)))
        story += [Spacer(1, 4), Paragraph("Время — по пакету привязки игрока к осадной машине.", SMALL)]
        if R.get("machine_losses"):
            story += [Spacer(1, 10), Paragraph("Уничтожение машин", H2), Spacer(1, 4)]
            rows = [["Время", "Сторона", "Машин"]]
            for l in R["machine_losses"]:
                rows.append([l["t"].strftime("%H:%M:%S"), f"машины {l['side']}", str(l["count"])])
            story.append(table(rows, [35 * mm, 90 * mm, 22 * mm], align_right=(2,)))
    story += [Spacer(1, 12), Paragraph("Примечания", H1), Spacer(1, 6)] + [x for n_ in NOTES for x in (Paragraph("•&nbsp;&nbsp;" + esc(n_), P), Spacer(1, 3))]
    doc.build(story)
    for f in tmp:
        try: f.unlink()
        except OSError: pass


# ---------------------------------------------------------------- самопроверка
def selftest() -> int:
    """синтетическая запись: два игрока бьют дракона, есть сообщения о появлении и победе — проверяем разбор целиком"""
    import tempfile
    def u16(s): return s.encode("utf-16le")
    def rec78(att, tgt, dmg): return b"\x22\x18\x17\x78\x00" + struct.pack("<III", att, tgt, dmg) + b"\x00" * 4 + b"\x10\x00\x00\x00" + b"\x02"
    def rec8f(att, tgt, skill, dmg): return b"\x22\x1d\x1c\x8f\x00" + struct.pack("<II", att, tgt) + struct.pack("<HH", skill, 0x8700) + struct.pack("<I", dmg) + b"\x00" * 9
    mob, a1, a2 = 0x87F0AAAA, 1000001, 1000002
    blob = b"\x00" * 64 + u16("Дракон бездны появился в своем логове!") + b"\x00\x00"
    for _ in range(25):
        blob += rec78(a1, mob, CAP) + rec8f(a2 | 0x80000000, mob, 6070, CAP)           # старший бит атакующего — флаг
    blob += rec78(a1, mob, 0) + rec78(a1, mob, 777) + u16("Защитники победили дракона!") + b"\x00\x00"
    with tempfile.TemporaryDirectory() as tmp:
        rec = Path(tmp) / "2026-01-02_20-00-00"
        rec.mkdir()
        (rec / "s2c.bin").write_bytes(blob)
        (rec / "s2c_time.csv").write_text("offset;seconds\n0;100.0\n%d;130.5\n" % (len(blob) - 200), encoding="utf-8")
        R = build(rec, None, 3, {})
        assert len(R["dragons"]) == 1, "дракон не найден"
        d = R["dragons"][0]
        assert d.name == "Дракон бездны", d.name
        assert d.side == "защитники", d.side
        assert d.pos == 51 and d.zero == 1 and d.caps == 50, (d.pos, d.zero, d.caps)
        assert d.total == 50 * CAP + 777, d.total
        assert {r["id"] for r in d.rows} == {a1, a2}, "флаг старшего бита должен склеиваться с игроком"
        assert d.start.startswith("20:01"), d.start                                   # 20:00:00 + 100 с
        out = rec / SECTION
        out.mkdir()
        write_markdown(R, out / "ГВГ_разбор.md")
        write_tables(R, out)
        assert "Дракон 1 (Дракон бездны)" in (out / "ГВГ_разбор.md").read_text(encoding="utf-8")
    print("самопроверка пройдена")
    return 0


# ---------------------------------------------------------------- запуск
def find_db(rec: Path) -> Path | None:
    """PWtool\\Записи\\<запись> -> PWtool\\База\\pwtool.db"""
    for base in (rec.parent.parent, rec.parent.parent.parent):
        p = base / "База" / "pwtool.db"
        if p.exists():
            return p
    return None


def run(rec: Path, db: Path | None = None, out: Path | None = None, pdf: bool = True, locations: dict | None = None,
        icons: Path | None = None, pc_tz: float | None = None) -> list[Path]:
    if not (rec / "s2c.bin").exists():
        raise SystemExit(f"в папке {rec} нет s2c.bin")
    out = out or rec / SECTION
    out.mkdir(parents=True, exist_ok=True)
    R = build(rec, db or find_db(rec), pc_tz, locations or {})
    if not R["dragons"]:
        print("боя с драконами в записи не найдено")
        return []
    files = write_tables(R, out)
    md = out / "ГВГ_разбор.md"
    write_markdown(R, md)
    files.insert(0, md)
    if pdf:
        p = out / "ГВГ_разбор.pdf"
        try:
            write_pdf(R, p, icons)
            files.insert(1, p)
        except ImportError as e:
            print(f"красивый PDF не сделан ({e.name} не установлен: pip install reportlab matplotlib); пробую tools\\md_to_pdf.py", file=sys.stderr)
            fb = Path(__file__).with_name("md_to_pdf.py")
            if fb.exists():
                subprocess.run([sys.executable, str(fb), str(md)], check=False)
                if md.with_suffix(".pdf").exists():
                    files.insert(1, md.with_suffix(".pdf"))
    for d in R["dragons"]:
        print(f"{d.title}: ГВГ {d.event} · {d.start} · урон {fmt(d.total)} · игроков {len(d.rows)} · {OUR_CLAN} {kk(d.byclan.get(OUR_CLAN, [0])[0])} / {ENEMY_CLAN} {kk(d.byclan.get(ENEMY_CLAN, [0])[0])}")
    for f in files:
        print("файл:", f)
    return files


def main(argv=None) -> int:
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8", errors="replace")      # в консоли Windows по умолчанию не UTF-8
        except (AttributeError, ValueError):
            pass
    if argv is None and len(sys.argv) > 1 and sys.argv[1] == "--selftest":
        return selftest()
    ap = argparse.ArgumentParser(description="ГВГ: разбор урона по драконам из записи PWtool")
    ap.add_argument("record", type=Path, help="папка записи (PWtool\\Записи\\<запись>); --selftest — самопроверка на синтетическом потоке")
    ap.add_argument("--db", type=Path, help="pwtool.db (по умолчанию PWtool\\База\\pwtool.db)")
    ap.add_argument("--out", type=Path, help="куда класть (по умолчанию <запись>\\ГВГ)")
    ap.add_argument("--no-pdf", action="store_true")
    ap.add_argument("--location", help="локации по событиям: «20:00=Фенрир,22:00=…»")
    ap.add_argument("--icons", type=Path, help="папка иконок навыков (<имя_иконки>.png или <id>.png)")
    ap.add_argument("--pc-tz", type=float, help="часовой пояс ПК, где сделана запись, ч (по умолчанию — пояс этого ПК)")
    a = ap.parse_args(argv)
    locs = dict(x.split("=", 1) for x in (a.location or "").split(",") if "=" in x)
    run(a.record, a.db, a.out, not a.no_pdf, locs, a.icons, a.pc_tz)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
