//! Проверка перебора сдвига ключевого потока на настоящей записи.
//!
//! Тест пропускается, когда не заданы PW_PCAP и PW_KEYS. Запускать в release:
//! `cargo test --release --test recover_scan -- --nocapture`.

use std::collections::BTreeMap;

use pwcap::{
    crypto::Rc4,
    net::{self, ConnKey},
    protocol,
    stream::Reassembler,
    KeyStore,
};

const PORT: u16 = 29000;
const PROBE: usize = 64;
const CONFIRM: usize = 8192;
const MAX_SKIP: usize = 200_000;

#[test]
fn finds_keystream_shift() {
    let (Ok(pcap), Ok(keys)) = (std::env::var("PW_PCAP"), std::env::var("PW_KEYS")) else {
        return;
    };
    let mut rd = pwcap::pcapio::PcapReader::open(&pcap).unwrap();
    let lt = rd.linktype;
    let mut streams: BTreeMap<String, (Reassembler, Vec<u8>)> = BTreeMap::new();
    while let Some((ts, data)) = rd.next_packet().unwrap() {
        let Some(seg) = net::parse_frame(&data, lt, ts) else { continue };
        if seg.sport != PORT && seg.dport != PORT {
            continue;
        }
        let server_first = seg.sport == PORT;
        let conn = if server_first {
            ConnKey { server_ip: seg.src, server_port: seg.sport, client_ip: seg.dst, client_port: seg.dport }
        } else {
            ConnKey { server_ip: seg.dst, server_port: seg.dport, client_ip: seg.src, client_port: seg.sport }
        };
        let e = streams
            .entry(net::conn_str(&conn))
            .or_insert_with(|| (Reassembler::new(), Vec::new()));
        if server_first {
            let (out, _) = e.0.add(seg.seq, &seg.payload, false);
            e.1.extend_from_slice(&out);
        }
    }
    let store = KeyStore::new(Some(&keys));
    let mut found: Option<(String, usize, usize)> = None;
    'outer: for (conn, (_re, stream)) in &streams {
        if stream.len() < CONFIRM * 2 {
            continue;
        }
        let max = (stream.len() - CONFIRM).min(MAX_SKIP);
        for entry in &store.entries {
            if entry.ks.len() != 16 {
                continue;
            }
            let mut ks = vec![0u8; max + CONFIRM];
            Rc4::new(&entry.ks).crypt(&mut ks);
            for skip in 0..=max {
                let probe: Vec<u8> = stream[skip..skip + PROBE]
                    .iter().zip(&ks[skip..skip + PROBE]).map(|(a, b)| a ^ b).collect();
                if protocol::looks_like_packets(&probe).is_none() {
                    continue;
                }
                let long: Vec<u8> = stream[skip..skip + CONFIRM]
                    .iter().zip(&ks[skip..skip + CONFIRM]).map(|(a, b)| a ^ b).collect();
                if let Some(chain) = protocol::looks_like_packets(&long) {
                    found = Some((conn.clone(), skip, chain));
                    break 'outer;
                }
            }
        }
    }
    println!("найдено: {:?}", found);
    assert!(found.is_some(), "сдвиг ключевого потока не найден");
}
