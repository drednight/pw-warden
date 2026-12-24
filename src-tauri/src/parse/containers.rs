//! Контейнеры персонажа из команды `43` (`0x2b`) внутри опкода `34`.
//!
//! Пакет: `[cuint len][u16 cmd = 43][u8 kind][u8 capacity][u32 data_len]
//! [u32 records][записи…]`. Запись начинается с
//! `[u32 слот][u32 ID предмета][u32 поле][u32 флаги][u32 количество]
//! [u32 доп. флаги]`, после чего могут идти поля, зависящие от флагов
//! (заточка, камни, подписи создателя и т.п.).
//!
//! Границы записей переменные, поэтому восстанавливаются по заголовку:
//! число записей известно, слоты строго возрастают и лежат в пределах
//! вместимости, а начало записи должно выглядеть как допустимая запись.
//! Поля-«хвосты» нам не нужны, но без правильной границы следующая запись
//! разбирается со сдвигом.
//!
//! Типы контейнеров, проверенные по записи `23-12-2026 23-15`:
//! `0` — инвентарь, `1` — экипировка (включая надетые карты),
//! `3` — хранилище (банк), `4` — склад ресурсов, `7` — карты.

use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use super::frame::Pkt;
use super::tables::{Cell, Row, Table};

/// Возможные значения поля флагов записи (проверены на реальных записях).
/// Новые флаги после обновления игры обрабатываются мягким разбором.
const KNOWN_FLAGS: &[u32] = &[
    0x0,
    0x1,
    0x3,
    0x8,
    0x13,
    0x17,
    0x4000,
    0x4013,
    0x4017,
    0x401b,
    0x4033,
    0x404013,
    0x404037,
    0x20000,
    0x20003,
    0x20008,
    0x20009,
    0x8017,
    0xc017,
    0x40c017,
    0x44017,
    0x1c05017,
    0x200c017,
    0x240c017,
];

const KNOWN_FLAGS_LOW: &[u32] = &[
    0x0, 0x1, 0x3, 0x8, 0x9, 0x13, 0x17, 0x1b, 0x33, 0x37, 0x4000, 0x4013, 0x4017, 0x4033,
    0x4037, 0x5017, 0x8017, 0xc017,
];

#[derive(Clone, Debug)]
pub struct Entry {
    pub kind: u8,
    pub slot: u32,
    pub item_id: u32,
    pub count: u32,
    /// Смещение начала записи в потоке.
    pub offset: usize,
    pub time: Option<f64>,
}

impl Entry {
    fn key(&self) -> (u8, u32) {
        (self.kind, self.slot)
    }
}

struct Candidate {
    pos: usize,
    slot: u32,
    item_id: u32,
    count: u32,
}

fn u32_at(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4)
        .map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]))
}

/// cuint GNET: `<0x80` — 1 байт, `<0xC0` — 2, `<0xE0` — 4, иначе 5.
fn read_cu(b: &[u8], i: usize) -> Option<(usize, usize)> {
    let x = *b.get(i)?;
    if x < 0x80 {
        return Some((x as usize, i + 1));
    }
    if x < 0xC0 {
        let y = *b.get(i + 1)?;
        return Some(((((x & 0x3F) as usize) << 8) | y as usize, i + 2));
    }
    if x < 0xE0 {
        let y = b.get(i + 1..i + 4)?;
        return Some((
            (((x & 0x1F) as usize) << 24)
                | ((y[0] as usize) << 16)
                | ((y[1] as usize) << 8)
                | y[2] as usize,
            i + 4,
        ));
    }
    let y = b.get(i + 1..i + 5)?;
    Some((u32::from_be_bytes([y[0], y[1], y[2], y[3]]) as usize, i + 5))
}

fn strict_flags(flags: u32) -> bool {
    KNOWN_FLAGS.contains(&flags)
}

fn relaxed_flags(flags: u32) -> bool {
    KNOWN_FLAGS.contains(&flags) || KNOWN_FLAGS_LOW.contains(&(flags & 0xffff))
}

