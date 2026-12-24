//! Активные статусы (иконки) персонажа из команды 125 (`ICON_STATE_NOTIFY`).
//!
//! Внутри пакета 34 `ProcessGameData`: `single_data` = `[cuint размер][u16 cmd][поля]`.
//! Для cmd 125: `id (u32, WID/ID персонажа)`, `scount (u16)`, `scount` слов
//! состояния (младшие 14 бит — ID TeamState, старшие 2 бита — число параметров),
//! `pcount (u16)` и `pcount` параметров `i32`. В актуальных записях 1.7.6
//! после параметров идёт блок из `count` пар `(u32, u32)` — для каждого статуса
//! время окончания (Unix) и значение/уровень; блок разбираем необязательным.
//!
//! В отличие от команды 139 (событие применения навыка), 125 — это полный
//! список активных иконок на объекте на момент пакета: клиент заменяет его целиком.

use super::frame::Pkt;

#[derive(Clone, Debug)]
pub struct IconStateEntry {
    pub id: u16,
    pub params: Vec<i32>,
    pub expires_at: Option<u32>,
    pub value: Option<u32>,
}

#[derive(Clone, Debug)]
pub struct IconStateEvent {
    pub offset: usize,
    pub time: Option<f64>,
    pub target: u32,
    pub states: Vec<IconStateEntry>,
}

fn u16_at(b: &[u8], p: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*b.get(p)?, *b.get(p + 1)?]))
}

fn u32_at(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(p)?,
        *b.get(p + 1)?,
        *b.get(p + 2)?,
        *b.get(p + 3)?,
    ]))
}

/// Разобрать payload команды 125 (без первых двух байт с номером команды).
pub fn parse_payload(data: &[u8]) -> Option<(u32, Vec<IconStateEntry>)> {
    let target = u32_at(data, 0)?;
    let scount = u16_at(data, 4)? as usize;
    let mut pos = 6usize;
    if pos + scount * 2 + 2 > data.len() {
        return None;
    }
    let mut words = Vec::with_capacity(scount);
    for _ in 0..scount {
        words.push(u16_at(data, pos)?);
        pos += 2;
    }
    let pcount = u16_at(data, pos)? as usize;
    pos += 2;
    if pos + pcount * 4 > data.len() {
        return None;
    }
    let mut params = Vec::with_capacity(pcount);
    for _ in 0..pcount {
        params.push(i32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]));
        pos += 4;
    }

    let mut states: Vec<IconStateEntry> = Vec::with_capacity(scount);
    let mut ppos = 0usize;
    for word in words {
        let id = word & 0x3fff;
        let pc = ((word >> 14) & 0x3) as usize;
        let take = pc.min(params.len().saturating_sub(ppos));
        let st_params = params[ppos..ppos + take].to_vec();
        ppos += take;
        states.push(IconStateEntry {
            id,
            params: st_params,
            expires_at: None,
            value: None,
        });
    }

    // Необязательный блок 1.7.6: count пар (время окончания, значение).
    if pos + 2 <= data.len() {
        let extra_count = u16_at(data, pos).unwrap_or(0) as usize;
        pos += 2;
        for i in 0..extra_count {
            if pos + 8 > data.len() {
                break;
            }
            let expires = u32_at(data, pos);
            let value = u32_at(data, pos + 4);
            pos += 8;
            if let Some(st) = states.get_mut(i) {
                st.expires_at = expires;
                st.value = value;
            }
        }
    }

    Some((target, states))
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<IconStateEvent> {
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
        if plen < 8 || pos.checked_add(plen).map_or(true, |end| end > body.len()) {
            continue;
        }
        let payload = &body[pos..pos + plen];
        if u16_at(payload, 0) != Some(125) {
            continue;
        }
        let Some((target, states)) = parse_payload(&payload[2..]) else {
            continue;
        };
        if target == 0 {
            continue;
        }
        out.push(IconStateEvent {
            offset: p.offset,
            time: p.ts,
            target,
            states,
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
    fn reads_icon_state_125_with_params_and_expiry() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&125u16.to_le_bytes());
        payload.extend_from_slice(&0x0013ced1u32.to_le_bytes());
        payload.extend_from_slice(&2u16.to_le_bytes()); // scount
        payload.extend_from_slice(&(287u16 | (1 << 14)).to_le_bytes()); // 1 param
        payload.extend_from_slice(&381u16.to_le_bytes()); // 0 params
        payload.extend_from_slice(&1u16.to_le_bytes()); // pcount
        payload.extend_from_slice(&155i32.to_le_bytes());
        payload.extend_from_slice(&2u16.to_le_bytes()); // extra pairs
        payload.extend_from_slice(&1798583448u32.to_le_bytes());
        payload.extend_from_slice(&1u32.to_le_bytes());
        payload.extend_from_slice(&1798585200u32.to_le_bytes());
        payload.extend_from_slice(&3u32.to_le_bytes());

        let (s2c, pkt) = packet(&payload, 100.0);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].target, 0x0013ced1);
        assert_eq!(out[0].time, Some(100.0));
        assert_eq!(out[0].states.len(), 2);
        assert_eq!(out[0].states[0].id, 287);
        assert_eq!(out[0].states[0].params, vec![155]);
        assert_eq!(out[0].states[0].expires_at, Some(1798583448));
        assert_eq!(out[0].states[0].value, Some(1));
        assert_eq!(out[0].states[1].id, 381);
        assert!(out[0].states[1].params.is_empty());
        assert_eq!(out[0].states[1].expires_at, Some(1798585200));
    }

    #[test]
    fn reads_icon_state_without_extra_block_and_skips_other_cmds() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&125u16.to_le_bytes());
        payload.extend_from_slice(&42u32.to_le_bytes());
        payload.extend_from_slice(&1u16.to_le_bytes());
        payload.extend_from_slice(&381u16.to_le_bytes());
        payload.extend_from_slice(&0u16.to_le_bytes());
        let (s2c, pkt) = packet(&payload, 10.0);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out[0].target, 42);
        assert_eq!(out[0].states[0].id, 381);
        assert_eq!(out[0].states[0].expires_at, None);

        let mut payload = Vec::new();
        payload.extend_from_slice(&139u16.to_le_bytes());
        payload.extend_from_slice(&[0u8; 24]);
        let (s2c, pkt) = packet(&payload, 11.0);
        assert!(extract(&s2c, &[pkt]).is_empty());
    }
}
