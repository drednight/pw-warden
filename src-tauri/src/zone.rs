//! Монитор локации: что клиент реально увидел, пока находился в зоне.
//!
//! Источники: удары по кому угодно, появления персонажей (92/108) и авторы
//! чата. Полного списка зоны в клиентском трафике нет — это максимум, который
//! сервер отдал клиенту.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::store::Db;

const CAP: u64 = 100_000;

#[derive(Clone, Debug, Serialize)]
pub struct ZonePlayer {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub damage: u64,
    pub hits: usize,
    pub seen: bool,
    pub chat: bool,
    pub first: String,
    pub last: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Zone {
    pub name: String,
    pub region: String,
    pub x: i32,
    pub y: i32,
    pub from: String,
    pub to: String,
    pub players: usize,
    pub damage_players: usize,
    pub seen_players: usize,
    pub chat_authors: usize,
    pub rows: Vec<ZonePlayer>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ZoneReport {
    pub session: String,
    pub zones: Vec<Zone>,
    pub note: String,
}

#[derive(Clone, Debug)]
struct Marker {
    offset: i64,
    ts: Option<f64>,
    region: String,
    zone: String,
    x: i32,
    y: i32,
}

/// Дни от 1970-01-01 (Howard Hinnant).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    crate::days_from_civil(y, m, d)
}

/// Начало записи из имени папки: `06-12-2026 20-17` или `2026-12-06_20-17-10`.
/// Время считается московским (UTC+3).
fn start_epoch(session_path: &str) -> Option<f64> {
    let name = Path::new(session_path).file_name()?.to_str()?;
    let (date, time) = name
        .split_once(' ')
        .or_else(|| name.split_once('_'))?;
    let dp: Vec<&str> = date.split('-').collect();
    let tp: Vec<&str> = time.split('-').collect();
    if dp.len() != 3 || tp.len() < 2 {
        return None;
    }
    let (y, m, d) = if dp[0].len() == 4 {
        (dp[0], dp[1], dp[2])
    } else {
        (dp[2], dp[1], dp[0])
    };
    let y: i64 = y.parse().ok()?;
    let m: u32 = m.parse().ok()?;
    let d: u32 = d.parse().ok()?;
    let h: i64 = tp[0].parse().ok()?;
    let mi: i64 = tp[1].parse().ok()?;
    let s: i64 = tp.get(2).and_then(|x| x.parse().ok()).unwrap_or(0);
    Some((days_from_civil(y, m, d) * 86_400 + h * 3600 + mi * 60 + s - 3 * 3600) as f64)
}

fn msk_time(ts: f64) -> String {
    let secs = ts as i64 + 3 * 3600;
    let rem = secs.rem_euclid(86_400);
    format!("{:02}:{:02}:{:02}", rem / 3600, (rem % 3600) / 60, rem % 60)
}

fn parse_markers(msgs: &[(String, i64, Option<f64>)]) -> Vec<Marker> {
    let mut out = Vec::new();
    for (text, offset, ts) in msgs {
        let Some(start) = text.find("<11><") else { continue };
        let rest = &text[start + 5..];
        let Some(end) = rest.find("><") else { continue };
        let body = &rest[..end];
        let Some((name, coords)) = body.rsplit_once(" (") else { continue };
        let coords = coords.trim_end_matches(')');
        let Some((x, y)) = coords.split_once(',') else { continue };
        let (Ok(x), Ok(y)) = (x.trim().parse::<i32>(), y.trim().parse::<i32>()) else {
            continue;
        };
        let (region, zone) = match name.split_once('·') {
            Some((r, z)) => (r.trim().to_string(), z.trim().to_string()),
            None => (String::new(), name.trim().to_string()),
        };
        out.push(Marker {
            offset: *offset,
            ts: *ts,
            region,
            zone,
            x,
            y,
        });
    }
    out.sort_by_key(|m| m.offset);
    out
}

fn at_offset(pairs: &[(i64, f64)], off: i64) -> Option<f64> {
    if pairs.is_empty() {
        return None;
    }
    let idx = pairs.partition_point(|(o, _)| *o <= off);
    match (
        idx.checked_sub(1).and_then(|i| pairs.get(i)),
        pairs.get(idx),
    ) {
        (Some((o0, t0)), Some((o1, t1))) if *o1 > *o0 => {
            Some(t0 + (t1 - t0) * (off - o0) as f64 / (o1 - o0) as f64)
        }
        (Some((_, t0)), _) => Some(*t0),
        (None, Some((_, t1))) => Some(*t1),
        _ => None,
    }
}

/// Сводка по всем зонам записи: интервалы между позиционными отметками.
pub fn build(db: &Db, session_path: &str) -> Result<ZoneReport, String> {
    let mut report = ZoneReport {
        session: session_path.to_string(),
        zones: Vec::new(),
        note: "В таблице — те, кого клиент увидел в радиусе видимости или кто бил кого-то в зоне. Авторы чата считаются отдельно: мировой чат слышен и вне локации. Полного списка зоны сервер не присылает.".to_string(),
    };
    let conn = db.connection();
    let row: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, started_at FROM sessions WHERE path=?1",
            params![session_path],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((sid, started_at)) = row else { return Ok(report) };

    let mut msgs: Vec<(String, i64, Option<f64>)> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT text,packet_offset,ts FROM chat_messages
                 WHERE session_id=?1 AND packet_offset IS NOT NULL ORDER BY packet_offset",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?
                        .and_then(|s| s.trim().parse::<f64>().ok()),
                ))
            })
            .map_err(|e| e.to_string())?;
        for m in it {
            msgs.push(m.map_err(|e| e.to_string())?);
        }
    }
    let markers = parse_markers(&msgs);
    if markers.is_empty() {
        return Ok(report);
    }
    let base = start_epoch(session_path);
    let max_ts = msgs
        .iter()
        .filter_map(|m| m.2)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_ts = if max_ts.is_finite() { Some(max_ts) } else { None };

    let mut time_pairs: Vec<(i64, f64)> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT \"offset\",time FROM damage_hits
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY \"offset\"",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?;
        for p in it {
            time_pairs.push(p.map_err(|e| e.to_string())?);
        }
    }
    let max_offset: i64 = conn
        .query_row(
            "SELECT MAX(\"offset\") FROM damage_hits WHERE session_id=?1",
            params![sid],
            |r| r.get::<_, Option<i64>>(0),
        )
        .map_err(|e| e.to_string())?
        .unwrap_or(0);

    let mut chars: HashMap<u32, (String, String, u32)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,nickname,class,guild_id FROM characters")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    (
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<i64>>(3)?.unwrap_or(0) as u32,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in it {
            let (id, v) = row.map_err(|e| e.to_string())?;
            chars.insert(id, v);
        }
    }
    let mut guilds: HashMap<u32, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,name FROM guilds")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in it {
            let (id, name) = row.map_err(|e| e.to_string())?;
            guilds.insert(id, name);
        }
    }

    for i in 0..markers.len() {
        let start = markers[i].offset;
        let end = markers.get(i + 1).map(|m| m.offset).unwrap_or(max_offset);
        if end <= start {
            continue;
        }

        #[derive(Default)]
        struct Acc {
            damage: u64,
            hits: usize,
            first: Option<f64>,
            last: Option<f64>,
            seen: bool,
            chat: bool,
        }
        let mut acc: HashMap<u32, Acc> = HashMap::new();

        {
            let mut stmt = conn
                .prepare(
                    "SELECT attacker,SUM(damage),COUNT(*),MIN(time),MAX(time)
                     FROM damage_hits
                     WHERE session_id=?1 AND \"offset\">=?2 AND \"offset\"<?3
                     GROUP BY attacker",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map(params![sid, start, end], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32 & 0x7FFF_FFFF,
                        r.get::<_, i64>(1)? as u64,
                        r.get::<_, i64>(2)? as usize,
                        r.get::<_, Option<f64>>(3)?,
                        r.get::<_, Option<f64>>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in it {
                let (id, damage, hits, first, last) = row.map_err(|e| e.to_string())?;
                let a = acc.entry(id).or_default();
                a.damage += damage;
                a.hits += hits;
                a.first = match (a.first, first) {
                    (Some(x), Some(y)) => Some(x.min(y)),
                    (x, y) => x.or(y),
                };
                a.last = match (a.last, last) {
                    (Some(x), Some(y)) => Some(x.max(y)),
                    (x, y) => x.or(y),
                };
            }
        }

        {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT entity_key FROM observations
                     WHERE session_id=?1 AND entity IN ('character','character_candidate')
                       AND packet_offset>=?2 AND packet_offset<?3",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map(params![sid, start, end], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for key in it.flatten() {
                if let Ok(id) = key.trim().parse::<u32>() {
                    acc.entry(id).or_default().seen = true;
                }
            }
        }

        let mut chat_ids: HashSet<u32> = HashSet::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT author_id FROM chat_messages
                     WHERE session_id=?1 AND packet_offset>=?2 AND packet_offset<?3
                       AND author_id IS NOT NULL",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map(params![sid, start, end], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            for id in it.flatten() {
                let id = id as u32;
                chat_ids.insert(id);
                if let Some(a) = acc.get_mut(&id) {
                    a.chat = true;
                }
            }
        }

        let mut rows: Vec<ZonePlayer> = acc
            .into_iter()
            .map(|(id, a)| {
                let (nick, class, gid) = chars.get(&id).cloned().unwrap_or_default();
                let guild = if gid != 0 {
                    guilds.get(&gid).cloned().unwrap_or_else(|| format!("гильдия {gid}"))
                } else {
                    String::new()
                };
                ZonePlayer {
                    id,
                    nick,
                    class,
                    guild,
                    damage: a.damage,
                    hits: a.hits,
                    seen: a.seen,
                    chat: a.chat,
                    first: a.first.map(msk_time).unwrap_or_default(),
                    last: a.last.map(msk_time).unwrap_or_default(),
                }
            })
            .collect();
        rows.sort_by(|a, b| {
            b.damage
                .cmp(&a.damage)
                .then_with(|| a.nick.cmp(&b.nick))
                .then_with(|| a.id.cmp(&b.id))
        });

        let damage_players = rows.iter().filter(|p| p.hits > 0).count();
        let seen_players = rows.iter().filter(|p| p.seen).count();
        let chat_authors = chat_ids.len();
        let from_abs = if started_at > 0 {
            markers[i].ts.map(|t| started_at as f64 + t)
        } else {
            base.zip(markers[i].ts).map(|(b, t)| b + t)
        }
        .or_else(|| at_offset(&time_pairs, start));
        let to_abs = if started_at > 0 {
            markers
                .get(i + 1)
                .and_then(|m| m.ts)
                .or(max_ts)
                .map(|t| started_at as f64 + t)
        } else {
            base.zip(markers.get(i + 1).and_then(|m| m.ts))
                .map(|(b, t)| b + t)
                .or_else(|| base.zip(max_ts).map(|(b, t)| b + t))
        }
        .or_else(|| at_offset(&time_pairs, end));
        let from = from_abs.map(msk_time).unwrap_or_default();
        let to = to_abs.map(msk_time).unwrap_or_default();
        report.zones.push(Zone {
            name: if markers[i].region.is_empty() {
                markers[i].zone.clone()
            } else {
                format!("{} • {}", markers[i].region, markers[i].zone)
            },
            region: markers[i].region.clone(),
            x: markers[i].x,
            y: markers[i].y,
            from,
            to,
            players: rows.len(),
            damage_players,
            seen_players,
            chat_authors,
            rows,
        });
    }

    Ok(report)
}

