//! Позиции персонажей из пакетов 34.
//!
//! Маркер `22 18 17 0f 00`, затем little-endian ID (WID) и три float:
//! X, Y, Z. Время берётся у верхнеуровневого пакета, внутри которого
//! встретился маркер.

use super::frame::Pkt;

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

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Position> {
    // Верхнеуровневые пакеты покрывают вложенные байты целиком. Времена
    // вложенных пакетов в этом движке наследуются от контейнера.
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.depth == 0).collect();
    sorted.sort_by_key(|p| p.offset);
    let mut out = extract_marker(s2c, &sorted, &MARKER, 9);
    out.extend(extract_marker(s2c, &sorted, &MARKER_MOB, 17));
    out.sort_by_key(|p| p.offset);
    out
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
}
