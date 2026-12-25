//! Разбор записей: расшифрованные потоки → таблицы, чат, покрытие.
//!
//! Parser version хранится в отчёте и в базе: после изменения вёрсток старые
//! записи можно переразобрать и сравнить.

pub mod casts;
pub mod chat;
pub mod containers;
pub mod damage;
pub mod deaths;
pub mod effects;
pub mod heals;
pub mod frame;
pub mod icon_states;
pub mod incremental;
pub mod meta;
pub mod positions;
pub mod self_stats;
pub mod spawns;
pub mod structures;
pub mod tables;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use serde::Serialize;

use frame::PacketTimes;

pub const PARSER_VERSION: &str = "pw-warden-parse 1.22";

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Coverage {
    pub total: usize,
    pub covered: usize,
    pub lost: usize,
    pub known: usize,
    pub unknown: usize,
    pub packets: usize,
}

impl Coverage {
    pub fn percent(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            self.covered as f64 * 100.0 / self.total as f64
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ParseReport {
    pub parser_version: String,
    pub tables: BTreeMap<String, usize>,
    pub chat: usize,
    pub damage: usize,
    pub casts: usize,
    pub effects: usize,
    pub deaths: usize,
    pub revivals: usize,
    pub positions: usize,
    pub structures: usize,
    pub structure_attacks: usize,
    pub structure_hp: usize,
    pub structure_targets: usize,
    pub machine_binds: usize,
    pub machine_controls: usize,
    pub s2c: Coverage,
    pub c2s: Coverage,
    pub gaps: usize,
    pub error: String,
}

fn known_opcode(op: u32) -> bool {
    matches!(
        op,
        0 | 2
            | 3
            | 4
            | 34
            | 80
            | 92
            | 108
            | 133
            | 143
            | 4502
            | 4503
            | 4505
            | 4506
            | 4507
            | 4508
            | 4512
            | 4516
            | 4526
            | 4803
            | 4815
            | 4817
            | 851
            | 925
            | 927
            | 3118
            | 30500
            | 30501
            | 30503
            | 30504
    )
}

/// Наблюдатель обычного мира и признак арены.
///
/// В `92` (появление сущности) поле `[4..8]` — ID локального персонажа
/// (big-endian). У арены вместо него временный ID, а команды 442/446
/// однозначно говорят, что поток арены: там урон наблюдателя разбирает
/// отдельный модуль `arena`.
fn observer_context(s2c: &[u8], packets: &[frame::Pkt]) -> (bool, u32) {
    let mut observer = 0u32;
    let mut arena = false;
    for p in packets {
        if p.opcode == 34 {
            let Some(body) = s2c.get(p.body..p.body + p.len) else {
                continue;
            };
            if let Some((plen, pos)) = pwcap::protocol::read_cuint(body, 0) {
                let plen = plen as usize;
                if plen >= 2 && pos + plen <= body.len() {
                    let cmd = u16::from_le_bytes([body[pos], body[pos + 1]]);
                    if cmd == 442 || cmd == 446 {
                        arena = true;
                    }
                }
            }
        } else if p.opcode == 92 && p.depth == 0 && p.len >= 18 && observer == 0 {
            let body = &s2c[p.body..p.body + p.len];
            observer = u32::from_be_bytes([body[4], body[5], body[6], body[7]]);
        }
    }
    (arena, observer)
}

fn coverage_of(scan: &frame::Scan, packets: &[frame::Pkt]) -> Coverage {
    let mut known = 0usize;
    for p in packets {
        // Вложенные пакеты не должны удваивать байты контейнера.
        if p.depth == 0 && known_opcode(p.opcode) {
            known += p.len;
        }
    }
    Coverage {
        total: scan.total,
        covered: scan.covered,
        lost: scan.lost(),
        known: known.min(scan.covered),
        unknown: scan.covered.saturating_sub(known),
        packets: scan.packets.len(),
    }
}

fn read_stream(dir: &Path, name: &str) -> Vec<u8> {
    let primary = dir.join(format!("{name}.bin"));
    if let Ok(data) = std::fs::read(&primary) {
        if !data.is_empty() {
            return data;
        }
    }
    let plain = dir.join(format!("{name}_plain.bin"));
    if let Ok(data) = std::fs::read(&plain) {
        if !data.is_empty() {
            return data;
        }
    }
    // Поток, восстановленный по ключу из keys.txt.
    std::fs::read(dir.join(format!("{name}_восстановленный.bin"))).unwrap_or_default()
}

fn streams_dir(session_dir: &Path) -> PathBuf {
    let dir = session_dir.join("расшифровка");
    if dir.is_dir() {
        dir
    } else {
        session_dir.to_path_buf()
    }
}

fn clear_old_tables(tables_dir: &Path) {
    for name in [
        "entities.csv",
        "classes.csv",
        "clan.csv",
        "guilds.csv",
        "role_faction.csv",
        "role_clan.csv",
        "guild_events.csv",
        "diplomacy.csv",
        "cards.csv",
        "card_items.csv",
        "appearance_guilds.csv",
        "мои_характеристики.csv",
        "характеристики_цели.csv",
        "питомцы.csv",
    ] {
        let _ = std::fs::remove_file(tables_dir.join(name));
        let _ = std::fs::remove_file(tables_dir.join(name.replace(".csv", ".provenance.jsonl")));
    }
}

fn write_chat(path: &Path, lines: &[chat::ChatLine], base_ts: f64) -> Result<(), String> {
    if lines.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("время;Время МСК;тип;канал;набор;id;автор;текст;смещение\n");
    for line in lines {
        let time = line
            .ts
            .map(|ts| format!("{:.3}", (ts - base_ts).max(0.0)))
            .unwrap_or_default();
        let msk = line.ts.map(crate::msk_datetime_ms).unwrap_or_default();
        let id = line.author_id.map(|v| v.to_string()).unwrap_or_default();
        let cells = vec![
            time,
            msk,
            chat::kind_name(line.kind).to_string(),
            line.channel.to_string(),
            line.emotion.to_string(),
            id,
            line.author.clone(),
            line.text.clone(),
            line.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn csv_escape(s: &str) -> String {
    if s.contains(';') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn write_damage(path: &Path, hits: &[damage::Hit]) -> Result<(), String> {
    if hits.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;атакующий;цель;цель_пакета;навык;урон;флаг;доп;вариант;направление;пакет;владелец\n");
    for h in hits {
        let cells = vec![
            h.offset.to_string(),
            h.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            h.attacker.map(|v| v.to_string()).unwrap_or_default(),
            h.target.to_string(),
            h.packet_target.to_string(),
            h.skill.to_string(),
            h.damage.to_string(),
            h.flag.to_string(),
            h.extra.to_string(),
            h.variant.to_string(),
            h.direction.to_string(),
            h.packet.to_string(),
            h.owner.map(|v| v.to_string()).unwrap_or_default(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_heals(path: &Path, events: &[heals::HealEvent], owners: &HashMap<u32, u32>) -> Result<(), String> {
    if events.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let owner_of = |wid: u32| -> String {
        owners
            .get(&(wid & 0x7FFF_FFFF))
            .map(|v| v.to_string())
            .unwrap_or_default()
    };
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;источник;цель;навык;лечение;источник_владелец;цель_владелец\n");
    for h in events {
        let cells = vec![
            h.offset.to_string(),
            h.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            h.source.to_string(),
            h.target.to_string(),
            h.skill.to_string(),
            h.amount.to_string(),
            owner_of(h.source),
            owner_of(h.target),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn owner_cell(owners: &HashMap<u32, u32>, wid: u32) -> String {
    owners
        .get(&(wid & 0x7FFF_FFFF))
        .map(|v| v.to_string())
        .unwrap_or_default()
}

fn write_casts(path: &Path, casts: &[casts::SkillCast], owners: &HashMap<u32, u32>) -> Result<(), String> {
    if casts.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;источник;цель;навык;источник_владелец;цель_владелец\n");
    for c in casts {
        let cells = vec![
            c.offset.to_string(),
            c.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            c.caster.to_string(),
            c.target.to_string(),
            c.skill.to_string(),
            owner_cell(owners, c.caster),
            owner_cell(owners, c.target),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_effects(
    path: &Path,
    effects: &[effects::SkillEffect],
    owners: &HashMap<u32, u32>,
) -> Result<(), String> {
    if effects.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;источник;цель;навык;флаги;источник_владелец;цель_владелец\n");
    for e in effects {
        let cells = vec![
            e.offset.to_string(),
            e.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            e.source.to_string(),
            e.target.to_string(),
            e.skill.to_string(),
            effects::flags_hex(&e.flags),
            owner_cell(owners, e.source),
            owner_cell(owners, e.target),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn skill_names_for_pets() -> &'static HashMap<u32, String> {
    static CACHE: std::sync::OnceLock<HashMap<u32, String>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        let mut out = HashMap::new();
        let path = crate::paths::db_path();
        let Ok(conn) = rusqlite::Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            return out;
        };
        let Ok(mut stmt) = conn.prepare("SELECT id,name FROM skill_names") else {
            return out;
        };
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        }) {
            for (id, name) in rows.flatten() {
                if id >= 0 && !name.trim().is_empty() {
                    out.insert(id as u32, name);
                }
            }
        }
        out
    })
}

fn skill_label(skill: u32) -> String {
    if skill == 0 {
        return "Автоатака".to_string();
    }
    skill_names_for_pets()
        .get(&skill)
        .cloned()
        .unwrap_or_else(|| format!("Навык {skill}"))
}

fn character_nicknames_db() -> &'static HashMap<u32, String> {
    static CACHE: std::sync::OnceLock<HashMap<u32, String>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        let mut out = HashMap::new();
        let path = crate::paths::db_path();
        let Ok(conn) = rusqlite::Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            return out;
        };
        let Ok(mut stmt) = conn.prepare("SELECT id,nickname FROM characters WHERE nickname<>''")
        else {
            return out;
        };
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        }) {
            for (id, nick) in rows.flatten() {
                if id >= 0 && !nick.trim().is_empty() {
                    out.insert(id as u32, nick);
                }
            }
        }
        out
    })
}

fn pet_kind_catalog() -> &'static HashMap<u32, String> {
    static CACHE: std::sync::OnceLock<HashMap<u32, String>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        let mut out = HashMap::new();
        let path = crate::paths::references_dir().join("elements_id_имена.csv");
        if let Ok((h, rows)) = crate::read_csv(&path) {
            let section = h.iter().position(|x| x == "секция");
            let id_col = h.iter().position(|x| x == "id");
            let name_col = h.iter().position(|x| x == "имя");
            if let (Some(sec), Some(idc), Some(nc)) = (section, id_col, name_col) {
                for r in rows {
                    if r.get(sec).map(String::as_str) != Some("95") {
                        continue;
                    }
                    let Some(id) = r.get(idc).and_then(|x| x.trim().parse::<u32>().ok()) else {
                        continue;
                    };
                    let Some(name) = r.get(nc).map(|x| x.trim()) else {
                        continue;
                    };
                    if !name.is_empty() {
                        out.entry(id).or_insert_with(|| name.to_string());
                    }
                }
            }
        }
        out
    })
}

fn pet_kind(template: u32, template2: u32) -> String {
    let cat = pet_kind_catalog();
    for id in [template, template2] {
        if id == 0 {
            continue;
        }
        if let Some(name) = cat.get(&id) {
            return name.clone();
        }
    }
    if template != 0 {
        format!("Шаблон {template}")
    } else if template2 != 0 {
        format!("Шаблон {template2}")
    } else {
        String::new()
    }
}

fn owner_nicknames(tables: &[tables::Table]) -> HashMap<u32, String> {
    let mut out = HashMap::new();
    for t in tables {
        let id_col = t
            .header
            .iter()
            .position(|h| *h == "id" || *h == "ID");
        let nick_col = t
            .header
            .iter()
            .position(|h| *h == "Никнейм" || *h == "Игрок" || *h == "Ник");
        let (Some(ic), Some(nc)) = (id_col, nick_col) else {
            continue;
        };
        for row in &t.rows {
            let Some(id) = row
                .cells
                .get(ic)
                .and_then(|c| c.text.trim().parse::<u32>().ok())
            else {
                continue;
            };
            let Some(nick) = row.cells.get(nc).map(|c| c.text.trim()) else {
                continue;
            };
            if !nick.is_empty() {
                out.entry(id).or_insert_with(|| nick.to_string());
            }
        }
    }
    out
}

#[derive(Default)]
struct PetAcc {
    owner: u32,
    template: u32,
    template2: u32,
    name: String,
    first: Option<f64>,
    last: Option<f64>,
    skills: BTreeMap<u32, usize>,
}

impl PetAcc {
    fn see(&mut self, t: Option<f64>) {
        let Some(t) = t else { return };
        if self.first.map_or(true, |x| t < x) {
            self.first = Some(t);
        }
        if self.last.map_or(true, |x| t > x) {
            self.last = Some(t);
        }
    }
    fn skill(&mut self, skill: u32, t: Option<f64>) {
        *self.skills.entry(skill).or_default() += 1;
        self.see(t);
    }
}

/// Таблица `питомцы`: кто владелец, вид/кличка существа и его навыки.
///
/// В объединённой записи одинаковый питомец виден нескольким потокам; строки
/// сводятся по WID, поэтому дубликаты не появляются.
fn build_pets_table(
    spawn_records: &[spawns::Spawn],
    damage_hits: &[damage::Hit],
    heal_events: &[heals::HealEvent],
    cast_events: &[casts::SkillCast],
    effect_events: &[effects::SkillEffect],
    owner_names: &HashMap<u32, String>,
) -> tables::Table {
    let mut pets: BTreeMap<u32, PetAcc> = BTreeMap::new();
    for s in spawn_records {
        let wid = s.wid & 0x7FFF_FFFF;
        if wid == 0 || s.owner == 0 || wid == s.owner {
            continue;
        }
        let e = pets.entry(wid).or_default();
        if e.owner == 0 {
            e.owner = s.owner;
        }
        if e.template == 0 && s.template != 0 {
            e.template = s.template;
        }
        if e.template2 == 0 && s.template2 != 0 {
            e.template2 = s.template2;
        }
        if !s.name.is_empty() {
            e.name = s.name.clone();
        }
        e.see(s.time);
    }
    for h in damage_hits {
        let Some(att) = h.attacker else { continue };
        if let Some(p) = pets.get_mut(&(att & 0x7FFF_FFFF)) {
            p.skill(h.skill, h.time);
        }
    }
    for c in cast_events {
        if let Some(p) = pets.get_mut(&(c.caster & 0x7FFF_FFFF)) {
            p.skill(c.skill, c.time);
        }
    }
    for e in effect_events {
        if let Some(p) = pets.get_mut(&(e.source & 0x7FFF_FFFF)) {
            p.skill(e.skill, e.time);
        }
    }
    for h in heal_events {
        if let Some(p) = pets.get_mut(&(h.source & 0x7FFF_FFFF)) {
            p.skill(h.skill, h.time);
        }
    }

    let mut table = tables::Table::new(
        "питомцы",
        &[
            "WID",
            "Владелец",
            "Владелец ник",
            "Вид",
            "Шаблон",
            "Кличка",
            "Навыки",
            "Первое появление",
            "Последнее",
        ],
    );
    for (wid, p) in pets {
        let mut skills: Vec<(u32, usize)> = p.skills.into_iter().collect();
        skills.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut seen_names = BTreeSet::new();
        let mut skill_names = Vec::new();
        for (id, _) in skills {
            let label = skill_label(id);
            if seen_names.insert(label.clone()) {
                skill_names.push(label);
            }
        }
        let owner_nick = owner_names
            .get(&p.owner)
            .cloned()
            .or_else(|| character_nicknames_db().get(&p.owner).cloned())
            .unwrap_or_default();
        let cells = [
            wid.to_string(),
            p.owner.to_string(),
            owner_nick,
            pet_kind(p.template, p.template2),
            if p.template != 0 {
                p.template.to_string()
            } else {
                p.template2.to_string()
            },
            p.name,
            skill_names.join("; "),
            p.first.map(crate::msk_datetime_ms).unwrap_or_default(),
            p.last.map(crate::msk_datetime_ms).unwrap_or_default(),
        ]
        .into_iter()
        .map(|text| tables::Cell {
            text,
            num: None,
            offset: 0,
            length: 0,
        })
        .collect();
        table.rows.push(tables::Row {
            cells,
            packet_offset: 0,
        });
    }
    table
}

fn write_deaths(path: &Path, deaths: &[deaths::Death]) -> Result<(), String> {
    if deaths.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;убийца;жертва\n");
    for d in deaths {
        let cells = vec![
            d.offset.to_string(),
            d.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            d.killer.to_string(),
            d.victim.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_revivals(path: &Path, revivals: &[deaths::Revival]) -> Result<(), String> {
    if revivals.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("смещение;время;игрок;тип;X;Y;Z\n");
    for r in revivals {
        let cells = vec![
            r.offset.to_string(),
            r.time.map(|t| format!("{t:.3}")).unwrap_or_default(),
            r.player.to_string(),
            r.kind.to_string(),
            format!("{:.3}", r.x),
            format!("{:.3}", r.y),
            format!("{:.3}", r.z),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_positions(path: &Path, positions: &[positions::Position]) -> Result<(), String> {
    if positions.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("id;X;Y;Z;время;Время МСК;смещение\n");
    for p in positions {
        let time = p.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = p.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            p.id.to_string(),
            format!("{:.3}", p.x),
            format!("{:.3}", p.y),
            format!("{:.3}", p.z),
            time,
            msk,
            p.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_structures(path: &Path, values: &[structures::StructureValue]) -> Result<(), String> {
    if values.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("ключ;значение;время;Время МСК;смещение\n");
    for v in values {
        let time = v.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = v.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            v.key.to_string(),
            v.value.to_string(),
            time,
            msk,
            v.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_structure_attacks(
    path: &Path,
    attacks: &[structures::StructureAttack],
) -> Result<(), String> {
    if attacks.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("строение;атакующий;время;Время МСК;смещение\n");
    for a in attacks {
        let time = a.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = a.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            format!("{:#x}", a.structure),
            format!("{:#x}", a.attacker),
            time,
            msk,
            a.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_machine_controls(
    path: &Path,
    values: &[structures::MachineControl],
) -> Result<(), String> {
    if values.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("игрок;машина;предмет;перезарядка;время;Время МСК;смещение\n");
    for v in values {
        let time = v.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = v.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            format!("{:#x}", v.player),
            format!("{:#x}", v.machine),
            v.item.to_string(),
            v.cooldown.to_string(),
            time,
            msk,
            v.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_machine_binds(path: &Path, values: &[structures::MachineBind]) -> Result<(), String> {
    if values.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("машина;игрок;время;Время МСК;смещение\n");
    for v in values {
        let time = v.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = v.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            format!("{:#x}", v.machine),
            format!("{:#x}", v.player),
            time,
            msk,
            v.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_structure_targets(
    path: &Path,
    values: &[structures::StructureTarget],
) -> Result<(), String> {
    if values.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("игрок;цель;время;Время МСК;смещение\n");
    for v in values {
        let time = v.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = v.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            format!("{:#x}", v.player),
            format!("{:#x}", v.target),
            time,
            msk,
            v.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_structure_hp(path: &Path, values: &[structures::StructureHp]) -> Result<(), String> {
    if values.is_empty() {
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    let mut text = String::from("\u{feff}");
    text.push_str("строение;HP;время;Время МСК;смещение\n");
    for v in values {
        let time = v.time.map(|t| format!("{t:.3}")).unwrap_or_default();
        let msk = v.time.map(crate::msk_datetime_ms).unwrap_or_default();
        let cells = vec![
            format!("{:#x}", v.structure),
            v.hp.to_string(),
            time,
            msk,
            v.offset.to_string(),
        ];
        text.push_str(
            &cells
                .iter()
                .map(|c| csv_escape(c))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

pub(crate) fn write_coverage(path: &Path, s2c: &Coverage, c2s: &Coverage) -> Result<(), String> {
    let mut text = String::from("\u{feff}");
    text.push_str("поток;всего;разобрано;потеряно;известно;неизвестно;пакетов\n");
    for (name, c) in [("s2c", s2c), ("c2s", c2s)] {
        text.push_str(&format!(
            "{};{};{};{};{};{};{}\n",
            name, c.total, c.covered, c.lost, c.known, c.unknown, c.packets
        ));
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

pub(crate) fn write_report(path: &Path, report: &ParseReport) -> Result<(), String> {
    let text = serde_json::to_string_pretty(report).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Разобрать одну запись.
///
/// Ожидает `session_dir/расшифровка/s2c.bin` (или `s2c.bin` в корне записи).
/// Результат: `таблицы\*.csv`, `чат_весь.csv`, `покрытие.csv`, `разбор.json`.
pub fn process(session_dir: &Path, times: &PacketTimes) -> Result<ParseReport, String> {
    let dir = streams_dir(session_dir);
    let s2c = read_stream(&dir, "s2c");
    let c2s = read_stream(&dir, "c2s");
    if s2c.is_empty() && c2s.is_empty() {
        return Err(format!(
            "нет расшифрованных потоков в {}",
            dir.display()
        ));
    }

    let mut s2c_times = times.cursor("s2c");
    let (s2c_scan, s2c_packets) = frame::expand(&s2c, &mut s2c_times);
    let mut c2s_times = times.cursor("c2s");
    let (c2s_scan, c2s_packets) = frame::expand(&c2s, &mut c2s_times);

    // Продолжение: в прошлый раз уже разобрали часть потока.
    if let Some(cp) = incremental::load(session_dir, &s2c, &c2s) {
        match incremental::run(
            session_dir,
            &s2c,
            &c2s,
            &s2c_scan,
            &s2c_packets,
            &c2s_scan,
            &c2s_packets,
            &cp,
        ) {
            Ok(report) => return Ok(report),
            Err(_) => {
                // Не смогли продолжить: откатываем дописанное и разбираем заново.
                let _ = incremental::prepare_outputs(session_dir, &cp);
                incremental::clear(session_dir);
            }
        }
    }

    let self_stats = self_stats::extract(&s2c, &s2c_packets);
    let target_stats = self_stats::extract_targets(&s2c, &s2c_packets);
    let mut tables = tables::extract(&s2c_packets, &s2c);
    // Инвентарь, экипировка, банк, склад ресурсов и карты из команды 43.
    tables.extend(containers::tables(&s2c, &s2c_packets));
    // Характеристики: своя карточка (cmd 50) и карточки других игроков (cmd 273).
    // Это обычные таблицы записи: видны в «Разборах → Таблицы» и объединяются
    // между записями, в базу персонажей не импортируются.
    {
        let stamp = |time: Option<f64>, offset: usize| {
            vec![
                tables::Cell {
                    text: time.map(|t| format!("{t:.3}")).unwrap_or_default(),
                    num: time,
                    offset,
                    length: 0,
                },
                tables::Cell {
                    text: time.map(crate::msk_datetime_ms).unwrap_or_default(),
                    num: None,
                    offset,
                    length: 0,
                },
            ]
        };
        let num = |v: u32, offset: usize| tables::Cell {
            text: v.to_string(),
            num: Some(v as f64),
            offset,
            length: 0,
        };

        let mut st = tables::Table::new(
            "мои_характеристики",
            &[
                "время", "Время МСК", "уровень", "HP", "MP", "пок. атаки", "пок. защиты",
                "крит %", "физ. атака мин", "физ. атака макс", "маг. атака мин",
                "маг. атака макс", "физ. защита", "меткость", "уклонение", "боевой дух",
                "сила духа", "физ. пробивание", "маг. пробивание", "выносливость",
                "интеллект", "сила", "ловкость", "урон по монстрам",
                "защита от монстров", "бонус уровня",
            ],
        );
        for e in &self_stats {
            let mut cells = stamp(e.time, e.offset);
            for v in [
                e.level, e.hp, e.mp, e.attack_level, e.defense_level, e.crit, e.atk_min,
                e.atk_max, e.matk_min, e.matk_max, e.phys_def, e.accuracy, e.dodge,
                e.combat_spirit, e.spirit_power, e.phys_pen, e.magic_pen, e.stamina,
                e.intellect, e.strength, e.agility, e.monster_damage, e.monster_defense,
                e.level_bonus,
            ] {
                cells.push(num(v, e.offset));
            }
            st.rows.push(tables::Row {
                cells,
                packet_offset: e.offset,
            });
        }
        if !st.is_empty() {
            tables.push(st);
        }

        let mut tg = tables::Table::new(
            "характеристики_цели",
            &[
                "время", "Время МСК", "WID", "уровень", "HP", "MP", "пок. атаки",
                "пок. защиты", "крит %", "физ. атака мин", "физ. атака макс",
                "маг. атака мин", "маг. атака макс", "физ. защита", "меткость",
                "уклонение", "боевой дух", "физ. пробивание", "маг. пробивание",
                "защ. металл", "защ. дерево", "защ. вода", "защ. огонь", "защ. земля",
            ],
        );
        for e in &target_stats {
            let mut cells = stamp(e.time, e.offset);
            for v in [
                e.target, e.level, e.hp, e.mp, e.attack_level, e.defense_level, e.crit,
                e.atk_min, e.atk_max, e.matk_min, e.matk_max, e.phys_def, e.accuracy,
                e.dodge, e.combat_spirit, e.phys_pen, e.magic_pen, e.def_metal,
                e.def_wood, e.def_water, e.def_fire, e.def_earth,
            ] {
                cells.push(num(v, e.offset));
            }
            tg.rows.push(tables::Row {
                cells,
                packet_offset: e.offset,
            });
        }
        if !tg.is_empty() {
            tables.push(tg);
        }
    }
    let chat_lines = chat::extract(&s2c, &s2c_packets);
    let (is_arena, observer_id) = observer_context(&s2c, &s2c_packets);
    let mut damage_hits = damage::extract_all(&s2c, &s2c_packets);
    if !is_arena && observer_id != 0 {
        damage_hits.extend(damage::extract_observer(
            &s2c,
            &s2c_packets,
            observer_id,
        ));
        damage_hits.sort_by_key(|h| h.offset);
    }
    // Питомцы и призывы: владелец из команд 16 (появление) и 11 (вход в зону
    // видимости). Вторая команда важна для питомцев, призванных до начала
    // записи или попавших в кадр без cmd 16.
    let spawn_records = spawns::extract(&s2c, &s2c_packets);
    let mut spawn_owners: HashMap<u32, u32> = HashMap::new();
    for s in &spawn_records {
        if s.owner != 0 {
            spawn_owners.insert(s.wid & 0x7FFF_FFFF, s.owner);
        }
    }
    for h in &mut damage_hits {
        if let Some(attacker) = h.attacker {
            if let Some(&owner) = spawn_owners.get(&attacker) {
                h.owner = Some(owner);
            }
        }
    }
    let death_events = deaths::extract(&s2c, &s2c_packets);
    let revival_events = deaths::extract_revivals(&s2c, &s2c_packets);
    let heal_events = heals::extract(&s2c, &s2c_packets);
    let cast_events = casts::extract(&s2c, &s2c_packets);
    let effect_events = effects::extract(&s2c, &s2c_packets);
    // Класс по классовым навыкам: запасной источник, если пакета класса не было.
    // Эффекты на себя тоже считаются применением: «Смертельная связь» Убийцы
    // приходит только как self-эффект, а не как отдельное применение.
    if let Some(classes) = tables.iter_mut().find(|t| t.name == "classes") {
        let mut pairs: Vec<(u32, u32, usize)> = cast_events
            .iter()
            .map(|c| (c.caster, c.skill, c.offset))
            .collect();
        pairs.extend(
            effect_events
                .iter()
                .filter(|e| e.source == e.target)
                .map(|e| (e.source, e.skill, e.offset)),
        );
        tables::infer_classes_from_casts(classes, &pairs);
    }
    let position_points = positions::extract(&s2c, &s2c_packets);
    let structure_points = structures::extract(&s2c, &s2c_packets);
    let structure_attacks = structures::extract_attacks(&s2c, &s2c_packets);
    let structure_hp = structures::extract_hp(&s2c, &s2c_packets);
    let structure_targets = structures::extract_targets(&s2c, &s2c_packets);
    let machine_binds = structures::extract_machine_binds(&s2c, &s2c_packets);
    let machine_controls = structures::extract_controls(&s2c, &s2c_packets);
    let mut owner_names = owner_nicknames(&tables);
    for c in &chat_lines {
        if let Some(id) = c.author_id {
            if !c.author.trim().is_empty() {
                owner_names
                    .entry(id)
                    .or_insert_with(|| c.author.trim().to_string());
            }
        }
    }
    let pets_table = build_pets_table(
        &spawn_records,
        &damage_hits,
        &heal_events,
        &cast_events,
        &effect_events,
        &owner_names,
    );
    if !pets_table.is_empty() {
        tables.push(pets_table);
    }

    let tables_dir = session_dir.join("таблицы");
    std::fs::create_dir_all(&tables_dir).map_err(|e| e.to_string())?;
    clear_old_tables(&tables_dir);

    let mut report = ParseReport {
        parser_version: PARSER_VERSION.to_string(),
        s2c: coverage_of(&s2c_scan, &s2c_packets),
        c2s: coverage_of(&c2s_scan, &c2s_packets),
        gaps: s2c_scan.gaps.len() + c2s_scan.gaps.len(),
        chat: chat_lines.len(),
        damage: damage_hits.len(),
        casts: cast_events.len(),
        effects: effect_events.len(),
        deaths: death_events.len(),
        revivals: revival_events.len(),
        positions: position_points.len(),
        structures: structure_points.len(),
        structure_attacks: structure_attacks.len(),
        structure_hp: structure_hp.len(),
        structure_targets: structure_targets.len(),
        machine_binds: machine_binds.len(),
        machine_controls: machine_controls.len(),
        ..Default::default()
    };

    tables.sort_by(|a, b| a.name.cmp(b.name));
    for table in &mut tables {
        if table.is_empty() {
            continue;
        }
        let path = tables_dir.join(format!("{}.csv", table.name));
        table.write_csv(&path)?;
        let prov = tables_dir.join(format!("{}.provenance.jsonl", table.name));
        table.write_provenance(&prov)?;
        report.tables.insert(table.name.to_string(), table.rows.len());
    }

    let base_ts = s2c_packets
        .iter()
        .filter_map(|p| p.ts)
        .fold(f64::INFINITY, f64::min);
    let base_ts = if base_ts.is_finite() { base_ts } else { 0.0 };
    write_chat(&session_dir.join("чат_весь.csv"), &chat_lines, base_ts)?;
    write_damage(&session_dir.join("damage.csv"), &damage_hits)?;
    write_heals(&session_dir.join("heal_events.csv"), &heal_events, &spawn_owners)?;
    write_casts(&session_dir.join("skill_casts.csv"), &cast_events, &spawn_owners)?;
    write_effects(&session_dir.join("effect_events.csv"), &effect_events, &spawn_owners)?;
    write_deaths(&session_dir.join("deaths.csv"), &death_events)?;
    write_revivals(&session_dir.join("возрождения.csv"), &revival_events)?;
    write_positions(&session_dir.join("positions.csv"), &position_points)?;
    write_structures(&session_dir.join("structures.csv"), &structure_points)?;
    write_structure_attacks(&session_dir.join("structure_attacks.csv"), &structure_attacks)?;
    write_structure_hp(&session_dir.join("structure_hp.csv"), &structure_hp)?;
    write_structure_targets(&session_dir.join("structure_targets.csv"), &structure_targets)?;
    write_machine_binds(&session_dir.join("machine_binds.csv"), &machine_binds)?;
    write_machine_controls(&session_dir.join("machine_controls.csv"), &machine_controls)?;
    write_coverage(&session_dir.join("покрытие.csv"), &report.s2c, &report.c2s)?;
    write_report(&session_dir.join("разбор.json"), &report)?;

    let owners: BTreeMap<u32, u32> = spawn_owners.iter().map(|(k, v)| (*k, *v)).collect();
    incremental::save(
        session_dir,
        &s2c,
        &c2s,
        &s2c_packets,
        &c2s_packets,
        &owners,
        base_ts,
    );
    Ok(report)
}

/// Короткое человеческое описание результата.
pub fn summary(report: &ParseReport) -> String {
    let tables = report
        .tables
        .iter()
        .map(|(name, n)| format!("{name} {n}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "разобрано: {} таблиц{}, чат {}; s2c {:.1}% (потеряно {} Б), c2s {:.1}%",
        report.tables.len(),
        if tables.is_empty() {
            String::new()
        } else {
            format!(" ({tables})")
        },
        report.chat,
        report.s2c.percent(),
        report.s2c.lost,
        report.c2s.percent()
    ) + &format!(
        "; ударов {}; эффектов {}; точек позиции {}; обновлений строений {}",
        report.damage, report.effects, report.positions, report.structures
    )
}

/// Набор известных типов для отчёта — используется тестами и будущим UI.
#[allow(dead_code)]
pub fn known_types() -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    for op in 0..=0x8000u32 {
        if known_opcode(op) {
            out.insert(op);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pets_table_records_owner_kind_name_and_skills() {
        let wid = 0x27f00364u32;
        let owner = 2071398112u32;
        let spawn = spawns::Spawn {
            time: Some(100.0),
            wid: 0xa7f00364,
            template: 37899,
            template2: 64323,
            owner,
            name: "I'mNIT".into(),
        };
        let hit = damage::Hit {
            offset: 1,
            time: Some(101.5),
            attacker: Some(wid),
            target: 10,
            packet_target: 10,
            skill: 2079,
            damage: 1234,
            flag: 0,
            extra: 0,
            variant: 1,
            direction: 2,
            packet: 34,
            owner: None,
        };
        let cast = casts::SkillCast {
            offset: 2,
            time: Some(99.5),
            caster: 0xa7f00364,
            target: 0xa7f00364,
            skill: 1561,
        };
        let names = HashMap::from([(owner, "Нaглocть".to_string())]);
        let table = build_pets_table(
            &[spawn],
            &[hit],
            &[],
            &[cast],
            &[],
            &names,
        );
        assert_eq!(table.name, "питомцы");
        assert_eq!(table.rows.len(), 1);
        let cells: Vec<&str> = table.rows[0].cells.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(cells[0], wid.to_string());
        assert_eq!(cells[1], owner.to_string());
        assert_eq!(cells[2], "Нaглocть");
        assert!(cells[3] == "Великий Баобао" || cells[3] == "Шаблон 37899", "{}", cells[3]);
        assert_eq!(cells[4], "37899");
        assert_eq!(cells[5], "I'mNIT");
        assert!(
            cells[6].contains("Бог в латах") || cells[6].contains("2079"),
            "{}",
            cells[6]
        );
        assert!(
            cells[6].contains("Мощная сила духа") || cells[6].contains("1561"),
            "{}",
            cells[6]
        );
    }

    #[test]
    fn damage_csv_writes_owner() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-dmg-owner-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("damage.csv");
        let hit = damage::Hit {
            offset: 10,
            time: Some(1.5),
            attacker: Some(0x27f00001),
            target: 10,
            packet_target: 10,
            skill: 1879,
            damage: 700,
            flag: 0,
            extra: 0,
            variant: 0,
            direction: 2,
            packet: 34,
            owner: Some(20),
        };
        write_damage(&path, &[hit]).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("владелец"));
        assert!(text.contains(";20\n"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn known_types_contains_core_packets() {
        let k = known_types();
        for op in [0, 92, 108, 4503, 4815, 4817, 133, 4803, 80, 851] {
            assert!(k.contains(&op), "нет типа {op}");
        }
    }

    #[test]
    fn coverage_percent_handles_empty() {
        assert_eq!(Coverage::default().percent(), 0.0);
        let c = Coverage {
            total: 200,
            covered: 100,
            ..Default::default()
        };
        assert_eq!(c.percent(), 50.0);
    }
}
