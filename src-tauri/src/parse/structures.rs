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
/// Текущая цель игрока: игрок + цель. Если цель — строение, игрок в машине.
const TARGET_MARKER: [u8; 5] = [0x22, 0x12, 0x11, 0x55, 0x00];
/// Привязка игрока к осадной машине: WID машины + WID игрока.
const BIND_MARKER: [u8; 5] = [0x22, 0x0b, 0x0a, 0xf4, 0x00];
/// Использование Чертежа осадной машины: игрок + машина + предмет + КД.
const CONTROL_MARKER: [u8; 5] = [0x22, 0x11, 0x10, 0x6e, 0x00];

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
pub struct StructureTarget {
    pub offset: usize,
    pub time: Option<f64>,
    pub player: u32,
    pub target: u32,
}

#[derive(Clone, Debug)]
pub struct MachineBind {
    pub offset: usize,
    pub time: Option<f64>,
    pub machine: u32,
    pub player: u32,
}

#[derive(Clone, Debug)]
pub struct MachineControl {
    pub offset: usize,
    pub time: Option<f64>,
    pub player: u32,
    pub machine: u32,
    pub item: u32,
    pub cooldown: u32,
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

fn u16_at(b: &[u8], p: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(p)?, *b.get(p + 1)?]))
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

pub fn extract_targets(s2c: &[u8], packets: &[Pkt]) -> Vec<StructureTarget> {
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
    let mut out: Vec<StructureTarget> = Vec::new();
    let mut i = 0usize;
    while i + TARGET_MARKER.len() <= s2c.len() {
        if s2c[i..i + TARGET_MARKER.len()] != TARGET_MARKER {
            i += 1;
            continue;
        }
        let (Some(player), Some(target)) = (u32_at(s2c, i + 5), u32_at(s2c, i + 9)) else {
            break;
        };
        if player != 0 && target != 0 && player != target {
            let same = out
                .last()
                .map(|p| p.player == player && p.target == target)
                .unwrap_or(false);
            if !same {
                out.push(StructureTarget {
                    offset: i,
                    time: packet_for(i).and_then(|p| p.ts),
                    player,
                    target,
                });
            }
        }
        i += TARGET_MARKER.len();
    }
    out
}

pub fn extract_machine_binds(s2c: &[u8], packets: &[Pkt]) -> Vec<MachineBind> {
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
    let mut out: Vec<MachineBind> = Vec::new();
    let mut i = 0usize;
    while i + BIND_MARKER.len() <= s2c.len() {
        if s2c[i..i + BIND_MARKER.len()] != BIND_MARKER {
            i += 1;
            continue;
        }
        let (Some(machine), Some(player)) = (u32_at(s2c, i + 5), u32_at(s2c, i + 9)) else {
            break;
        };
        if machine != 0 && player != 0 {
            let same = out
                .last()
                .map(|p| p.machine == machine && p.player == player)
                .unwrap_or(false);
            if !same {
                out.push(MachineBind {
                    offset: i,
                    time: packet_for(i).and_then(|p| p.ts),
                    machine,
                    player,
                });
            }
        }
        i += BIND_MARKER.len();
    }
    out
}

pub fn extract_controls(s2c: &[u8], packets: &[Pkt]) -> Vec<MachineControl> {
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
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 19 <= s2c.len() {
        if s2c[i..i + CONTROL_MARKER.len()] != CONTROL_MARKER {
            i += 1;
            continue;
        }
        let (Some(player), Some(machine), Some(item), Some(cooldown)) = (
            u32_at(s2c, i + 5),
            u32_at(s2c, i + 9),
            u32_at(s2c, i + 13),
            u16_at(s2c, i + 17),
        ) else {
            break;
        };
        if player != 0 && machine != 0 {
            out.push(MachineControl {
                offset: i,
                time: packet_for(i).and_then(|p| p.ts),
                player,
                machine,
                item,
                cooldown: cooldown as u32,
            });
        }
        i += CONTROL_MARKER.len();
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

    #[test]
    fn reads_machine_bind() {
        let mut b = vec![0u8; 24];
        b[2..7].copy_from_slice(&BIND_MARKER);
        b[7..11].copy_from_slice(&0x87f052e6u32.to_le_bytes());
        b[11..15].copy_from_slice(&154684736u32.to_le_bytes());
        let out = extract_machine_binds(&b, &[]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].machine, 0x87f052e6);
        assert_eq!(out[0].player, 154684736);
    }

    #[test]
    fn reads_machine_control() {
        let mut b = vec![0u8; 32];
        b[2..7].copy_from_slice(&CONTROL_MARKER);
        b[7..11].copy_from_slice(&154684736u32.to_le_bytes());
        b[11..15].copy_from_slice(&0x87f052e6u32.to_le_bytes());
        b[15..19].copy_from_slice(&10042u32.to_le_bytes());
        b[19..21].copy_from_slice(&5000u16.to_le_bytes());
        let out = extract_controls(&b, &[]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].player, 154684736);
        assert_eq!(out[0].machine, 0x87f052e6);
        assert_eq!(out[0].item, 10042);
        assert_eq!(out[0].cooldown, 5000);
    }
}
