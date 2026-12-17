//! Появление существ (призывов и питомцев) из команды 16 (`ProcessGameData`).
//!
//! Внутри пакета 34 лежит `single_data`: `[cuint размер][u16le cmd][поля]`.
//! Для cmd 16 (0x10) поля: `WID: u32`, `шаблон: u32`, `шаблон2: u32`, ...
//! и `владелец: u32` по смещению 35 после cmd (37 в payload с cmd).
//! Урон призыва приходит с WID без старшего бита (`wid & 0x7FFF_FFFF`).

use super::frame::Pkt;

#[derive(Clone, Debug)]
pub struct Spawn {
    pub time: Option<f64>,
    pub wid: u32,
    pub template: u32,
    pub owner: u32,
}

fn u32_at(b: &[u8], p: usize) -> u32 {
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Spawn> {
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
        if plen < 41 || pos.checked_add(plen).map_or(true, |end| end > body.len()) {
            continue;
        }
        let payload = &body[pos..pos + plen];
        let cmd = u16::from_le_bytes([payload[0], payload[1]]);
        if cmd != 16 {
            continue;
        }
        let wid = u32_at(payload, 2);
        let template = u32_at(payload, 6);
        let owner = u32_at(payload, 37);
        if wid == 0 || owner == 0 || wid == owner {
            continue;
        }
        out.push(Spawn {
            time: p.ts,
            wid,
            template,
            owner,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_spawn_owner() {
        let mut payload = vec![0u8; 41];
        payload[0..2].copy_from_slice(&16u16.to_le_bytes());
        payload[2..6].copy_from_slice(&0xa00000bbu32.to_le_bytes());
        payload[6..10].copy_from_slice(&33675u32.to_le_bytes());
        payload[37..41].copy_from_slice(&0x9c9b0u32.to_le_bytes());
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
            ts: Some(12.5),
            depth: 1,
        };
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].wid, 0xa00000bb);
        assert_eq!(out[0].wid & 0x7FFF_FFFF, 0x200000bb);
        assert_eq!(out[0].template, 33675);
        assert_eq!(out[0].owner, 0x9c9b0);
        assert_eq!(out[0].time, Some(12.5));
    }
}
