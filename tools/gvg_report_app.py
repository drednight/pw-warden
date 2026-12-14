# -*- coding: utf-8 -*-
"""Мост между базой PW Warden и отчётом gvg_report.py.

Скрипт читает готовые данные из `Данные\\pwwarden.db` и строит тот же PDF,
что и gvg_report.py, но без повторного разбора s2c.bin.
"""
from __future__ import annotations

import argparse
import bisect
import collections
import datetime
import re
import sqlite3
import sys
from pathlib import Path

import gvg_report as g

CAP = g.CAP
OUR_CLAN, ENEMY_CLAN = g.OUR_CLAN, g.ENEMY_CLAN
MSK = g.MSK
SIGS = g.SIGS

LOC_RE = re.compile(r"<11><([^>]*?) \((\d+),\s*(\d+)\)>")


class TimeMapDB:
    """Смещение пакета -> абсолютное время (МСК), по ударам из базы."""

    def __init__(self, hits):
        pts = sorted((h["off"], h["t"]) for h in hits if h["t"] is not None)
        self.offs = [p[0] for p in pts]
        self.ts = [p[1] for p in pts]

    def at(self, off):
        if not self.offs:
            return datetime.datetime.now(MSK)
        k = bisect.bisect_right(self.offs, off) - 1
        if k < 0:
            return self.ts[0]
        if k >= len(self.offs) - 1:
            return self.ts[-1]
        o0, o1 = self.offs[k], self.offs[k + 1]
        t0, t1 = self.ts[k], self.ts[k + 1]
        if o1 == o0:
            return t0
        return t0 + (t1 - t0) * ((off - o0) / (o1 - o0))


class BookDB:
    def __init__(self, con, ref_db: Path | None = None):
        self.nick: dict[int, str] = {}
        self.cls: dict[int, str] = {}
        self.skill: dict[int, tuple[str, bool]] = {}
        self.icon: dict[int, str] = {}
        self.clan_ids = {OUR_CLAN: 1613, ENEMY_CLAN: 93015}
        self.ref = None
        if ref_db and ref_db.is_file():
            try:
                self.ref = sqlite3.connect(f"file:{ref_db}?mode=ro", uri=True)
            except sqlite3.Error:
                self.ref = None

        guild_name = {gid: name for gid, name in con.execute("select id,name from guilds")}
        self.eternals: set[int] = set()
        for pid, nick, cls, gid in con.execute(
            "select id,nickname,class,guild_id from characters"
        ):
            self.nick[pid] = nick
            self.cls[pid] = cls
            if gid is not None and guild_name.get(gid) == OUR_CLAN:
                self.eternals.add(pid)
        for sid, name, status in con.execute("select id,name,status from skill_names"):
            self.skill[sid] = (name, status == "точно")

    def skill_name(self, k) -> str:
        if k is None or k == "авто":
            return g.AUTO
        n = self.skill.get(k)
        if not n:
            return f"id {k}"
        return n[0]

    def monster_hp(self, name: str):
        if not self.ref:
            return None
        try:
            rows = self.ref.execute(
                "select id,hp from monsters where name=?", (name,)
            ).fetchall()
        except sqlite3.Error:
            return None
        if not rows:
            return None
        top = max(h for _, h in rows)
        return top, [i for i, h in rows if h == top]


