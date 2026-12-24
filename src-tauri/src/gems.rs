//! Учёт самоцветов грёз по своим персонажам.
//!
//! Владелец записи определяется по `WID` наблюдателя из пакета `92`
//! (те же байты, что использует разбор урона). Сами самоцветы лежат в
//! контейнере инвентаря `cmd 43`; его парсер — `parse::containers`.
//!
//! Если в одной записи несколько соединений (несколько окон клиента), у
//! каждого свой файл `s2c_N.bin`; снимки строятся по каждому персонажу.
//! Копии одного соединения (VPN/два адаптера) отсеиваются по первым 64 КБ.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::parse::containers;
use crate::parse::frame::{self, PacketTimes};

pub const GEM_WEAPON: u32 = 50410;
pub const GEM_RELIC: u32 = 54687;
pub const GEM_ARMOR: u32 = 70020;

#[derive(Clone, Debug, Serialize)]
pub struct GemSnapshot {
    pub character_id: u32,
    pub character: String,
    pub session: String,
    pub started: i64,
    /// Был ли в записи снимок инвентаря (cmd 43, вид 0).
    pub has_inventory: bool,
    pub weapon: Option<u64>,
    pub relic: Option<u64>,
    pub armor: Option<u64>,
}

fn observer_id(data: &[u8], packets: &[frame::Pkt]) -> u32 {
    for p in packets {
        if p.opcode == 92 && p.depth == 0 && p.len >= 18 {
            let Some(body) = data.get(p.body..p.body + p.len) else {
                continue;
            };
            let id = u32::from_be_bytes([body[4], body[5], body[6], body[7]]);
            if id != 0 {
                return id;
            }
        }
    }
    0
}

/// Все серверные потоки записи: номер потока и файл.
/// Не склеиваем потоки по одинаковому началу: у разных персонажей может
/// совпадать префикс, но это разные соединения.
fn stream_paths(dir: &Path) -> Vec<(usize, PathBuf)> {
    let base = dir.join("расшифровка");
    let Ok(rd) = std::fs::read_dir(&base) else {
        return Vec::new();
    };
    let mut out: Vec<(usize, PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let (idx, path) = if name == "s2c.bin" {
            (1usize, entry.path())
        } else if let Some(rest) = name.strip_prefix("s2c_").and_then(|s| s.strip_suffix(".bin")) {
            let Ok(idx) = rest.parse::<usize>() else { continue };
            (idx, entry.path())
        } else {
            continue;
        };
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if size > 0 {
            out.push((idx, path));
        }
    }
    out.sort_by_key(|(idx, _)| *idx);
    out
}

fn gem_counts(entries: &[containers::Entry]) -> (bool, [Option<u64>; 3]) {
    let has_inventory = entries.iter().any(|e| e.kind == 0);
    let mut w = 0u64;
    let mut r = 0u64;
    let mut a = 0u64;
    for e in entries {
        if e.kind != 0 {
            continue;
        }
        match e.item_id {
            GEM_WEAPON => w += e.count as u64,
            GEM_RELIC => r += e.count as u64,
            GEM_ARMOR => a += e.count as u64,
            _ => {}
        }
    }
    if has_inventory {
        (true, [Some(w), Some(r), Some(a)])
    } else {
        (false, [None, None, None])
    }
}

fn scan_stream(
    data: &[u8],
    packets: &[frame::Pkt],
    observer: u32,
    nickname: &str,
    started: i64,
    session: &str,
) -> Option<GemSnapshot> {
    let entries = containers::extract(data, packets);
    let (has_inventory, counts) = gem_counts(&entries);
    let character = if nickname.trim().is_empty() {
        format!("#{observer}")
    } else {
        nickname.to_string()
    };
    Some(GemSnapshot {
        character_id: observer,
        character,
        session: session.to_string(),
        started,
        has_inventory,
        weapon: counts[0],
        relic: counts[1],
        armor: counts[2],
    })
}

/// Ник из таблиц самого потока: нужен для только что запущенного персонажа,
/// которого ещё нет в базе (запись идёт, разбор в базу ещё не попал).
fn nick_from_tables(data: &[u8], packets: &[frame::Pkt], observer: u32) -> Option<String> {
    let tables = crate::parse::tables::extract(packets, data);
    let wanted = observer.to_string();
    for table in tables {
        let Some(id_col) = table
            .header
            .iter()
            .position(|h| h.eq_ignore_ascii_case("id"))
        else {
            continue;
        };
        let Some(nick_col) = table
            .header
            .iter()
            .position(|h| *h == "Никнейм" || *h == "Ник")
        else {
            continue;
        };
        for row in &table.rows {
            if row.cells.get(id_col).map(|c| c.text.as_str()) != Some(wanted.as_str()) {
                continue;
            }
            let name = row
                .cells
                .get(nick_col)
                .map(|c| c.text.trim())
                .unwrap_or("");
            if !name.is_empty() {
                return Some(name.to_string());
            }
        }
    }
    None
}

