//! Снимок состояния движка: продолжение расшифровки с середины pcap.
//!
//! Формат двоичный, little-endian, без внешних crates. В снимок входит всё,
//! что нужно, чтобы после перезапуска приложения дочитать поток с того же
//! места: TCP-сборка, состояние RC4/MPPC, недособранные кадры и счётчики.
//! Ключи не сохраняются: при восстановлении они снова берутся из keys.txt.

use std::collections::HashMap;

use crate::crypto::{MppcDecoder, Rc4};
use crate::engine::{Dir, Direction, Engine, Session, State};
use crate::keys::KeyStore;
use crate::net::{conn_str, ConnKey};
use crate::stream::Reassembler;

const MAGIC: &[u8; 8] = b"PWSNAP1\0";

struct W {
    out: Vec<u8>,
}

impl W {
    fn new() -> Self {
        W { out: Vec::new() }
    }

    fn raw(&mut self, b: &[u8]) {
        self.out.extend_from_slice(b);
    }
    fn u8(&mut self, v: u8) {
        self.out.push(v);
    }
    fn u16(&mut self, v: u16) {
        self.out.extend_from_slice(&v.to_le_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.out.extend_from_slice(&v.to_le_bytes());
    }
    fn u64(&mut self, v: u64) {
        self.out.extend_from_slice(&v.to_le_bytes());
    }
    fn f64(&mut self, v: f64) {
        self.out.extend_from_slice(&v.to_le_bytes());
    }
    fn bytes(&mut self, b: &[u8]) {
        self.u32(b.len() as u32);
        self.raw(b);
    }
    fn opt_u32(&mut self, v: Option<u32>) {
        match v {
            Some(x) => {
                self.u8(1);
                self.u32(x);
            }
            None => self.u8(0),
        }
    }
    fn opt_usize(&mut self, v: Option<usize>) {
        match v {
            Some(x) => {
                self.u8(1);
                self.u64(x as u64);
            }
            None => self.u8(0),
        }
    }
}

struct R<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> R<'a> {
    fn new(b: &'a [u8]) -> Self {
        R { b, p: 0 }
    }

