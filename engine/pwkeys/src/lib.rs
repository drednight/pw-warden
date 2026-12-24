//! Вывод ключей сессии из рукопожатия в pcap.
//!
//! Клиент шлёт `03 <len> <ident> <resp>`, сервер — `01 <hello>` и
//! `02 12 10 <srand>`. Ключи:
//!   key_c = HMAC-MD5(ident, resp || srand)
//!   key_s = HMAC-MD5(ident, resp || crand)
//! где `crand` — первые 16 байт расшифрованного клиентского потока после
//! рукопожатия (начало `02 12 10`).

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use pwcap::crypto::Rc4;
use pwcap::net::{parse_frame, ConnKey, Segment};
use pwcap::stream::Reassembler;

#[derive(Debug)]
pub struct DerivedKey {
    pub conn: String,
    pub kc: [u8; 16],
    pub ks: [u8; 16],
    pub ident: String,
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Собрать ключи сессии из записанного pcap.
pub fn derive(path: &Path) -> Vec<DerivedKey> {
    derive_inner(path, None)
}

/// То же, но читать не больше `max_bytes` трафика.
///
/// Рукопожатие идёт в начале соединений, поэтому для живой записи большого
/// pcap достаточно начала файла: это дешевле, чем каждый раз читать всё.
pub fn derive_limited(path: &Path, max_bytes: u64) -> Vec<DerivedKey> {
    derive_inner(path, Some(max_bytes))
}

fn derive_inner(path: &Path, max_bytes: Option<u64>) -> Vec<DerivedKey> {
    let Ok(mut rd) = PcapInput::open(&path.display().to_string()) else {
        return Vec::new();
    };
    let linktype = rd.linktype();
    let mut sessions: HashMap<([u8; 4], u16, [u8; 4], u16), Session> = HashMap::new();
    let mut read = 0u64;
    while let Ok(Some((ts, data))) = rd.next() {
        read += data.len() as u64;
        if let Some(max) = max_bytes {
            if read > max {
                break;
            }
        }
        let Some(seg) = parse_frame(&data, linktype, ts) else {
            continue;
        };
        let to_server = seg.dport == 29000;
        if !to_server && seg.sport != 29000 {
            continue;
        }
        let conn = if to_server {
            ConnKey {
                server_ip: seg.dst,
                server_port: seg.dport,
                client_ip: seg.src,
                client_port: seg.sport,
            }
        } else {
            ConnKey {
                server_ip: seg.src,
                server_port: seg.sport,
                client_ip: seg.dst,
                client_port: seg.dport,
            }
        };
        let s = sessions
            .entry((
                conn.server_ip,
                conn.server_port,
                conn.client_ip,
                conn.client_port,
            ))
            .or_insert_with(|| Session {
                conn,
                first_ts: ts,
                c2s: Reassembler::new(),
                s2c: Reassembler::new(),
                cli: Vec::new(),
                srv: Vec::new(),
                own: None,
            });
        let (out, _) = if to_server {
            s.c2s.add(seg.seq, &seg.payload, seg.flags & pwcap::net::SYN != 0)
        } else {
            s.s2c.add(seg.seq, &seg.payload, seg.flags & pwcap::net::SYN != 0)
        };
        if to_server {
            extend_capped(&mut s.cli, &out);
        } else {
            extend_capped(&mut s.srv, &out);
        }
    }

    // Ключи, выведенные из рукопожатий: (время соединения, kc, ks).
    // У каждого клиента своя сессия и свой ключ; соединение со своим
    // рукопожатием всегда берёт собственный ключ, а не ключ другого клиента.
    let mut derived: Vec<(f64, [u8; 16], [u8; 16], String)> = Vec::new();
    for s in sessions.values_mut() {
        if let Some((kc, ks, ident)) = derive_one(&s.cli, &s.srv) {
            s.own = Some((kc, ks, ident.clone()));
            derived.push((s.first_ts, kc, ks, ident));
        }
    }
    derived.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Если рукопожатия соединения в записи нет (например, запись началась
    // посреди сессии), ему достаётся последний ключ, выведенный до его начала.
    let mut out: HashMap<String, DerivedKey> = HashMap::new();
    for s in sessions.values() {
        let fallback = derived
            .iter()
            .rev()
            .find(|(t, _, _, _)| *t <= s.first_ts + 0.001)
            .or_else(|| derived.first());
        let (kc, ks, ident) = match (&s.own, fallback) {
            (Some((kc, ks, ident)), _) => (kc, ks, ident),
            (None, Some((_, kc, ks, ident))) => (kc, ks, ident),
            (None, None) => continue,
        };
        out.insert(
            conn_str(&s.conn),
            DerivedKey {
                conn: conn_str(&s.conn),
                kc: *kc,
                ks: *ks,
                ident: ident.clone(),
            },
        );
    }
    let mut keys: Vec<DerivedKey> = out.into_values().collect();
    keys.sort_by(|a, b| a.conn.cmp(&b.conn));
    keys
}

fn conn_str(c: &ConnKey) -> String {
    format!(
        "{}:{}-{}:{}",
        pwcap::net::ip_str(c.server_ip),
        c.server_port,
        pwcap::net::ip_str(c.client_ip),
        c.client_port
    )
}

struct Session {
    conn: ConnKey,
    first_ts: f64,
    c2s: Reassembler,
    s2c: Reassembler,
    cli: Vec<u8>,
    srv: Vec<u8>,
    own: Option<([u8; 16], [u8; 16], String)>,
}

/// Инкрементальный вывод ключей из живого потока сегментов.
///
/// В отличие от `derive`, не перечитывает pcap: держит состояние TCP-сборки
/// и отдаёт ключи сразу, как только в записываемом трафике появилось
/// рукопожатие (или новая сессия после перезахода). Используется живой
/// расшифровкой во время записи.
pub struct LiveDeriver {
    sessions: HashMap<([u8; 4], u16, [u8; 4], u16), Session>,
    /// Собственный ключ соединения, выведенный из его рукопожатия.
    own_keys: HashMap<([u8; 4], u16, [u8; 4], u16), ([u8; 16], [u8; 16], String)>,
    derived: Vec<(f64, [u8; 16], [u8; 16], String)>,
    emitted: HashMap<String, ([u8; 16], [u8; 16])>,
}

impl Default for LiveDeriver {
    fn default() -> Self {
        Self::new()
    }
}

impl LiveDeriver {
    pub fn new() -> Self {
        LiveDeriver {
            sessions: HashMap::new(),
            own_keys: HashMap::new(),
            derived: Vec::new(),
            emitted: HashMap::new(),
        }
    }

    /// Принять один TCP-сегмент; вернуть новые/изменившиеся ключи соединений.
    pub fn feed(&mut self, seg: &Segment) -> Vec<DerivedKey> {
        let to_server = seg.dport == 29000;
        if !to_server && seg.sport != 29000 {
            return Vec::new();
        }
        let conn = if to_server {
            ConnKey {
                server_ip: seg.dst,
                server_port: seg.dport,
                client_ip: seg.src,
                client_port: seg.sport,
            }
        } else {
            ConnKey {
                server_ip: seg.src,
                server_port: seg.sport,
                client_ip: seg.dst,
                client_port: seg.dport,
            }
        };
        let key = (
            conn.server_ip,
            conn.server_port,
            conn.client_ip,
            conn.client_port,
        );
        // Тот же клиентский порт после нового SYN — это новое соединение.
        if let Some(old) = self.sessions.get(&key) {
            let new_syn = to_server && seg.flags & pwcap::net::SYN != 0 && seg.flags & pwcap::net::ACK == 0;
            if new_syn && !old.c2s.same_connection_syn(seg.seq) {
                self.sessions.remove(&key);
                self.own_keys.remove(&key);
            }
        }
        let is_new = !self.sessions.contains_key(&key);
        let s = self.sessions.entry(key).or_insert_with(|| Session {
            conn,
            first_ts: seg.ts,
            c2s: Reassembler::new(),
            s2c: Reassembler::new(),
            cli: Vec::new(),
            srv: Vec::new(),
            own: None,
        });
        let (out, _) = if to_server {
            s.c2s
                .add(seg.seq, &seg.payload, seg.flags & pwcap::net::SYN != 0)
        } else {
            s.s2c
                .add(seg.seq, &seg.payload, seg.flags & pwcap::net::SYN != 0)
        };
        if to_server {
            extend_capped(&mut s.cli, &out);
        } else {
            extend_capped(&mut s.srv, &out);
        }
        let mut changed = false;
        if !self.own_keys.contains_key(&key) {
            if let Some((kc, ks, ident)) = derive_one(&s.cli, &s.srv) {
                self.own_keys.insert(key, (kc, ks, ident.clone()));
                let first_ts = s.first_ts;
                self.derived.push((first_ts, kc, ks, ident));
                self.derived.sort_by(|a, b| a.0.total_cmp(&b.0));
                changed = true;
            }
        }
        if !changed && !is_new {
            return Vec::new();
        }
        let earliest = self.derived.first().map(|d| d.0).unwrap_or(f64::MAX);
        let mut out_keys = Vec::new();
        for (sess_key, sess) in &self.sessions {
            let pick = if let Some((kc, ks, ident)) = self.own_keys.get(sess_key) {
                Some((kc, ks, ident))
            } else if sess.first_ts <= earliest + 0.001 {
                // Соединение старше первого рукопожатия: это вспомогательное
                // соединение того же клиента либо запись началась после входа.
                // Новым соединениям чужой ключ не навязываем — ждём свой.
                self.derived.first().map(|(_, kc, ks, ident)| (kc, ks, ident))
            } else {
                None
            };
            let Some((kc, ks, ident)) = pick else {
                continue;
            };
            let conn_str = conn_str(&sess.conn);
            if let Some((ekc, eks)) = self.emitted.get(&conn_str) {
                if ekc == kc && eks == ks {
                    continue;
                }
            }
            self.emitted.insert(conn_str.clone(), (*kc, *ks));
            out_keys.push(DerivedKey {
                conn: conn_str,
                kc: *kc,
                ks: *ks,
                ident: ident.clone(),
            });
        }
        out_keys
    }
}

/// Для вывода ключей достаточно начала потока (рукопожатие и первый
/// зашифрованный пакет). Не копим весь многогигабайтный поток в памяти —
/// иначе живая проверка ключей на большом pcap съедала бы гигабайты RAM.
const MAX_HANDSHAKE_BYTES: usize = 4096;

fn extend_capped(dst: &mut Vec<u8>, src: &[u8]) {
    if dst.len() >= MAX_HANDSHAKE_BYTES {
        return;
    }
    let take = (MAX_HANDSHAKE_BYTES - dst.len()).min(src.len());
    dst.extend_from_slice(&src[..take]);
}

fn derive_one(cli: &[u8], srv: &[u8]) -> Option<([u8; 16], [u8; 16], String)> {
    let total = login_len(cli)?;
    let l_id = cli[2] as usize;
    let ident = &cli[3..3 + l_id];
    let lrp = 3 + l_id;
    let l_resp = cli[lrp] as usize;
    let resp = &cli[lrp + 1..lrp + 1 + l_resp];
    if total < lrp + 1 + l_resp {
        return None;
    }
    let soff = srand_offset(srv)?;
    let srand = &srv[soff + 3..soff + 19];
    let key_c = hmac_md5(ident, &[resp, srand].concat());
    let prefix = client_plain_prefix(cli);
    if prefix >= cli.len() {
        return None;
    }
    let mut rc = Rc4::new(&key_c);
    let plain = rc.crypt_vec(&cli[prefix..]);
    if plain.len() < 19 || plain[..3] != [0x02, 0x12, 0x10] {
        return None;
    }
    let crand = &plain[3..19];
    let key_s = hmac_md5(ident, &[resp, crand].concat());
    Some((key_c, key_s, String::from_utf8_lossy(ident).into_owned()))
}

/// Длина открытого пакета входа `03 <len> <ident> <resp> ...`.
fn login_len(buf: &[u8]) -> Option<usize> {
    if buf.len() < 8 || buf[0] != 0x03 {
        return None;
    }
    let total = buf[1] as usize + 2;
    if total < 8 || total > buf.len() {
        return None;
    }
    let l_id = buf[2] as usize;
    if l_id == 0 || l_id > 64 || 3 + l_id >= total {
        return None;
    }
    let ident = &buf[3..3 + l_id];
    if !ident.iter().all(|b| (0x20..0x7f).contains(b)) {
        return None;
    }
    let lrp = 3 + l_id;
    let l_resp = buf[lrp] as usize;
    if l_resp == 0 || 4 + l_id + l_resp > total {
        return None;
    }
    if total >= 6 {
        let t = total - 6;
        if buf[t] != 0x00 && buf[t] != 0x02 {
            return None;
        }
        if buf[t + 1..total] != [0x04, 0xff, 0xff, 0xff, 0xff] {
            return None;
        }
    }
    Some(total)
}

/// Приветствие сервера `01 <len> 10 ...`.
fn hello_len(buf: &[u8]) -> Option<usize> {
    if buf.len() < 26 || buf[0] != 0x01 || buf[2] != 0x10 {
        return None;
    }
    let total = buf[1] as usize + 2;
    if total < 26 || total > buf.len() {
        return None;
    }
    if buf[19] != 0x00 || buf[20] != 0x01 || buf[23] != 0x00 {
        return None;
    }
    let mut end = 24;
    while end < total && buf[end] >= 0x20 && buf[end] < 0x7f {
        end += 1;
    }
    if end < 32 {
        return None;
    }
    let terminated = (end + 1 == total && buf[end] == 0x00)
        || (end + 2 == total && buf[end] == 0x00 && buf[end + 1] == 0x00);
    if !terminated {
        return None;
    }
    Some(total)
}

fn srand_offset(buf: &[u8]) -> Option<usize> {
    let base = hello_len(buf).unwrap_or(0);
    if buf.len() >= base + 20 && buf[base] == 0x02 && buf[base + 1] == 0x12 && buf[base + 2] == 0x10
    {
        Some(base)
    } else {
        None
    }
}

fn client_plain_prefix(buf: &[u8]) -> usize {
    if buf.len() >= 3 && buf[0] == 0x84 && buf[1] == 0x51 {
        return 3 + buf[2] as usize;
    }
    if let Some(total) = login_len(buf) {
        return total;
    }
    0
}

/// MD5 (стандартный, без зависимостей).
fn md5(data: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let (mut a0, mut b0, mut c0, mut d0) =
        (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    let bits = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_le_bytes());
    for ch in msg.chunks(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes(ch[i * 4..i * 4 + 4].try_into().unwrap());
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = if i < 16 {
                ((b & c) | (!b & d), i)
            } else if i < 32 {
                ((d & b) | (!d & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | !d), (7 * i) % 16)
            };
            let tmp = d;
            d = c;
            c = b;
            b = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(K[i])
                    .wrapping_add(m[g])
                    .rotate_left(S[i]),
            );
            a = tmp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn hmac_md5(key: &[u8], msg: &[u8]) -> [u8; 16] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..16].copy_from_slice(&md5(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let h = md5(&inner);
    let mut outer = Vec::with_capacity(80);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&h);
    md5(&outer)
}

enum PcapInput {
    Pcap(pwcap::pcapio::PcapReader<std::io::BufReader<std::fs::File>>),
    Ng(pwcap::pcapio::PcapNgReader<std::fs::File>),
}

impl PcapInput {
    fn open(path: &str) -> Result<Self, String> {
        let mut magic = [0u8; 4];
        std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut magic))
            .map_err(|e| format!("{path}: {e}"))?;
        if magic == [0x0a, 0x0d, 0x0d, 0x0a] {
            pwcap::pcapio::PcapNgReader::open(path)
                .map(PcapInput::Ng)
                .map_err(|e| e.to_string())
        } else {
            pwcap::pcapio::PcapReader::open(path)
                .map(PcapInput::Pcap)
                .map_err(|e| e.to_string())
        }
    }

