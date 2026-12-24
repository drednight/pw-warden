//! Бои «Арены Авроры» из расшифрованных потоков записей.
//!
//! Каждый бой идёт в отдельном TCP-соединении (`расшифровка/s2c_N.bin`):
//! команда 442 — состав/названия команд, команда 446 — итог боя с таблицей
//! участников, 92 — появление игроков арены (ник с суффиксом `[N]`),
//! 4815 и команда 4 — гильдии участников. Урон берётся из обычных маркеров
//! урона в этом же потоке; урон самого наблюдателя сервер ему не присылает,
//! поэтому его итог восстанавливается из суммарного урона команды в 446.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::parse::{casts, damage, effects, heals, icon_states, meta, spawns};
use crate::parse::frame::{PacketTimes, Pkt};

const CLASSES: [&str; 18] = [
    "Воин", "Маг", "Шаман", "Друид", "Оборотень", "Убийца", "Лучник", "Жрец", "Страж", "Мистик",
    "Призрак", "Жнец", "Стрелок", "Паладин", "Странник", "Бард", "Дух Крови", "Гвардеец",
];

/// Смещения блока гильдии внутри записи `PLAYER_INFO_1_LIST` (команда 4).
const APPEARANCE_GUILD_OFFSETS: &[usize] = &[34, 39, 42, 47, 78, 83, 86, 91];

