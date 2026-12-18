//! Числовые эффекты навыков из команды 602 (`ProcessGameData`).
//!
//! Внутри пакета 34 лежит `single_data`: `[cuint размер][u16le cmd][поля]`.
//! Для cmd 602 поля: `источник WID: u32`, `цель WID: u32`, `значение: u32`,
//! `0: u32`, `навык: u32`. Для лечащих навыков значение — фактически
//! восстановленное здоровье (включая тики HoT и срабатывания щитов).
//! Команда общая для разных эффектов, поэтому оставляем только навыки лечения.

use super::frame::Pkt;
use super::meta;

#[derive(Clone, Debug)]
pub struct HealEvent {
    pub offset: usize,
    pub time: Option<f64>,
    pub source: u32,
    pub target: u32,
    pub skill: u32,
    pub amount: u32,
}

/// Навыки, у которых значение команды 602 является лечением/восстановлением ЖС.
///
/// Базовый список подтверждён на записях; дополнительно учитываются навыки,
/// у которых описание клиента (`skill_meta.json`) говорит о восстановлении HP.
pub fn is_heal_skill(skill: u32) -> bool {
    meta::is_heal(skill)
        || matches!(
        skill,
        15 | 16 | 44 | 113 | 114 | 115 | 116 | 122 | 192 | 231 | 258 | 307 | 329 | 330 | 366
            | 370 | 462 | 463 | 542 | 543 | 544 | 545 | 546 | 547 | 552 | 553 | 554 | 555 | 568
            | 569 | 650 | 651 | 664 | 1027 | 1087 | 1094 | 1135 | 1197 | 1248 | 1249 | 1276
            | 1277 | 1381 | 1393 | 1394 | 1498 | 1632 | 1633 | 1714 | 1766 | 1813 | 1920 | 2223
            | 3213 | 3240 | 3261 | 3356 | 3357 | 3358 | 3359 | 3363 | 3538 | 3546 | 3548
            | 3550 | 3552 | 3553 | 3555 | 3556 | 3559 | 3562 | 3830 | 4052 | 4053 | 4054
            | 4055 | 4056 | 4057 | 4060 | 4062 | 4063 | 4076 | 4077 | 4078 | 4079 | 4080
            | 4081 | 5002 | 5125
            | 5192 | 5194 | 5402 | 5432 | 5463 | 6292 | 6294 | 6518 | 6642 | 7453 | 7559
            | 7560 | 7561 | 7562 | 7563 | 7564 | 7589 | 7590 | 7591 | 7592 | 7593 | 7594
            | 7622 | 7623 | 7875 | 7876 | 8253 | 8493
    )
}

fn u32_at(b: &[u8], p: usize) -> u32 {
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<HealEvent> {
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
        if plen < 22 || pos.checked_add(plen).map_or(true, |end| end > body.len()) {
            continue;
        }
        let payload = &body[pos..pos + plen];
        let cmd = u16::from_le_bytes([payload[0], payload[1]]);
        if cmd != 602 {
            continue;
        }
        let mut source = u32_at(payload, 2);
        let target = u32_at(payload, 6);
        let amount = u32_at(payload, 10);
        let skill = u32_at(payload, 18);
        if amount == 0 || !is_heal_skill(skill) || target == u32::MAX || target == 0 {
            continue;
        }
        // Пассивное срабатывание/самолечение: сервер может не указывать источник.
        if source == 0 || source == u32::MAX {
            source = target;
        }
        out.push(HealEvent {
            offset: p.offset,
            time: p.ts,
            source,
            target,
            skill,
            amount,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_heal_amount() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&602u16.to_le_bytes());
        payload.extend_from_slice(&0xa8580u32.to_le_bytes());
        payload.extend_from_slice(&0x605f1u32.to_le_bytes());
        payload.extend_from_slice(&65183u32.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&4054u32.to_le_bytes());
        let mut body = Vec::new();
        pwcap::protocol::write_cuint(payload.len() as u32, &mut body);
        body.extend_from_slice(&payload);
        let mut s2c = vec![0, 0];
        s2c.extend_from_slice(&body);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 2,
            len: body.len(),
            ts: Some(20.0),
            depth: 1,
        };
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].source, 0xa8580);
        assert_eq!(out[0].target, 0x605f1);
        assert_eq!(out[0].amount, 65183);
        assert_eq!(out[0].skill, 4054);
        assert_eq!(out[0].time, Some(20.0));

        // Немедицинский навык с тем же значением отбрасываем.
        let mut payload = Vec::new();
        payload.extend_from_slice(&602u16.to_le_bytes());
        payload.extend_from_slice(&1u32.to_le_bytes());
        payload.extend_from_slice(&2u32.to_le_bytes());
        payload.extend_from_slice(&5000u32.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&4497u32.to_le_bytes());
        let mut body = Vec::new();
        pwcap::protocol::write_cuint(payload.len() as u32, &mut body);
        body.extend_from_slice(&payload);
        let mut s2c = vec![0, 0];
        s2c.extend_from_slice(&body);
        let pkt = Pkt {
            offset: 0,
            opcode: 34,
            body: 2,
            len: body.len(),
            ts: Some(21.0),
            depth: 1,
        };
        assert!(extract(&s2c, &[pkt]).is_empty());
    }
}