def _load(con, sid: int, ref_db: Path | None):
    book = BookDB(con, ref_db)

    hits_all = []
    for off, ts, att, tgt, skill, dmg in con.execute(
        'select "offset",time,attacker,target,skill,damage from damage_hits '
        "where session_id=? order by \"offset\"",
        (sid,),
    ):
        skill = int(skill) or None
        hits_all.append(
            dict(
                off=int(off),
                t=datetime.datetime.fromtimestamp(float(ts), MSK) if ts else None,
                att=int(att) & 0x7FFFFFFF,
                tgt=int(tgt),
                dmg=int(dmg),
                skill=skill,
                kind="0x8f" if skill is not None else "0x78",
            )
        )

    msgs = list(
        con.execute(
            "select text,packet_offset,ts from chat_messages "
            "where session_id=? and packet_offset is not null order by packet_offset",
            (sid,),
        )
    )

    spawns, wins, locs = [], [], []
    for text, off, _ts in msgs:
        text = text or ""
        if "появился в своем логове" in text:
            mm = re.search(
                r"((?:Дракон|Древний дракон|Дракон бездны)[^!]*?) появился в своем логове",
                text,
            ) or re.search(
                r"([А-Яа-я ]*[Дд]ракон[А-Яа-я ]*?) появился в своем логове", text
            )
            name = (mm.group(1) if mm else text.split(" появился")[0]).strip()
            name = re.sub(r"^[^А-ЯЁ]+", "", name)
            spawns.append((int(off), name))
        elif "победили дракона" in text:
            side = (
                "защитники"
                if "Защитники победили дракона" in text
                else "атакующие"
                if "Атакующие победили дракона" in text
                else None
            )
            if side:
                wins.append((int(off), side))
        m = LOC_RE.search(text)
        if m:
            locs.append(
                dict(
                    off=int(off),
                    name=m.group(1).strip(),
                    x=int(m.group(2)),
                    y=int(m.group(3)),
                )
            )

    players = {}
    for (key,) in con.execute(
        "select distinct entity_key from observations where session_id=? "
        "and entity in ('character','character_candidate')",
        (sid,),
    ):
        if key and str(key).isdigit():
            players[int(key)] = ("", None)

    tmap = TimeMapDB(hits_all)
    return book, hits_all, spawns, wins, locs, players, tmap


def load_machines(con, sid, book):
    """Владение осадными машинами из machine_binds: пары machine ← player."""
    try:
        rows = con.execute(
            "select machine,player,time from machine_binds "
            "where session_id=? and time is not null order by time",
            (sid,),
        ).fetchall()
    except sqlite3.Error:
        return []
    guild = {}
    try:
        for cid, gname in con.execute(
            "select c.id, coalesce(g.name,'') from characters c "
            "left join guilds g on g.id=c.guild_id"
        ):
            guild[cid] = gname or ""
    except sqlite3.Error:
        pass
    cur = {}
    spans = []
    for machine, player, t in rows:
        if player not in book.nick:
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
    return [
        dict(
            machine=m,
            player=p,
            nick=book.nick.get(p, ""),
            guild=guild.get(p, ""),
            kind=("осадная машина защитников" if guild.get(p) == OUR_CLAN
                  else "осадная машина атакующих" if guild.get(p) == ENEMY_CLAN
                  else "осадная машина"),
            start=datetime.datetime.fromtimestamp(a, MSK),
            end=datetime.datetime.fromtimestamp(b, MSK),
        )
        for m, p, a, b in spans
    ]


def load_machine_losses(con, sid):
    """Уничтожение машин из системного чата: время, сторона, количество."""
    try:
        started = con.execute("select started_at from sessions where id=?", (sid,)).fetchone()
    except sqlite3.Error:
        return []
    started_at = (started[0] or 0) if started else 0
    try:
        rows = con.execute(
            "select ts,text from chat_messages where session_id=? "
            "and text like '%Осадная машина%разрушена%'",
            (sid,),
        ).fetchall()
    except sqlite3.Error:
        return []
    grouped = collections.OrderedDict()
    for ts, text in rows:
        try:
            rel = float(ts)
        except (TypeError, ValueError):
            continue
        t = rel if rel > 1_000_000_000 else started_at + rel
        side = "атакующих" if "атакующих" in (text or "") else (
            "защитников" if "защитников" in (text or "") else None)
        if not side:
            continue
        key = (side, round(t, 3))
        if key not in grouped:
            grouped[key] = dict(t=datetime.datetime.fromtimestamp(t, MSK), side=side, count=0)
        grouped[key]["count"] += 1
    return sorted(grouped.values(), key=lambda x: x["t"])