    fn linktype(&self) -> u32 {
        match self {
            PcapInput::Pcap(r) => r.linktype,
            PcapInput::Ng(r) => r.linktype,
        }
    }

    fn next(&mut self) -> std::io::Result<Option<(f64, Vec<u8>)>> {
        match self {
            PcapInput::Pcap(r) => r.next_packet(),
            PcapInput::Ng(r) => r.next_packet(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_abc() {
        assert_eq!(hex(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
    }

    #[test]
    fn live_deriver_does_not_give_previous_client_key_to_new_connection() {
        use pwcap::crypto::Rc4;
        use pwcap::net::{Segment, ACK, SYN};

        fn build_handshake(ident: &[u8], seed: u8) -> (Vec<u8>, Vec<u8>, [u8; 16], [u8; 16]) {
            let mut srv = vec![0u8; 40];
            srv[0] = 0x01;
            srv[1] = (40 - 2) as u8;
            srv[2] = 0x10;
            srv[20] = 0x01;
            srv[24..38].fill(b'A');
            let srand = [seed; 16];
            srv.extend_from_slice(&[0x02, 0x12, 0x10]);
            srv.extend_from_slice(&srand);
            srv.push(0);

            let resp = [seed ^ 0x55; 16];
            let mut cli = vec![0x03, 0, ident.len() as u8];
            cli.extend_from_slice(ident);
            cli.push(resp.len() as u8);
            cli.extend_from_slice(&resp);
            cli.extend_from_slice(&[0x00, 0x04, 0xff, 0xff, 0xff, 0xff]);
            cli[1] = (cli.len() - 2) as u8;
            let login_len = cli.len();
            let kc = hmac_md5(ident, &[resp.as_slice(), srand.as_slice()].concat());
            let crand = [seed ^ 0xaa; 16];
            let mut plain = vec![0x02, 0x12, 0x10];
            plain.extend_from_slice(&crand);
            let encrypted = Rc4::new(&kc).crypt_vec(&plain);
            cli.extend_from_slice(&encrypted);
            let ks = hmac_md5(ident, &[resp.as_slice(), crand.as_slice()].concat());
            assert!(login_len > 8);
            (cli, srv, kc, ks)
        }

        fn seg(port: u16, client: bool, seq: u32, flags: u8, payload: &[u8], ts: f64) -> Segment {
            if client {
                Segment {
                    ts,
                    src: [192, 168, 0, 5],
                    sport: port,
                    dst: [92, 38, 244, 103],
                    dport: 29000,
                    seq,
                    ack: 0,
                    flags,
                    payload: payload.to_vec(),
                }
            } else {
                Segment {
                    ts,
                    src: [92, 38, 244, 103],
                    sport: 29000,
                    dst: [192, 168, 0, 5],
                    dport: port,
                    seq,
                    ack: 0,
                    flags,
                    payload: payload.to_vec(),
                }
            }
        }

        let (cli_a, srv_a, kc_a, ks_a) = build_handshake(b"first-acc", 1);
        let (cli_b, srv_b, kc_b, ks_b) = build_handshake(b"second-acc", 2);
        assert_ne!(kc_a, kc_b);

        let mut deriver = LiveDeriver::new();
        assert!(deriver.feed(&seg(60001, true, 100, SYN, &[], 1.0)).is_empty());
        assert!(deriver.feed(&seg(60001, false, 500, SYN, &[], 1.01)).is_empty());
        assert!(deriver.feed(&seg(60001, true, 101, ACK, &cli_a, 1.1)).is_empty());
        let first = deriver.feed(&seg(60001, false, 501, ACK, &srv_a, 1.2));
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].conn, "92.38.244.103:29000-192.168.0.5:60001");
        assert_eq!(first[0].kc, kc_a);
        assert_eq!(first[0].ks, ks_a);

        // Второй клиент подключился до своего рукопожатия: чужой ключ ему не выдаём.
        let before_b_handshake = deriver.feed(&seg(60002, true, 200, SYN, &[], 2.0));
        assert!(
            before_b_handshake
                .iter()
                .all(|k| k.conn != "92.38.244.103:29000-192.168.0.5:60002"),
            "второму клиенту назначен чужой ключ: {before_b_handshake:?}"
        );
        assert!(deriver.feed(&seg(60002, false, 700, SYN, &[], 2.01)).is_empty());
        assert!(deriver.feed(&seg(60002, true, 201, ACK, &cli_b, 2.1)).is_empty());
        let second = deriver.feed(&seg(60002, false, 701, ACK, &srv_b, 2.2));
        let row = second
            .iter()
            .find(|k| k.conn == "92.38.244.103:29000-192.168.0.5:60002")
            .expect("ключ второго клиента не выведен");
        assert_eq!(row.kc, kc_b);
        assert_eq!(row.ks, ks_b);
        assert_eq!(row.ident, "second-acc");
    }

    #[test]
    fn derives_known_keys() {
        let Ok(path) = std::env::var("PW_REAL_PCAP") else {
            return;
        };
        let keys = derive(Path::new(&path));
        assert!(!keys.is_empty(), "ключи не выведены");
        for k in &keys {
            println!("{} ident={} kc={} ks={}", k.conn, k.ident, hex(&k.kc), hex(&k.ks));
        }
        // Ограничение чтения не должно менять результат, если файл меньше лимита.
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(u64::MAX);
        if size <= 32 * 1024 * 1024 {
            let limited = derive_limited(Path::new(&path), 32 * 1024 * 1024);
            assert_eq!(
                keys.iter().map(|k| (&k.conn, hex(&k.kc))).collect::<Vec<_>>(),
                limited.iter().map(|k| (&k.conn, hex(&k.kc))).collect::<Vec<_>>(),
                "derive_limited отличается при размере {size}"
            );
        }
    }
}
