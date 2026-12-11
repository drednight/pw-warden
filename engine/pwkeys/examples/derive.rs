//! Вывести ключи из pcap: `cargo run --example derive -- запись.pcap`.
use std::path::Path;

fn main() {
    for path in std::env::args().skip(1) {
        let keys = pwkeys::derive(Path::new(&path));
        println!("# {path}");
        for k in keys {
            println!(
                "conn={}|kc={}|ks={}",
                k.conn,
                pwkeys::hex(&k.kc),
                pwkeys::hex(&k.ks)
            );
        }
    }
}
