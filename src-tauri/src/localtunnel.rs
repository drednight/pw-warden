//! Запасной туннель через localtunnel (loca.lt), если Cloudflare Tunnel недоступен.
//!
//! Протокол простой: получаем у сервиса порт туннеля, держим к нему TCP-соединения
//! и сквозняком проксируем их в локальный сервер живой ссылки.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Deserialize;
use tokio::io::copy_bidirectional;
use tokio::net::TcpStream;
use tokio::sync::{oneshot, watch};

#[derive(Debug, Deserialize)]
struct Info {
    url: String,
    port: u16,
    #[serde(default)]
    ip: Option<String>,
    #[serde(default)]
    max_conn_count: Option<u8>,
}

pub struct LocalTunnel {
    stop: watch::Sender<bool>,
}

impl Drop for LocalTunnel {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
    }
}

fn parse_info(text: &str) -> Result<Info, String> {
    let info: Info = serde_json::from_str(text).map_err(|e| format!("localtunnel: {e}"))?;
    if !info.url.starts_with("https://") || info.url.chars().any(char::is_whitespace) {
        return Err("localtunnel: странный адрес".into());
    }
    if info.port == 0 {
        return Err("localtunnel: нет порта".into());
    }
    Ok(info)
}

fn fetch_info() -> Result<Info, String> {
    let curl = if Path::new(r"C:\Windows\System32\curl.exe").is_file() {
        r"C:\Windows\System32\curl.exe"
    } else {
        "curl"
    };
    let mut cmd = Command::new(curl);
    cmd.args([
        "--noproxy",
        "*",
        "-sS",
        "-m",
        "10",
        "--connect-timeout",
        "5",
        "https://localtunnel.me/?new",
    ]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("localtunnel: curl: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "localtunnel: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    parse_info(&String::from_utf8_lossy(&out.stdout))
}

pub async fn start(local_port: u16) -> Result<(LocalTunnel, String), String> {
    let info = tokio::task::spawn_blocking(fetch_info)
        .await
        .map_err(|e| e.to_string())??;
    let host = info
        .ip
        .filter(|ip| !ip.trim().is_empty())
        .unwrap_or_else(|| "localtunnel.me".to_string());
    let remote = format!("{host}:{}", info.port);
    let (stop_tx, stop_rx) = watch::channel(false);
    let (ready_tx, ready_rx) = oneshot::channel();
    let mut ready_tx = Some(ready_tx);
    let count = info.max_conn_count.unwrap_or(1).clamp(1, 4);
    for i in 0..count {
        let remote = remote.clone();
        let stop = stop_rx.clone();
        let ready = if i == 0 { ready_tx.take() } else { None };
        tokio::spawn(worker(remote, local_port, stop, ready));
    }
    match tokio::time::timeout(Duration::from_secs(12), ready_rx).await {
        Ok(Ok(())) => Ok((LocalTunnel { stop: stop_tx }, info.url)),
        _ => Err("localtunnel: не удалось подключиться".into()),
    }
}

async fn worker(
    remote: String,
    local_port: u16,
    mut stop: watch::Receiver<bool>,
    mut ready: Option<oneshot::Sender<()>>,
) {
    loop {
        if *stop.borrow() {
            break;
        }
        let pair = async {
            let r = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(&remote))
                .await
                .ok()?
                .ok()?;
            let l = tokio::time::timeout(
                Duration::from_secs(5),
                TcpStream::connect(("127.0.0.1", local_port)),
            )
            .await
            .ok()?
            .ok()?;
            Some((r, l))
        }
        .await;
        let Some((mut r, mut l)) = pair else {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                _ = stop.changed() => break,
            }
            continue;
        };
        if let Some(tx) = ready.take() {
            let _ = tx.send(());
        }
        tokio::select! {
            _ = copy_bidirectional(&mut r, &mut l) => {}
            _ = stop.changed() => break,
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(300)) => {}
            _ = stop.changed() => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tunnel_info() {
        let info = parse_info(
            r#"{"id":"large-hairs-push","port":23619,"max_conn_count":2,"url":"https://large-hairs-push.loca.lt"}"#,
        )
        .unwrap();
        assert_eq!(info.port, 23619);
        assert_eq!(info.url, "https://large-hairs-push.loca.lt");
        assert_eq!(info.max_conn_count, Some(2));
        assert!(parse_info(r#"{"url":"http://x","port":1}"#).is_err());
        assert!(parse_info("not json").is_err());
    }

    #[test]
    #[ignore]
    fn localtunnel_public_smoke() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut s = stream;
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
            }
        });
        tauri::async_runtime::block_on(async {
            let (tunnel, url) = start(port).await.unwrap();
            let out = Command::new("curl.exe")
                .args(["--noproxy", "*", "-sS", "-m", "15"])
                .arg(format!("{url}/?t=x"))
                .output()
                .unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), "ok");
            drop(tunnel);
        });
    }
}
