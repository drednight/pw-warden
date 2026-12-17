//! Кадрирование GNET и обход контейнеров.
//!
//! Пакет: `cuint opcode | cuint length | body`. Тип 0 — контейнер: его тело
//! само является потоком таких же пакетов. Разбор не угадывает границы:
//! при сбое ищет следующую цепочку из двух пакетов и записывает потерянный
//! участок в `gaps`.

use std::collections::BTreeMap;

use pwcap::protocol::{read_cuint, MAX_PACKET};

/// Максимальный разумный тип пакета. Всё выше считаем мусором при ресинке.
const MAX_TYPE: u32 = 0x000F_FFFF;
const RESYNC_WINDOW: usize = 64 * 1024;
const MAX_CONTAINER_DEPTH: u8 = 8;

#[derive(Clone, Copy, Debug)]
pub struct RawPacket {
    pub offset: usize,
    pub opcode: u32,
    pub body: usize,
    pub len: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct Pkt {
    /// Смещение заголовка пакета в потоке.
    pub offset: usize,
    pub opcode: u32,
    /// Смещение тела в потоке.
    pub body: usize,
    pub len: usize,
    /// Время из pcap, если удалось сопоставить.
    pub ts: Option<f64>,
    pub depth: u8,
}

#[derive(Clone, Copy, Debug)]
pub struct Gap {
    #[allow(dead_code)]
    pub offset: usize,
    pub len: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Scan {
    pub packets: Vec<RawPacket>,
    pub gaps: Vec<Gap>,
    pub covered: usize,
    pub total: usize,
}

impl Scan {
    pub fn lost(&self) -> usize {
        self.gaps.iter().map(|g| g.len).sum()
    }
}

/// Времена пакетов из движка: направление → opcode → список ts по порядку.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct PacketTimes {
    dirs: BTreeMap<String, BTreeMap<u32, Vec<f64>>>,
}

impl PacketTimes {
    pub fn push(&mut self, dir: &str, opcode: u32, ts: f64) {
        self.dirs
            .entry(dir.to_string())
            .or_default()
            .entry(opcode)
            .or_default()
            .push(ts);
    }

    pub fn cursor(&self, dir: &str) -> TimeCursor {
        TimeCursor {
            map: self.dirs.get(dir).cloned().unwrap_or_default(),
            used: BTreeMap::new(),
        }
    }
}

pub struct TimeCursor {
    map: BTreeMap<u32, Vec<f64>>,
    used: BTreeMap<u32, usize>,
}

impl TimeCursor {
    fn next(&mut self, opcode: u32) -> Option<f64> {
        let list = self.map.get(&opcode)?;
        let i = self.used.entry(opcode).or_insert(0);
        let ts = list.get(*i).copied();
        *i += 1;
        ts
    }
}

fn parse_at(buf: &[u8], p: usize) -> Option<(u32, usize, usize)> {
    let (op, q) = read_cuint(buf, p)?;
    if op > MAX_TYPE {
        return None;
    }
    let (len, q) = read_cuint(buf, q)?;
    if len > MAX_PACKET {
        return None;
    }
    let end = q.checked_add(len as usize)?;
    if end > buf.len() {
        return None;
    }
    Some((op, q, end))
}

fn chain_ok(buf: &[u8], p: usize, n: usize) -> bool {
    let mut cur = p;
    for _ in 0..n {
        match parse_at(buf, cur) {
            Some((_, _, end)) => {
                if end == buf.len() {
                    return true;
                }
                cur = end;
            }
            None => return false,
        }
    }
    true
}

/// Разобрать поток с восстановлением синхронизации.
pub fn scan(buf: &[u8]) -> Scan {
    let mut out = Scan {
        total: buf.len(),
        ..Default::default()
    };
    let mut p = 0usize;
    let mut after_gap = true;
    while p < buf.len() {
        if let Some((op, body, end)) = parse_at(buf, p) {
            if end == buf.len() || after_gap || chain_ok(buf, end, 1) {
                out.packets.push(RawPacket {
                    offset: p,
                    opcode: op,
                    body,
                    len: end - body,
                });
                out.covered += end - p;
                p = end;
                after_gap = false;
                continue;
            }
        }
        let limit = (p + RESYNC_WINDOW).min(buf.len());
        let mut q = p + 1;
        let mut found = None;
        while q < limit {
            if chain_ok(buf, q, 2) {
                found = Some(q);
                break;
            }
            q += 1;
        }
        let end = found.unwrap_or(limit).max(p + 1);
        out.gaps.push(Gap {
            offset: p,
            len: end - p,
        });
        p = end;
        after_gap = true;
    }
    out
}

/// Развернуть поток вместе с вложенными пакетами контейнеров типа 0.
///
/// Возвращает верхнеуровневый скан (для покрытия) и плоский список пакетов
/// (для таблиц и чата).
pub fn expand(buf: &[u8], times: &mut TimeCursor) -> (Scan, Vec<Pkt>) {
    let scan = scan(buf);
    let mut packets = Vec::new();
    for p in &scan.packets {
        let ts = times.next(p.opcode);
        // Сам контейнер тоже нужен в списке: по нему видно родителя.
        packets.push(Pkt {
            offset: p.offset,
            opcode: p.opcode,
            body: p.body,
            len: p.len,
            ts,
            depth: 0,
        });
        if p.opcode == 0 && p.len > 0 {
            walk(
                &buf[p.body..p.body + p.len],
                p.body,
                p.offset,
                p.opcode,
                ts,
                0,
                &mut packets,
            );
        }
    }
    (scan, packets)
}

fn walk(
    buf: &[u8],
    base: usize,
    _parent_offset: usize,
    _parent_opcode: u32,
    parent_ts: Option<f64>,
    depth: u8,
    out: &mut Vec<Pkt>,
) {
    if depth >= MAX_CONTAINER_DEPTH {
        return;
    }
    let scan = scan(buf);
    for p in scan.packets {
        let abs = Pkt {
            offset: base + p.offset,
            opcode: p.opcode,
            body: base + p.body,
            len: p.len,
            ts: parent_ts,
            depth: depth + 1,
        };
        out.push(abs);
        if p.opcode == 0 && p.len > 0 {
            walk(
                &buf[p.body..p.body + p.len],
                base + p.body,
                base + p.offset,
                p.opcode,
                parent_ts,
                depth + 1,
                out,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(op: u32, body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        pwcap::protocol::write_cuint(op, &mut out);
        pwcap::protocol::write_cuint(body.len() as u32, &mut out);
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn scans_simple_chain() {
        let mut buf = frame(92, b"abc");
        buf.extend(frame(108, b"def"));
        let s = scan(&buf);
        assert_eq!(s.packets.len(), 2);
        assert_eq!(s.gaps.len(), 0);
        assert_eq!(s.covered, buf.len());
    }

    #[test]
    fn expands_container_zero() {
        let inner = frame(92, b"abc");
        let outer = frame(0, &inner);
        let mut times = PacketTimes::default().cursor("s2c");
        let (_, packets) = expand(&outer, &mut times);
        assert!(packets.iter().any(|p| p.opcode == 0));
        assert!(packets.iter().any(|p| p.opcode == 92));
    }
}
