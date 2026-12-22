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

/// Возрождение игрока (`PLAYER_REVIVAL = 29`): `id: u32`, `type: u16`,
/// позиция `x,y,z: f32`.
#[derive(Clone, Debug)]
pub struct Revival {
    pub offset: usize,
    pub time: Option<f64>,
    pub player: u32,
    /// Тип возрождения из пакета.
    pub kind: u16,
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

/// Возрождения игроков: закрывают интервал «мёртв» и снимают статусы.
pub fn extract_revivals(s2c: &[u8], packets: &[Pkt]) -> Vec<Revival> {
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 21 {
            continue;
        }
        let body = &s2c[p.body..p.body + p.len];
        if body[0] as usize != p.len - 1 {
            continue;
        }
        let cmd = u16::from_le_bytes([body[1], body[2]]);
        if cmd != 29 {
            continue;
        }
        let Some(player) = u32_at(body, 3) else { continue };
        if player == 0 {
            continue;
        }
        let kind = u16::from_le_bytes([body[7], body[8]]);
        let (Some(x), Some(y), Some(z)) = (f32_at(body, 9), f32_at(body, 13), f32_at(body, 17))
        else {
            continue;
        };
        out.push(Revival {
            offset: p.offset,
            time: p.ts,
            player,
            kind,
            x,
            y,
            z,
        });
    }
    out.sort_by(|a, b| {
        a.offset
            .cmp(&b.offset)
            .then_with(|| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal))
    });
    out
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
    fn reads_player_revival() {
        // Реальный пакет из документации: id, type=2, позиция.
        let raw = [
            0x22, 0x15, 0x14, 0x1d, 0x00, 0x25, 0xc4, 0x12, 0x00, 0x02, 0x00, 0x77, 0xc6, 0xa1,
            0x43, 0x0b, 0xae, 0x3f, 0x43, 0x67, 0x67, 0x8f, 0xc4,
        ];
        let mut s2c: Vec<u8> = raw[..2].to_vec();
        s2c.extend_from_slice(&raw[2..]);
        let pkt = Pkt {
            offset: 2,
            opcode: 34,
            body: 2,
            len: raw.len() - 2,
            ts: Some(102.5),
            depth: 1,
        };
        let r = extract_revivals(&s2c, &[pkt]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].player, 1229861);
        assert_eq!(r[0].kind, 2);
        assert!((r[0].x - 323.55).abs() < 0.1, "{}", r[0].x);
        assert_eq!(r[0].time, Some(102.5));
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