fn candidate(b: &[u8], pos: usize, capacity: u8, relaxed: bool) -> Option<Candidate> {
    if pos + 24 > b.len() {
        return None;
    }
    let slot = u32_at(b, pos)?;
    let item_id = u32_at(b, pos + 4)?;
    let field8 = u32_at(b, pos + 8)?;
    let flags = u32_at(b, pos + 12)?;
    let count = u32_at(b, pos + 16)?;
    let _extra = u32_at(b, pos + 20)?;
    if slot >= capacity as u32 || !(1..=300_000).contains(&item_id) {
        return None;
    }
    if !(1..=2_000_000).contains(&count) {
        return None;
    }
    let flags_ok = if relaxed {
        relaxed_flags(flags)
    } else {
        strict_flags(flags)
    };
    if !flags_ok {
        return None;
    }
    // У простых записей поле 8 обычно 0, но у вещей и особых предметов
    // может быть ненулевым (например, при флагах с битом 0x4000).
    if field8 != 0 && (flags & 0xffff_0000) == 0 && (flags & 0x4000) == 0 {
        return None;
    }
    Some(Candidate {
        pos,
        slot,
        item_id,
        count,
    })
}

struct Segmenter {
    cands: Vec<Candidate>,
    memo: HashMap<(usize, usize, u32), Option<Vec<usize>>>,
    n: usize,
}

impl Segmenter {
    fn new(b: &[u8], capacity: u8, relaxed: bool) -> Self {
        let mut cands = Vec::new();
        for pos in 0..=b.len().saturating_sub(24) {
            if let Some(c) = candidate(b, pos, capacity, relaxed) {
                cands.push(c);
            }
        }
        Segmenter {
            cands,
            memo: HashMap::new(),
            n: b.len(),
        }
    }

    fn next_start(&self, min_pos: usize) -> usize {
        self.cands.partition_point(|c| c.pos < min_pos)
    }

    /// Выбрать `rem` записей начиная с индекса `start`; `prev_slot` — слот
    /// предыдущей выбранной записи. Возвращает индексы выбранных записей.
    fn solve(&mut self, start: usize, rem: usize, prev_slot: u32) -> Option<Vec<usize>> {
        if rem == 0 {
            return Some(Vec::new());
        }
        let key = (start, rem, prev_slot);
        if let Some(v) = self.memo.get(&key) {
            return v.clone();
        }
        let mut result = None;
        for j in start..self.cands.len() {
            let c = &self.cands[j];
            if c.pos + 24 > self.n {
                break;
            }
            if c.slot <= prev_slot {
                continue;
            }
            if self.n - (c.pos + 24) < 24 * (rem - 1) {
                continue;
            }
            if rem == 1 {
                result = Some(vec![j]);
                break;
            }
            let next = self.next_start(c.pos + 24);
            if let Some(tail) = self.solve(next, rem - 1, c.slot) {
                let mut v = Vec::with_capacity(1 + tail.len());
                v.push(j);
                v.extend(tail);
                result = Some(v);
                break;
            }
        }
        self.memo.insert(key, result.clone());
        result
    }
}

fn segment(data: &[u8], capacity: u8, count: usize, relaxed: bool) -> Option<Vec<Candidate>> {
    if count == 0 {
        return Some(Vec::new());
    }
    if data.len() < 24 * count {
        return None;
    }
    let mut seg = Segmenter::new(data, capacity, relaxed);
    // Первая запись должна начинаться с самого начала данных.
    if seg.cands.first()?.pos != 0 {
        return None;
    }
    let first_slot = seg.cands[0].slot;
    let mut chosen = vec![0usize];
    if count > 1 {
        let next = seg.next_start(24);
        let tail = seg.solve(next, count - 1, first_slot)?;
        chosen.extend(tail);
    }
    let mut out = Vec::with_capacity(chosen.len());
    for j in chosen {
        let c = &seg.cands[j];
        out.push(Candidate {
            pos: c.pos,
            slot: c.slot,
            item_id: c.item_id,
            count: c.count,
        });
    }
    Some(out)
}

fn extract_payload(data: &[u8], capacity: u8, count: usize) -> Vec<Candidate> {
    if let Some(recs) = segment(data, capacity, count, false) {
        return recs;
    }
    segment(data, capacity, count, true).unwrap_or_default()
}

/// Разобрать все контейнеры из пакетов записи. При повторе одного и того же
/// контейнера в потоке остаётся последнее состояние каждого слота.
pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Entry> {
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.opcode == 34).collect();
    sorted.sort_by_key(|p| p.offset);
    let mut latest: BTreeMap<(u8, u32), Entry> = BTreeMap::new();
    for p in sorted {
        let Some(body) = s2c.get(p.body..p.body + p.len) else {
            continue;
        };
        let Some((plen, q)) = read_cu(body, 0) else {
            continue;
        };
        if plen < 12 || q.checked_add(plen).map(|e| e > body.len()).unwrap_or(true) {
            continue;
        }
        let payload = &body[q..q + plen];
        if u16::from_le_bytes([payload[0], payload[1]]) != 43 {
            continue;
        }
        let kind = payload[2];
        let capacity = payload[3];
        let data_len = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]) as usize;
        let count = u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]) as usize;
        if data_len + 8 != plen || capacity == 0 || count == 0 {
            continue;
        }
        let data = &payload[12..];
        let base = p.body + q + 12;
        for c in extract_payload(data, capacity, count) {
            let entry = Entry {
                kind,
                slot: c.slot,
                item_id: c.item_id,
                count: c.count,
                offset: base + c.pos,
                time: p.ts,
            };
            latest.insert(entry.key(), entry);
        }
    }
    latest.into_values().collect()
}