#[derive(Clone, Debug, Serialize)]
pub struct ArenaReport {
    pub matches: Vec<ArenaMatch>,
    pub sessions: usize,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaMatch {
    pub session: String,
    pub session_path: String,
    pub stream: u32,
    /// `finished` — есть пакет итогов 446; `unfinished` — только начало 442.
    pub status: String,
    pub teams: Vec<String>,
    /// 1 или 2; 0 — нет итогов.
    pub winner: u8,
    /// Сторона наблюдателя (1/2), если её удалось определить.
    pub local_team: u8,
    pub score: Vec<u32>,
    pub deaths: Vec<u32>,
    /// Смерти игроков по ходу боя (из пакетов PLAYER_DEAD).
    pub death_events: Vec<ArenaDeath>,
    pub team_rating: Vec<i64>,
    pub team_rating_delta: Vec<i32>,
    pub team_games: Vec<u32>,
    /// Суммарный урон по игрокам из итогового пакета (сторона 1, сторона 2).
    pub team_damage: Vec<u64>,
    pub participants: Vec<ArenaPlayer>,
    /// Записанный в логе урон «атакующий → жертва» между игроками.
    pub damage: Vec<ArenaDamage>,
    /// Урон призывов и питомцев (не входящих в состав участников).
    pub summon_damage: Vec<ArenaSummonDamage>,
    /// Применения навыков лечения (из команды 85).
    pub heal_casts: Vec<ArenaHealCast>,
    /// Числовое лечение (из команды 602): сумма по каждому срабатыванию.
    pub heal_events: Vec<ArenaHealEvent>,
    /// Применения очищения/рассеивания/спасения/контроля (из команды 85).
    pub support_casts: Vec<ArenaSupportCast>,
    /// Эффекты навыков на цели (из команды 139) для таймлайна бафов/дебафов.
    pub effects: Vec<ArenaEffectEvent>,
    /// Снимки активных статусов (иконок) из команды 125.
    pub status_events: Vec<ArenaStatusSnapshot>,
    /// Применения навыков призыва.
    pub summon_casts: Vec<ArenaSummonCast>,
    /// Урон скриптовых эффектов (команда 603) и число таких ударов.
    pub script_damage: u64,
    pub script_hits: u32,
    /// Всего записанных ударов по игрокам (без нулевого урона).
    pub hits: u32,
    /// Урон наблюдателя по игрокам (восстановлен из итога команды).
    pub local_out: Option<u64>,
    /// Урон по наблюдателю от игроков (восстановлен из итога команды).
    pub local_in: Option<u64>,
    /// Урон наблюдателя по целям и навыкам из команды 142.
    pub observer_out: Vec<ArenaObserverDamage>,
    /// Урон по наблюдателю от атакующих и навыков из команды 144.
    pub observer_in: Vec<ArenaObserverDamage>,
    /// Время начала боя (Unix-секунды), если удалось взять времена пакетов.
    pub started_at: Option<f64>,
    /// Длительность боя от старта 442/первого пакета до итога 446, секунды.
    pub duration: f64,
    /// Записи/потоки, из которых этот же бой был объединён как дубль.
    pub merged_sessions: Vec<String>,
    pub note: String,
}

/// Один удар в таймлайне пары: время от начала боя, навык и урон.
#[derive(Clone, Debug, Serialize)]
pub struct ArenaHit {
    pub t: Option<f64>,
    pub skill: u32,
    pub name: String,
    pub damage: u32,
    /// Удар из скриптовой команды 603 (DoT/скрипт/периодический эффект).
    pub script: bool,
}

/// Один ассистент в смерти Арены: кто ещё бил жертву незадолго до смерти.
#[derive(Clone, Debug, Serialize)]
pub struct ArenaAssist {
    pub name: String,
    pub side: u8,
    pub damage: u64,
}

/// Окно ассиста в Арене: урон по жертве за столько секунд до смерти.
pub const ARENA_ASSIST_WINDOW: f64 = 5.0;

/// Отметка смерти на таймлайне боя.
#[derive(Clone, Debug, Serialize)]
pub struct ArenaDeath {
    pub t: Option<f64>,
    pub killer_name: String,
    pub victim_name: String,
    pub killer_side: u8,
    pub victim_side: u8,
    /// Ассистенты за ARENA_ASSIST_WINDOW до смерти, кроме убийцы,
    /// по убыванию урона.
    pub assists: Vec<ArenaAssist>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaSkillDamage {
    pub skill: u32,
    pub name: String,
    pub damage: u64,
    pub hits: u32,
    /// Сколько из этих ударов пришло скриптовой командой 603.
    pub script_hits: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaObserverDamage {
    /// ID цели (для 142) или атакующего (для 144).
    pub id: u32,
    pub name: String,
    pub idx: Option<usize>,
    pub damage: u64,
    pub hits: u32,
    pub skills: Vec<ArenaSkillDamage>,
    pub events: Vec<ArenaHit>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaHealCast {
    pub t: Option<f64>,
    pub caster: Option<usize>,
    pub caster_name: String,
    pub target: Option<usize>,
    pub target_name: String,
    pub skill: u32,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaHealEvent {
    pub t: Option<f64>,
    pub caster: Option<usize>,
    pub caster_name: String,
    pub target: Option<usize>,
    pub target_name: String,
    pub skill: u32,
    pub name: String,
    pub amount: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaSupportCast {
    pub t: Option<f64>,
    pub caster: Option<usize>,
    pub caster_name: String,
    pub target: Option<usize>,
    pub target_name: String,
    pub skill: u32,
    pub name: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaEffectEvent {
    pub t: Option<f64>,
    pub caster: Option<usize>,
    pub caster_name: String,
    pub target: Option<usize>,
    pub target_name: String,
    pub skill: u32,
    pub name: String,
    pub kind: String,
    /// Длительность по описанию навыка (сек); 0 — неизвестна.
    pub duration: f64,
    pub flags: String,
}

/// Один активный статус из снимка команды 125.
#[derive(Clone, Debug, Serialize)]
pub struct ArenaStatusState {
    /// ID TeamState (иконка/название в `team_states.json`).
    pub id: u16,
    pub params: Vec<i32>,
    /// Время окончания (Unix-секунды), если сервер его прислал.
    pub expires_at: Option<u32>,
    /// Значение/уровень из пары блока 1.7.6.
    pub value: Option<u32>,
}

/// Полный список активных статусов персонажа на момент пакета 125.
#[derive(Clone, Debug, Serialize)]
pub struct ArenaStatusSnapshot {
    pub t: Option<f64>,
    pub target: Option<usize>,
    pub target_name: String,
    pub states: Vec<ArenaStatusState>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaSummonCast {
    pub t: Option<f64>,
    pub caster: Option<usize>,
    pub caster_name: String,
    pub skill: u32,
    pub name: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaSummonDamage {
    pub id: u32,
    /// Владелец призыва, если его пакет появления (команда 16) есть в потоке.
    pub owner: Option<usize>,
    pub owner_name: String,
    /// Сторона владельца призыва; для существ без владельца — по цели удара.
    pub side: u8,
    pub damage: u64,
    pub hits: u32,
    pub skills: Vec<ArenaSkillDamage>,
    pub events: Vec<ArenaHit>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaPlayer {
    pub side: u8,
    pub name: String,
    pub class: String,
    pub clan: String,
    pub kills: u32,
    pub deaths: u32,
    pub assists: u32,
    pub rating: u32,
    pub wins: u32,
    pub games: u32,
    /// Урон по игрокам: для остальных — записанный в логе (включая призывы с
    /// известным владельцем), для наблюдателя — итог из 446.
    pub damage_out: u64,
    /// Полученный урон: для остальных — записанный в логе, для наблюдателя — из 446.
    pub damage_in: u64,
    pub local: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArenaDamage {
    pub attacker: usize,
    pub target: usize,
    pub damage: u64,
    pub hits: u32,
    /// Разбивка урона пары по навыкам (включая 142/144 для наблюдателя).
    pub skills: Vec<ArenaSkillDamage>,
    /// Удары пары по порядку: время от начала боя, навык, урон.
    pub events: Vec<ArenaHit>,
}

#[derive(Clone, Debug, Default)]
struct RawResult {
    hdr: [u32; 13],
    teams: [String; 2],
    records: Vec<RawRecord>,
}

#[derive(Clone, Debug, Default)]
struct RawRecord {
    side: u8,
    class_id: u32,
    rating: u32,
    wins: u32,
    games: u32,
    kills: u32,
    deaths: u32,
    name: String,
}

fn be32(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_be_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn le32(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn f32_at(b: &[u8], p: usize) -> Option<f32> {
    Some(f32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn decode_utf16(raw: &[u8]) -> String {
    let mut units = Vec::with_capacity(raw.len() / 2);
    for c in raw.chunks_exact(2) {
        units.push(u16::from_le_bytes([c[0], c[1]]));
    }
    String::from_utf16_lossy(&units)
        .trim_matches('\0')
        .trim()
        .to_string()
}

fn decode_utf16_fixed(raw: &[u8]) -> String {
    let end = raw.len() - raw.len() % 2;
    decode_utf16(&raw[..end])
}

/// Ник игрока арены: `Ник[2]` / `Ник[3]`. Возвращает ник без суффикса.
fn strip_arena_suffix(name: &str) -> Option<String> {
    let s = name.trim_end_matches('\0').trim();
    let open = s.rfind('[')?;
    let close = s.rfind(']')?;
    if close + 1 != s.len() || close <= open + 1 {
        return None;
    }
    let inside = &s[open + 1..close];
    if !inside.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let base = s[..open].trim();
    (!base.is_empty()).then(|| base.to_string())
}

/// Разбор GNET-потока в плоский список пакетов (контейнеры 0 раскрываются).
fn parse_packets(buf: &[u8], base: usize, depth: u8, out: &mut Vec<Pkt>) {
    if depth > 8 {
        return;
    }
    let mut i = 0usize;
    while i < buf.len() {
        let Some((op, j)) = pwcap::protocol::read_cuint(buf, i) else {
            break;
        };
        let Some((ln, j2)) = pwcap::protocol::read_cuint(buf, j) else {
            break;
        };
        let ln = ln as usize;
        if ln > (1 << 24) || j2.checked_add(ln).map(|e| e > buf.len()).unwrap_or(true) {
            break;
        }
        out.push(Pkt {
            offset: base + i,
            opcode: op,
            body: base + j2,
            len: ln,
            ts: None,
            depth,
        });
        if op == 0 && ln > 0 {
            parse_packets(&buf[j2..j2 + ln], base + j2, depth + 1, out);
        }
        i = j2 + ln;
    }
}

/// Полезная нагрузка команды 34: `cuint длина | u16 cmd | данные`.
fn cmd34_payload<'a>(buf: &'a [u8], p: &Pkt) -> Option<(u16, &'a [u8])> {
    if p.opcode != 34 || p.len < 3 {
        return None;
    }
    let body = buf.get(p.body..p.body + p.len)?;
    let (plen, pos) = pwcap::protocol::read_cuint(body, 0)?;
    let plen = plen as usize;
    if plen < 2 || pos.checked_add(plen)? > body.len() {
        return None;
    }
    let payload = &body[pos..pos + plen];
    Some((u16::from_le_bytes([payload[0], payload[1]]), payload))
}

fn parse_442(data: &[u8]) -> Option<(String, String)> {
    if data.len() < 92 {
        return None;
    }
    Some((
        decode_utf16_fixed(&data[20..56]),
        decode_utf16_fixed(&data[56..92]),
    ))
}

fn parse_446(data: &[u8]) -> Option<RawResult> {
    if data.len() < 0x7c {
        return None;
    }
    let mut hdr = [0u32; 13];
    for (i, v) in hdr.iter_mut().enumerate() {
        *v = le32(data, i * 4)?;
    }
    let teams = [
        decode_utf16_fixed(&data[0x34..0x58]),
        decode_utf16_fixed(&data[0x58..0x7c]),
    ];
    let rest = &data[0x7c..];
    let total = rest.len() / 68;
    if hdr[11] as usize + hdr[12] as usize > total {
        return None;
    }
    let mut records = Vec::with_capacity(total);
    for idx in 0..total {
        let rec = &rest[idx * 68..(idx + 1) * 68];
        let class_id = le32(rec, 0)?;
        let rating = le32(rec, 4)?;
        let wins = le32(rec, 8)?;
        let games = le32(rec, 12)?;
        let kills = le32(rec, 16)?;
        let deaths = le32(rec, 20)?;
        let name = decode_utf16_fixed(&rec[28..68]);
        if name.is_empty() {
            continue;
        }
        let side = if idx < hdr[11] as usize { 1 } else { 2 };
        records.push(RawRecord {
            side,
            class_id,
            rating,
            wins,
            games,
            kills,
            deaths,
            name,
        });
    }
    Some(RawResult { hdr, teams, records })
}

fn parse_guild_4815(body: &[u8]) -> Option<(u32, String)> {
    if body.len() < 17 {
        return None;
    }
    let gid = be32(body, 12)?;
    let nlen = body[16] as usize;
    if gid == 0 || nlen == 0 || nlen % 2 != 0 || 17 + nlen > body.len() {
        return None;
    }
    let name = decode_utf16(&body[17..17 + nlen]);
    (!name.is_empty()).then_some((gid, name))
}

fn sane_xyz(x: f32, y: f32, z: f32) -> bool {
    [x, y, z]
        .iter()
        .all(|v| v.is_finite() && v.abs() > 0.01 && v.abs() < 10_000.0)
}

/// Гильдии из `PLAYER_INFO_1_LIST` (команда 4) по известным ID арены.
fn parse_cmd4_guilds(
    payload: &[u8],
    runtime_ids: &HashSet<u32>,
    guilds: &HashMap<u32, String>,
    out: &mut HashMap<u32, String>,
) {
    if payload.len() < 4 {
        return;
    }
    let count = u16::from_le_bytes([payload[2], payload[3]]) as usize;
    if count == 0 || count > 64 {
        return;
    }
    let mut starts: Vec<(usize, u32)> = Vec::new();
    for &eid in runtime_ids {
        let nb = eid.to_le_bytes();
        let mut pos = 4usize;
        while pos + 16 <= payload.len() {
            if payload[pos..pos + 4] == nb {
                if let (Some(x), Some(y), Some(z)) = (
                    f32_at(payload, pos + 4),
                    f32_at(payload, pos + 8),
                    f32_at(payload, pos + 12),
                ) {
                    if sane_xyz(x, y, z) {
                        starts.push((pos, eid));
                        break;
                    }
                }
            }
            pos += 1;
        }
    }
    starts.sort_by_key(|x| x.0);
    starts.dedup_by_key(|x| x.0);
    if starts.len() != count {
        return;
    }
    for k in 0..starts.len() {
        let (st, eid) = starts[k];
        let en = starts.get(k + 1).map(|x| x.0).unwrap_or(payload.len());
        for &o in APPEARANCE_GUILD_OFFSETS {
            if st + o + 5 > en {
                continue;
            }
            let Some(gid) = le32(payload, st + o) else {
                continue;
            };
            let post = payload[st + o + 4];
            if (2..=6).contains(&post) {
                if let Some(name) = guilds.get(&gid) {
                    out.insert(eid, name.clone());
                    break;
                }
            }
        }
    }
}

fn class_name(id: u32) -> String {
    CLASSES
        .get(id as usize)
        .copied()
        .unwrap_or("")
        .to_string()
}

fn relative_time(ts: Option<f64>, start: Option<f64>) -> Option<f64> {
    Some((ts? - start?).max(0.0))
}

/// Тип призыва по навыку применения (сетевые ID).
fn summon_cast_kind(skill: u32) -> Option<&'static str> {
    Some(match skill {
        1850 | 1870 => "Дух меча (Страж)",
        1385 | 1653 | 1657 | 2440 | 2441 => "Дух-воин (Мистик)",
        1386 | 1658 | 1659 | 5660 | 5661 => "Демон (Мистик)",
        1387 | 1660 | 1661 | 6285 | 6286 => "Заступница (Мистик)",
        1388 | 1662 | 1663 | 6287 | 6288 => "Бог огня (Мистик)",
        3269 => "Бог пустоты",
        1384 | 1651 | 1652 | 3267 | 3268 | 4071..=4075 | 8640..=8645 => "Заросли (Мистик)",
        1391 | 3264 => "Вьюнок/цветы (Мистик)",
        1393 | 3356 | 3357 | 7875 | 7876 => "Целебная трава (Мистик)",
        1394 | 3358 | 3359 | 4076..=4081 => "Трава жизни (Мистик)",
        5111 | 5352 => "Призыв кавалерии (Паладин)",
        3198 => "Дух воина",
        _ => return None,
    })
}

fn sort_hits(events: &mut [ArenaHit]) {
    events.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
}

fn analyze_stream(
    path: &Path,
    session: &str,
    session_path: &str,
    stream: u32,
    my_nick: &str,
    skill_names: &HashMap<u32, String>,
    times: Option<&PacketTimes>,
) -> Option<ArenaMatch> {
    let buf = std::fs::read(path).ok()?;
    let mut packets = Vec::new();
    if let Some(t) = times {
        let mut cur = t.cursor("s2c");
        let (_scan, list) = crate::parse::frame::expand(&buf, &mut cur);
        packets = list;
    } else {
        parse_packets(&buf, 0, 0, &mut packets);
    }
    if packets.is_empty() {
        return None;
    }

    let mut op92: HashMap<u32, String> = HashMap::new();
    let mut local_id: Option<u32> = None;
    let mut guilds: HashMap<u32, String> = HashMap::new();
    let mut start_teams: Option<(String, String)> = None;
    let mut result: Option<RawResult> = None;
    let mut obs_out_raw: Vec<(u32, u32, u32, Option<f64>)> = Vec::new();
    let mut obs_in_raw: Vec<(u32, u32, u32, Option<f64>)> = Vec::new();
    let mut be_killed: Vec<(u32, Option<f64>)> = Vec::new();
    let mut start_ts: Option<f64> = None;
    let mut end_ts: Option<f64> = None;
    let mut first_ts: Option<f64> = None;
    let mut last_ts: Option<f64> = None;

    for p in &packets {
        if let Some(ts) = p.ts {
            if first_ts.map(|x| ts < x).unwrap_or(true) {
                first_ts = Some(ts);
            }
            if last_ts.map(|x| ts > x).unwrap_or(true) {
                last_ts = Some(ts);
            }
        }
        if p.opcode == 92 && p.depth == 0 && p.len >= 18 {
            let bb = &buf[p.body..p.body + p.len];
            let Some(eid) = be32(bb, 13) else { continue };
            let nlen = bb[17] as usize;
            if nlen == 0 || nlen % 2 != 0 || 18 + nlen > bb.len() {
                continue;
            }
            let full = decode_utf16(&bb[18..18 + nlen]);
            if let Some(base) = strip_arena_suffix(&full) {
                local_id = Some(be32(bb, 4).unwrap_or(0));
                op92.insert(eid, base);
            }
        } else if p.opcode == 4815 && p.depth == 0 {
            if let Some((gid, name)) = parse_guild_4815(&buf[p.body..p.body + p.len]) {
                guilds.insert(gid, name);
            }
        } else if p.opcode == 34 {
            let Some((cmd, payload)) = cmd34_payload(&buf, p) else {
                continue;
            };
            let data = &payload[2..];
            match cmd {
                442 => {
                    if let Some((a, b)) = parse_442(data) {
                        if start_ts.is_none() {
                            start_ts = p.ts;
                        }
                        start_teams = Some((a, b));
                    }
                }
                446 => {
                    if let Some(r) = parse_446(data) {
                        if let Some(ts) = p.ts {
                            end_ts = Some(ts);
                        }
                        result = Some(r);
                    }
                }
                // 142: урон наблюдателя по цели — target, skill, damage, ...
                142 if data.len() >= 12 => {
                    if let (Some(id), Some(skill), Some(dmg)) =
                        (le32(data, 0), le32(data, 4), le32(data, 8))
                    {
                        if dmg > 0 {
                            obs_out_raw.push((id, skill, dmg, p.ts));
                        }
                    }
                }
                // 144: урон по наблюдателю — attacker, skill, damage, ...
                144 if data.len() >= 12 => {
                    if let (Some(id), Some(skill), Some(dmg)) =
                        (le32(data, 0), le32(data, 4), le32(data, 8))
                    {
                        if dmg > 0 {
                            obs_in_raw.push((id, skill, dmg, p.ts));
                        }
                    }
                }
                // 28: своя смерть наблюдателя — killer (+ позиция); жертва — сам наблюдатель.
                28 if data.len() >= 4 => {
                    if let Some(killer) = le32(data, 0) {
                        if killer > 0 {
                            be_killed.push((killer, p.ts));
                        }
                    }
                }
                _ => {}
            }
        }
    }

    if result.is_none() && start_teams.is_none() {
        return None;
    }

    // Гильдии участников из команды 4 (после того как известны ID арены).
    let mut runtime_ids: HashSet<u32> = op92.keys().copied().collect();
    if let Some(id) = local_id {
        runtime_ids.insert(id);
    }
    let mut guild_by_id: HashMap<u32, String> = HashMap::new();
    if !guilds.is_empty() {
        for p in &packets {
            if p.opcode != 34 {
                continue;
            }
            let Some((4, payload)) = cmd34_payload(&buf, p) else {
                continue;
            };
            parse_cmd4_guilds(payload, &runtime_ids, &guilds, &mut guild_by_id);
        }
    }

    let started_abs = start_ts.or(first_ts);
    let ended_abs = end_ts.or(last_ts);
    let duration = match (started_abs, ended_abs) {
        (Some(a), Some(b)) if b >= a => b - a,
        _ => 0.0,
    };

    let Some(res) = result else {
        let teams = start_teams
            .map(|(a, b)| vec![a, b])
            .unwrap_or_else(|| vec![String::new(), String::new()]);
        let mut participants: Vec<String> = op92.values().cloned().collect();
        participants.sort();
        participants.dedup();
        return Some(ArenaMatch {
            session: session.to_string(),
            session_path: session_path.to_string(),
            stream,
            status: "unfinished".into(),
            teams,
            winner: 0,
            local_team: 0,
            score: vec![0, 0],
            deaths: vec![0, 0],
            death_events: Vec::new(),
            team_rating: vec![0, 0],
            team_rating_delta: vec![0, 0],
            team_games: vec![0, 0],
            team_damage: vec![0, 0],
            participants: Vec::new(),
            damage: Vec::new(),
            summon_damage: Vec::new(),
            heal_casts: Vec::new(),
            heal_events: Vec::new(),
            support_casts: Vec::new(),
            effects: Vec::new(),
            status_events: Vec::new(),
            summon_casts: Vec::new(),
            script_damage: 0,
            script_hits: 0,
            hits: 0,
            local_out: None,
            local_in: None,
            observer_out: Vec::new(),
            observer_in: Vec::new(),
            started_at: started_abs,
            duration,
            merged_sessions: Vec::new(),
            note: format!(
                "Бой начат, но пакета итогов 446 нет. В стартовом списке: {}.",
                participants.join(", ")
            ),
        });
    };

    let hdr = res.hdr;
    let team1 = res.teams[0].clone();
    let team2 = res.teams[1].clone();
    let winner = if (1..=2).contains(&hdr[0]) {
        hdr[0] as u8
    } else {
        0
    };
    let team_damage = [hdr[3] as u64, hdr[1] as u64];
    let team_rating = [hdr[5] as i64, hdr[6] as i64];
    let team_rating_delta = [hdr[7] as i32, hdr[8] as i32];
    let team_games = [hdr[9], hdr[10]];

    // Сопоставляем записи итога с ID арены по никам.
    let mut by_name: HashMap<String, Vec<u32>> = HashMap::new();
    for (eid, base) in &op92 {
        by_name.entry(base.clone()).or_default().push(*eid);
    }
    let mut used: HashSet<u32> = HashSet::new();
    let mut eid_of: Vec<Option<u32>> = vec![None; res.records.len()];
    for (i, rec) in res.records.iter().enumerate() {
        let mut found = None;
        if let Some(list) = by_name.get(&rec.name) {
            if let Some(&eid) = list.iter().find(|e| !used.contains(e)) {
                found = Some(eid);
            }
        }
        if found.is_none() {
            for (base, list) in &by_name {
                if base.starts_with(&rec.name) || rec.name.starts_with(base) {
                    if let Some(&eid) = list.iter().find(|e| !used.contains(e)) {
                        found = Some(eid);
                        break;
                    }
                }
            }
        }
        if let Some(eid) = found {
            used.insert(eid);
            eid_of[i] = Some(eid);
        }
    }

    let mut local_idx: Option<usize> = None;
    let unmatched: Vec<usize> = (0..res.records.len())
        .filter(|&i| eid_of[i].is_none())
        .collect();
    if unmatched.len() == 1 {
        local_idx = Some(unmatched[0]);
    } else if !my_nick.trim().is_empty() {
        let need = my_nick.trim().trim_start_matches('#');
        let hits: Vec<usize> = unmatched
            .iter()
            .copied()
            .filter(|&i| res.records[i].name.trim_start_matches('#') == need)
            .collect();
        if hits.len() == 1 {
            local_idx = Some(hits[0]);
        }
    }
    if let (Some(li), Some(lid)) = (local_idx, local_id) {
        if eid_of[li].is_none() {
            eid_of[li] = Some(lid);
            used.insert(lid);
        }
    }

    let eid2part: HashMap<u32, usize> = eid_of
        .iter()
        .enumerate()
        .filter_map(|(i, e)| e.map(|id| (id, i)))
        .collect();

    // Владелец призыва из пакета появления (команда 16); урон приходит
    // с WID без старшего бита, поэтому ключ — wid & 0x7FFF_FFFF.
    let mut spawn_owner: HashMap<u32, u32> = HashMap::new();
    for s in spawns::extract(&buf, &packets) {
        spawn_owner.entry(s.wid & 0x7FFF_FFFF).or_insert(s.owner);
    }
    let entity_part = |wid: u32| -> Option<usize> {
        eid2part.get(&wid).copied().or_else(|| {
            let owner = spawn_owner.get(&(wid & 0x7FFF_FFFF))?;
            eid2part.get(owner).copied()
        })
    };

    let mut heal_casts: Vec<ArenaHealCast> = Vec::new();
    let mut support_casts: Vec<ArenaSupportCast> = Vec::new();
    let mut summon_casts: Vec<ArenaSummonCast> = Vec::new();
    for c in casts::extract(&buf, &packets) {
        let caster = entity_part(c.caster);
        let target = entity_part(c.target);
        let caster_name = caster
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", c.caster));
        let target_name = target
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", c.target));
        let name = skill_label(c.skill, skill_names);
        let t = relative_time(c.time, started_abs);
        if let Some(kind) = summon_cast_kind(c.skill) {
            summon_casts.push(ArenaSummonCast {
                t,
                caster,
                caster_name: caster_name.clone(),
                skill: c.skill,
                name: name.clone(),
                kind: kind.to_string(),
            });
        }
        if let Some(kind) = meta::support_kind(c.skill) {
            support_casts.push(ArenaSupportCast {
                t,
                caster,
                caster_name: caster_name.clone(),
                target,
                target_name: target_name.clone(),
                skill: c.skill,
                name: name.clone(),
                kind: kind.to_string(),
            });
        }
        if heals::is_heal_skill(c.skill) {
            heal_casts.push(ArenaHealCast {
                t,
                caster,
                caster_name,
                target,
                target_name,
                skill: c.skill,
                name,
            });
        }
    }

    let mut heal_events: Vec<ArenaHealEvent> = Vec::new();
    for h in heals::extract(&buf, &packets) {
        let caster = entity_part(h.source);
        let target = entity_part(h.target);
        let caster_name = caster
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", h.source));
        let target_name = target
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", h.target));
        heal_events.push(ArenaHealEvent {
            t: relative_time(h.time, started_abs),
            caster,
            caster_name,
            target,
            target_name,
            skill: h.skill,
            name: skill_label(h.skill, skill_names),
            amount: h.amount as u64,
        });
    }

    let mut effect_events: Vec<ArenaEffectEvent> = Vec::new();
    for e in effects::extract(&buf, &packets) {
        if effects::is_noise(e.skill) {
            continue;
        }
        let caster = entity_part(e.source);
        let target = entity_part(e.target);
        let caster_name = caster
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", e.source));
        let target_name = target
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", e.target));
        effect_events.push(ArenaEffectEvent {
            t: relative_time(e.time, started_abs),
            caster,
            caster_name,
            target,
            target_name,
            skill: e.skill,
            name: skill_label(e.skill, skill_names),
            kind: meta::kind(e.skill).to_string(),
            duration: meta::duration(e.skill).unwrap_or(0.0),
            flags: effects::flags_hex(&e.flags),
        });
    }
    effect_events.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.skill.cmp(&b.skill))
    });

    let mut status_events: Vec<ArenaStatusSnapshot> = Vec::new();
    for s in icon_states::extract(&buf, &packets) {
        let target = eid2part.get(&s.target).copied().or_else(|| {
            if Some(s.target) == local_id {
                local_idx
            } else {
                None
            }
        });
        // В бою нужны статусы участников; чужие сущности/питомцы не нужны.
        if target.is_none() {
            continue;
        }
        let target_name = target
            .and_then(|i| res.records.get(i).map(|r| r.name.clone()))
            .unwrap_or_else(|| format!("#{}", s.target));
        status_events.push(ArenaStatusSnapshot {
            t: relative_time(s.time, started_abs),
            target,
            target_name,
            states: s
                .states
                .into_iter()
                .map(|st| ArenaStatusState {
                    id: st.id,
                    params: st.params,
                    expires_at: st.expires_at,
                    value: st.value,
                })
                .collect(),
        });
    }
    status_events.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut death_events: Vec<ArenaDeath> = crate::parse::deaths::extract(&buf, &packets)
        .into_iter()
        .filter_map(|d| {
            let victim_idx = eid2part.get(&d.victim).copied()?;
            let killer_idx = eid2part.get(&d.killer).copied();
            let killer_name = killer_idx
                .map(|i| res.records[i].name.clone())
                .unwrap_or_else(|| format!("#{}", d.killer));
            Some(ArenaDeath {
                t: relative_time(d.time, started_abs),
                killer_name,
                victim_name: res.records[victim_idx].name.clone(),
                killer_side: killer_idx.map(|i| res.records[i].side).unwrap_or(0),
                victim_side: res.records[victim_idx].side,
                assists: Vec::new(),
            })
        })
        .collect();
    // Своя смерть наблюдателя приходит только ему командой 28 (BE_KILLED).
    if let Some(lid) = local_id {
        if let Some(&victim_idx) = eid2part.get(&lid) {
            for (killer, ts) in be_killed {
                let t = relative_time(ts, started_abs);
                let duplicate = death_events.iter().any(|d| {
                    d.victim_name == res.records[victim_idx].name
                        && d.killer_name
                            == eid2part
                                .get(&killer)
                                .map(|i| res.records[*i].name.clone())
                                .unwrap_or_else(|| format!("#{killer}"))
                        && match (d.t, t) {
                            (Some(a), Some(b)) => (a - b).abs() <= 2.0,
                            _ => true,
                        }
                });
                if duplicate {
                    continue;
                }
                let killer_idx = eid2part.get(&killer).copied();
                death_events.push(ArenaDeath {
                    t,
                    killer_name: killer_idx
                        .map(|i| res.records[i].name.clone())
                        .unwrap_or_else(|| format!("#{killer}")),
                    victim_name: res.records[victim_idx].name.clone(),
                    killer_side: killer_idx.map(|i| res.records[i].side).unwrap_or(0),
                    victim_side: res.records[victim_idx].side,
                    assists: Vec::new(),
                });
            }
        }
    }
    death_events.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Урон из маркеров этого потока и скриптовой команды 603.
    let mut matrix: HashMap<(usize, usize), (u64, u32)> = HashMap::new();
    let mut pair_skills: HashMap<(usize, usize), HashMap<u32, (u64, u32, u32)>> = HashMap::new();
    let mut pair_events: HashMap<(usize, usize), Vec<ArenaHit>> = HashMap::new();
    struct SummonAgg {
        owner: Option<usize>,
        owner_name: String,
        side: u8,
        damage: u64,
        hits: u32,
        skills: HashMap<u32, (u64, u32, u32)>,
        events: Vec<ArenaHit>,
    }
    let mut summon_agg: HashMap<u32, SummonAgg> = HashMap::new();
    let mut rec_out = vec![0u64; res.records.len()];
    let mut rec_in = vec![0u64; res.records.len()];
    let mut hits_total = 0u32;
    let mut script_damage = 0u64;
    let mut script_hits = 0u32;
    // Удары по участникам для ассистов: цель -> (время, кто нанёс, урон).
    let mut assist_hits: HashMap<usize, Vec<(Option<f64>, usize, u64)>> = HashMap::new();
    for h in damage::extract_all(&buf, &packets) {
        let script = h.packet == 603;
        let Some(a) = h.attacker else { continue };
        let Some(&ti) = eid2part.get(&h.target) else { continue };
        let Some(&ai) = eid2part.get(&a) else {
            // Атакующий не игрок, а призыв/питомец: сохраняем его урон отдельно,
            // а владельца берём из пакета появления (команда 16).
            if !crate::gvg::is_nonplayer(a) {
                continue;
            }
            let owner = spawn_owner
                .get(&(a & 0x7FFF_FFFF))
                .and_then(|w| eid2part.get(w).copied());
            let target_side = res.records[ti].side;
            if let Some(oi) = owner {
                if res.records[oi].side == target_side {
                    continue;
                }
            }
            let summon_side = owner
                .map(|i| res.records[i].side)
                .unwrap_or(if target_side == 1 { 2 } else { 1 });
            let dmg = h.damage as u64;
            let owner_name = owner
                .map(|i| res.records[i].name.clone())
                .unwrap_or_default();
            if script {
                script_damage = script_damage.saturating_add(dmg);
                script_hits = script_hits.saturating_add(1);
            }
            let e = summon_agg.entry(a).or_insert_with(|| SummonAgg {
                owner,
                owner_name: owner_name.clone(),
                side: summon_side,
                damage: 0,
                hits: 0,
                skills: HashMap::new(),
                events: Vec::new(),
            });
            e.owner = owner;
            e.owner_name = owner_name;
            e.side = summon_side;
            e.damage = e.damage.saturating_add(dmg);
            e.hits = e.hits.saturating_add(1);
            let se = e.skills.entry(h.skill).or_insert((0, 0, 0));
            se.0 = se.0.saturating_add(dmg);
            se.1 = se.1.saturating_add(1);
            if script {
                se.2 = se.2.saturating_add(1);
            }
            e.events.push(ArenaHit {
                t: relative_time(h.time, started_abs),
                skill: h.skill,
                name: skill_label(h.skill, skill_names),
                damage: h.damage,
                script,
            });
            // Урон призыва засчитываем владельцу, чтобы таблицы игроков и
            // матрица учитывали его как урон игрока.
            if let Some(oi) = owner {
                let e = matrix.entry((oi, ti)).or_insert((0, 0));
                e.0 = e.0.saturating_add(dmg);
                e.1 = e.1.saturating_add(1);
                let se = pair_skills.entry((oi, ti)).or_default().entry(h.skill).or_insert((0, 0, 0));
                se.0 = se.0.saturating_add(dmg);
                se.1 = se.1.saturating_add(1);
                if script {
                    se.2 = se.2.saturating_add(1);
                }
                pair_events.entry((oi, ti)).or_default().push(ArenaHit {
                    t: relative_time(h.time, started_abs),
                    skill: h.skill,
                    name: skill_label(h.skill, skill_names),
                    damage: h.damage,
                    script,
                });
                rec_out[oi] = rec_out[oi].saturating_add(dmg);
                rec_in[ti] = rec_in[ti].saturating_add(dmg);
                hits_total = hits_total.saturating_add(1);
                assist_hits
                    .entry(ti)
                    .or_default()
                    .push((relative_time(h.time, started_abs), oi, dmg));
            }
            continue;
        };
        if res.records[ai].side == res.records[ti].side {
            continue;
        }
        let dmg = h.damage as u64;
        assist_hits
            .entry(ti)
            .or_default()
            .push((relative_time(h.time, started_abs), ai, dmg));
        let e = matrix.entry((ai, ti)).or_insert((0, 0));
        e.0 = e.0.saturating_add(dmg);
        e.1 = e.1.saturating_add(1);
        let se = pair_skills.entry((ai, ti)).or_default().entry(h.skill).or_insert((0, 0, 0));
        se.0 = se.0.saturating_add(dmg);
        se.1 = se.1.saturating_add(1);
        if script {
            se.2 = se.2.saturating_add(1);
            script_damage = script_damage.saturating_add(dmg);
            script_hits = script_hits.saturating_add(1);
        }
        pair_events.entry((ai, ti)).or_default().push(ArenaHit {
            t: relative_time(h.time, started_abs),
            skill: h.skill,
            name: skill_label(h.skill, skill_names),
            damage: h.damage,
            script,
        });
        rec_out[ai] = rec_out[ai].saturating_add(dmg);
        rec_in[ti] = rec_in[ti].saturating_add(dmg);
        hits_total = hits_total.saturating_add(1);
    }

    let mut summon_damage: Vec<ArenaSummonDamage> = summon_agg
        .into_iter()
        .map(|(id, agg)| {
            let mut sk: Vec<ArenaSkillDamage> = agg
                .skills
                .into_iter()
                .map(|(skill, (damage, n, script_n))| ArenaSkillDamage {
                    skill,
                    name: skill_label(skill, skill_names),
                    damage,
                    hits: n,
                    script_hits: script_n,
                })
                .collect();
            sk.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.skill.cmp(&b.skill)));
            let mut events = agg.events;
            sort_hits(&mut events);
            ArenaSummonDamage {
                id,
                owner: agg.owner,
                owner_name: agg.owner_name,
                side: agg.side,
                damage: agg.damage,
                hits: agg.hits,
                skills: sk,
                events,
            }
        })
        .collect();
    summon_damage.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.id.cmp(&b.id)));

    let mut side_out = [0u64; 3];
    for (i, rec) in res.records.iter().enumerate() {
        side_out[rec.side as usize] = side_out[rec.side as usize].saturating_add(rec_out[i]);
    }
    let mut local_out = None;
    let mut local_in = None;
    let mut local_team = 0u8;
    if let Some(li) = local_idx {
        let ls = res.records[li].side;
        local_team = ls;
        let os = if ls == 1 { 2 } else { 1 };
        local_out = Some(team_damage[(ls - 1) as usize].saturating_sub(side_out[ls as usize]));
        local_in = Some(team_damage[(os - 1) as usize].saturating_sub(side_out[os as usize]));
    }

    let mut score = [0u32; 2];
    let mut deaths = [0u32; 2];
    for rec in &res.records {
        let s = (rec.side - 1) as usize;
        score[s] = score[s].saturating_add(rec.kills);
        deaths[s] = deaths[s].saturating_add(rec.deaths);
    }

    // Ассисты: кто бил жертву за ARENA_ASSIST_WINDOW до смерти, кроме убийцы.
    let name2idx: HashMap<&str, usize> = res
        .records
        .iter()
        .enumerate()
        .map(|(i, r)| (r.name.as_str(), i))
        .collect();
    let mut assist_totals: HashMap<String, u32> = HashMap::new();
    for d in death_events.iter_mut() {
        let (Some(dt), Some(&vi)) = (d.t, name2idx.get(d.victim_name.as_str())) else {
            continue;
        };
        let mut agg: HashMap<usize, u64> = HashMap::new();
        for (t, ai, dmg) in assist_hits.get(&vi).map(Vec::as_slice).unwrap_or(&[]) {
            let Some(t) = t else { continue };
            if *t > dt || dt - *t > ARENA_ASSIST_WINDOW || *ai == vi {
                continue;
            }
            if res.records[*ai].name == d.killer_name {
                continue;
            }
            *agg.entry(*ai).or_default() += *dmg;
        }
        let mut list: Vec<ArenaAssist> = agg
            .into_iter()
            .map(|(i, damage)| ArenaAssist {
                name: res.records[i].name.clone(),
                side: res.records[i].side,
                damage,
            })
            .collect();
        list.sort_by(|a, b| b.damage.cmp(&a.damage).then_with(|| a.name.cmp(&b.name)));
        for a in &list {
            *assist_totals.entry(a.name.clone()).or_default() += 1;
        }
        d.assists = list;
    }

    let participants: Vec<ArenaPlayer> = res
        .records
        .iter()
        .enumerate()
        .map(|(i, rec)| {
            let is_local = local_idx == Some(i);
            let eid = eid_of[i];
            let clan = eid
                .and_then(|id| guild_by_id.get(&id).cloned())
                .unwrap_or_default();
            ArenaPlayer {
                side: rec.side,
                name: rec.name.clone(),
                class: class_name(rec.class_id),
                clan,
                kills: rec.kills,
                deaths: rec.deaths,
                assists: assist_totals.get(&rec.name).copied().unwrap_or(0),
                rating: rec.rating,
                wins: rec.wins,
                games: rec.games,
                damage_out: if is_local {
                    local_out.unwrap_or(0)
                } else {
                    rec_out[i]
                },
                damage_in: if is_local {
                    local_in.unwrap_or(0)
                } else {
                    rec_in[i]
                },
                local: is_local,
            }
        })
        .collect();

    let observer_out = build_observer_details(
        &obs_out_raw,
        &eid2part,
        &participants,
        skill_names,
        started_abs,
    );
    let observer_in = build_observer_details(
        &obs_in_raw,
        &eid2part,
        &participants,
        skill_names,
        started_abs,
    );
    if let Some(li) = local_idx {
        for &(id, skill, dmg, ts) in &obs_out_raw {
            let Some(&ti) = eid2part.get(&id) else { continue };
            if ti == li || dmg == 0 {
                continue;
            }
            let dmg = dmg as u64;
            let e = matrix.entry((li, ti)).or_insert((0, 0));
            e.0 = e.0.saturating_add(dmg);
            e.1 = e.1.saturating_add(1);
            let se = pair_skills.entry((li, ti)).or_default().entry(skill).or_insert((0, 0, 0));
            se.0 = se.0.saturating_add(dmg);
            se.1 = se.1.saturating_add(1);
            pair_events.entry((li, ti)).or_default().push(ArenaHit {
                t: relative_time(ts, started_abs),
                skill,
                name: skill_label(skill, skill_names),
                damage: dmg as u32,
                script: false,
            });
        }
        for &(id, skill, dmg, ts) in &obs_in_raw {
            let Some(&ai) = eid2part.get(&id) else { continue };
            if ai == li || dmg == 0 {
                continue;
            }
            let dmg = dmg as u64;
            let e = matrix.entry((ai, li)).or_insert((0, 0));
            e.0 = e.0.saturating_add(dmg);
            e.1 = e.1.saturating_add(1);
            let se = pair_skills.entry((ai, li)).or_default().entry(skill).or_insert((0, 0, 0));
            se.0 = se.0.saturating_add(dmg);
            se.1 = se.1.saturating_add(1);
            pair_events.entry((ai, li)).or_default().push(ArenaHit {
                t: relative_time(ts, started_abs),
                skill,
                name: skill_label(skill, skill_names),
                damage: dmg as u32,
                script: false,
            });
        }
    }

    let mut damage_vec: Vec<ArenaDamage> = matrix
        .into_iter()
        .filter(|(_, (d, _))| *d > 0)
        .map(|((attacker, target), (dmg, hits))| {
            let mut skills: Vec<ArenaSkillDamage> = pair_skills
                .remove(&(attacker, target))
                .unwrap_or_default()
                .into_iter()
                .map(|(skill, (damage, n, script_n))| ArenaSkillDamage {
                    skill,
                    name: skill_label(skill, skill_names),
                    damage,
                    hits: n,
                    script_hits: script_n,
                })
                .collect();
            skills.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.skill.cmp(&b.skill)));
            let mut events = pair_events.remove(&(attacker, target)).unwrap_or_default();
            sort_hits(&mut events);
            ArenaDamage {
                attacker,
                target,
                damage: dmg,
                hits,
                skills,
                events,
            }
        })
        .collect();
    damage_vec.sort_by(|a, b| {
        b.damage
            .cmp(&a.damage)
            .then(a.attacker.cmp(&b.attacker))
            .then(a.target.cmp(&b.target))
    });

    let battle_started = start_teams.is_some();
    let no_fight = team_damage[0] == 0 && team_damage[1] == 0 && hits_total == 0;
    let mut note = String::new();
    if !battle_started {
        note.push_str("Пакет старта 442 не встретился. ");
    }
    if no_fight {
        note.push_str("Бой без урона: соперник не появился/вышел, засчитана техническая победа. ");
    }
    if local_idx.is_some() && !no_fight {
        note.push_str("Сервер не присылает наблюдателю его собственные удары: итог урона наблюдателя и по нему — из пакета 446, а в матрице его строка/столбец — детализация из команд 142/144 (часть автоатак может не входить).");
    } else if local_idx.is_none() && !no_fight {
        note.push_str("Наблюдатель не сопоставлен с записью итога: в матрице только записанные удары между остальными игроками.");
    }

    Some(ArenaMatch {
        session: session.to_string(),
        session_path: session_path.to_string(),
        stream,
        status: "finished".into(),
        teams: vec![team1, team2],
        winner,
        local_team,
        score: score.to_vec(),
        deaths: deaths.to_vec(),
        death_events,
        team_rating: team_rating.to_vec(),
        team_rating_delta: team_rating_delta.to_vec(),
        team_games: team_games.to_vec(),
        team_damage: team_damage.to_vec(),
        participants,
        damage: damage_vec,
        summon_damage,
        heal_casts,
        heal_events,
        support_casts,
        effects: effect_events,
        status_events,
        summon_casts,
        script_damage,
        script_hits,
        hits: hits_total,
        local_out,
        local_in,
        observer_out,
        observer_in,
        started_at: started_abs,
        duration,
        merged_sessions: Vec::new(),
        note: note.trim().to_string(),
    })
}

fn skill_label(skill: u32, skill_names: &HashMap<u32, String>) -> String {
    if skill == 0 {
        "авто".to_string()
    } else {
        skill_names
            .get(&skill)
            .cloned()
            .unwrap_or_else(|| format!("навык {skill}"))
    }
}

fn build_observer_details(
    rows: &[(u32, u32, u32, Option<f64>)],
    eid2part: &HashMap<u32, usize>,
    participants: &[ArenaPlayer],
    skill_names: &HashMap<u32, String>,
    start: Option<f64>,
) -> Vec<ArenaObserverDamage> {
    let mut by: HashMap<u32, (u64, u64, HashMap<u32, (u64, u32)>, Vec<ArenaHit>)> = HashMap::new();
    for &(id, skill, dmg, ts) in rows {
        let e = by.entry(id).or_default();
        e.0 = e.0.saturating_add(dmg as u64);
        e.1 = e.1.saturating_add(1);
        let s = e.2.entry(skill).or_insert((0, 0));
        s.0 = s.0.saturating_add(dmg as u64);
        s.1 = s.1.saturating_add(1);
        e.3.push(ArenaHit {
            t: relative_time(ts, start),
            skill,
            name: skill_label(skill, skill_names),
            damage: dmg,
            script: false,
        });
    }
    let mut out: Vec<ArenaObserverDamage> = by
        .into_iter()
        .map(|(id, (damage, hits, skills, mut events))| {
            sort_hits(&mut events);
            let idx = eid2part.get(&id).copied();
            let name = idx
                .and_then(|i| participants.get(i).map(|p| p.name.clone()))
                .unwrap_or_else(|| format!("#{id}"));
            let mut sk: Vec<ArenaSkillDamage> = skills
                .into_iter()
                .map(|(skill, (damage, hits))| ArenaSkillDamage {
                    skill,
                    name: skill_label(skill, skill_names),
                    damage,
                    hits: hits as u32,
                    script_hits: 0,
                })
                .collect();
            sk.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.skill.cmp(&b.skill)));
            ArenaObserverDamage {
                id,
                name,
                idx,
                damage,
                hits: hits as u32,
                skills: sk,
                events,
            }
        })
        .collect();
    out.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.id.cmp(&b.id)));
    out
}

