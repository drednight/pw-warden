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

pub const PARSER_VERSION: &str = "pw-warden-parse 1.21";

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
    // Питомцы и призывы: владелец из команды 16 по WID существа без старшего бита.
    let spawn_owners: HashMap<u32, u32> = spawns::extract(&s2c, &s2c_packets)
        .into_iter()
        .map(|s| (s.wid & 0x7FFF_FFFF, s.owner))
        .collect();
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