/// CSV-выгрузка монитора зоны (одна строка — игрок в зоне).
pub fn write_csv(path: &std::path::Path, report: &ZoneReport) -> Result<(), String> {
    let head = vec![
        "Зона".to_string(),
        "С".to_string(),
        "По".to_string(),
        "Координаты".to_string(),
        "Игрок".to_string(),
        "ID".to_string(),
        "Класс".to_string(),
        "Гильдия".to_string(),
        "Урон".to_string(),
        "Попаданий".to_string(),
        "Появление".to_string(),
        "Чат".to_string(),
        "Первый раз".to_string(),
        "Последний раз".to_string(),
    ];
    let mut rows = Vec::new();
    for z in &report.zones {
        for p in &z.rows {
            rows.push(vec![
                z.name.clone(),
                z.from.clone(),
                z.to.clone(),
                format!("{}, {}", z.x, z.y),
                p.nick.clone(),
                p.id.to_string(),
                p.class.clone(),
                p.guild.clone(),
                p.damage.to_string(),
                p.hits.to_string(),
                if p.seen { "да" } else { "" }.to_string(),
                if p.chat { "да" } else { "" }.to_string(),
                p.first.clone(),
                p.last.clone(),
            ]);
        }
    }
    crate::write_csv(path, &head, &rows)
}