fn session_local_nick(dir: &Path) -> Option<String> {
    for rel in ["таблицы/role_faction.csv", "таблицы/role_clan.csv"] {
        let Ok(text) = std::fs::read_to_string(dir.join(rel)) else {
            continue;
        };
        let mut lines = text.lines();
        let Some(hdr) = lines.next() else { continue };
        let Some(idx) = hdr
            .trim_start_matches('\u{feff}')
            .split(';')
            .position(|x| x.trim() == "Никнейм")
        else {
            continue;
        };
        for line in lines {
            if let Some(nick) = line.split(';').nth(idx) {
                let nick = nick.trim();
                if !nick.is_empty() {
                    return Some(nick.to_string());
                }
            }
        }
    }
    None
}

fn session_dirs() -> Vec<PathBuf> {
    let mut dirs = crate::recording_folders();
    let excluded = crate::paths::excluded_recordings();
    dirs.retain(|d| !excluded.contains(&d.display().to_string()));
    dirs
}

/// Подпись результата боя для склейки дублей из записей разных наблюдателей.
///
/// Итоговый пакет 446 одинаков у всех наблюдателей: команды, суммарный урон,
/// счёт, рейтинги и записи участников. Время начала не входит в подпись, чтобы
/// разные часы наблюдателей не мешали склейке; одинаковые итоги двух разных
/// боёв между теми же командами практически исключены (растут победы/бои/рейтинг).
fn match_signature(m: &ArenaMatch) -> Option<String> {
    if m.status != "finished" || m.teams.len() < 2 {
        return None;
    }
    let team = |side: u8| -> String {
        let i = side.saturating_sub(1) as usize;
        m.teams
            .get(i)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("Команда {}", side))
    };
    let mut team_lines = Vec::new();
    for side in [1u8, 2u8] {
        let i = (side - 1) as usize;
        team_lines.push(format!(
            "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
            team(side),
            m.team_damage.get(i).copied().unwrap_or(0),
            m.score.get(i).copied().unwrap_or(0),
            m.deaths.get(i).copied().unwrap_or(0),
            m.team_rating.get(i).copied().unwrap_or(0),
            m.team_rating_delta.get(i).copied().unwrap_or(0),
            m.team_games.get(i).copied().unwrap_or(0),
        ));
    }
    team_lines.sort();
    let winner = if m.winner == 1 || m.winner == 2 {
        team(m.winner)
    } else {
        String::new()
    };
    let mut players: Vec<String> = m
        .participants
        .iter()
        .map(|p| {
            format!(
                "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
                team(p.side),
                p.name.trim(),
                p.class,
                p.kills,
                p.deaths,
                p.rating,
                p.wins,
                p.games
            )
        })
        .collect();
    players.sort();
    Some(format!(
        "{}\u{1e}{}\u{1e}{}",
        team_lines.join("\u{1d}"),
        winner,
        players.join("\u{1d}")
    ))
}

