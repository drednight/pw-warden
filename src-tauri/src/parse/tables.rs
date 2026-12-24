//! Разбор проверенных вёрсток GNET в таблицы.
//!
//! Все смещения — абсолютные, от начала расшифрованного потока. Это нужно,
//! чтобы из базы можно было открыть конкретное место в `s2c.bin`.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::frame::Pkt;

pub const MAGIC: [u8; 4] = [0x7b, 0x60, 0xe1, 0x30];

#[derive(Clone, Debug)]
pub struct Cell {
    pub text: String,
    pub num: Option<f64>,
    /// Смещение значения в потоке.
    pub offset: usize,
    pub length: usize,
}

#[derive(Clone, Debug)]
pub struct Row {
    pub cells: Vec<Cell>,
    pub packet_offset: usize,
}

#[derive(Clone, Debug)]
pub struct Table {
    pub name: &'static str,
    pub header: Vec<&'static str>,
    pub rows: Vec<Row>,
}

impl Table {
    pub fn new(name: &'static str, header: &[&'static str]) -> Self {
        Table {
            name,
            header: header.to_vec(),
            rows: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn write_csv(&self, path: &std::path::Path) -> Result<(), String> {
        let mut text = String::from("\u{feff}");
        text.push_str(
            &self
                .header
                .iter()
                .map(|h| csv_escape(h))
                .collect::<Vec<_>>()
                .join(";"),
        );
        text.push('\n');
        for row in &self.rows {
            text.push_str(
                &row.cells
                    .iter()
                    .map(|c| csv_escape(&c.text))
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

    pub fn write_provenance(&self, path: &std::path::Path) -> Result<(), String> {        let mut text = String::new();
        for (i, row) in self.rows.iter().enumerate() {
            let cells: Vec<serde_json::Value> = row
                .cells
                .iter()
                .zip(self.header.iter())
                .map(|(c, field)| {
                    serde_json::json!({
                        "field": field,
                        "value": c.text,
                        "offset": c.offset,
                        "length": c.length,
                    })
                })
                .collect();
            let line = serde_json::json!({
                "row": i,
                "packet": row.packet_offset,
                "cells": cells,
            });
            text.push_str(&line.to_string());
            text.push('\n');
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
    }
}

/// Карта «навык → класс» из `resources/class_skills.json`.
///
/// Собрана по реальным применениям в базе: для каждого ID доля одного класса
/// ≥ 95%, плюс явно проверенные 3786 и 7879 Убийцы. Правило исправляет ранее
/// записанный класс; файл можно пополнять вручную.
fn class_skills() -> &'static HashMap<u32, String> {
    use std::sync::OnceLock;
    static MAP: OnceLock<HashMap<u32, String>> = OnceLock::new();
    MAP.get_or_init(|| {
        serde_json::from_str(include_str!("../../resources/class_skills.json"))
            .unwrap_or_default()
    })
}

/// Минимум событий и доля победившего класса, чтобы вывод считался надёжным.
/// Одиночное применение не переписывает класс: это может быть питомец,
/// копия навыка или случайное совпадение WID.
const CLASS_FIX_MIN_VOTES: usize = 3;
const CLASS_FIX_MIN_SHARE: f64 = 0.8;

/// Класс по применённым навыкам: ID -> (класс, последнее смещение).
///
/// Если классовых навыков разных классов несколько, побеждает частый,
/// но только когда у него ≥3 событий и ≥80% доли.
pub fn class_fixes(casts: &[(u32, u32, usize)]) -> BTreeMap<u32, (String, usize)> {
    // Персонаж -> класс -> (сколько применений, последнее смещение).
    let mut votes: BTreeMap<u32, BTreeMap<String, (usize, usize)>> = BTreeMap::new();
    for (caster, skill, offset) in casts {
        // WID без флагов; призывы и мобы персонажами не считаем.
        let caster = *caster & 0x7FFF_FFFF;
        if caster == 0
            || ((caster & 0x1FFF_FFFF) >> 20) == 0x7F
            || (caster & 0xFFFF_0000) == 0x2000_0000
        {
            continue;
        }
        if let Some(class) = class_skills().get(skill) {
            let e = votes
                .entry(caster)
                .or_default()
                .entry(class.clone())
                .or_insert((0, *offset));
            e.0 += 1;
            e.1 = *offset;
        }
    }
    votes
        .into_iter()
        .filter_map(|(id, classes)| {
            let total: usize = classes.values().map(|(n, _)| *n).sum();
            let (class, (n, offset)) = classes.into_iter().max_by_key(|(_, (n, _))| *n)?;
            if n < CLASS_FIX_MIN_VOTES || (n as f64) < total as f64 * CLASS_FIX_MIN_SHARE {
                return None;
            }
            Some((id, (class, offset)))
        })
        .collect()
}

/// Привести классы персонажей к применённым классовым навыкам.
///
/// Если персонаж применил навык, характерный только для одного класса,
/// класс записывается заново — даже если раньше был записан другой.
/// ID цели не используется: класс определяется по применившему.
/// `casts` — (ID персонажа, ID навыка, смещение применения в потоке).
/// Возвращает число изменённых или добавленных строк.
pub fn infer_classes_from_casts(table: &mut Table, casts: &[(u32, u32, usize)]) -> usize {
    let fixes = class_fixes(casts);
    let mut changed = 0;
    for (id, (class, offset)) in fixes {
        let key = id.to_string();
        match table
            .rows
            .iter_mut()
            .find(|r| r.cells.first().map(|c| c.text == key).unwrap_or(false))
        {
            Some(row) => {
                if let Some(cell) = row.cells.get_mut(2) {
                    if cell.text != class {
                        cell.text = class.to_string();
                        cell.offset = offset;
                        cell.length = 0;
                        changed += 1;
                    }
                }
            }
            None => {
                table.rows.push(Row {
                    cells: vec![
                        Cell {
                            text: key,
                            num: Some(id as f64),
                            offset: 0,
                            length: 0,
                        },
                        Cell {
                            text: String::new(),
                            num: None,
                            offset: 0,
                            length: 0,
                        },
                        Cell {
                            text: class.to_string(),
                            num: None,
                            offset,
                            length: 0,
                        },
                    ],
                    packet_offset: offset,
                });
                changed += 1;
            }
        }
    }
    changed
}

fn csv_escape(s: &str) -> String {
    if s.contains(';') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn cell_text(value: &str, offset: usize, length: usize) -> Cell {
    Cell {
        text: value.to_string(),
        num: None,
        offset,
        length,
    }
}

fn cell_num(value: u64, text: String, offset: usize, length: usize) -> Cell {
    Cell {
        text,
        num: Some(value as f64),
        offset,
        length,
    }
}

fn be16(b: &[u8], p: usize) -> Option<u32> {
    Some(u16::from_be_bytes([*b.get(p)?, *b.get(p + 1)?]) as u32)
}

fn be32(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_be_bytes([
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

fn le32(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn utf16_len8(b: &[u8], p: usize) -> Option<(String, usize)> {
    let len = *b.get(p)? as usize;
    if len == 0 || len % 2 != 0 || len > 240 {
        return None;
    }
    let start = p + 1;
    let end = start.checked_add(len)?;
    if end > b.len() {
        return None;
    }
    let units: Vec<u16> = b[start..end]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let text = String::from_utf16(&units).ok()?;
    let text = text.trim_end_matches('\u{0}').to_string();
    if text.is_empty() {
        return None;
    }
    Some((text, end))
}

fn utf16_len8_allow_empty(b: &[u8], p: usize) -> Option<(String, usize)> {
    let len = *b.get(p)? as usize;
    if len % 2 != 0 || len > 240 {
        return None;
    }
    let start = p + 1;
    let end = start.checked_add(len)?;
    if end > b.len() {
        return None;
    }
    if len == 0 {
        return Some((String::new(), end));
    }
    let units: Vec<u16> = b[start..end]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    Some((
        String::from_utf16(&units)
            .ok()?
            .trim_end_matches('\u{0}')
            .to_string(),
        end,
    ))
}

fn find_magic(b: &[u8]) -> Vec<usize> {
    let mut out = Vec::new();
    let mut p = 0usize;
    while p + MAGIC.len() <= b.len() {
        if b[p..p + MAGIC.len()] == MAGIC {
            out.push(p);
            p += MAGIC.len();
        } else {
            p += 1;
        }
    }
    out
}

pub fn class_name(v: u8) -> String {
    const NAMES: [&str; 18] = [
        "Воин", "Маг", "Шаман", "Друид", "Оборотень", "Убийца", "Лучник", "Жрец",
        "Страж", "Мистик", "Призрак", "Жнец", "Стрелок", "Паладин", "Странник", "Бард",
        "Дух Крови", "Гвардеец",
    ];
    NAMES.get(v as usize).copied().unwrap_or("").to_string()
}

pub fn post_name(v: u8) -> String {
    match v {
        2 => "Мастер".into(),
        3 => "Маршал".into(),
        4 => "Майор".into(),
        5 => "Капитан".into(),
        6 => "Рядовой".into(),
        _ => String::new(),
    }
}

// ───────────────────────────── персонажи 92/108 ─────────────────────────────

// ─────────────────────────────── клан 4503 ───────────────────────────────

fn parse_clan_record(b: &[u8], p: usize) -> Option<(Vec<Cell>, usize)> {
    let id = be32(b, p)?;
    if id == 0 || p + 11 > b.len() {
        return None;
    }
    let level = *b.get(p + 4)?;
    let class = *b.get(p + 5)?;
    let post = *b.get(p + 6)?;
    if class > 16 || !(1..=200).contains(&level) || !(2..=6).contains(&post) {
        return None;
    }
    let (nick, nick_end) = utf16_len8(b, p + 10)?;
    let ok_text = |s: &str, max: usize| {
        !s.chars().any(|c| c.is_control()) && s.chars().count() <= max
    };
    if nick.trim().is_empty() || !ok_text(&nick, 40) {
        return None;
    }
    let (title, t) = utf16_len8_allow_empty(b, nick_end)?;
    if !ok_text(&title, 40) {
        return None;
    }
    let end = t.checked_add(23)?;
    if end > b.len() {
        return None;
    }
    let merit = le32(b, t + 18)?;
    let mut cells = Vec::new();
    cells.push(cell_num(id as u64, id.to_string(), p, 4));
    cells.push(cell_text(&nick, p + 11, nick_end.saturating_sub(p + 11)));
    cells.push(cell_text(&title, nick_end + 1, t.saturating_sub(nick_end + 1)));
    cells.push(cell_num(level as u64, level.to_string(), p + 4, 1));
    cells.push(cell_text(&class_name(class), p + 5, 1));
    cells.push(cell_text(&post_name(post), p + 6, 1));
    cells.push(cell_num(merit as u64, merit.to_string(), t + 18, 4));
    Some((cells, end))
}

fn parse_clan(b: &[u8], p: &Pkt, out: &mut Table) {
    if p.opcode != 4503 {
        return;
    }
    let Some(mpos) = find_magic(b).into_iter().next() else { return };
    let Some(dlen) = b.get(mpos + 8).copied() else { return };
    let mut p0 = mpos + 9 + dlen as usize;
    p0 = p0.saturating_add(2);
    let mut rows = Vec::new();
    while let Some((cells, next)) = parse_clan_record(b, p0) {
        rows.push(Row {
            cells,
            packet_offset: p.offset,
        });
        if next <= p0 {
            break;
        }
        p0 = next;
    }
    if rows.len() >= 1 {
        rows.sort_by(|a, b| {
            let an = a.cells.last().and_then(|c| c.num).unwrap_or(0.0);
            let bn = b.cells.last().and_then(|c| c.num).unwrap_or(0.0);
            bn.partial_cmp(&an).unwrap_or(std::cmp::Ordering::Equal)
        });
        out.rows.extend(rows);
    }
}

// ─────────────────────────────── гильдии 4815 ───────────────────────────────

fn parse_guild(b: &[u8], p: &Pkt, out: &mut Table) {
    if p.opcode != 4815 || b.len() < 32 {
        return;
    }
    let official = b.len() >= 4 && b[0..4] == MAGIC;
    let local = b.len() >= 20 && b[8..12] == [0, 0, 0, 0];
    if !official && !local {
        return;
    }
    let scene = if official { be32(b, 4).unwrap_or(0) } else { 0 };
    let Some(id) = be32(b, 12) else { return };
    if id == 0 {
        return;
    }
    let Some((name, name_end)) = utf16_len8(b, 16) else { return };
    let end = b.len();
    if name_end > end.saturating_sub(13) {
        return;
    }
    let members = b[end - 13] as u32;
    let unity = be16(b, end - 10).unwrap_or(0);
    let rank = b[end - 5] as u32;
    let master = be32(b, end - 4).unwrap_or(0);
    let mut cells = Vec::new();
    cells.push(cell_num(scene as u64, scene.to_string(), if official { p.body + 4 } else { p.body }, 4));
    cells.push(cell_num(id as u64, id.to_string(), p.body + 12, 4));
    cells.push(cell_text(&name, p.body + 17, name_end.saturating_sub(p.body + 17)));
    cells.push(cell_num(members as u64, members.to_string(), p.body + end - 13, 1));
    cells.push(cell_num(unity as u64, unity.to_string(), p.body + end - 10, 2));
    cells.push(cell_num(rank as u64, rank.to_string(), p.body + end - 5, 1));
    cells.push(cell_num(master as u64, master.to_string(), p.body + end - 4, 4));
    out.rows.push(Row {
        cells,
        packet_offset: p.offset,
    });
}

// ───────────────────────────── role_faction 4817 ─────────────────────────────

fn parse_role_faction_record(b: &[u8], p: usize) -> Option<(Vec<Cell>, usize)> {
    let id = be32(b, p)?;
    let tag = be32(b, p + 4)?;
    if id == 0 {
        return None;
    }
    let (nick, nick_end) = utf16_len8(b, p + 12)?;
    let clan = be32(b, nick_end)?;
    let class = *b.get(nick_end + 4)?;
    let post = *b.get(nick_end + 5)?;
    if class > 16 {
        return None;
    }
    let end = nick_end.checked_add(8)?;
    if end > b.len() {
        return None;
    }
    let mut cells = Vec::new();
    cells.push(cell_num(id as u64, id.to_string(), p, 4));
    cells.push(cell_num(tag as u64, tag.to_string(), p + 4, 4));
    cells.push(cell_text(&nick, p + 13, nick_end.saturating_sub(p + 13)));
    cells.push(cell_num(clan as u64, clan.to_string(), nick_end, 4));
    cells.push(cell_text(&class_name(class), nick_end + 4, 1));
    cells.push(cell_text(&post_name(post), nick_end + 5, 1));
    Some((cells, end))
}

fn parse_role_faction(b: &[u8], p: &Pkt, out: &mut Table) {
    if p.opcode != 4817 {
        return;
    }
    let mut p0 = 0usize;
    while let Some((cells, next)) = parse_role_faction_record(b, p0) {
        out.rows.push(Row {
            cells,
            packet_offset: p.offset,
        });
        if next <= p0 {
            break;
        }
        p0 = next;
    }
    dedup_by_col(out, 0);
}

fn role_clan(rf: &Table, guilds: &BTreeMap<u32, String>) -> Table {
    let mut out = Table::new(
        "role_clan",
        &[
            "id",
            "Никнейм",
            "Клан",
            "Название клана",
            "Тег мира",
            "Класс",
            "Должность",
        ],
    );
    for row in &rf.rows {
        let Some(id) = row.cells.first() else { continue };
        let Some(nick) = row.cells.get(2) else { continue };
        let Some(clan) = row.cells.get(3) else { continue };
        let clan_id: u32 = clan.text.parse().unwrap_or(0);
        let name = guilds.get(&clan_id).cloned().unwrap_or_default();
        let cells = vec![
            id.clone(),
            nick.clone(),
            clan.clone(),
            cell_text(&name, clan.offset, 0),
            row.cells.get(1).cloned().unwrap_or_else(|| cell_text("", 0, 0)),
            row.cells.get(4).cloned().unwrap_or_else(|| cell_text("", 0, 0)),
            row.cells.get(5).cloned().unwrap_or_else(|| cell_text("", 0, 0)),
        ];
        // Порядок колонок: id, ник, клан, название, тег, класс, должность.
        out.rows.push(Row {
            cells,
            packet_offset: row.packet_offset,
        });
    }
    out
}

// ─────────────────────────────── события 4505 ───────────────────────────────

fn parse_guild_events(b: &[u8], p: &Pkt, out: &mut Table) {
    if p.opcode != 4505 || b.len() < 31 {
        return;
    }
    if b.get(4..8) != Some(MAGIC.as_slice()) {
        return;
    }
    let Some(character) = be32(b, 12) else { return };
    let Some(second) = be32(b, 16) else { return };
    let Some(guild) = be32(b, 20) else { return };
    let Some(event) = be32(b, 24) else { return };
    let kind = b[28] as u32;
    let Some((nick, _)) = utf16_len8(b, 29) else { return };
    let mut cells = Vec::new();
    cells.push(cell_num(character as u64, character.to_string(), p.body + 12, 4));
    cells.push(cell_num(second as u64, second.to_string(), p.body + 16, 4));
    cells.push(cell_num(guild as u64, guild.to_string(), p.body + 20, 4));
    cells.push(cell_num(event as u64, event.to_string(), p.body + 24, 4));
    cells.push(cell_num(kind as u64, kind.to_string(), p.body + 28, 1));
    cells.push(cell_text(&nick, p.body + 30, b.len().saturating_sub(30)));
    out.rows.push(Row {
        cells,
        packet_offset: p.offset,
    });
}

// ─────────────────────────────── дипломатия 851 ───────────────────────────────

fn parse_diplomacy(b: &[u8], p: &Pkt, out: &mut Table, guilds: &BTreeMap<u32, String>) {
    if p.opcode != 851 || b.len() < 9 + 20 {
        return;
    }
    let count = b[8] as usize;
    let need = 9 + count * 19 + 20;
    if b.len() != need {
        return;
    }
    for j in 0..count {
        let rec = 9 + j * 19;
        let index = b[rec] as u32;
        let Some(kind) = be16(b, rec + 1) else { continue };
        let Some(value) = be32(b, rec + 3) else { continue };
        if index as usize != j + 1 {
            return;
        }
        let guild = guilds.get(&value).cloned().unwrap_or_default();
        let mut cells = Vec::new();
        cells.push(cell_num(p.offset as u64, p.offset.to_string(), p.offset, 0));
        cells.push(cell_num(index as u64, index.to_string(), p.body + rec, 1));
        cells.push(cell_num(kind as u64, kind.to_string(), p.body + rec + 1, 2));
        cells.push(cell_num(value as u64, value.to_string(), p.body + rec + 3, 4));
        cells.push(cell_text(&guild, p.body + rec + 3, 0));
        out.rows.push(Row {
            cells,
            packet_offset: p.offset,
        });
    }
}

// ─────────────────────────────── общий разбор ───────────────────────────────

/// Предмет экипировки из карточки 30504.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardItem {
    pub slot: u32,
    pub id: u32,
    pub durability: u32,
    pub max_durability: u32,
    /// ID камней в гнёздах по порядку (нули пропускаются, повторы остаются).
    pub stones: Vec<u32>,
}

fn le16_at(b: &[u8], p: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(p)?, *b.get(p + 1)?]))
}

/// Строка UTF-16LE ровно на `len` байт: без нулей и суррогатов.
fn utf16_exact(b: &[u8], p: usize, len: usize) -> Option<String> {
    if len < 4 || len % 2 != 0 || p + len > b.len() {
        return None;
    }
    let mut units = Vec::with_capacity(len / 2);
    for i in (p..p + len).step_by(2) {
        let u = u16::from_le_bytes([b[i], b[i + 1]]);
        if u == 0 || (0xD800..=0xDFFF).contains(&u) {
            return None;
        }
        units.push(u);
    }
    Some(String::from_utf16_lossy(&units))
}

/// Предметы из карточки.
///
/// Запись предмета заканчивается строкой имени владельца:
/// `?? 00 04 <len>` + UTF-16LE. Перед ней лежат:
/// `−36` ID предмета, `−32` слот (старший байт u32), `−8` прочность,
/// `−4` максимальная прочность. Проверки отсеивают случайные совпадения.
pub fn card_items(b: &[u8]) -> Vec<CardItem> {
    let mut out: Vec<CardItem> = Vec::new();
    for i in 40..b.len().saturating_sub(4) {
        if b[i + 2] != 4 {
            continue;
        }
        let len = b[i + 3] as usize;
        if utf16_exact(b, i + 4, len).is_none() {
            continue;
        }
        let Some(slot_word) = le32(b, i - 32) else { continue };
        let Some(durability) = le32(b, i - 8) else { continue };
        let Some(max_durability) = le32(b, i - 4) else { continue };
        let Some(id) = le32(b, i - 36) else { continue };
        let Some(level) = le16_at(b, i - 20) else { continue };
        let slot = slot_word >> 8;
        if slot_word & 0xFF != 0
            || !(1..=100).contains(&slot)
            || id == 0
            || level >= 200
            || durability == 0
            || durability > max_durability
            || max_durability >= 2_000_000
        {
            continue;
        }
        // После имени владельца идут четыре поля камней (по 4 байта) —
        // четыре гнезда подряд. Обычно во всех гнёздах один и тот же камень,
        // но это именно четыре слота, поэтому повторы сохраняются.
        let name_end = i + 4 + len;
        let mut stones: Vec<u32> = Vec::new();
        for k in 0..4 {
            if let Some(v) = le32(b, name_end + 40 + k * 4) {
                if v != 0 {
                    stones.push(v);
                }
            }
        }
        let item = CardItem {
            slot,
            id,
            durability,
            max_durability,
            stones,
        };
        if !out.contains(&item) {
            out.push(item);
        }
    }
    out.sort_by_key(|x| (x.slot, x.id));
    out
}

/// Карточки игроков 30504: ID персонажа, ID гильдии (хвост −4), worldtag
/// (+14, тот же u24, что в пакете 4) и число предметов.
fn parse_cards(b: &[u8], p: &Pkt, out: &mut Table, items: &mut Table) {
    if p.opcode != 30504 || b.len() < 18 {
        return;
    }
    let Some(id) = be32(b, 4) else { return };
    let Some(guild) = be32(b, b.len() - 4) else { return };
    if id == 0 {
        return;
    }
    let worldtag = ((b[14] as u32) << 16) | ((b[15] as u32) << 8) | b[16] as u32;
    let equipped = card_items(b);
    for item in &equipped {
        items.rows.push(Row {
            cells: vec![
                cell_num(id as u64, id.to_string(), p.body + 4, 4),
                cell_num(item.slot as u64, item.slot.to_string(), p.body, 1),
                cell_num(item.id as u64, item.id.to_string(), p.body, 4),
                cell_num(
                    item.durability as u64,
                    item.durability.to_string(),
                    p.body,
                    4,
                ),
                cell_num(
                    item.max_durability as u64,
                    item.max_durability.to_string(),
                    p.body,
                    4,
                ),
                cell_num(
                    item.stones.first().copied().unwrap_or(0) as u64,
                    item.stones
                        .iter()
                        .map(|s| s.to_string())
                        .collect::<Vec<_>>()
                        .join(";"),
                    p.body,
                    0,
                ),
            ],
            packet_offset: p.offset,
        });
    }
    let mut cells = Vec::new();
    cells.push(cell_num(id as u64, id.to_string(), p.body + 4, 4));
    cells.push(cell_num(guild as u64, guild.to_string(), p.body + b.len() - 4, 4));
    cells.push(cell_num(worldtag as u64, worldtag.to_string(), p.body + 14, 3));
    cells.push(cell_num(
        equipped.len() as u64,
        equipped.len().to_string(),
        p.body,
        0,
    ));
    out.rows.push(Row {
        cells,
        packet_offset: p.offset,
    });
}

/// Смещения блока гильдии внутри записи игрока (от начала базового
/// `player_info_1`). Проверено на всех записях 34: блок гильдии стоит после
/// обязательных/необязательных частей записи на одном из этих смещений.
const APPEARANCE_GUILD_OFFSETS: &[usize] = &[34, 39, 42, 47, 78, 83, 86, 91];

/// cuint как в GNET: длина полезной части пакета 34.
fn read_cu(buf: &[u8], i: usize) -> Option<(usize, usize)> {
    let x = *buf.get(i)?;
    if x < 0x80 {
        return Some((x as usize, i + 1));
    }
    if x < 0xC0 {
        let b = *buf.get(i + 1)?;
        return Some((((x & 0x3F) as usize) << 8 | b as usize, i + 2));
    }
    if x < 0xE0 {
        let b = buf.get(i + 1..i + 4)?;
        return Some((
            ((x & 0x1F) as usize) << 24 | (b[0] as usize) << 16 | (b[1] as usize) << 8 | b[2] as usize,
            i + 4,
        ));
    }
    let b = buf.get(i + 1..i + 5)?;
    Some((u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize, i + 5))
}

/// Начало записи игрока: ненулевой ID и три разумные ненулевые координаты.
fn appearance_record_at(payload: &[u8], o: usize) -> bool {
    if o + 34 > payload.len() {
        return false;
    }
    if le32(payload, o).unwrap_or(0) == 0 {
        return false;
    }
    let (Some(x), Some(y), Some(z)) = (
        f32_at(payload, o + 4),
        f32_at(payload, o + 8),
        f32_at(payload, o + 12),
    ) else {
        return false;
    };
    let sane = |v: f32| v.is_finite() && v.abs() > 0.01 && v.abs() < 10_000.0;
    sane(x) && sane(y) && sane(z)
}

/// Гильдия внутри записи игрока: ID гильдии и байт должности (2..6) на одном
/// из структурных смещений. Случайные числа в других полях не подходят: ID
/// гильдии должен быть в списке гильдий этой записи, а должность — в 2..6.
fn appearance_guild_id(rec: &[u8], guilds: &BTreeMap<u32, String>) -> Option<(u32, usize)> {
    for &o in APPEARANCE_GUILD_OFFSETS {
        if o + 5 > rec.len() {
            continue;
        }
        let gid = le32(rec, o)?;
        let post = rec[o + 4];
        if (2..=6).contains(&post) && guilds.contains_key(&gid) {
            return Some((gid, o));
        }
    }
    None
}

/// Разбить `PLAYER_INFO_1_LIST` на записи по известным ID персонажей.
fn appearance_starts_known(
    payload: &[u8],
    start0: usize,
    count: usize,
    known: &BTreeSet<u32>,
) -> Option<Vec<usize>> {
    if count == 0 || !appearance_record_at(payload, start0) {
        return None;
    }
    let id0 = le32(payload, start0)?;
    if !known.contains(&id0) {
        return None;
    }
    let mut starts = vec![start0];
    let mut pos = start0;
    for _ in 1..count {
        let lo = pos + 39;
        let hi = (pos + 400).min(payload.len().saturating_sub(34));
        if lo > hi {
            return None;
        }
        let mut next = None;
        for o in lo..=hi {
            if !appearance_record_at(payload, o) {
                continue;
            }
            let id = le32(payload, o).unwrap_or(0);
            if known.contains(&id) {
                next = Some(o);
                break;
            }
        }
        let n = next?;
        starts.push(n);
        pos = n;
    }
    let last = *starts.last()?;
    let last_len = payload.len().saturating_sub(last);
    if !(39..=400).contains(&last_len) {
        return None;
    }
    Some(starts)
}

/// Разбить `PLAYER_INFO_1_LIST` без опоры на таблицу персонажей: каждая
/// запись обязана содержать блок гильдии, а длина записи — 39..400 байт.
fn appearance_starts_guild(
    payload: &[u8],
    start0: usize,
    count: usize,
    guilds: &BTreeMap<u32, String>,
) -> Option<Vec<usize>> {
    if count == 0 || !appearance_record_at(payload, start0) {
        return None;
    }
    let mut cands = vec![start0];
    let limit = payload.len().saturating_sub(34);
    for o in (start0 + 1)..=limit {
        if appearance_record_at(payload, o) {
            cands.push(o);
        }
    }
    let seg_ok = |a: usize, b: usize| -> bool {
        let len = b.saturating_sub(a);
        if !(39..=400).contains(&len) {
            return false;
        }
        appearance_guild_id(&payload[a..b], guilds).is_some()
    };
    fn solve(
        ci: usize,
        rem: usize,
        cands: &[usize],
        payload: &[u8],
        guilds: &BTreeMap<u32, String>,
        memo: &mut BTreeMap<(usize, usize), Option<usize>>,
        seg_ok: &dyn Fn(usize, usize) -> bool,
    ) -> bool {
        let key = (ci, rem);
        if let Some(v) = memo.get(&key) {
            return v.is_some();
        }
        let cur = cands[ci];
        if rem == 1 {
            let ok = seg_ok(cur, payload.len());
            memo.insert(key, if ok { Some(usize::MAX) } else { None });
            return ok;
        }
        let lo = cands.partition_point(|&x| x < cur + 39);
        let hi = cands.partition_point(|&x| x <= cur + 400);
        for ni in lo..hi {
            let nxt = cands[ni];
            if !seg_ok(cur, nxt) {
                continue;
            }
            if solve(ni, rem - 1, cands, payload, guilds, memo, seg_ok) {
                memo.insert(key, Some(ni));
                return true;
            }
        }
        memo.insert(key, None);
        false
    }
    let mut memo: BTreeMap<(usize, usize), Option<usize>> = BTreeMap::new();
    if !solve(0, count, &cands, payload, guilds, &mut memo, &seg_ok) {
        return None;
    }
    let mut starts = Vec::with_capacity(count);
    let mut ci = 0usize;
    let mut rem = count;
    loop {
        starts.push(cands[ci]);
        if rem == 1 {
            break;
        }
        let Some(Some(ni)) = memo.get(&(ci, rem)) else {
            return None;
        };
        ci = *ni;
        rem -= 1;
    }
    Some(starts)
}

/// Гильдии из записей появления персонажа внутри пакетов 34.
///
/// Пакет 34 (`ProcessGameData`) содержит команды `PLAYER_INFO_1_LIST` (4),
/// `PLAYER_ENTER_SLICE` (12) и `PLAYER_ENTER_WORLD` (17). В каждой записи
/// игрока после `player_info_1` идёт блок гильдии: ID гильдии
/// little-endian и байт должности 2..6. Разбираем ВСЕ записи списка, а не
/// только первую. Устаревший эвристический поиск «гильдия перед ID» удалён:
/// он давал ложные Aura/Eternals у игроков из соседних записей.
fn parse_appearance_guilds(
    s2c: &[u8],
    packets: &[Pkt],
    known: &BTreeSet<u32>,
    guilds: &BTreeMap<u32, String>,
) -> Table {
    let mut out = Table::new(
        "appearance_guilds",
        &["id", "Гильдия", "Название", "Смещение", "Повторов"],
    );
    // (id персонажа, id гильдии) -> (сколько записей, начало записи, смещение ID гильдии)
    let mut found: BTreeMap<(u32, u32), (usize, usize, usize)> = BTreeMap::new();
    for p in packets {
        if p.opcode != 34 {
            continue;
        }
        let Some(body) = s2c.get(p.body..p.body + p.len) else {
            continue;
        };
        let Some((plen, q)) = read_cu(body, 0) else {
            continue;
        };
        if q + plen > body.len() || plen < 2 {
            continue;
        }
        let payload = &body[q..q + plen];
        let payload_abs = p.body + q;
        let cmd = u16::from_le_bytes([payload[0], payload[1]]);
        let (count, start0) = match cmd {
            4 if payload.len() >= 4 => {
                (u16::from_le_bytes([payload[2], payload[3]]) as usize, 4)
            }
            12 | 17 if payload.len() >= 2 + 34 => (1usize, 2usize),
            _ => continue,
        };
        let starts = if cmd == 4 {
            if let Some(s) = appearance_starts_known(payload, start0, count, known) {
                s
            } else if let Some(s) = appearance_starts_guild(payload, start0, count, guilds) {
                s
            } else {
                continue;
            }
        } else {
            if !appearance_record_at(payload, start0) {
                continue;
            }
            if appearance_guild_id(&payload[start0..], guilds).is_none() {
                continue;
            }
            vec![start0]
        };
        for (i, st) in starts.iter().copied().enumerate() {
            let en = starts.get(i + 1).copied().unwrap_or(payload.len());
            let rec = &payload[st..en];
            let Some(id) = le32(rec, 0) else { continue };
            if id == 0 {
                continue;
            }
            let Some((gid, goff)) = appearance_guild_id(rec, guilds) else {
                continue;
            };
            let e = found
                .entry((id, gid))
                .or_insert((0, payload_abs + st, payload_abs + st + goff));
            e.0 += 1;
        }
    }
    for ((id, gid), (count, rec_off, guild_off)) in found {
        let name = guilds.get(&gid).cloned().unwrap_or_default();
        let cells = vec![
            cell_num(id as u64, id.to_string(), rec_off, 4),
            cell_num(gid as u64, gid.to_string(), guild_off, 4),
            cell_text(&name, guild_off, 0),
            cell_num(guild_off as u64, guild_off.to_string(), guild_off, 4),
            cell_num(count as u64, count.to_string(), guild_off, 0),
        ];
        out.rows.push(Row {
            cells,
            packet_offset: rec_off,
        });
    }
    out
}

/// Извлечь все таблицы из плоского списка пакетов.
pub fn extract(packets: &[Pkt], s2c: &[u8]) -> Vec<Table> {
    let mut entities = Table::new(
        "entities",
        &["id", "Никнейм", "Пакет", "Время", "Время МСК", "Цель"],
    );
    let mut classes = Table::new("classes", &["id", "Никнейм", "Класс"]);
    let mut clan = Table::new(
        "clan",
        &["id", "Никнейм", "Титул", "Уровень", "Класс", "Должность", "Доблесть"],
    );
    let mut guilds = Table::new(
        "guilds",
        &[
            "Сцена",
            "ID",
            "Название",
            "Участников",
            "Рейтинг единства",
            "Ранг",
            "Мастер",
        ],
    );
    let mut rf = Table::new(
        "role_faction",
        &["id", "Тег мира", "Никнейм", "Клан", "Класс", "Должность"],
    );
    let mut events = Table::new(
        "guild_events",
        &["Персонаж", "Второй", "Гильдия", "Событие", "Тип", "Никнейм"],
    );
    let mut dip = Table::new(
        "diplomacy",
        &["смещение", "номер", "вид", "значение", "гильдия"],
    );
    let mut cards = Table::new("cards", &["id", "Гильдия", "worldtag", "Предметов"]);
    let mut card_items = Table::new(
        "card_items",
        &[
            "id",
            "Слот",
            "ID предмета",
            "Прочность",
            "Макс. прочность",
            "Камни",
        ],
    );

    parse_all(
        s2c,
        packets,
        &mut entities,
        &mut classes,
        &mut clan,
        &mut guilds,
        &mut rf,
        &mut events,
    );

    let mut guild_names = BTreeMap::new();
    for row in &guilds.rows {
        if let (Some(id), Some(name)) = (row.cells.get(1), row.cells.get(2)) {
            if let Ok(id) = id.text.parse::<u32>() {
                guild_names.entry(id).or_insert_with(|| name.text.clone());
            }
        }
    }
    // Дипломатия и role_clan — после гильдий, чтобы подставить названия.
    for p in packets {
        if p.opcode == 851 {
            let body = &s2c[p.body..p.body + p.len];
            parse_diplomacy(body, p, &mut dip, &guild_names);
        }
        if p.opcode == 30504 {
            let body = &s2c[p.body..p.body + p.len];
            parse_cards(body, p, &mut cards, &mut card_items);
        }
    }
    let role_clan = role_clan(&rf, &guild_names);

    // Кого вообще видел клиент: нужен, чтобы не принять случайные байты
    // в пакете 34 за ID персонажа.
    let mut known: BTreeSet<u32> = BTreeSet::new();
    for table in [&entities, &classes, &clan, &rf, &cards] {
        for row in &table.rows {
            if let Some(id) = row.cells.first().and_then(|c| c.text.parse::<u32>().ok()) {
                known.insert(id);
            }
        }
    }
    let appearance = parse_appearance_guilds(s2c, packets, &known, &guild_names);

    vec![
        entities, classes, clan, guilds, rf, role_clan, events, dip, cards, card_items,
        appearance,
    ]
}

#[allow(clippy::too_many_arguments)]
fn parse_all(
    buf: &[u8],
    packets: &[Pkt],
    entities: &mut Table,
    classes: &mut Table,
    clan: &mut Table,
    guilds: &mut Table,
    rf: &mut Table,
    events: &mut Table,
) {
    // Персонажи 92/108.
    for p in packets {
        if p.opcode != 92 && p.opcode != 108 {
            continue;
        }
        let body = &buf[p.body..p.body + p.len];
        for pos in find_magic(body) {
            let rec = p.body + pos;
            let Some(id) = be32(body, pos + 9) else { continue };
            if id == 0 {
                continue;
            }
            if p.opcode == 92 {
                let Some((nick, _)) = utf16_len8(body, pos + 13) else { continue };
                let end = body.len();
                if end < 18 {
                    continue;
                }
                let time = be32(body, end - 18).unwrap_or(0);
                let target = be32(body, end - 12).unwrap_or(0);
                let mut cells = Vec::new();
                cells.push(cell_num(id as u64, id.to_string(), rec + 9, 4));
                cells.push(cell_text(&nick, rec + 14, body.len().saturating_sub(pos + 14)));
                cells.push(cell_num(92, "92".into(), p.offset, 0));
                cells.push(cell_num(time as u64, time.to_string(), p.body + end - 18, 4));
                cells.push(cell_text(
                    &crate::msk_datetime(time as i64),
                    p.body + end - 18,
                    0,
                ));
                cells.push(cell_num(target as u64, target.to_string(), p.body + end - 12, 4));
                entities.rows.push(Row {
                    cells,
                    packet_offset: p.offset,
                });
            } else {
                let Some(class) = body.get(pos + 13).copied() else { continue };
                let Some((nick, _)) = utf16_len8(body, pos + 14) else { continue };
                let mut cells = Vec::new();
                cells.push(cell_num(id as u64, id.to_string(), rec + 9, 4));
                cells.push(cell_text(&nick, rec + 15, body.len().saturating_sub(pos + 15)));
                cells.push(cell_num(108, "108".into(), p.offset, 0));
                cells.push(cell_text("", rec, 0));
                cells.push(cell_text("", rec, 0));
                cells.push(cell_text("", rec, 0));
                entities.rows.push(Row {
                    cells,
                    packet_offset: p.offset,
                });
                let mut cc = Vec::new();
                cc.push(cell_num(id as u64, id.to_string(), rec + 9, 4));
                cc.push(cell_text(&nick, rec + 15, body.len().saturating_sub(pos + 15)));
                cc.push(cell_text(&class_name(class), rec + 13, 1));
                classes.rows.push(Row {
                    cells: cc,
                    packet_offset: p.offset,
                });
            }
        }
    }
    dedup_by_col(entities, 0);
    dedup_by_col(classes, 0);

    for p in packets {
        let body = &buf[p.body..p.body + p.len];
        match p.opcode {
            4503 => parse_clan(body, p, clan),
            4815 => parse_guild(body, p, guilds),
            4817 => parse_role_faction(body, p, rf),
            4505 => parse_guild_events(body, p, events),
            _ => {}
        }
    }
    dedup_by_col(guilds, 1);
}

fn dedup_by_col(table: &mut Table, col: usize) {
    let mut seen = BTreeMap::<String, ()>::new();
    table.rows.retain(|r| {
        let key = r.cells.get(col).map(|c| c.text.clone()).unwrap_or_default();
        if seen.contains_key(&key) {
            false
        } else {
            seen.insert(key, ());
            true
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn class_is_inferred_from_class_skills() {
        let mut t = Table::new("classes", &["id", "Никнейм", "Класс"]);
        t.rows.push(Row {
            cells: vec![
                Cell { text: "1".into(), num: Some(1.0), offset: 0, length: 0 },
                Cell { text: "А".into(), num: None, offset: 0, length: 0 },
                Cell { text: "Воин".into(), num: None, offset: 0, length: 0 },
            ],
            packet_offset: 0,
        });
        // 1: класс исправляется по трём применениям, 2 добавляется,
        // 3 не классово, 4 мало событий, у 5 доля класса меньше 80%.
        let changed = infer_classes_from_casts(
            &mut t,
            &[
                (1, 7879, 10),
                (1, 7879, 11),
                (1, 7879, 12),
                (2, 3786, 20),
                (2, 3786, 21),
                (2, 3786, 22),
                (3, 100, 40),
                (4, 7879, 50),
                (4, 7879, 51),
                (5, 7879, 60),
                (5, 7879, 61),
                (5, 7879, 62),
                (5, 365, 63),
                (5, 365, 64),
            ],
        );
        assert_eq!(changed, 2);
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.rows[0].cells[2].text, "Убийца", "старый класс должен замениться");
        assert_eq!(t.rows[0].cells[2].offset, 12);
        assert_eq!(t.rows[1].cells[0].text, "2");
        assert_eq!(t.rows[1].cells[2].text, "Убийца");
    }

    #[test]
    fn card_items_reads_slot_durability() {
        // Запись предмета: префикс 40 байт, затем маркер имени.
        let mut b = vec![0u8; 40];
        // i = 40: слот 2 в старшем байте, ID 12345, уровень 105.
        b[40 - 32..40 - 28].copy_from_slice(&(2u32 << 8).to_le_bytes());
        b[40 - 36..40 - 32].copy_from_slice(&12345u32.to_le_bytes());
        b[40 - 20..40 - 18].copy_from_slice(&105u16.to_le_bytes());
        b[40 - 8..40 - 4].copy_from_slice(&900u32.to_le_bytes());
        b[40 - 4..40].copy_from_slice(&1000u32.to_le_bytes());
        b.extend_from_slice(&[0x24, 0x00, 0x04, 8]);
        let name: Vec<u16> = "Тест".encode_utf16().collect();
        for u in name {
            b.extend_from_slice(&u.to_le_bytes());
        }
        // Четыре поля камней после имени.
        b.extend_from_slice(&[0u8; 40]);
        for _ in 0..4 {
            b.extend_from_slice(&68156u32.to_le_bytes());
        }
        let items = card_items(&b);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].slot, 2);
        assert_eq!(items[0].id, 12345);
        assert_eq!(items[0].durability, 900);
        assert_eq!(items[0].max_durability, 1000);
        assert_eq!(items[0].stones, vec![68156, 68156, 68156, 68156]);
        // Испорченная прочность отсеивается.
        b[40 - 8..40 - 4].copy_from_slice(&2000u32.to_le_bytes());
        assert!(card_items(&b).is_empty());
    }

    #[test]
    fn class_and_post_names() {
        assert_eq!(class_name(13), "Паладин");
        assert_eq!(class_name(17), "Гвардеец");
        assert_eq!(post_name(2), "Мастер");
        assert_eq!(class_name(99), "");
    }

    #[test]
    fn clan_record_parses_id_nick_and_merit() {
        let mut b = Vec::new();
        b.extend_from_slice(&4976u32.to_be_bytes());
        b.extend_from_slice(&[105, 13, 5]); // level, class, post
        b.extend_from_slice(&[0x51, 0x39, 0x00]);
        let nick: Vec<u16> = "Тест".encode_utf16().collect();
        b.push((nick.len() * 2) as u8);
        for u in nick {
            b.extend_from_slice(&u.to_le_bytes());
        }
        b.push(0); // пустой титул
        b.extend_from_slice(&[0u8; 10]);
        b.extend_from_slice(&[0u8; 8]);
        b.extend_from_slice(&123u32.to_le_bytes());
        b.push(1);
        let (cells, end) = parse_clan_record(&b, 0).unwrap();
        assert_eq!(end, b.len());
        assert_eq!(cells[0].text, "4976");
        assert_eq!(cells[1].text, "Тест");
        assert_eq!(cells[6].text, "123");
    }

    #[test]
    fn appearance_list_reads_all_records_with_guild() {
        let id1 = 2070239120u32;
        let id2 = 2074232407u32;
        let guild1 = 93015u32;
        let guild2 = 1613u32;
        let make_rec = |id: u32, guild: u32, goff: usize| -> Vec<u8> {
            let mut r = vec![0u8; 44];
            r[0..4].copy_from_slice(&id.to_le_bytes());
            // Три разумные ненулевые координаты.
            for (i, v) in [100.0f32, 200.0, -300.0].into_iter().enumerate() {
                r[4 + i * 4..8 + i * 4].copy_from_slice(&v.to_le_bytes());
            }
            r[goff..goff + 4].copy_from_slice(&guild.to_le_bytes());
            r[goff + 4] = 6; // Рядовой
            r
        };
        let mut payload = Vec::new();
        payload.extend_from_slice(&4u16.to_le_bytes());
        payload.extend_from_slice(&2u16.to_le_bytes());
        payload.extend_from_slice(&make_rec(id1, guild1, 34));
        payload.extend_from_slice(&make_rec(id2, guild2, 39));
        assert!(payload.len() < 0x80);
        let mut s2c = vec![payload.len() as u8];
        s2c.extend_from_slice(&payload);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 0,
            len: s2c.len(),
            ts: Some(100.0),
            depth: 0,
        };
        let guilds = BTreeMap::from([
            (guild1, "Aura".to_string()),
            (guild2, "Eternals".to_string()),
        ]);
        let table = parse_appearance_guilds(&s2c, &[pkt], &BTreeSet::new(), &guilds);
        assert_eq!(table.rows.len(), 2, "{:?}", table.rows);
        let by_id = |id: u32| {
            table
                .rows
                .iter()
                .find(|r| r.cells[0].text == id.to_string())
                .unwrap()
        };
        let r1 = by_id(id1);
        assert_eq!(r1.cells[1].text, guild1.to_string());
        assert_eq!(r1.cells[2].text, "Aura");
        assert_eq!(r1.cells[4].text, "1");
        let r2 = by_id(id2);
        assert_eq!(r2.cells[1].text, guild2.to_string());
        assert_eq!(r2.cells[2].text, "Eternals");
    }

    #[test]
    fn clan_record_rejects_broken_tail() {
        // Мусорный хвост после состава клана не должен превращаться в игрока.
        let mut b = Vec::new();
        b.extend_from_slice(&30409037u32.to_be_bytes());
        b.extend_from_slice(&[1, 6, 0]); // уровень 1, класс, пустая должность
        b.extend_from_slice(&[0x51, 0x39, 0x00]);
        b.push(6);
        for u in "Коля".encode_utf16() {
            b.extend_from_slice(&u.to_le_bytes());
        }
        b.push(0);
        b.extend_from_slice(&[0u8; 10]);
        b.extend_from_slice(&[0u8; 8]);
        b.extend_from_slice(&123u32.to_le_bytes());
        b.push(1);
        assert!(parse_clan_record(&b, 0).is_none());
    }
}
