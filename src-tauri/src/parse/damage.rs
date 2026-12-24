//! Урон: маркеры `22 18 17 78 00` (120) и `22 1d 1c 8f 00` (143) в s2c.
//!
//! 0x78: атакующий (+5), цель-WID (+9), урон (+13), без ID навыка.
//! 0x8f: атакующий (+5), цель-WID (+9), навык u32 (+13), урон (+17).
//! Все числа little-endian. Цель — runtime-WID; имя появится со снимком клиента.
//! В хвосте после урона у 0x78 9 байт, у 0x8f — 10:
//! `+4` флаг, `+5` дополнительный признак (`0x10` — дополнительный удар,
//! в том числе перенос «Смертельной связи»), `+8` вариант урона
//! (у перенесённого удара совпадает с вариантом входящего удара).

use super::frame::Pkt;

const AUTO_HIT: [u8; 5] = [0x22, 0x18, 0x17, 0x78, 0x00];
const SKILL_HIT: [u8; 5] = [0x22, 0x1d, 0x1c, 0x8f, 0x00];

#[derive(Clone, Debug)]
pub struct Hit {
    pub offset: usize,
    pub time: Option<f64>,
    pub attacker: Option<u32>,
    pub target: u32,
    pub packet_target: u32,
    pub skill: u32,
    pub damage: u32,
    pub flag: u8,
    pub extra: u8,
    pub variant: u8,
    pub direction: i32,
    pub packet: u32,
    /// Владелец призыва/питомца — WID игрока из команды 16, если найден.
    pub owner: Option<u32>,
}

fn read_u32(b: &[u8], p: usize) -> u32 {
    if p + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

fn read_u16(b: &[u8], p: usize) -> u16 {
    if p + 2 > b.len() {
        return 0;
    }
    u16::from_le_bytes([b[p], b[p + 1]])
}

fn find_all(b: &[u8], needle: &[u8]) -> Vec<usize> {
    let mut out = Vec::new();
    let mut p = 0usize;
    while p + needle.len() <= b.len() {
        if b[p..p + needle.len()] == *needle {
            out.push(p);
            p += needle.len();
        } else {
            p += 1;
        }
    }
    out
}

pub fn extract(s2c: &[u8], packets: &[Pkt]) -> Vec<Hit> {
    // Для поиска пакета по смещению достаточно верхнеуровневых пакетов:
    // контейнер 0 содержит вложенные байты целиком.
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
    for (marker, with_skill) in [(AUTO_HIT, false), (SKILL_HIT, true)] {
        for k in find_all(s2c, &marker) {
            let need = if with_skill { 31 } else { 26 };
            if k + need > s2c.len() {
                continue;
            }
            let Some(packet) = packet_for(k) else { continue };
            // Старший бит атакующего — флаг события, а не часть ID.
            let attacker = read_u32(s2c, k + 5) & 0x7FFF_FFFF;
            let target = read_u32(s2c, k + 9);
            let (skill, damage, flag, extra, variant) = if with_skill {
                (
                    read_u16(s2c, k + 13) as u32,
                    read_u32(s2c, k + 17),
                    s2c[k + 25],
                    s2c[k + 26],
                    s2c[k + 29],
                )
            } else {
                (
                    0,
                    read_u32(s2c, k + 13),
                    s2c[k + 21],
                    s2c[k + 22],
                    s2c[k + 25],
                )
            };
            if attacker == 0 || damage == 0 {
                continue;
            }
            out.push(Hit {
                offset: k,
                time: packet.ts,
                attacker: Some(attacker),
                target,
                packet_target: target,
                skill,
                damage,
                flag,
                extra,
                variant,
                // Направление требует привязки WID к игроку; без снимка — 2.
                direction: 2,
                packet: packet.opcode,
                owner: None,
            });
        }
    }
    out.sort_by_key(|h| h.offset);
    out
}

/// Урон, который сервер присылает «скриптом» отдельной командой 603.
///
/// Формат payload совпадает с 602: `источник WID`, `цель WID`, `значение`,
/// `0`, `навык`. Значение — нанесённый урон (DoT/скриптовые удары, машины,
/// башни и т.п.). Такие удары не приходят маркерами 0x78/0x8f и раньше
/// терялись; помечаем их `packet = 603`.
pub fn extract_script(s2c: &[u8], packets: &[Pkt]) -> Vec<Hit> {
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
        if cmd != 603 {
            continue;
        }
        let source = read_u32(payload, 2);
        let target = read_u32(payload, 6);
        let amount = read_u32(payload, 10);
        let skill = read_u32(payload, 18);
        if source == 0 || source == u32::MAX || target == 0 || target == u32::MAX || amount == 0 {
            continue;
        }
        out.push(Hit {
            offset: p.offset,
            time: p.ts,
            attacker: Some(source & 0x7FFF_FFFF),
            target,
            packet_target: target,
            skill,
            damage: amount,
            flag: 0,
            extra: 0,
            variant: 0,
            direction: 2,
            packet: 603,
            owner: None,
        });
    }
    out.sort_by_key(|h| h.offset);
    out
}

