//! Характеристики своего персонажа из `cmd 50 (0x32)` внутри опкода 34.
//!
//! Тело пакета: `[cuint размер][u16 cmd][поля…]`. Раскладка полей проверена
//! по окну «Характеристики» (см. docs/справка/характеристики_свои_2026-12-23.md).

use super::frame::Pkt;

#[derive(Clone, Debug, Default)]
pub struct SelfStats {
    pub offset: usize,
    pub time: Option<f64>,
    pub level: u32,
    pub attack_level: u32,
    pub defense_level: u32,
    pub crit: u32,
    pub hp: u32,
    pub mp: u32,
    pub accuracy: u32,
    pub dodge: u32,
    pub phys_def: u32,
    pub atk_min: u32,
    pub atk_max: u32,
    pub matk_min: u32,
    pub matk_max: u32,
    pub combat_spirit: u32,
    pub spirit_power: u32,
    pub phys_pen: u32,
    pub magic_pen: u32,
    pub stamina: u32,
    pub intellect: u32,
    pub strength: u32,
    pub agility: u32,
    pub monster_damage: u32,
    pub monster_defense: u32,
    pub level_bonus: u32,
}

/// Карточка другого игрока (`cmd 273`): WID цели и её характеристики.
#[derive(Clone, Debug, Default)]
pub struct TargetStats {
    pub offset: usize,
    pub time: Option<f64>,
    pub target: u32,
    pub level: u32,
    pub hp: u32,
    pub mp: u32,
    pub attack_level: u32,
    pub defense_level: u32,
    pub crit: u32,
    pub atk_min: u32,
    pub atk_max: u32,
    pub matk_min: u32,
    pub matk_max: u32,
    pub phys_def: u32,
    pub def_metal: u32,
    pub def_wood: u32,
    pub def_water: u32,
    pub def_fire: u32,
    pub def_earth: u32,
    pub accuracy: u32,
    pub dodge: u32,
    pub combat_spirit: u32,
    pub phys_pen: u32,
    pub magic_pen: u32,
}

fn u32_at(b: &[u8], p: usize) -> u32 {
    b.get(p..p + 4)
        .map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]))
        .unwrap_or(0)
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<SelfStats> {
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 24 {
            continue;
        }
        let body = &s2c[p.body..p.body + p.len];
        // Размер остатка — cuint (у больших пакетов он двухбайтный).
        let Some((size, q)) = pwcap::protocol::read_cuint(body, 0) else { continue };
        if size as usize != p.len - q {
            continue;
        }
        let cmd = u16::from_le_bytes([body[q], body[q + 1]]);
        if cmd != 50 {
            continue;
        }
        // Поля начинаются сразу после команды.
        let f = |off: usize| u32_at(body, q + 2 + off);
        out.push(SelfStats {
            offset: p.offset,
            time: p.ts,
            attack_level: f(4),
            defense_level: f(8),
            crit: f(12),
            level: f(24),
            monster_damage: f(28),
            monster_defense: f(32),
            combat_spirit: f(36),
            phys_pen: f(40),
            magic_pen: f(44),
            stamina: f(48),
            intellect: f(52),
            strength: f(56),
            agility: f(60),
            hp: f(64),
            mp: f(72),
            accuracy: f(100),
            atk_min: f(104),
            atk_max: f(108),
            matk_min: f(160),
            matk_max: f(164),
            phys_def: f(188),
            dodge: f(192),
            level_bonus: f(392),
            spirit_power: f(396),
        });
    }
    out.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    out
}

/// Карточки других игроков (`cmd 273`). Смещения — от WID цели.
pub fn extract_targets(s2c: &[u8], packets: &[Pkt]) -> Vec<TargetStats> {
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 24 {
            continue;
        }
        let body = &s2c[p.body..p.body + p.len];
        let Some((size, q)) = pwcap::protocol::read_cuint(body, 0) else { continue };
        if size as usize != p.len - q {
            continue;
        }
        if u16::from_le_bytes([body[q], body[q + 1]]) != 273 {
            continue;
        }
        let target = u32_at(body, q + 2);
        if target == 0 {
            continue;
        }
        let f = |off: usize| u32_at(body, q + 2 + off);
        out.push(TargetStats {
            offset: p.offset,
            time: p.ts,
            target,
            hp: f(4),
            mp: f(12),
            atk_min: f(16),
            atk_max: f(20),
            matk_min: f(24),
            matk_max: f(28),
            phys_def: f(32),
            def_metal: f(36),
            def_wood: f(40),
            def_water: f(44),
            def_fire: f(48),
            def_earth: f(52),
            accuracy: f(56),
            dodge: f(60),
            attack_level: f(72),
            defense_level: f(76),
            crit: f(80),
            level: f(100),
            combat_spirit: f(104),
            phys_pen: f(108),
            magic_pen: f(112),
        });
    }
    out.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_own_stats() {
        // Поля пакета: [32 00][поля…], затем cuint размера.
        let mut fields = vec![0u8; 2 + 400];
        fields[0] = 0x32; // cmd 50
        fields[1] = 0x00;
        fields[2 + 24..2 + 28].copy_from_slice(&105u32.to_le_bytes());
        fields[2 + 64..2 + 68].copy_from_slice(&99126u32.to_le_bytes());
        let mut payload = Vec::new();
        pwcap::protocol::write_cuint(fields.len() as u32, &mut payload);
        payload.extend_from_slice(&fields);

        let mut s2c = vec![0x22];
        pwcap::protocol::write_cuint(payload.len() as u32, &mut s2c);
        let body_at = s2c.len();
        s2c.extend_from_slice(&payload);

        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: body_at,
            len: payload.len(),
            ts: Some(10.0),
            depth: 1,
        };
        let r = extract(&s2c, &[pkt]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].level, 105);
        assert_eq!(r[0].hp, 99126);
        assert_eq!(r[0].time, Some(10.0));
    }

    #[test]
    fn reads_target_stats() {
        // [11 01][WID][HP +0][…][MP +8][…][пок. атаки +68]… относительно WID.
        let w = 2usize;
        let mut fields = vec![0u8; w + 120];
        fields[0] = 0x11; // cmd 273
        fields[1] = 0x01;
        fields[w..w + 4].copy_from_slice(&12345u32.to_le_bytes());
        fields[w + 4..w + 8].copy_from_slice(&108232u32.to_le_bytes());
        fields[w + 12..w + 16].copy_from_slice(&17128u32.to_le_bytes());
        fields[w + 72..w + 76].copy_from_slice(&205u32.to_le_bytes());
        let mut payload = Vec::new();
        pwcap::protocol::write_cuint(fields.len() as u32, &mut payload);
        payload.extend_from_slice(&fields);
        let mut s2c = vec![0x22];
        pwcap::protocol::write_cuint(payload.len() as u32, &mut s2c);
        let body_at = s2c.len();
        s2c.extend_from_slice(&payload);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: body_at,
            len: payload.len(),
            ts: Some(11.0),
            depth: 1,
        };
        let r = extract_targets(&s2c, &[pkt]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].target, 12345);
        assert_eq!(r[0].hp, 108232);
        assert_eq!(r[0].mp, 17128);
        assert_eq!(r[0].attack_level, 205);
    }
}
