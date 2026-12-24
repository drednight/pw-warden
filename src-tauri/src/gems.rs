//! Учёт самоцветов грёз по своим персонажам.
//!
//! Владелец записи определяется по `WID` наблюдателя из пакета `92`
//! (те же байты, что использует разбор урона). Сами самоцветы лежат в
//! контейнере инвентаря `cmd 43`; его парсер — `parse::containers`.

use std::collections::HashMap;
use std::path::Path;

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

fn stream_path(dir: &Path) -> Option<std::path::PathBuf> {
    let base = dir.join("расшифровка");
    for name in ["s2c.bin", "s2c_1.bin"] {
        let p = base.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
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

fn scan_recording(
    dir: &Path,
    nickname: &str,
    started: i64,
    session: &str,
) -> Option<GemSnapshot> {
    let stream = stream_path(dir)?;
    let data = std::fs::read(&stream).ok()?;
    let times = PacketTimes::default();
    let (_scan, packets) = frame::expand(&data, &mut times.cursor("s2c"));
    let observer = observer_id(&data, &packets);
    if observer == 0 {
        return None;
    }
    let entries = containers::extract(&data, &packets);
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

/// Снимки по всем своим записям (без «Присланных» и архивов `_*`).
pub fn report(nicknames: &HashMap<u32, String>) -> Vec<GemSnapshot> {
    let own_root = crate::paths::recordings_root();
    let incoming = crate::paths::incoming_root();
    let mut out = Vec::new();
    for dir in crate::recording_folders() {
        if dir.starts_with(&incoming) {
            continue;
        }
        // В своих записях лежат и вложенные папки по дням; берём только
        // папки с расшифрованным потоком.
        if !dir.starts_with(&own_root) {
            continue;
        }
        let name = dir
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let started = crate::store::recording_started_at(&dir, &name);
        let session = crate::recording_label(&dir);
        let stream = stream_path(&dir);
        let Some(stream) = stream else { continue };
        let data = match std::fs::read(&stream) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let times = PacketTimes::default();
        let (_scan, packets) = frame::expand(&data, &mut times.cursor("s2c"));
        let observer = observer_id(&data, &packets);
        if observer == 0 {
            continue;
        }
        let nickname = nicknames.get(&observer).cloned().unwrap_or_default();
        let entries = containers::extract(&data, &packets);
        let (has_inventory, counts) = gem_counts(&entries);
        out.push(GemSnapshot {
            character_id: observer,
            character: if nickname.trim().is_empty() {
                format!("#{observer}")
            } else {
                nickname
            },
            session,
            started,
            has_inventory,
            weapon: counts[0],
            relic: counts[1],
            armor: counts[2],
        });
    }
    out.sort_by(|a, b| b.started.cmp(&a.started).then_with(|| a.session.cmp(&b.session)));
    out
}

/// Резервный разбор одной записи без списка ников (для тестов/утилит).
#[allow(dead_code)]
pub fn scan_one(dir: &Path) -> Option<GemSnapshot> {
    let name = dir
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let started = crate::store::recording_started_at(dir, &name);
    let session = crate::recording_label(dir);
    scan_recording(dir, "", started, &session)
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
}