    fn left(&self) -> usize {
        self.b.len().saturating_sub(self.p)
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        if n > self.left() {
            return Err("снимок состояния обрезан".into());
        }
        let s = &self.b[self.p..self.p + n];
        self.p += n;
        Ok(s)
    }

    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, String> {
        let s = self.take(2)?;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    }
    fn u32(&mut self) -> Result<u32, String> {
        let s = self.take(4)?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn u64(&mut self) -> Result<u64, String> {
        let s = self.take(8)?;
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        Ok(u64::from_le_bytes(a))
    }
    fn f64(&mut self) -> Result<f64, String> {
        Ok(f64::from_bits(self.u64()?))
    }
    fn bytes(&mut self) -> Result<Vec<u8>, String> {
        let n = self.u32()? as usize;
        Ok(self.take(n)?.to_vec())
    }
    fn opt_u32(&mut self) -> Result<Option<u32>, String> {
        Ok(match self.u8()? {
            0 => None,
            _ => Some(self.u32()?),
        })
    }
    fn opt_usize(&mut self) -> Result<Option<usize>, String> {
        Ok(match self.u8()? {
            0 => None,
            _ => Some(self.u64()? as usize),
        })
    }
}

fn state_code(s: State) -> u8 {
    match s {
        State::Wait => 0,
        State::Run => 1,
        State::Broken => 2,
        State::Undetected => 3,
        State::Desync => 4,
    }
}

fn state_from(code: u8) -> State {
    match code {
        1 => State::Run,
        2 => State::Broken,
        3 => State::Undetected,
        4 => State::Desync,
        _ => State::Wait,
    }
}

fn encode_conn(w: &mut W, c: &ConnKey) {
    w.raw(&c.server_ip);
    w.u16(c.server_port);
    w.raw(&c.client_ip);
    w.u16(c.client_port);
}

fn decode_conn(r: &mut R) -> Result<ConnKey, String> {
    let mut server_ip = [0u8; 4];
    server_ip.copy_from_slice(r.take(4)?);
    let server_port = r.u16()?;
    let mut client_ip = [0u8; 4];
    client_ip.copy_from_slice(r.take(4)?);
    let client_port = r.u16()?;
    Ok(ConnKey {
        server_ip,
        server_port,
        client_ip,
        client_port,
    })
}

fn encode_reasm(w: &mut W, r: &Reassembler) {
    w.opt_u32(r.next);
    let mut pending: Vec<(&u32, &Vec<u8>)> = r.pending.iter().collect();
    pending.sort_by_key(|(seq, _)| **seq);
    w.u32(pending.len() as u32);
    for (seq, data) in pending {
        w.u32(*seq);
        w.bytes(data);
    }
    w.u64(r.pending_bytes as u64);
    w.u64(r.max_pending as u64);
    w.u64(r.lost);
    w.opt_u32(r.isn);
    w.opt_u32(r.first_seq);
}

fn decode_reasm(r: &mut R) -> Result<Reassembler, String> {
    let mut re = Reassembler::new();
    re.next = r.opt_u32()?;
    let n = r.u32()? as usize;
    for _ in 0..n {
        let seq = r.u32()?;
        let data = r.bytes()?;
        re.pending_bytes += data.len();
        re.pending.insert(seq, data);
    }
    re.pending_bytes = r.u64()? as usize;
    re.max_pending = r.u64()? as usize;
    re.lost = r.u64()?;
    re.isn = r.opt_u32()?;
    re.first_seq = r.opt_u32()?;
    Ok(re)
}

fn encode_dir(w: &mut W, d: &Direction) {
    w.u8(state_code(d.state));
    w.opt_usize(d.plain_override);
    w.u64(d.index);
    w.u64(d.bytes_raw);
    w.u64(d.bytes_dec);
    encode_reasm(w, &d.reasm);
    w.bytes(&d.raw);
    match &d.rc4 {
        Some(c) => {
            w.u8(1);
            w.raw(&c.s);
            w.u8(c.i);
            w.u8(c.j);
        }
        None => w.u8(0),
    }
    match &d.mppc {
        Some(m) => {
            w.u8(1);
            w.bytes(&m.buf);
            w.u64(m.pos as u64);
            w.bytes(&m.hist);
        }
        None => w.u8(0),
    }
    w.bytes(&d.pbuf);
}

fn decode_dir(r: &mut R, name: Dir) -> Result<Direction, String> {
    let mut d = Direction::new(name, None);
    d.state = state_from(r.u8()?);
    d.plain_override = r.opt_usize()?;
    d.index = r.u64()?;
    d.bytes_raw = r.u64()?;
    d.bytes_dec = r.u64()?;
    d.reasm = decode_reasm(r)?;
    d.raw = r.bytes()?;
    d.rc4 = match r.u8()? {
        0 => None,
        _ => {
            let mut s = [0u8; 256];
            s.copy_from_slice(r.take(256)?);
            let i = r.u8()?;
            let j = r.u8()?;
            Some(Rc4 { s, i, j })
        }
    };
    d.mppc = match r.u8()? {
        0 => None,
        _ => {
            let buf = r.bytes()?;
            let pos = r.u64()? as usize;
            let hist = r.bytes()?;
            Some(MppcDecoder { buf, pos, hist })
        }
    };
    d.pbuf = r.bytes()?;
    Ok(d)
}

fn encode_session(w: &mut W, s: &Session) {
    encode_conn(w, &s.conn);
    w.f64(s.t_first);
    w.opt_u32(s.fin[0]);
    w.opt_u32(s.fin[1]);
    let mut opcodes: Vec<((Dir, u32), u64)> = s.opcodes.iter().map(|(k, v)| (*k, *v)).collect();
    opcodes.sort();
    w.u32(opcodes.len() as u32);
    for ((dir, op), n) in opcodes {
        w.u8(if dir == Dir::C2S { 0 } else { 1 });
        w.u32(op);
        w.u64(n);
    }
    encode_dir(w, &s.c2s);
    encode_dir(w, &s.s2c);
}

fn decode_session(r: &mut R) -> Result<(ConnKey, Session), String> {
    let conn = decode_conn(r)?;
    let t_first = r.f64()?;
    let mut s = Session::new(conn, t_first, [None, None]);
    s.fin = [r.opt_u32()?, r.opt_u32()?];
    let n = r.u32()? as usize;
    for _ in 0..n {
        let dir = if r.u8()? == 0 { Dir::C2S } else { Dir::S2C };
        let op = r.u32()?;
        let count = r.u64()?;
        s.opcodes.insert((dir, op), count);
    }
    s.c2s = decode_dir(r, Dir::C2S)?;
    s.s2c = decode_dir(r, Dir::S2C)?;
    Ok((conn, s))
}

/// Состояние движка в двоичный снимок.
pub(crate) fn encode(e: &Engine) -> Vec<u8> {
    let mut w = W::new();
    w.raw(MAGIC);
    w.u16(e.server_port);
    w.opt_usize(e.plain_override[0]);
    w.opt_usize(e.plain_override[1]);
    let mut sessions: Vec<&Session> = e.sessions.values().collect();
    sessions.sort_by_key(|s| conn_str(&s.conn));
    w.u32(sessions.len() as u32);
    for s in sessions {
        encode_session(&mut w, s);
    }
    let mut closed: Vec<&ConnKey> = e.closed.iter().collect();
    closed.sort_by_key(|c| conn_str(c));
    w.u32(closed.len() as u32);
    for c in closed {
        encode_conn(&mut w, c);
    }
    w.out
}

/// Восстановить движок из снимка; ключи снова читаются из keys.txt.
pub(crate) fn decode(data: &[u8], keystore: Option<KeyStore>) -> Result<Engine, String> {
    let mut r = R::new(data);
    if r.take(MAGIC.len())? != MAGIC {
        return Err("это не снимок состояния pwcap".into());
    }
    let server_port = r.u16()?;
    let mut e = Engine::new(keystore, server_port);
    e.plain_override = [r.opt_usize()?, r.opt_usize()?];
    let n = r.u32()? as usize;
    if n > r.left() {
        return Err("снимок состояния обрезан".into());
    }
    e.sessions = HashMap::with_capacity(n);
    for _ in 0..n {
        let (conn, s) = decode_session(&mut r)?;
        e.sessions.insert(conn, s);
    }
    let closed = r.u32()? as usize;
    for _ in 0..closed {
        e.closed.insert(decode_conn(&mut r)?);
    }
    Ok(e)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::Packet;
    use crate::keys::KeyStore;
    use crate::net::Segment;
    use crate::protocol::write_cuint;
    use crate::sinks::Sink;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<String>>>);

