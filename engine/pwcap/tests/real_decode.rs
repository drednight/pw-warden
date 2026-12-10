//! Расшифровка настоящей записи (если заданы PW_PCAP и PW_KEYS).
//!
//! Тест пропускается, когда переменных нет: пути к записям машинозависимы.

use std::sync::{Arc, Mutex};

use pwcap::{ConnKey, Engine, KeyStore, Packet, Sink};

struct Counter(Arc<Mutex<u64>>);

impl Sink for Counter {
    fn on_packet(&mut self, _conn: &ConnKey, _pkt: &Packet) {
        *self.0.lock().unwrap() += 1;
    }
}

#[test]
fn decodes_real_recording() {
    let (Ok(pcap), Ok(keys)) = (std::env::var("PW_PCAP"), std::env::var("PW_KEYS")) else {
        return;
    };
    let mut rd = pwcap::pcapio::PcapReader::open(&pcap).unwrap();
    let linktype = rd.linktype;
    let mut engine = Engine::new(Some(KeyStore::new(Some(&keys))), 29000);
    let n = Arc::new(Mutex::new(0u64));
    engine.add_sink(Box::new(Counter(n.clone())));
    while let Some((ts, data)) = rd.next_packet().unwrap() {
        if let Some(seg) = pwcap::net::parse_frame(&data, linktype, ts) {
            engine.feed_segment(&seg);
            engine.poll();
        }
    }
    engine.close();
    let n = *n.lock().unwrap();
    println!("расшифровано пакетов: {n}");
    assert!(n > 0, "движок не расшифровал ни одного пакета");
}
