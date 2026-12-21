//! Позиции персонажей из пакетов 34.
//!
//! Маркер `22 18 17 0f 00`, затем little-endian ID (WID) и три float:
//! X, Y, Z. Время берётся у верхнеуровневого пакета, внутри которого
//! встретился маркер.

use super::frame::Pkt;
use std::collections::HashMap;

/// Игроки и обычные объекты: ID, затем сразу X/Y/Z.
const MARKER: [u8; 5] = [0x22, 0x18, 0x17, 0x0f, 0x00];
/// Драконы и крупные объекты: ID, два u32, затем X/Y/Z.
const MARKER_MOB: [u8; 5] = [0x22, 0x26, 0x25, 0x10, 0x00];

#[derive(Clone, Debug)]
pub struct Position {
    pub offset: usize,
    pub time: Option<f64>,
    pub id: u32,
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

fn f32_at(b: &[u8], p: usize) -> Option<f32> {
    Some(f32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn u32_at(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

fn extract_marker(
    s2c: &[u8],
    sorted: &[&Pkt],
    marker: &[u8; 5],
    xyz: usize,
) -> Vec<Position> {
    let packet_for = |k: usize| -> Option<&Pkt> {
        let idx = sorted.partition_point(|p| p.offset <= k);
        if idx == 0 {
            return None;
        }
        let p = sorted[idx - 1];
        if p.body <= k && k < p.body + p.len {
            Some(p)
        } else {
            None
        }
    };
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + marker.len() <= s2c.len() {
        if s2c[i..i + marker.len()] != *marker {
            i += 1;
            continue;
        }
        let Some(id) = u32_at(s2c, i + 5) else { break };
        if id == 0 || i + xyz + 12 > s2c.len() {
            i += marker.len();
            continue;
        }
        let Some(x) = f32_at(s2c, i + xyz) else { break };
        let Some(y) = f32_at(s2c, i + xyz + 4) else { break };
        let Some(z) = f32_at(s2c, i + xyz + 8) else { break };
        let sane = |v: f32| v.is_finite() && v.abs() < 1_000_000.0;
        if sane(x) && sane(y) && sane(z) {
            let time = packet_for(i).and_then(|p| p.ts);
            out.push(Position {
                offset: i,
                time,
                id,
                x,
                y,
                z,
            });
        }
        i += marker.len();
    }
    out
}

/// Шаг прореживания: точка остаётся, если персонаж сместился на 4+ юнита
/// или прошло 2+ секунды с прошлой сохранённой.
pub const THIN_DIST: f32 = 4.0;
pub const THIN_SEC: f64 = 2.0;

/// Прореживание позиций по персонажу: соседние почти одинаковые точки
/// не плодят десятки тысяч строк, но последняя позиция каждого ID остаётся.
fn thin(points: Vec<Position>) -> Vec<Position> {
    let mut out: Vec<Position> = Vec::with_capacity(points.len());
    // ID -> опорная точка, от которой считаем смещение и время.
    let mut anchor: HashMap<u32, (f32, f32, Option<f64>)> = HashMap::new();
    // ID -> индекс последней записи в out (её обновляем свежей позицией).
    let mut slot: HashMap<u32, usize> = HashMap::new();
    for p in points {
        match anchor.get(&p.id).copied() {
            None => {
                anchor.insert(p.id, (p.x, p.z, p.time));
                slot.insert(p.id, out.len());
                out.push(p);
            }
            Some((ax, az, at)) => {
                let moved = ((p.x - ax).powi(2) + (p.z - az).powi(2)).sqrt();
                let dt = match (p.time, at) {
                    (Some(a), Some(b)) => a - b,
                    _ => f64::INFINITY,
                };
                if moved >= THIN_DIST || dt >= THIN_SEC {
                    anchor.insert(p.id, (p.x, p.z, p.time));
                    slot.insert(p.id, out.len());
                    out.push(p);
                } else if let Some(&i) = slot.get(&p.id) {
                    // Пока не набрали порог, держим в слоте самую свежую точку.
                    let fresh = match (p.time, out[i].time) {
                        (Some(a), Some(b)) => a >= b,
                        (None, _) => true,
                        _ => false,
                    };
                    if fresh {
                        out[i] = p;
                    }
                }
            }
        }
    }
    out
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Position> {
    // Верхнеуровневые пакеты покрывают вложенные байты целиком. Времена
    // вложенных пакетов в этом движке наследуются от контейнера.
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.depth == 0).collect();
    sorted.sort_by_key(|p| p.offset);
    let mut out = extract_marker(s2c, &sorted, &MARKER, 9);
    out.extend(extract_marker(s2c, &sorted, &MARKER_MOB, 17));
    out.sort_by_key(|p| p.offset);
    thin(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_id_and_xyz() {
        let mut b = vec![0u8; 32];
        b[4..9].copy_from_slice(&MARKER);
        b[9..13].copy_from_slice(&12345u32.to_le_bytes());
        b[13..17].copy_from_slice(&100.0f32.to_le_bytes());
        b[17..21].copy_from_slice(&200.0f32.to_le_bytes());
        b[21..25].copy_from_slice(&(-300.0f32).to_le_bytes());
        let out = extract(&b, &[]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, 12345);
        assert!((out[0].x - 100.0).abs() < 0.001);
        assert!((out[0].y - 200.0).abs() < 0.001);
        assert!((out[0].z + 300.0).abs() < 0.001);
    }

    #[test]
    fn reads_dragon_position_after_two_ids() {
        let mut b = vec![0u8; 40];
        b[4..9].copy_from_slice(&MARKER_MOB);
        b[9..13].copy_from_slice(&2280674913u32.to_le_bytes());
        b[13..17].copy_from_slice(&1u32.to_le_bytes());
        b[17..21].copy_from_slice(&2u32.to_le_bytes());
        b[21..25].copy_from_slice(&10.0f32.to_le_bytes());
        b[25..29].copy_from_slice(&20.0f32.to_le_bytes());
        b[29..33].copy_from_slice(&30.0f32.to_le_bytes());
        let out = extract(&b, &[]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, 2280674913);
        assert!((out[0].x - 10.0).abs() < 0.001);
        assert!((out[0].y - 20.0).abs() < 0.001);
        assert!((out[0].z - 30.0).abs() < 0.001);
    }

    fn pt(offset: usize, id: u32, t: f64, x: f32, z: f32) -> Position {
        Position {
            offset,
            time: Some(t),
            id,
            x,
            y: 0.0,
            z,
        }
    }

    #[test]
    fn thins_close_points_but_keeps_moves_and_tail() {
        let out = thin(vec![
            pt(0, 1, 0.0, 0.0, 0.0),
            // Близко и быстро: точка не добавляется, но хвост обновляется.
            pt(1, 1, 0.5, 1.0, 0.0),
            // Сдвиг на 6 юнитов от опорной: остаётся.
            pt(2, 1, 1.0, 6.0, 0.0),
            // Прошло 2 секунды: остаётся.
            pt(3, 1, 3.2, 6.5, 0.0),
            // Другой персонаж прореживается независимо.
            pt(4, 2, 3.3, 100.0, 100.0),
            // Хвост второго персонажа сохраняется последней позицией.
            pt(5, 2, 3.4, 100.5, 100.0),
        ]);
        assert_eq!(out.len(), 4);
        assert_eq!(out[0].offset, 1, "хвост первого отрезка должен обновиться");
        assert_eq!(out[1].offset, 2);
        assert_eq!(out[2].offset, 3);
        assert_eq!(out[3].offset, 5, "последняя точка ID 2 не должна потеряться");
        assert_eq!(out[3].x, 100.5);
    }
}