/// Сколько подробностей урона записано в копии боя — для выбора лучшей при склейке.
fn arena_richness(m: &ArenaMatch) -> usize {
    let events: usize = m.damage.iter().map(|d| d.events.len()).sum();
    let extra: usize = m
        .observer_out
        .iter()
        .chain(m.observer_in.iter())
        .filter(|r| r.idx.is_none())
        .map(|r| r.events.len())
        .sum();
    events + extra + m.heal_events.len() + m.summon_casts.len() + m.status_events.len()
}

/// Склеить одинаковые бои из разных записей: считать один раз, оставить более
/// полную копию, остальные источники записать в `merged_sessions`.
fn dedupe_matches(matches: Vec<ArenaMatch>) -> Vec<ArenaMatch> {
    let mut groups: Vec<Vec<ArenaMatch>> = Vec::new();
    let mut by_sig: HashMap<String, usize> = HashMap::new();
    for m in matches {
        if let Some(sig) = match_signature(&m) {
            if let Some(&idx) = by_sig.get(&sig) {
                groups[idx].push(m);
                continue;
            }
            let idx = groups.len();
            by_sig.insert(sig, idx);
            groups.push(vec![m]);
        } else {
            groups.push(vec![m]);
        }
    }
    let mut out = Vec::with_capacity(groups.len());
    for group in groups {
        if group.len() == 1 {
            out.push(group.into_iter().next().unwrap());
            continue;
        }
        let mut best_idx = 0usize;
        let mut best_score = (0usize, false);
        for (i, m) in group.iter().enumerate() {
            let score = (arena_richness(m), m.started_at.is_some());
            if score > best_score {
                best_score = score;
                best_idx = i;
            }
        }
        let mut best: Option<ArenaMatch> = None;
        let mut copies = Vec::new();
        let mut fallback_statuses: Vec<ArenaStatusSnapshot> = Vec::new();
        for (i, m) in group.into_iter().enumerate() {
            if i == best_idx {
                best = Some(m);
            } else {
                if fallback_statuses.is_empty() && !m.status_events.is_empty() {
                    fallback_statuses = m.status_events.clone();
                }
                copies.push(format!("{} · поток {}", m.session, m.stream));
            }
        }
        let mut kept = best.unwrap();
        if kept.status_events.is_empty() {
            kept.status_events = fallback_statuses;
        }
        kept.merged_sessions = copies;
        out.push(kept);
    }
    out
}

