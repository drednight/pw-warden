//! Смерти игроков из опкода 34 (`ProcessGameData`).
//!
//! Внутри пакета 34 лежит `single_data`: `[размер остатка][u16le cmd][поля]`.
//! Смерть игрока — команда `S2C::CMD::PLAYER_DEAD = 27`:
//! `killer: u32`, `victim: u32` (little-endian). Она рассылается другим
//! игрокам. Собственная смерть приходит командой `BE_KILLED = 28`
//! (`killer`, позиция) без ID жертвы: пишем её с `victim = 0`, а разбор
//! записи подставляет туда своего персонажа (записывающего из `ник.txt`
//! или настроек). Так своя смерть не теряется, а чужие её не задваивают.

use super::frame::Pkt;

#[derive(Clone, Debug)]
pub struct Death {
    pub offset: usize,
    pub time: Option<f64>,
    pub killer: u32,
    pub victim: u32,
}

fn u32_at(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Death> {
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 11 {
            continue;
        }
        let body = &s2c[p.body..p.body + p.len];
        if body[0] as usize != p.len - 1 {
            continue;
        }
        let cmd = u16::from_le_bytes([body[1], body[2]]);
        if cmd != 27 && cmd != 28 {
            continue;
        }
        let Some(killer) = u32_at(body, 3) else { continue };
        if killer == 0 {
            continue;
        }
        let victim = if cmd == 27 {
            u32_at(body, 7).unwrap_or(0)
        } else {
            // BE_KILLED: жертва — сам наблюдатель, его ID в пакете нет.
            0
        };
        if cmd == 27 && victim == 0 {
            continue;
        }
        out.push(Death {
            offset: p.offset,
            time: p.ts,
            killer,
            victim,
        });
    }
    out.sort_by(|a, b| {
        a.offset
            .cmp(&b.offset)
            .then_with(|| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_player_dead() {
        // Тело пакета 34: [0a][1b 00][killer][victim]
        let mut body = vec![0x0a, 0x1b, 0x00];
        body.extend_from_slice(&1229861u32.to_le_bytes());
        body.extend_from_slice(&2081074785u32.to_le_bytes());
        let mut s2c = vec![0x22, 0x0b];
        s2c.extend_from_slice(&body);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 2,
            len: body.len(),
            ts: Some(100.0),
            depth: 1,
        };
        let d = extract(&s2c, &[pkt]);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].killer, 1229861);
        assert_eq!(d[0].victim, 2081074785);
        assert_eq!(d[0].time, Some(100.0));
    }

    #[test]
    fn reads_be_killed_without_victim() {
        // Тело пакета 34: [12][1c 00][killer][позиция 12 байт]
        let mut body = vec![0x12, 0x1c, 0x00];
        body.extend_from_slice(&737617u32.to_le_bytes());
        body.extend_from_slice(&[0u8; 12]);
        let mut s2c = vec![0x22, 0x13];
        s2c.extend_from_slice(&body);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 2,
            len: body.len(),
            ts: Some(101.0),
            depth: 1,
        };
        let d = extract(&s2c, &[pkt]);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].killer, 737617);
        assert_eq!(d[0].victim, 0, "жертву подставляет разбор записи");
    }
}
