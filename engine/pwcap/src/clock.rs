//! Точное время на старте записи: SNTP (UDP/123) с измерением задержки
//! и общий манифест записи для PW Warden и Recorder.
//!
//! Зачем: таймстампы pcap идут от системных часов ПК. Если часы сбиты,
//! запись «уезжает» относительно реальности, и записи разных людей
//! расходятся при объединении. Якорь точного времени хранит смещение
//! системных часов, чтобы его можно было учесть при импорте, не
//! переписывая сам pcap.

use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Секунды между 1900-01-01 (эпоха NTP) и 1970-01-01 (Unix).
const NTP_UNIX_OFFSET: f64 = 2_208_988_800.0;

/// Якорь времени: системное и истинное время в момент старта записи.
#[derive(Clone, Debug, PartialEq)]
pub struct ClockAnchor {
    /// Системное время, Unix-секунды.
    pub system: f64,
    /// Истинное (серверное) время, Unix-секунды.
    pub true_time: f64,
    /// `true_time - system`.
    pub offset: f64,
    /// Круговая задержка запроса, мс.
    pub rtt_ms: f64,
    /// Откуда взято время: `ntp:<сервер>`.
    pub source: String,
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn ntp_to_unix(secs: u32, frac: u32) -> f64 {
    secs as f64 - NTP_UNIX_OFFSET + frac as f64 / 4_294_967_296.0
}

/// 64-битная NTP-метка (секунды + доля) для Unix-времени.
fn unix_to_ntp(t: f64) -> [u8; 8] {
    let x = t + NTP_UNIX_OFFSET;
    let secs = x.floor();
    let frac = ((x - secs) * 4_294_967_296.0).round().clamp(0.0, 4_294_967_295.0);
    let mut out = [0u8; 8];
    out[..4].copy_from_slice(&(secs as u32).to_be_bytes());
    out[4..].copy_from_slice(&(frac as u32).to_be_bytes());
    out
}

/// Смещение и задержка по четырём меткам SNTP (все — Unix-секунды).
fn anchor_from(t1: f64, t2: f64, t3: f64, t4: f64, source: &str) -> ClockAnchor {
    let offset = ((t2 - t1) + (t3 - t4)) / 2.0;
    let rtt = (t4 - t1) - (t3 - t2);
    ClockAnchor {
        system: t1,
        true_time: t1 + offset,
        offset,
        rtt_ms: rtt * 1000.0,
        source: format!("ntp:{source}"),
    }
}

fn query_one(addr: SocketAddr, timeout_ms: u64) -> Option<ClockAnchor> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(Duration::from_millis(timeout_ms)))
        .ok()?;
    let t1 = now();
    let mut req = [0u8; 48];
    // LI=0, VN=3, mode=3 (клиент).
    req[0] = 0x1B;
    let sent = unix_to_ntp(t1);
    req[40..48].copy_from_slice(&sent);
    sock.send_to(&req, addr).ok()?;
    let mut buf = [0u8; 48];
    let (n, _) = sock.recv_from(&mut buf).ok()?;
    let t4 = now();
    if n < 48 {
        return None;
    }
    let mode = buf[0] & 0x7;
    let stratum = buf[1];
    // Ответ сервера, страта действительная, origin совпадает с нашим transmit.
    if (mode != 4 && mode != 5) || stratum == 0 || stratum > 15 || buf[24..32] != sent {
        return None;
    }
    let t2 = ntp_to_unix(
        u32::from_be_bytes(buf[32..36].try_into().ok()?),
        u32::from_be_bytes(buf[36..40].try_into().ok()?),
    );
    let t3 = ntp_to_unix(
        u32::from_be_bytes(buf[40..44].try_into().ok()?),
        u32::from_be_bytes(buf[44..48].try_into().ok()?),
    );
    Some(anchor_from(t1, t2, t3, t4, &addr.ip().to_string()))
}

/// Спросить точное время у первых ответивших NTP-серверов.
///
/// Молчание сети или закрытый UDP не ошибка: вернётся `None`, запись
/// продолжится по системным часам.
pub fn query(servers: &[&str], timeout_ms: u64) -> Option<ClockAnchor> {
    for server in servers {
        let Ok(addrs) = (*server, 123u16).to_socket_addrs() else {
            continue;
        };
        for addr in addrs.take(2) {
            if let Some(anchor) = query_one(addr, timeout_ms) {
                return Some(anchor);
            }
        }
    }
    None
}

fn json_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// Записать `манифест.json` в папку записи: общий формат PW Warden и Recorder.
///
/// Время спрашивается у NTP; если сети нет, поле `clock` просто
/// отсутствует, а `started_at` остаётся системным временем.
pub fn write_manifest(
    dir: &Path,
    app: &str,
    app_version: &str,
    nick: &str,
    started_epoch: u64,
) -> std::io::Result<()> {
    let anchor = query(&["pool.ntp.org", "time.windows.com"], 400);
    let clock = match &anchor {
        Some(a) => format!(
            ",\n  \"clock\": {{\"system\": {:.3}, \"true\": {:.3}, \"offset\": {:.3}, \"rtt_ms\": {:.1}, \"source\": \"{}\"}}",
            a.system,
            a.true_time,
            a.offset,
            a.rtt_ms,
            json_escape(&a.source)
        ),
        None => String::new(),
    };
    let text = format!(
        "{{\n  \"schema\": 1,\n  \"kind\": \"recording\",\n  \"app\": \"{}\",\n  \"app_version\": \"{}\",\n  \"started_at\": {}{},\n  \"timezone\": \"+03:00\",\n  \"nick\": \"{}\"\n}}\n",
        json_escape(app),
        json_escape(app_version),
        started_epoch,
        clock,
        json_escape(nick)
    );
    std::fs::write(dir.join("манифест.json"), text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ntp_timestamp_roundtrip() {
        let t = 1_796_577_430.5;
        let raw = unix_to_ntp(t);
        let secs = u32::from_be_bytes(raw[..4].try_into().unwrap());
        let frac = u32::from_be_bytes(raw[4..].try_into().unwrap());
        assert!((ntp_to_unix(secs, frac) - t).abs() < 0.001);
    }

    #[test]
    fn anchor_math() {
        // Сервер на 2 с впереди, запрос 10 мс туда-обратно.
        let a = anchor_from(100.0, 102.005, 102.006, 100.010, "test");
        assert!((a.offset - 2.0005).abs() < 1e-6, "{a:?}");
        assert!((a.rtt_ms - 9.0).abs() < 1e-6, "{a:?}");
        assert!((a.true_time - 102.0005).abs() < 1e-6, "{a:?}");
    }

    #[test]
    fn manifest_without_clock_keeps_system_time() {
        let dir = std::env::temp_dir().join(format!("pw-clock-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Без сети query вернёт None; главное — файл валиден и содержит время.
        write_manifest(&dir, "test", "0.0.0", "Ник \"тест\"", 1_796_577_430).unwrap();
        let text = std::fs::read_to_string(dir.join("манифест.json")).unwrap();
        assert!(text.contains("\"schema\": 1"));
        assert!(text.contains("\"started_at\": 1796577430"));
        assert!(text.contains("Ник \\\"тест\\\""));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
