//! Появление существ (призывов и питомцев) из команд 11 и 16 (`ProcessGameData`).
//!
//! Внутри пакета 34 лежит `single_data`: `[cuint размер][u16le cmd][поля]`.
//! `cmd 16` (0x10) — появление: `WID: u32`, `шаблон: u32`, `шаблон2: u32`, ...
//! и `владелец: u32` по смещению 37 после `cmd` (37 в payload с `cmd`).
//!
//! `cmd 11` (0x0b) — появление/вход существа в зону видимости: `WID: u32`,
//! `шаблон: u32`, `шаблон2: u32`, координаты, ..., `владелец: u32` на
//! смещении 81 (payload с `cmd`, длина >= 85), далее необязательная кличка
//! питомца: `u8 длина в байтах` + UTF-16LE. Этот пакет ловит питомцев,
//! которые уже были призваны до начала записи или попали в кадр без cmd 16.
//!
//! Урон призыва приходит с WID без старшего бита (`wid & 0x7FFF_FFFF`).

use super::frame::Pkt;

#[derive(Clone, Debug)]
pub struct Spawn {
    pub time: Option<f64>,
    pub wid: u32,
    pub template: u32,
    pub template2: u32,
    pub owner: u32,
    /// Кличка питомца из команды 11 (если передана).
    pub name: String,
}

fn read_u32(b: &[u8], p: usize) -> u32 {
    if p + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

fn pet_name(payload: &[u8]) -> String {
    if payload.len() <= 85 {
        return String::new();
    }
    let len = payload[85] as usize;
    if len == 0 || len % 2 != 0 || 86 + len > payload.len() {
        return String::new();
    }
    let units: Vec<u16> = payload[86..86 + len]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
        .trim_matches('\0')
        .trim()
        .to_string()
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
        if pos.checked_add(plen).map_or(true, |end| end > body.len()) || plen < 2 {
            continue;
        }
        let payload = &body[pos..pos + plen];
        let cmd = u16::from_le_bytes([payload[0], payload[1]]);
        let (wid, template, template2, owner, name) = match cmd {
            16 if plen >= 41 => (
                read_u32(payload, 2),
                read_u32(payload, 6),
                read_u32(payload, 10),
                read_u32(payload, 37),
                String::new(),
            ),
            11 if plen >= 85 => (
                read_u32(payload, 2),
                read_u32(payload, 6),
                read_u32(payload, 10),
                read_u32(payload, 81),
                pet_name(payload),
            ),
            _ => continue,
        };
        if wid == 0 || owner == 0 || (wid & 0x7FFF_FFFF) == owner {
            continue;
        }
        out.push(Spawn {
            time: p.ts,
            wid,
            template,
            template2,
            owner,
            name,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(cmd: u16, payload: &[u8]) -> (Vec<u8>, Pkt) {
        let mut body = Vec::new();
        pwcap::protocol::write_cuint((payload.len() + 2) as u32, &mut body);
        body.extend_from_slice(&cmd.to_le_bytes());
        body.extend_from_slice(payload);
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
        (s2c, pkt)
    }

    #[test]
    fn reads_spawn_owner() {
        let mut data = vec![0u8; 41];
        data[0..4].copy_from_slice(&0xa00000bbu32.to_le_bytes());
        data[4..8].copy_from_slice(&33675u32.to_le_bytes());
        data[8..12].copy_from_slice(&64323u32.to_le_bytes());
        data[35..39].copy_from_slice(&0x9c9b0u32.to_le_bytes());
        let (s2c, pkt) = packet(16, &data);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].wid, 0xa00000bb);
        assert_eq!(out[0].wid & 0x7FFF_FFFF, 0x200000bb);
        assert_eq!(out[0].template, 33675);
        assert_eq!(out[0].template2, 64323);
        assert_eq!(out[0].owner, 0x9c9b0);
        assert_eq!(out[0].time, Some(12.5));
        assert!(out[0].name.is_empty());
    }

    #[test]
    fn reads_cmd11_pet_owner_and_name() {
        let name: Vec<u16> = "I'mNIT".encode_utf16().collect();
        let mut data = vec![0u8; 96];
        data[0..4].copy_from_slice(&0xa7f00364u32.to_le_bytes());
        data[4..8].copy_from_slice(&37899u32.to_le_bytes());
        data[8..12].copy_from_slice(&64323u32.to_le_bytes());
        data[79..83].copy_from_slice(&2071398112u32.to_le_bytes());
        data[83] = (name.len() * 2) as u8;
        for (i, u) in name.iter().enumerate() {
            data[84 + i * 2..86 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        let (s2c, pkt) = packet(11, &data);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].wid, 0xa7f00364);
        assert_eq!(out[0].wid & 0x7FFF_FFFF, 0x27f00364);
        assert_eq!(out[0].template, 37899);
        assert_eq!(out[0].template2, 64323);
        assert_eq!(out[0].owner, 2071398112);
        assert_eq!(out[0].name, "I'mNIT");
    }

    #[test]
    fn reads_cmd11_without_name() {
        let mut data = vec![0u8; 83];
        data[0..4].copy_from_slice(&0xa7f001a7u32.to_le_bytes());
        data[4..8].copy_from_slice(&37899u32.to_le_bytes());
        data[8..12].copy_from_slice(&64323u32.to_le_bytes());
        data[79..83].copy_from_slice(&2071332448u32.to_le_bytes());
        let (s2c, pkt) = packet(11, &data);
        let out = extract(&s2c, &[pkt]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].owner, 2071332448);
        assert!(out[0].name.is_empty());
    }
}