/// Все удары потока: обычные маркеры 0x78/0x8f и скриптовые 603.
pub fn extract_all(s2c: &[u8], packets: &[Pkt]) -> Vec<Hit> {
    let mut out = extract(s2c, packets);
    out.extend(extract_script(s2c, packets));
    out.sort_by_key(|h| h.offset);
    out
}

fn cmd34_payload<'a>(body: &'a [u8]) -> Option<(u16, &'a [u8])> {
    let (plen, pos) = pwcap::protocol::read_cuint(body, 0)?;
    let plen = plen as usize;
    if plen < 2 || pos.checked_add(plen)? > body.len() {
        return None;
    }
    let payload = &body[pos..pos + plen];
    Some((u16::from_le_bytes([payload[0], payload[1]]), &payload[2..]))
}

/// Урон, который сервер присылает только наблюдателю:
/// `cmd 142` — наблюдатель бил цель (`target, skill, damage`),
/// `cmd 144` — цель била наблюдателя (`attacker, skill, damage`).
///
/// Возвращает обычные `Hit`: для 142 атакующий — наблюдатель, для 144 цель —
/// наблюдатель; `direction` = 0/1, `packet` = 142/144.
pub fn extract_observer(s2c: &[u8], packets: &[Pkt], observer: u32) -> Vec<Hit> {
    if observer == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for p in packets {
        if p.opcode != 34 || p.len < 6 {
            continue;
        }
        let Some(body) = s2c.get(p.body..p.body + p.len) else {
            continue;
        };
        let Some((cmd, data)) = cmd34_payload(body) else {
            continue;
        };
        if cmd != 142 && cmd != 144 {
            continue;
        }
        if data.len() < 12 {
            continue;
        }
        let other = read_u32(data, 0);
        let skill = read_u32(data, 4);
        let damage = read_u32(data, 8);
        if other == 0 || damage == 0 {
            continue;
        }
        let (attacker, target, direction) = if cmd == 142 {
            (observer, other, 0)
        } else {
            (other, observer, 1)
        };
        if attacker == 0 || target == 0 {
            continue;
        }
        out.push(Hit {
            offset: p.offset,
            time: p.ts,
            attacker: Some(attacker),
            target,
            packet_target: target,
            skill,
            damage,
            flag: 0,
            extra: 0,
            variant: 0,
            direction,
            packet: cmd as u32,
            owner: None,
        });
    }
    out.sort_by_key(|h| h.offset);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_hit_layout() {
        let mut b = Vec::new();
        b.extend_from_slice(&AUTO_HIT);
        b.extend_from_slice(&0x7c28ca50u32.to_le_bytes());
        b.extend_from_slice(&0x87f0438eu32.to_le_bytes());
        b.extend_from_slice(&100000u32.to_le_bytes());
        let h = extract(&b, &[]);
        assert!(h.is_empty(), "без пакета маркер не считается");
    }

    #[test]
    fn reads_damage_tail_fields() {
        // 0x78: 9 байт после урона, перенесённый удар — extra=0x10.
        let mut auto = Vec::new();
        auto.extend_from_slice(&AUTO_HIT);
        auto.extend_from_slice(&0x7c28ca50u32.to_le_bytes());
        auto.extend_from_slice(&0x87f0438eu32.to_le_bytes());
        auto.extend_from_slice(&30421u32.to_le_bytes());
        auto.extend_from_slice(&[0, 0, 0, 0, 0, 0x10, 0, 0, 0x14]);
        let len = auto.len() as u32;
        let pkt = Pkt {
            offset: 0,
            opcode: 0,
            body: 0,
            len: len as usize,
            ts: Some(1.5),
            depth: 0,
        };
        let hits = extract(&auto, &[pkt]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].damage, 30421);
        assert_eq!(hits[0].flag, 0);
        assert_eq!(hits[0].extra, 0x10);
        assert_eq!(hits[0].variant, 0x14);

        // 0x8f: 10 байт после урона, вариант входящего удара.
        let mut skill = Vec::new();
        skill.extend_from_slice(&SKILL_HIT);
        skill.extend_from_slice(&0x7c28ca50u32.to_le_bytes());
        skill.extend_from_slice(&0x87f0438eu32.to_le_bytes());
        skill.extend_from_slice(&6067u32.to_le_bytes());
        skill.extend_from_slice(&5213u32.to_le_bytes());
        skill.extend_from_slice(&[0, 0, 0, 0, 0, 8, 0, 0, 0x14, 0]);
        let len = skill.len() as u32;
        let pkt = Pkt {
            offset: 0,
            opcode: 0,
            body: 0,
            len: len as usize,
            ts: Some(2.5),
            depth: 0,
        };
        let hits = extract(&skill, &[pkt]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].skill, 6067);
        assert_eq!(hits[0].damage, 5213);
        assert_eq!(hits[0].flag, 0);
        assert_eq!(hits[0].extra, 8);
        assert_eq!(hits[0].variant, 0x14);
    }

    fn observer_packet(cmd: u16, other: u32, skill: u32, damage: u32) -> (Vec<u8>, Pkt) {
        let mut payload = Vec::new();
        payload.extend_from_slice(&cmd.to_le_bytes());
        payload.extend_from_slice(&other.to_le_bytes());
        payload.extend_from_slice(&skill.to_le_bytes());
        payload.extend_from_slice(&damage.to_le_bytes());
        let mut body = Vec::new();
        pwcap::protocol::write_cuint(payload.len() as u32, &mut body);
        body.extend_from_slice(&payload);
        let len = body.len();
        (
            body,
            Pkt {
                offset: 0,
                opcode: 34,
                body: 0,
                len,
                ts: Some(1.5),
                depth: 1,
            },
        )
    }

    #[test]
    fn script_damage_603() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&603u16.to_le_bytes());
        payload.extend_from_slice(&0x27f00001u32.to_le_bytes());
        payload.extend_from_slice(&0x7c000002u32.to_le_bytes());
        payload.extend_from_slice(&1500u32.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        payload.extend_from_slice(&3731u32.to_le_bytes());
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
            ts: Some(3.5),
            depth: 1,
        };
        let hits = extract_all(&s2c, &[pkt]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].packet, 603);
        assert_eq!(hits[0].attacker, Some(0x27f00001));
        assert_eq!(hits[0].target, 0x7c000002);
        assert_eq!(hits[0].skill, 3731);
        assert_eq!(hits[0].damage, 1500);
    }

    #[test]
    fn observer_commands_142_144() {
        let (buf, pkt) = observer_packet(142, 207, 7933, 1500);
        let h = extract_observer(&buf, &[pkt], 500);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].attacker, Some(500));
        assert_eq!(h[0].target, 207);
        assert_eq!(h[0].damage, 1500);
        assert_eq!(h[0].direction, 0);

        let (buf, pkt) = observer_packet(144, 207, 5009, 250);
        let h = extract_observer(&buf, &[pkt], 500);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].attacker, Some(207));
        assert_eq!(h[0].target, 500);
        assert_eq!(h[0].skill, 5009);
        assert_eq!(h[0].damage, 250);
        assert_eq!(h[0].direction, 1);
    }
}