/// Все бои Арены Авроры из расшифрованных записей.
pub fn build_report(skill_names: &HashMap<u32, String>) -> ArenaReport {
    let my_nick = crate::settings::Settings::load().my_nick;
    let mut dirs = session_dirs();
    // Свежие записи сверху (по времени изменения папки).
    dirs.sort_by(|a, b| {
        let ma = std::fs::metadata(a).and_then(|m| m.modified()).ok();
        let mb = std::fs::metadata(b).and_then(|m| m.modified()).ok();
        mb.cmp(&ma)
    });
    let mut matches: Vec<ArenaMatch> = Vec::new();
    let mut used_sessions = HashSet::new();
    for dir in dirs {
        let streams_dir = dir.join("расшифровка");
        let Ok(rd) = std::fs::read_dir(&streams_dir) else {
            continue;
        };
        let mut streams: Vec<u32> = Vec::new();
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if let Some(rest) = name.strip_prefix("s2c_").and_then(|s| s.strip_suffix(".bin")) {
                if rest.chars().all(|c| c.is_ascii_digit()) {
                    if let Ok(n) = rest.parse::<u32>() {
                        streams.push(n);
                    }
                }
            }
        }
        let single = streams.is_empty() && streams_dir.join("s2c.bin").is_file();
        if single {
            streams.push(1);
        }
        streams.sort_unstable();
        let session = dir
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let session_path = dir.display().to_string();
        let local_hint = session_local_nick(&dir)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| my_nick.clone());
        let mut dir_times = crate::sidecar_times(&dir);
        let mut times_loaded = dir_times.is_some();
        let mut found_in_session = false;
        for stream in streams {
            let path = if single {
                streams_dir.join("s2c.bin")
            } else {
                streams_dir.join(format!("s2c_{stream}.bin"))
            };
            let times = dir_times.as_ref().and_then(|t| t.get(&(stream as usize)));
            let mut found =
                analyze_stream(&path, &session, &session_path, stream, &local_hint, skill_names, times);
            if found.is_some() && !times_loaded {
                let map = crate::packet_times_for_dir(&dir);
                times_loaded = true;
                let times = map.get(&(stream as usize));
                if times.is_some() {
                    found = analyze_stream(
                        &path,
                        &session,
                        &session_path,
                        stream,
                        &local_hint,
                        skill_names,
                        times,
                    );
                }
                dir_times = Some(map);
            }
            if let Some(m) = found {
                matches.push(m);
                found_in_session = true;
            }
        }
        if found_in_session {
            used_sessions.insert(session);
        }
    }
    let mut matches = dedupe_matches(matches);
    // Новые бои сверху, самый старый — внизу.
    matches.sort_by(|a, b| {
        let ta = a.started_at.unwrap_or(f64::NEG_INFINITY);
        let tb = b.started_at.unwrap_or(f64::NEG_INFINITY);
        tb.partial_cmp(&ta)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.session.cmp(&a.session))
            .then_with(|| b.stream.cmp(&a.stream))
    });
    ArenaReport {
        matches,
        sessions: used_sessions.len(),
        note: "Бои Арены Авроры разбираются из потоков записей: команды и итоги — из пакетов 442/446, гильдии — из списка появления игроков арены, урон — из маркеров урона соответствующего потока.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observer_skills_use_names_from_catalog() {
        let mut names = HashMap::new();
        names.insert(7933, "Пань Гу·Беглый огонь".to_string());
        let parts = vec![ArenaPlayer {
            side: 1,
            name: "Цель".into(),
            class: String::new(),
            clan: String::new(),
            kills: 0,
            deaths: 0,
            assists: 0,
            rating: 0,
            wins: 0,
            games: 0,
            damage_out: 0,
            damage_in: 0,
            local: false,
        }];
        let map = HashMap::from([(100u32, 0usize)]);
        let rows = vec![(100, 7933, 500, Some(100.0)), (100, 0, 50, Some(102.5))];
        let out = build_observer_details(&rows, &map, &parts, &names, Some(90.0));
        assert_eq!(out[0].skills[0].name, "Пань Гу·Беглый огонь");
        let auto = out[0].skills.iter().find(|s| s.skill == 0).unwrap();
        assert_eq!(auto.name, "авто");
        assert_eq!(out[0].events.len(), 2);
        assert_eq!(out[0].events[0].t, Some(10.0));
        assert_eq!(out[0].events[1].t, Some(12.5));
        assert_eq!(relative_time(Some(5.0), Some(10.0)), Some(0.0));
        assert_eq!(relative_time(None, Some(10.0)), None);
    }

    #[test]
    fn strips_team_suffix() {
        assert_eq!(strip_arena_suffix("Спутник_diona[3]").as_deref(), Some("Спутник_diona"));
        assert_eq!(strip_arena_suffix("MORRI$ON[2]").as_deref(), Some("MORRI$ON"));
        assert_eq!(strip_arena_suffix("NoSuffix"), None);
        assert_eq!(strip_arena_suffix("Bad[]"), None);
    }

    fn match_fixture(session: &str, stream: u32, hits: usize, started: Option<f64>) -> ArenaMatch {
        let player = |side: u8, name: &str| ArenaPlayer {
            side,
            name: name.into(),
            class: "Лучник".into(),
            clan: String::new(),
            kills: 0,
            deaths: 0,
            assists: 0,
            rating: 2000,
            wins: 1,
            games: 2,
            damage_out: 0,
            damage_in: 0,
            local: side == 1,
        };
        let damage = if hits > 0 {
            vec![ArenaDamage {
                attacker: 0,
                target: 1,
                damage: hits as u64 * 100,
                hits: hits as u32,
                skills: Vec::new(),
                events: vec![
                    ArenaHit {
                        t: Some(10.0),
                        skill: 0,
                        name: "авто".into(),
                        damage: 100,
                        script: false,
                    };
                    hits
                ],
            }]
        } else {
            Vec::new()
        };
        ArenaMatch {
            session: session.into(),
            session_path: format!("/{session}"),
            stream,
            status: "finished".into(),
            teams: vec!["А".into(), "Б".into()],
            winner: 1,
            local_team: 1,
            score: vec![1, 0],
            deaths: vec![0, 1],
            death_events: Vec::new(),
            team_rating: vec![2000, 1990],
            team_rating_delta: vec![10, -10],
            team_games: vec![2, 2],
            team_damage: vec![500, 300],
            participants: vec![player(1, "П1"), player(2, "П2")],
            damage,
            summon_damage: Vec::new(),
            heal_casts: Vec::new(),
            heal_events: Vec::new(),
            support_casts: Vec::new(),
            effects: Vec::new(),
            status_events: Vec::new(),
            summon_casts: Vec::new(),
            script_damage: 0,
            script_hits: 0,
            hits: hits as u32,
            local_out: Some(0),
            local_in: Some(0),
            observer_out: Vec::new(),
            observer_in: Vec::new(),
            started_at: started,
            duration: 60.0,
            merged_sessions: Vec::new(),
            note: String::new(),
        }
    }

    #[test]
    fn dedupes_same_fight_from_different_recordings() {
        let rich = match_fixture("a", 7, 2, Some(100.0));
        let poor = match_fixture("b", 11, 1, Some(105.0));
        let out = dedupe_matches(vec![poor.clone(), rich]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].session, "a");
        assert_eq!(out[0].merged_sessions, vec!["b · поток 11"]);

        let rich2 = match_fixture("d", 3, 3, None);
        let poor2 = match_fixture("c", 1, 0, Some(100.0));
        let out = dedupe_matches(vec![poor2, rich2]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].session, "d");
        assert_eq!(out[0].merged_sessions, vec!["c · поток 1"]);

        let mut other = match_fixture("e", 1, 1, Some(100.0));
        other.team_damage = vec![501, 300];
        let out = dedupe_matches(vec![match_fixture("a", 1, 1, Some(100.0)), other]);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn fnv_header_and_names() {
        let mut data = vec![0u8; 0x7c + 68];
        // winner = 2; team1 damage (hdr3) = 884281; team2 damage (hdr1) = 3850142
        data[0..4].copy_from_slice(&2u32.to_le_bytes());
        data[4..8].copy_from_slice(&3850142u32.to_le_bytes());
        data[12..16].copy_from_slice(&884281u32.to_le_bytes());
        data[20..24].copy_from_slice(&15680u32.to_le_bytes());
        data[24..28].copy_from_slice(&21865u32.to_le_bytes());
        data[44..48].copy_from_slice(&1u32.to_le_bytes());
        data[48..52].copy_from_slice(&0u32.to_le_bytes());
        for (want, rng) in [("Не_Ойкай", 0x34..0x58), ("Лесоповал", 0x58..0x7c)] {
            for (i, ch) in want.encode_utf16().enumerate() {
                let p = rng.start + i * 2;
                data[p..p + 2].copy_from_slice(&ch.to_le_bytes());
            }
        }
        // одна запись игрока: класс Лучник (6), рейтинг 2098, 93/172, 1/3
        let rec = 0x7c;
        data[rec..rec + 4].copy_from_slice(&6u32.to_le_bytes());
        data[rec + 4..rec + 8].copy_from_slice(&2098u32.to_le_bytes());
        data[rec + 8..rec + 12].copy_from_slice(&93u32.to_le_bytes());
        data[rec + 12..rec + 16].copy_from_slice(&172u32.to_le_bytes());
        data[rec + 16..rec + 20].copy_from_slice(&1u32.to_le_bytes());
        data[rec + 20..rec + 24].copy_from_slice(&3u32.to_le_bytes());
        for (i, ch) in "#Дреднайт".encode_utf16().enumerate() {
            let p = rec + 28 + i * 2;
            data[p..p + 2].copy_from_slice(&ch.to_le_bytes());
        }
        let r = parse_446(&data).unwrap();
        assert_eq!(r.hdr[0], 2);
        assert_eq!(r.teams[0], "Не_Ойкай");
        assert_eq!(r.teams[1], "Лесоповал");
        assert_eq!(r.records.len(), 1);
        assert_eq!(r.records[0].name, "#Дреднайт");
        assert_eq!(r.records[0].deaths, 3);
    }
}