/// Названия предметов из справочника `Данные\справочники\elements_id_имена.csv`.
/// Если справочника нет (например, в тестах), колонка названия остаётся пустой.
pub fn catalog_names() -> &'static HashMap<u32, String> {
    static NAMES: OnceLock<HashMap<u32, String>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let path = crate::paths::references_dir().join("elements_id_имена.csv");
        let Ok(text) = std::fs::read_to_string(path) else {
            return HashMap::new();
        };
        let mut out = HashMap::new();
        for line in text.lines() {
            let line = line.trim_start_matches('\u{feff}');
            let mut parts = line.splitn(3, ';');
            let _section = parts.next();
            let Some(id) = parts.next().and_then(|x| x.trim().parse::<u32>().ok()) else {
                continue;
            };
            let Some(name) = parts.next() else { continue };
            if !name.is_empty() {
                out.entry(id).or_insert_with(|| name.to_string());
            }
        }
        out
    })
}

/// Таблицы для «Разборы → Таблицы»: отдельные CSV по видам контейнеров.
pub fn tables(s2c: &[u8], packets: &[Pkt]) -> Vec<Table> {
    let entries = extract(s2c, packets);
    if entries.is_empty() {
        return Vec::new();
    }
    let names = catalog_names();
    let mut by_kind: BTreeMap<u8, Vec<&Entry>> = BTreeMap::new();
    for e in &entries {
        by_kind.entry(e.kind).or_default().push(e);
    }
    let mut out = Vec::new();
    for (kind, list) in by_kind {
        let name: &'static str = match kind {
            0 => "инвентарь",
            1 => "экипировка",
            3 => "банк",
            4 => "склад_ресурсов",
            7 => "карты",
            // Остальные типы пока не опознаны — не выдаём их за сумку/банк.
            _ => continue,
        };
        let mut table = Table::new(
            name,
            &[
                "слот",
                "ID предмета",
                "Название",
                "Количество",
                "время",
                "Время МСК",
                "смещение",
            ],
        );
        for e in list {
            let time = e.time.map(|t| format!("{t:.3}")).unwrap_or_default();
            let msk = e.time.map(crate::msk_datetime_ms).unwrap_or_default();
            let item_name = names.get(&e.item_id).cloned().unwrap_or_default();
            let cells = vec![
                Cell {
                    text: e.slot.to_string(),
                    num: Some(e.slot as f64),
                    offset: e.offset,
                    length: 4,
                },
                Cell {
                    text: e.item_id.to_string(),
                    num: Some(e.item_id as f64),
                    offset: e.offset + 4,
                    length: 4,
                },
                Cell {
                    text: item_name,
                    num: None,
                    offset: e.offset + 4,
                    length: 0,
                },
                Cell {
                    text: e.count.to_string(),
                    num: Some(e.count as f64),
                    offset: e.offset + 16,
                    length: 4,
                },
                Cell {
                    text: time,
                    num: e.time,
                    offset: e.offset,
                    length: 0,
                },
                Cell {
                    text: msk,
                    num: None,
                    offset: e.offset,
                    length: 0,
                },
                Cell {
                    text: e.offset.to_string(),
                    num: Some(e.offset as f64),
                    offset: e.offset,
                    length: 0,
                },
            ];
            table.rows.push(Row {
                cells,
                packet_offset: e.offset,
            });
        }
        if !table.is_empty() {
            out.push(table);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_u32(v: &mut Vec<u8>, x: u32) {
        v.extend_from_slice(&x.to_le_bytes());
    }

    fn record(slot: u32, item: u32, field8: u32, flags: u32, count: u32, extra: u32) -> Vec<u8> {
        let mut r = Vec::new();
        put_u32(&mut r, slot);
        put_u32(&mut r, item);
        put_u32(&mut r, field8);
        put_u32(&mut r, flags);
        put_u32(&mut r, count);
        put_u32(&mut r, extra);
        r
    }

    fn payload(kind: u8, capacity: u8, records: &[Vec<u8>], appended: &[u8]) -> Vec<u8> {
        let mut data = Vec::new();
        for r in records {
            data.extend_from_slice(r);
        }
        data.extend_from_slice(appended);
        let mut p = vec![0x2b, 0x00, kind, capacity];
        put_u32(&mut p, (data.len() + 4) as u32);
        put_u32(&mut p, records.len() as u32);
        p.extend_from_slice(&data);
        p
    }

    fn packet(s2c: &mut Vec<u8>, payload: &[u8]) -> Pkt {
        let mut body = Vec::new();
        body.push(0x80 | ((payload.len() >> 8) as u8));
        body.push((payload.len() & 0xff) as u8);
        body.extend_from_slice(payload);
        let mut pkt_body = vec![0x22];
        pkt_body.extend_from_slice(&body);
        let offset = s2c.len();
        s2c.extend_from_slice(&pkt_body);
        Pkt {
            offset,
            opcode: 34,
            body: offset + 1,
            len: body.len(),
            ts: Some(100.0),
            depth: 1,
        }
    }

    #[test]
    fn separates_inventory_bank_and_equipped_cards() {
        let mut s2c = Vec::new();
        let inv = payload(
            0,
            96,
            &[
                record(66, 41146, 0, 0x4013, 9, 0x000c0000),
                record(67, 36309, 0, 0x4013, 191, 0),
            ],
            &[1, 2, 3, 4],
        );
        let equip = payload(
            1,
            39,
            &[
                // Обычный предмет экипировки с ненулевым полем 8.
                record(24, 70029, 0x6b37c516, 0x404013, 1, 0),
                record(32, 41084, 0, 0x4017, 1, 0x2073e3),
            ],
            &[0u8; 32],
        );
        let bank = payload(3, 96, &[record(4, 36306, 0, 0x4013, 5697, 0x40000)], &[77, 0, 0, 0]);
        let p1 = packet(&mut s2c, &inv);
        let p2 = packet(&mut s2c, &equip);
        let p3 = packet(&mut s2c, &bank);
        let entries = extract(&s2c, &[p1, p2, p3]);
        assert_eq!(entries.len(), 5, "{entries:?}");
        let find = |kind: u8, slot: u32| entries.iter().find(|e| e.kind == kind && e.slot == slot).unwrap();
        assert_eq!(find(0, 67).count, 191);
        assert_eq!(find(1, 32).item_id, 41084);
        assert_eq!(find(1, 32).count, 1);
        assert_eq!(find(3, 4).item_id, 36306);
        // Надетые карты не должны попадать в «банк» или «инвентарь».
        assert!(!entries.iter().any(|e| e.kind == 3 && e.item_id == 41084));
        let tables = tables(&s2c, &[p1, p2, p3]);
        let names: Vec<&str> = tables.iter().map(|t| t.name).collect();
        assert!(names.contains(&"инвентарь"));
        assert!(names.contains(&"экипировка"));
        assert!(names.contains(&"банк"));
        assert!(!names.contains(&"карты"));
    }

    #[test]
    fn allows_nonzero_field8_with_plain_flags() {
        // В старых записях у вещей бывает ненулевое поле 8 и флаги 0x4013.
        let mut s2c = Vec::new();
        let inv = payload(
            0,
            96,
            &[
                record(7, 74826, 0x6b217052, 0x4013, 1, 0x7c772b),
                record(88, 50410, 0, 0x4013, 136, 0),
            ],
            &[0u8; 100],
        );
        let p = packet(&mut s2c, &inv);
        let entries = extract(&s2c, &[p]);
        assert_eq!(entries.len(), 2, "{entries:?}");
        assert_eq!(entries[0].slot, 7);
        assert_eq!(entries[0].item_id, 74826);
        assert_eq!(entries[1].slot, 88);
        assert_eq!(entries[1].count, 136);
    }

    #[test]
    fn repeated_snapshot_keeps_latest_slot_state() {
        let mut s2c = Vec::new();
        let first = payload(4, 120, &[record(1, 100, 0, 0x4013, 5, 0)], &[]);
        let second = payload(4, 120, &[record(1, 100, 0, 0x4013, 7, 0)], &[]);
        let p1 = packet(&mut s2c, &first);
        let p2 = packet(&mut s2c, &second);
        let entries = extract(&s2c, &[p1, p2]);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].count, 7);
        let tables = tables(&s2c, &[p1, p2]);
        assert_eq!(tables[0].name, "склад_ресурсов");
        assert_eq!(tables[0].rows.len(), 1);
        assert_eq!(tables[0].rows[0].cells[3].text, "7");
    }
}
