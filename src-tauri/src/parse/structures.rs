//! Обновления глобальных переменных ГВГ: HP башен, кристаллов и счётчики.
//!
//! Формат: `22 0b 0a 0a 01`, затем little-endian ключ u32 и значение u32.
//! Время берётся у верхнеуровневого пакета, внутри которого встретилась запись.

use super::frame::Pkt;

const MARKER: [u8; 5] = [0x22, 0x0b, 0x0a, 0x0a, 0x01];
/// Удар машины по строению: WID строения + WID атакующего.
const ATTACK_MARKER: [u8; 5] = [0x22, 0x0b, 0x0a, 0x14, 0x00];
/// Текущее HP конкретного строения: WID + HP.
const HP_MARKER: [u8; 5] = [0x22, 0x1b, 0x1a, 0x21, 0x00];

#[derive(Clone, Debug)]
pub struct StructureAttack {
    pub offset: usize,
    pub time: Option<f64>,
    pub structure: u32,
    pub attacker: u32,
}

#[derive(Clone, Debug)]
pub struct StructureHp {
    pub offset: usize,
    pub time: Option<f64>,
    pub structure: u32,
    pub hp: u32,
}

#[derive(Clone, Debug)]
pub struct StructureValue {
    pub offset: usize,
    pub time: Option<f64>,
    pub key: u32,
    pub value: u32,
}

fn u32_at(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<StructureValue> {
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.depth == 0).collect();
    sorted.sort_by_key(|p| p.offset);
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
    let mut out: Vec<StructureValue> = Vec::new();
    let mut i = 0usize;
    while i + MARKER.len() <= s2c.len() {
        if s2c[i..i + MARKER.len()] != MARKER {
            i += 1;
            continue;
        }
        let Some(key) = u32_at(s2c, i + 5) else { break };
        let Some(value) = u32_at(s2c, i + 9) else { break };
        // Интересуют только переменные ГВГ-строений; остальные ключи не пишем.
        if (0x19540..=0x19570).contains(&key) {
            let time = packet_for(i).and_then(|p| p.ts);
            // Одинаковые подряд значения не нужны: график строится по изменениям.
            let same = out
                .last()
                .map(|p| p.key == key && p.value == value)
                .unwrap_or(false);
            if !same {
                out.push(StructureValue {
                    offset: i,
                    time,
                    key,
                    value,
                });
            }
        }
        i += MARKER.len();
    }
    out
}

pub fn extract_attacks(s2c: &[u8], packets: &[Pkt]) -> Vec<StructureAttack> {
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.depth == 0).collect();
    sorted.sort_by_key(|p| p.offset);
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
    let mut out: Vec<StructureAttack> = Vec::new();
    let mut i = 0usize;
    while i + ATTACK_MARKER.len() <= s2c.len() {
        if s2c[i..i + ATTACK_MARKER.len()] != ATTACK_MARKER {
            i += 1;
            continue;
        }
        let (Some(structure), Some(attacker)) = (u32_at(s2c, i + 5), u32_at(s2c, i + 9)) else {
            break;
        };
        if structure != 0 && attacker != 0 {
            let same = out
                .last()
                .map(|p| p.structure == structure && p.attacker == attacker)
                .unwrap_or(false);
            if !same {
                out.push(StructureAttack {
                    offset: i,
                    time: packet_for(i).and_then(|p| p.ts),
                    structure,
                    attacker,
                });
            }
        }
        i += ATTACK_MARKER.len();
    }
    out
}

pub fn extract_hp(s2c: &[u8], packets: &[Pkt]) -> Vec<StructureHp> {
    let mut sorted: Vec<&Pkt> = packets.iter().filter(|p| p.depth == 0).collect();
    sorted.sort_by_key(|p| p.offset);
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
    let mut out: Vec<StructureHp> = Vec::new();
    let mut i = 0usize;
    while i + HP_MARKER.len() <= s2c.len() {
        if s2c[i..i + HP_MARKER.len()] != HP_MARKER {
            i += 1;
            continue;
        }
        let (Some(structure), Some(hp)) = (u32_at(s2c, i + 5), u32_at(s2c, i + 9)) else {
            break;
        };
        if structure != 0 {
            let same = out
                .last()
                .map(|p| p.structure == structure && p.hp == hp)
                .unwrap_or(false);
            if !same {
                out.push(StructureHp {
                    offset: i,
                    time: packet_for(i).and_then(|p| p.ts),
                    structure,
                    hp,
                });
            }
        }
        i += HP_MARKER.len();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_key_and_value() {
        let mut b = vec![0u8; 32];
        b[4..9].copy_from_slice(&MARKER);
        b[9..13].copy_from_slice(&0x1955fu32.to_le_bytes());
        b[13..17].copy_from_slice(&737000000u32.to_le_bytes());
        let out = extract(&b, &[]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].key, 0x1955f);
        assert_eq!(out[0].value, 737000000);
    }
}