fn nickname_for(
    data: &[u8],
    packets: &[frame::Pkt],
    observer: u32,
    nicknames: &HashMap<u32, String>,
) -> Option<String> {
    if let Some(name) = nicknames.get(&observer) {
        if !name.trim().is_empty() {
            return Some(name.clone());
        }
    }
    nick_from_tables(data, packets, observer)
}

fn read_stream(path: &Path, limit: Option<u64>) -> Option<Vec<u8>> {
    use std::io::Read;
    let f = std::fs::File::open(path).ok()?;
    let mut data = Vec::new();
    match limit {
        Some(lim) => {
            let mut r = f.take(lim);
            r.read_to_end(&mut data).ok()?;
        }
        None => {
            let mut r = f.take(u64::MAX);
            r.read_to_end(&mut data).ok()?;
        }
    }
    Some(data)
}

fn scan_dir(
    dir: &Path,
    nicknames: &HashMap<u32, String>,
    read_limit: Option<u64>,
) -> Vec<GemSnapshot> {
    let name = dir
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let started = crate::store::recording_started_at(dir, &name);
    let session = crate::recording_label(dir);
    let streams = stream_paths(dir);
    let stream_count = streams.len();
    // Если один персонаж в записи переподключался, оставляем один снимок
    // (предпочитаем тот, где есть инвентарь).
    let mut per_char: BTreeMap<u32, GemSnapshot> = BTreeMap::new();
    for (idx, path) in streams {
        let Some(data) = read_stream(&path, read_limit) else {
            continue;
        };
        let times = PacketTimes::default();
        let (_scan, packets) = frame::expand(&data, &mut times.cursor("s2c"));
        let observer = observer_id(&data, &packets);
        if observer == 0 {
            continue;
        }
        let label = if stream_count > 1 {
            format!("{session} · поток {idx}")
        } else {
            session.clone()
        };
        // Потоки арены/боя могут давать служебные runtime-ID без ника —
        // это не отдельный персонаж, их в учёт не берём.
        let Some(character) = nickname_for(&data, &packets, observer, nicknames) else {
            continue;
        };
        let Some(snap) = scan_stream(&data, &packets, observer, &character, started, &label) else {
            continue;
        };
        match per_char.get(&observer) {
            Some(old) if old.has_inventory && !snap.has_inventory => {}
            _ => {
                per_char.insert(observer, snap);
            }
        }
    }
    per_char.into_values().collect()
}

/// Снимки по всем своим записям (без «Присланных» и архивов `_*`).
pub fn report(nicknames: &HashMap<u32, String>) -> Vec<GemSnapshot> {
    let own_root = crate::paths::recordings_root();
    let incoming = crate::paths::incoming_root();
    let mut out = Vec::new();
    for dir in crate::recording_folders() {
        if dir.starts_with(&incoming) || !dir.starts_with(&own_root) {
            continue;
        }
        out.extend(scan_dir(&dir, nicknames, None));
    }
    out.sort_by(|a, b| {
        b.started
            .cmp(&a.started)
            .then_with(|| a.session.cmp(&b.session))
    });
    out
}

/// Быстрый снимок для идущей записи: читаем только начало потоков, где
/// приходят рукопожатие, снимок инвентаря и данные персонажа.
pub fn live_report(dir: &Path, nicknames: &HashMap<u32, String>) -> Vec<GemSnapshot> {
    let mut out = scan_dir(dir, nicknames, Some(2 * 1024 * 1024));
    out.sort_by(|a, b| a.character.cmp(&b.character));
    for s in &mut out {
        s.session = "идёт запись".into();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_only_inventory_gems() {
        let mut e = Vec::new();
        let entry = |kind, slot, item_id, count| containers::Entry {
            kind,
            slot,
            item_id,
            count,
            offset: 0,
            time: None,
        };
        e.push(entry(0, 88, GEM_WEAPON, 136));
        e.push(entry(0, 89, GEM_RELIC, 294));
        e.push(entry(0, 90, GEM_ARMOR, 224));
        e.push(entry(0, 91, 43708, 985));
        let (has, counts) = gem_counts(&e);
        assert!(has);
        assert_eq!(counts, [Some(136), Some(294), Some(224)]);
    }

    #[test]
    fn no_inventory_means_no_snapshot_counts() {
        let e = vec![containers::Entry {
            kind: 3,
            slot: 1,
            item_id: GEM_ARMOR,
            count: 10,
            offset: 0,
            time: None,
        }];
        let (has, counts) = gem_counts(&e);
        assert!(!has);
        assert_eq!(counts, [None, None, None]);
    }

    #[test]
    fn stream_paths_keeps_streams_with_same_prefix() {
        let dir = std::env::temp_dir().join(format!("pw-gems-prefix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let decoded = dir.join("расшифровка");
        std::fs::create_dir_all(&decoded).unwrap();
        std::fs::write(decoded.join("s2c_1.bin"), b"same-prefix-1").unwrap();
        std::fs::write(decoded.join("s2c_2.bin"), b"same-prefix-2").unwrap();
        let paths = stream_paths(&dir);
        assert_eq!(paths.len(), 2);
        assert_eq!(
            paths.iter().map(|(idx, _)| *idx).collect::<Vec<_>>(),
            vec![1, 2]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
