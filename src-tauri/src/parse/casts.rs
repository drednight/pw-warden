//! Применение навыков из маркера `22 12 11 55 00`.
//!
//! Внутри потока s2c после маркера идут три little-endian u32:
//! `caster WID`, `target WID`, `skill ID`. Для лечения это даёт применения
//! по целям, для призывов — момент и владельца призыва. Суммы лечения здесь нет.

use super::frame::Pkt;

const CAST_MARKER: [u8; 5] = [0x22, 0x12, 0x11, 0x55, 0x00];

#[derive(Clone, Debug)]
pub struct SkillCast {
    pub offset: usize,
    pub time: Option<f64>,
    pub caster: u32,
    pub target: u32,
    pub skill: u32,
}

fn u32_at(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<SkillCast> {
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
    while i + CAST_MARKER.len() <= s2c.len() {
        if s2c[i..i + CAST_MARKER.len()] != CAST_MARKER {
            i += 1;
            continue;
        }
        let (Some(caster), Some(target), Some(skill)) = (
            u32_at(s2c, i + 5),
            u32_at(s2c, i + 9),
            u32_at(s2c, i + 13),
        ) else {
            break;
        };
        if caster != 0 && target != 0 && skill != 0 {
            out.push(SkillCast {
                offset: i,
                time: packet_for(i).and_then(|p| p.ts),
                caster,
                target,
                skill,
            });
        }
        i += CAST_MARKER.len();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_skill_cast() {
        let mut s2c = vec![0x22, 0x12, 0x11, 0x55, 0x00];
        s2c.extend_from_slice(&641456u32.to_le_bytes());
        s2c.extend_from_slice(&933140u32.to_le_bytes());
        s2c.extend_from_slice(&1850u32.to_le_bytes());
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 0,
            len: s2c.len(),
            ts: Some(100.0),
            depth: 0,
        };
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].caster, 641456);
        assert_eq!(out[0].target, 933140);
        assert_eq!(out[0].skill, 1850);
        assert_eq!(out[0].time, Some(100.0));
    }
}
