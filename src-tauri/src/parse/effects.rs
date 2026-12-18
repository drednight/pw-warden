//! Эффекты навыков на цели из команды 139 (`S2C::CMD::SKILL_EFFECT`).
//!
//! Внутри пакета 34 лежит `single_data`: `[cuint размер][u16le cmd][поля]`.
//! Для cmd 139: `источник WID: u32`, `цель WID: u32`, `навык: u32`,
//! 7 байт флагов. Это события применения эффекта на цель (баффы/дебаффы,
//! очищение/рассеивание, лечение и т.п.), но не список активных статусов.

use super::frame::Pkt;

/// Эффекты-шум: вешаются при каждой атаке и не показываются в разборах.
pub const NOISE_SKILLS: &[u32] = &[2932]; // «Эффекты навыка 'Проклятие русалки'»

pub fn is_noise(skill: u32) -> bool {
    NOISE_SKILLS.contains(&skill)
}

#[derive(Clone, Debug)]
pub struct SkillEffect {
    pub offset: usize,
    pub time: Option<f64>,
    pub source: u32,
    pub target: u32,
    pub skill: u32,
    pub flags: [u8; 7],
}

fn u32_at(b: &[u8], p: usize) -> u32 {
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<SkillEffect> {
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 6 {
            continue;
        }
        let Some(body) = s2c.get(p.body..p.body + p.len) else {
            continue;
        };
        let Some((plen, pos)) = pwcap::protocol::read_cuint(body, 0) else {
            continue;
        };
        let plen = plen as usize;
        if plen < 21 || pos.checked_add(plen).map_or(true, |end| end > body.len()) {
            continue;
        }
        let payload = &body[pos..pos + plen];
        let cmd = u16::from_le_bytes([payload[0], payload[1]]);
        if cmd != 139 {
            continue;
        }
        let source = u32_at(payload, 2);
        let target = u32_at(payload, 6);
        let skill = u32_at(payload, 10);
        if skill == 0 || target == 0 || target == u32::MAX {
            continue;
        }
        // Иногда источник не указан (пассив/аура) — тогда эффект на цели.
        let source = if source == 0 || source == u32::MAX {
            target
        } else {
            source
        };
        let mut flags = [0u8; 7];
        flags.copy_from_slice(&payload[14..21]);
        out.push(SkillEffect {
            offset: p.offset,
            time: p.ts,
            source,
            target,
            skill,
            flags,
        });
    }
    out.sort_by(|a, b| {
        a.offset
            .cmp(&b.offset)
            .then_with(|| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal))
    });
    out
}

pub fn flags_hex(flags: &[u8; 7]) -> String {
    flags.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn parse_flags_hex(text: &str) -> [u8; 7] {
    let mut out = [0u8; 7];
    let raw = text.trim();
    for (i, slot) in out.iter_mut().enumerate() {
        let p = i * 2;
        if p + 2 <= raw.len() {
            *slot = u8::from_str_radix(&raw[p..p + 2], 16).unwrap_or(0);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(payload: &[u8], ts: f64) -> (Vec<u8>, Pkt) {
        let mut body = Vec::new();
        pwcap::protocol::write_cuint(payload.len() as u32, &mut body);
        body.extend_from_slice(payload);
        let mut s2c = vec![0, 0];
        s2c.extend_from_slice(&body);
        (
            s2c,
            Pkt {
                offset: 0,
                opcode: 34,
                body: 2,
                len: body.len(),
                ts: Some(ts),
                depth: 1,
            },
        )
    }

    #[test]
    fn reads_skill_effect_139() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&139u16.to_le_bytes());
        payload.extend_from_slice(&641456u32.to_le_bytes());
        payload.extend_from_slice(&933140u32.to_le_bytes());
        payload.extend_from_slice(&3568u32.to_le_bytes());
        payload.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0]);
        let (s2c, pkt) = packet(&payload, 100.0);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].source, 641456);
        assert_eq!(out[0].target, 933140);
        assert_eq!(out[0].skill, 3568);
        assert_eq!(out[0].time, Some(100.0));
        assert_eq!(flags_hex(&out[0].flags), "01000000000000");
        assert_eq!(parse_flags_hex("01000000000000"), out[0].flags);

        // Другая команда и цель-заглушка отбрасываются.
        let mut payload = Vec::new();
        payload.extend_from_slice(&602u16.to_le_bytes());
        payload.extend_from_slice(&1u32.to_le_bytes());
        payload.extend_from_slice(&2u32.to_le_bytes());
        payload.extend_from_slice(&3568u32.to_le_bytes());
        payload.extend_from_slice(&[0; 7]);
        let (s2c, pkt) = packet(&payload, 101.0);
        assert!(extract(&s2c, &[pkt]).is_empty());
        let mut payload = Vec::new();
        payload.extend_from_slice(&139u16.to_le_bytes());
        payload.extend_from_slice(&1u32.to_le_bytes());
        payload.extend_from_slice(&u32::MAX.to_le_bytes());
        payload.extend_from_slice(&3568u32.to_le_bytes());
        payload.extend_from_slice(&[0; 7]);
        let (s2c, pkt) = packet(&payload, 102.0);
        assert!(extract(&s2c, &[pkt]).is_empty());
    }

    #[test]
    fn passive_source_falls_back_to_target_and_noise_is_known() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&139u16.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&0x7b60e130u32.to_le_bytes());
        payload.extend_from_slice(&3568u32.to_le_bytes());
        payload.extend_from_slice(&[0; 7]);
        let (s2c, pkt) = packet(&payload, 10.0);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].source, 0x7b60e130);
        assert!(is_noise(2932));
    }
}