def build_from_db(db_path: Path, session_path: str, ref_db: Path | None = None):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    row = con.execute(
        "select id from sessions where path=? or name=?",
        (session_path, Path(session_path).name),
    ).fetchone()
    if not row:
        raise SystemExit(f"сессия не найдена в базе: {session_path}")
    sid = row[0]
    rec = Path(session_path)
    book, hits_all, spawns, wins, locs, players, tmap = _load(con, sid, ref_db)

    caps = collections.Counter(
        h["tgt"] for h in hits_all if h["dmg"] == CAP and h["tgt"] & 0x80000000
    )
    mobs = sorted(
        (t for t, c in caps.items() if c >= 20),
        key=lambda t: min(h["off"] for h in hits_all if h["tgt"] == t and h["dmg"] == CAP),
    )
    roster = set(book.eternals)
    god_ids = {k for k, (name, _) in book.skill.items() if name == "Покров света"}

    def info(pid: int):
        nick = book.nick.get(pid, "")
        cls = book.cls.get(pid, "")
        if g.is_nonplayer(pid):
            clan = "Не игрок"
        elif pid in roster:
            clan = OUR_CLAN
        else:
            clan = ENEMY_CLAN
        return nick, cls, clan

    dragons = []
    data_len = max([h["off"] for h in hits_all] + [o for o, _ in spawns] or [0])
    for mob in mobs:
        rs = [
            h
            for h in hits_all
            if h["tgt"] == mob and 0 <= h["dmg"] <= CAP and not g.is_nonplayer(h["att"])
        ]
        cap_offs = [h["off"] for h in rs if h["dmg"] == CAP]
        t_lo = tmap.at(min(cap_offs)) - datetime.timedelta(seconds=3)
        t_hi = tmap.at(max(cap_offs)) + datetime.timedelta(seconds=3)
        hits = [dict(h) for h in rs if t_lo <= (h["t"] or t_lo) <= t_hi]
        cnt = collections.Counter(h["att"] for h in hits)
        sure = set(players) | roster | set(book.nick)
        hits = [h for h in hits if cnt[h["att"]] >= 3 or h["att"] in sure]

        per = collections.defaultdict(
            lambda: dict(recs=0, pos=0, zero=0, dmg=0, caps=0, skills=collections.Counter())
        )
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
            c[0] += r["dmg"]
            c[1] += r["pos"]
            c[2] += 1
        pos_hits = [h for h in hits if h["dmg"] > 0]

        god_seen = set()
        gods = collections.Counter()
        for h in hits:
            if h["skill"] in god_ids and h["att"] not in god_seen:
                god_seen.add(h["att"])
                gods[info(h["att"])[2]] += 1

        dr = g.Dragon()
        dr.mob, dr.hits, dr.rows, dr.total, dr.byclan = mob, hits, rows, total, dict(byclan)
        dr.gods = gods
        dr.pos, dr.zero, dr.caps = len(pos_hits), len(hits) - len(pos_hits), sum(r["caps"] for r in rows)
        dr.first = min(h["t"] for h in hits)
        dr.last_hit = max(h["t"] for h in pos_hits or hits)
        dr.first_off = min(h["off"] for h in hits)
        before = [l for l in locs if l["off"] < dr.first_off]
        dr.loc = dict(before[-1], time=tmap.at(before[-1]["off"])) if before else None
        dr.killer = (pos_hits or hits)[-1]["att"]
        dr.kinds = {
            k: [
                sum(1 for h in pos_hits if h["kind"] == k),
                sum(h["dmg"] for h in pos_hits if h["kind"] == k),
            ]
            for k in SIGS
        }
        sk8 = collections.defaultdict(lambda: [0, 0])
        for h in pos_hits:
            if h["kind"] == "0x8f":
                sk8[h["skill"]][0] += 1
                sk8[h["skill"]][1] += h["dmg"]
        dr.top8 = sorted(((k, v[0], v[1]) for k, v in sk8.items()), key=lambda x: -x[2])[:3]
        sp = [s for s in spawns if s[0] < dr.first_off]
        dr.name = sp[-1][1] if sp else f"0x{mob:08x}"
        dr.spawn_off = sp[-1][0] if sp else None
        nxt = min([s[0] for s in spawns if s[0] > dr.first_off] or [data_len])
        wn = [w for w in wins if dr.first_off < w[0] < nxt]
        dr.win_off, dr.side = (wn[0][0], wn[0][1]) if wn else (None, None)
        dr.spawn = tmap.at(dr.spawn_off) if dr.spawn_off is not None else None
        dr.win = tmap.at(dr.win_off) if dr.win_off is not None else None
        dr.hp = book.monster_hp(dr.name)
        dr.skillagg = collections.defaultdict(lambda: [0, 0])
        for h in pos_hits:
            k = "авто" if h["skill"] is None else h["skill"]
            dr.skillagg[k][0] += 1
            dr.skillagg[k][1] += h["dmg"]
        e, a = dr.byclan.get(OUR_CLAN, [0, 0, 0]), dr.byclan.get(ENEMY_CLAN, [0, 0, 0])
        dr.winner_clan = OUR_CLAN if e[0] >= a[0] else ENEMY_CLAN
        dragons.append(dr)

    other = lambda c: ENEMY_CLAN if c == OUR_CLAN else OUR_CLAN
    events = collections.OrderedDict()
    for i, d in enumerate(dragons, 1):
        d.n = i
        d.event = f"{d.first.hour:02d}:00"
        d.date = d.first.strftime("%d.%m.%Y")
        d.start = d.first.strftime("%H:%M:%S")
        d.title = f"Дракон {i} ({d.name})"
        ev = events.setdefault(
            d.event,
            dict(
                event=d.event,
                date=d.date,
                dragons=[],
                votes=collections.Counter(),
                location=(d.loc["name"] if d.loc else ""),
                coords=(f'{d.loc["x"]}, {d.loc["y"]}' if d.loc else ""),
            ),
        )
        ev["dragons"].append(d)
        if d.side:
            ev["votes"][d.winner_clan if d.side == "защитники" else other(d.winner_clan)] += 1
    for ev in events.values():
        ev["defender"] = ev["votes"].most_common(1)[0][0] if ev["votes"] else None
        ev["attacker"] = other(ev["defender"]) if ev["defender"] else None
        for d in ev["dragons"]:
            d.defender = ev["defender"]

    agg = {}
    for d in dragons:
        for r in d.rows:
            if r["dmg"] <= 0:
                continue
            a = agg.setdefault(
                r["id"],
                dict(id=r["id"], nick=r["nick"], cls=r["cls"], clan=r["clan"], by={}, total=0, dragons=0),
            )
            a["by"][d.n] = a["by"].get(d.n, 0) + r["dmg"]
            a["total"] += r["dmg"]
    for a in agg.values():
        a["dragons"] = sum(1 for v in a["by"].values() if v > 0)
    summary = {
        c: sorted(
            (a for a in agg.values() if a["clan"] == c),
            key=lambda r: (-r["total"], r["nick"] or str(r["id"])),
        )
        for c in (OUR_CLAN, ENEMY_CLAN)
    }
    totals = {c: sum(a["total"] for a in summary[c]) for c in summary}
    summary_dragons = [
        dict(n=d.n, name=d.name, title=d.title, event=d.event, date=d.date) for d in dragons
    ]
    return dict(
        rec=rec,
        dragons=dragons,
        events=list(events.values()),
        summary=summary,
        totals=totals,
        summary_dragons=summary_dragons,
        info=info,
        book=book,
        tmap=tmap,
        machines=load_machines(con, sid, book),
        machine_losses=load_machine_losses(con, sid),
    )


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="ГВГ-отчёт из базы PW Warden")
    ap.add_argument("--app-db", required=True, type=Path)
    ap.add_argument("--session", required=True)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--ref-db", type=Path)
    args = ap.parse_args(argv)

    R = build_from_db(args.app_db, args.session, args.ref_db)
    if not R["dragons"]:
        print("драконов в записи нет")
        return 1
    out = args.out or (Path(args.session) / g.SECTION)
    out.mkdir(parents=True, exist_ok=True)
    files = g.write_tables(R, out)
    md = out / "ГВГ_разбор.md"
    g.write_markdown(R, md)
    files.insert(0, md)
    pdf = out / "ГВГ_разбор.pdf"
    g.write_pdf(R, pdf, None)
    files.insert(1, pdf)
    for f in files:
        print(f"файл: {f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
