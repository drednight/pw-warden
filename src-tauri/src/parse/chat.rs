//! Чат: пакеты 133, 4803 и 80.
//!
//! Длины строк внутри тела — `cuint`, текст — UTF-16LE. У 133 есть ник
//! автора; у 4803/80 проверенного ника нет.

use super::frame::Pkt;

pub const T_PLAYER: u32 = 133;
pub const T_SHORT: u32 = 4803;
pub const T_SYSTEM: u32 = 80;

#[derive(Clone, Debug)]
pub struct ChatLine {
    pub kind: u32,
    pub offset: usize,
    pub channel: u32,
    pub emotion: u32,
    pub author_id: Option<u32>,
    pub author: String,
    pub text: String,
    pub ts: Option<f64>,
}

pub fn kind_name(kind: u32) -> &'static str {
    match kind {
        T_PLAYER => "реплика игрока",
        T_SHORT => "короткая реплика",
        T_SYSTEM => "системное сообщение",
        _ => "сообщение",
    }
}

fn decode_utf16(b: &[u8]) -> Option<String> {
    if b.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = b
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let text = String::from_utf16_lossy(&units);
    Some(text.trim_end_matches('\u{0}').to_string())
}

/// Прочитать строку: `cuint` длины, затем UTF-16LE.
fn string_at(body: &[u8], at: usize) -> Option<(String, usize)> {
    let (len, pos) = pwcap::protocol::read_cuint(body, at)?;
    let len = len as usize;
    if len == 0 {
        return None;
    }
    let end = pos.checked_add(len)?;
    if end > body.len() {
        return None;
    }
    let text = decode_utf16(&body[pos..end])?;
    Some((text, end))
}

pub fn parse_body(kind: u32, body: &[u8], offset: usize, ts: Option<f64>) -> Option<ChatLine> {
    if body.len() < 8 {
        return None;
    }
    let channel = body[0] as u32;
    let emotion = body[1] as u32;
    match kind {
        T_PLAYER => {
            let author_id = u32::from_be_bytes([body[2], body[3], body[4], body[5]]);
            let (author, after) = string_at(body, 6)?;
            if author.trim().is_empty() {
                return None;
            }
            let (text, _) = string_at(body, after)?;
            if text.trim().is_empty() {
                return None;
            }
            Some(ChatLine {
                kind,
                offset,
                channel,
                emotion,
                author_id: (author_id > 0).then_some(author_id),
                author,
                text,
                ts,
            })
        }
        T_SHORT => {
            let author_id = u32::from_be_bytes([body[2], body[3], body[4], body[5]]);
            let (text, _) = string_at(body, 6)?;
            if text.trim().is_empty() {
                return None;
            }
            Some(ChatLine {
                kind,
                offset,
                channel,
                emotion,
                author_id: (author_id > 0).then_some(author_id),
                author: String::new(),
                text,
                ts,
            })
        }
        T_SYSTEM => {
            let (text, _) = string_at(body, 6)?;
            if text.trim().is_empty() {
                return None;
            }
            Some(ChatLine {
                kind,
                offset,
                channel,
                emotion,
                author_id: None,
                author: String::new(),
                text,
                ts,
            })
        }
        _ => None,
    }
}

pub fn extract(buf: &[u8], packets: &[Pkt]) -> Vec<ChatLine> {
    let mut out = Vec::new();
    for p in packets {
        if !matches!(p.opcode, T_PLAYER | T_SHORT | T_SYSTEM) {
            continue;
        }
        let body = &buf[p.body..p.body + p.len];
        if let Some(line) = parse_body(p.opcode, body, p.offset, p.ts) {
            out.push(line);
        }
    }
    out.sort_by(|a, b| {
        a.ts.partial_cmp(&b.ts)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.offset.cmp(&b.offset))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(channel: u8, emotion: u8, author: &str, text: &str) -> Vec<u8> {
        let mut b = vec![channel, emotion, 0, 0, 0, 0];
        let a: Vec<u16> = author.encode_utf16().collect();
        b.extend_from_slice(&((a.len() * 2) as u8).to_be_bytes());
        for u in a {
            b.extend_from_slice(&u.to_le_bytes());
        }
        let t: Vec<u16> = text.encode_utf16().collect();
        b.extend_from_slice(&((t.len() * 2) as u8).to_be_bytes());
        for u in t {
            b.extend_from_slice(&u.to_le_bytes());
        }
        b
    }

    #[test]
    fn parses_player_line() {
        let b = body(1, 0, "Тест", "привет");
        let line = parse_body(T_PLAYER, &b, 10, Some(1.5)).unwrap();
        assert_eq!(line.channel, 1);
        assert_eq!(line.author, "Тест");
        assert_eq!(line.text, "привет");
        assert_eq!(line.offset, 10);
    }
}