    impl Log {
        fn rows(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    impl Sink for Log {
        fn on_event(&mut self, _c: &ConnKey, text: &str) {
            self.0.lock().unwrap().push(format!("event:{text}"));
        }
        fn on_stream(&mut self, _c: &ConnKey, name: &str, data: &[u8]) {
            self.0
                .lock()
                .unwrap()
                .push(format!("stream:{name}:{}", hex(data)));
        }
        fn on_packet(&mut self, _c: &ConnKey, p: &Packet) {
            self.0.lock().unwrap().push(format!(
                "packet:{}:{}:{}",
                p.opcode,
                p.index,
                hex(&p.payload)
            ));
        }
    }

    fn keys() -> KeyStore {
        let mut k = KeyStore::new(None);
        k.add_line("conn=1.2.3.4:29000-5.6.7.8:40000|kc=01020304|ks=05060708");
        k
    }

    fn frame(op: u32, body: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        write_cuint(op, &mut v);
        write_cuint(body.len() as u32, &mut v);
        v.extend_from_slice(body);
        v
    }

    /// Сегмент клиента (C2S): порт сервера в dst.
    fn from_client(seq: u32, payload: &[u8]) -> Segment {
        Segment {
            ts: 1.0,
            src: [5, 6, 7, 8],
            sport: 40000,
            dst: [1, 2, 3, 4],
            dport: 29000,
            seq,
            ack: 0,
            flags: 0,
            payload: payload.to_vec(),
        }
    }

    /// Сегмент сервера (S2C): порт сервера в sport.
    fn from_server(seq: u32, payload: &[u8]) -> Segment {
        Segment {
            ts: 2.0,
            src: [1, 2, 3, 4],
            sport: 29000,
            dst: [5, 6, 7, 8],
            dport: 40000,
            seq,
            ack: 0,
            flags: 0,
            payload: payload.to_vec(),
        }
    }

    fn engine() -> Engine {
        let mut e = Engine::new(Some(keys()), 29000);
        e.set_plain_override(Some(0), Some(0));
        e
    }

    fn feed(e: &mut Engine, segs: &[Segment]) {
        for s in segs {
            e.feed_segment(s);
            e.poll();
        }
    }

    #[test]
    fn snapshot_resumes_streams_exactly() {
        let f1 = frame(92, b"abcdef");
        let f2 = frame(34, b"ghij");
        let f3 = frame(108, b"klm");
        let g1 = frame(92, b"zzzz");
        let g2 = frame(34, b"yy");

        let c1: Vec<u8> = [f1.clone(), f2[..3].to_vec()].concat();
        let c2 = f2[3..].to_vec();
        let first = vec![
            from_client(1000, &c1),
            from_server(5000, &g1[..4]),
            // Приходит раньше пропущенного куска: ложится в pending TCP-сборки.
            from_client(1000 + c1.len() as u32 + c2.len() as u32, &f3),
        ];
        let second = vec![
            from_client(1000 + c1.len() as u32, &c2),
            from_server(5004, &[g1[4..].to_vec(), g2].concat()),
        ];

        let mut all = engine();
        let all_log = Log::default();
        all.add_sink(Box::new(all_log.clone()));
        let mut all_segs = first.clone();
        all_segs.extend(second.clone());
        feed(&mut all, &all_segs);

        let mut a = engine();
        let a_log = Log::default();
        a.add_sink(Box::new(a_log.clone()));
        feed(&mut a, &first);
        let snap = a.snapshot();

        let mut b = Engine::restore(&snap, Some(keys())).expect("снимок должен читаться");
        let b_log = Log::default();
        b.add_sink(Box::new(b_log.clone()));
        feed(&mut b, &second);

        let mut resumed = a_log.rows();
        resumed.extend(b_log.rows());
        assert_eq!(resumed, all_log.rows());
    }

    #[test]
    fn snapshot_rejects_garbage() {
        assert!(Engine::restore(b"not a snapshot", None).is_err());
        let snap = engine().snapshot();
        assert!(Engine::restore(&snap[..snap.len() - 3], None).is_err());
    }
}