/// Markdown-версия монитора.
pub fn write_markdown(path: &std::path::Path, report: &ZoneReport) -> Result<(), String> {
    use std::fmt::Write as _;
    let mut md = String::new();
    let _ = writeln!(md, "# Монитор зоны\n");
    for z in &report.zones {
        let _ = writeln!(
            md,
            "## {} ({}–{})\n\nИгроков: {} · с уроном: {} · появлений: {} · авторов чата: {}\n",
            z.name, z.from, z.to, z.players, z.damage_players, z.seen_players, z.chat_authors
        );
        md.push_str("| № | Игрок | Класс | Гильдия | Урон | Попаданий | Появление | Чат |\n");
        md.push_str("|---|---|---|---|---|---|---|---|\n");
        for (i, p) in z.rows.iter().enumerate() {
            let _ = writeln!(
                md,
                "| {} | {} | {} | {} | {} | {} | {} | {} |",
                i + 1,
                p.nick,
                p.class,
                p.guild,
                p.damage,
                p.hits,
                if p.seen { "да" } else { "" },
                if p.chat { "да" } else { "" }
            );
        }
        md.push('\n');
    }
    let _ = writeln!(md, "> {}", report.note);
    std::fs::write(path, md).map_err(|e| format!("не удалось записать {}: {e}", path.display()))
}

/// Проверка, что суммарный урон зоны сходится с суммой по игрокам.
#[allow(dead_code)]
fn assert_zone_sum(rows: &[ZonePlayer], total: u64) {
    let sum: u64 = rows.iter().map(|p| p.damage).sum();
    debug_assert_eq!(sum, total);
}

/// Максимальный урон в зоне (для отладки/тестов).
#[allow(dead_code)]
fn zone_total(rows: &[ZonePlayer]) -> u64 {
    rows.iter().map(|p| p.damage).sum()
}

/// Ограничение на количество строк (совместимость с CAP).
#[allow(dead_code)]
const _CAP: u64 = CAP;
