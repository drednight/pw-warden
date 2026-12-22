//! PW Warden Recorder: минимальное приложение для помощников.
//!
//! Пишет pcap в `Документы\pw-warden\<ДД-ММ-ГГГГ ЧЧ-ММ ник>`, выводит ключи
//! сессии из рукопожатия и кладёт их рядом с записью.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

struct LiveKeys {
    keys: usize,
    attempts: usize,
    last_size: u64,
    last_check: Instant,
}

struct CaptureHandle {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    writer: Arc<Mutex<pwcap::pcapio::PcapWriter<BufWriter<std::fs::File>>>>,
    pcap: PathBuf,
    folder: PathBuf,
    nick: String,
    packets: Arc<AtomicU64>,
    bytes: Arc<AtomicU64>,
    /// Пакеты посторонних программ, отброшенные фильтром.
    skipped: Arc<AtomicU64>,
    started: Instant,
    live: Arc<Mutex<LiveKeys>>,
}

struct CaptureState(Mutex<Option<CaptureHandle>>);

#[derive(Serialize)]
struct Status {
    running: bool,
    packets: u64,
    bytes: u64,
    skipped: u64,
    seconds: f64,
    folder: String,
    nick: String,
    handshakes: usize,
    keys: usize,
}

#[derive(Serialize)]
struct StopInfo {
    folder: String,
    keys: usize,
    /// ZIP, собранный сразу после записи (пусто, если не удалось).
    zip: String,
}

#[derive(Default, Deserialize, Serialize)]
struct Settings {
    nick: String,
    /// Адрес приёма в PW Warden: http://<ip>:<порт>/upload
    #[serde(default)]
    server_url: String,
    /// Токен приёма (x-token).
    #[serde(default)]
    server_token: String,
}

fn app_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let docs = app
        .path()
        .document_dir()
        .map_err(|e| format!("не удалось найти папку Документы: {e}"))?;
    let root = docs.join("pw-warden");
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}

fn settings_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_root(app)?.join("settings.json"))
}

fn load_settings(app: &tauri::AppHandle) -> Settings {
    let Ok(path) = settings_file(app) else {
        return Settings::default();
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return Settings::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_settings(app: &tauri::AppHandle, s: &Settings) -> Result<(), String> {
    let path = settings_file(app)?;
    let text = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// Ник для имени папки: без запрещённых в Windows символов.
fn safe_nick(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .filter(|c| !c.is_control())
        .collect();
    let mut s = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    while s.ends_with(' ') || s.ends_with('.') {
        s.pop();
    }
    let s: String = s.chars().take(40).collect();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"];
    if reserved.iter().any(|r| r.eq_ignore_ascii_case(&s)) {
        format!("_{s}")
    } else {
        s
    }
}

/// Дата и время по Москве: `ДД-ММ-ГГГГ ЧЧ-ММ`.
fn msk_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
        + 3 * 3600;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!("{d:02}-{m:02}-{y} {:02}-{:02}", rem / 3600, (rem % 3600) / 60)
}

fn civil_from_days(z0: i64) -> (i64, u32, u32) {
    let z = z0 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn keys_text(derived: &[pwkeys::DerivedKey]) -> String {
    let mut out = String::from(
        "# PW Warden Recorder | conn=server:port-client:port | kc,ks=ключ по 16 байт (hex)\n",
    );
    for k in derived {
        out.push_str(&format!(
            "conn={}|kc={}|ks={}\n",
            k.conn,
            pwkeys::hex(&k.kc),
            pwkeys::hex(&k.ks)
        ));
    }
    out
}

fn merge_keys(path: &Path, text: &str) -> Result<(), String> {
    let mut old = std::fs::read_to_string(path).unwrap_or_default();
    let known: std::collections::HashSet<String> = old
        .lines()
        .filter_map(|l| l.strip_prefix("conn="))
        .map(|r| r.split('|').next().unwrap_or("").to_string())
        .collect();
    for line in text.lines() {
        if !line.starts_with("conn=") {
            continue;
        }
        let conn = line
            .trim_start_matches("conn=")
            .split('|')
            .next()
            .unwrap_or("");
        if conn.is_empty() || known.contains(conn) {
            continue;
        }
        if !old.ends_with('\n') && !old.is_empty() {
            old.push('\n');
        }
        old.push_str(line);
        old.push('\n');
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, old).map_err(|e| e.to_string())
}

/// Версия Recorder: помощник может проверить, что у него сборка с фильтром.
#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn recording_root(app: tauri::AppHandle) -> Result<String, String> {
    Ok(app_root(&app)?.display().to_string())
}

#[tauri::command]
fn settings_get(app: tauri::AppHandle) -> Settings {
    load_settings(&app)
}

#[tauri::command]
fn settings_save(
    app: tauri::AppHandle,
    nick: String,
    server_url: Option<String>,
    server_token: Option<String>,
) -> Result<(), String> {
    let mut s = load_settings(&app);
    s.nick = nick.trim().to_string();
    if let Some(v) = server_url {
        s.server_url = v.trim().to_string();
    }
    if let Some(v) = server_token {
        s.server_token = v.trim().to_string();
    }
    save_settings(&app, &s)
}

/// Отправить готовый ZIP на сервер приёма PW Warden.
#[tauri::command]
fn upload_recording(app: tauri::AppHandle, zip: String) -> Result<String, String> {
    let s = load_settings(&app);
    upload_zip(&zip, &s.server_url, &s.server_token)
}

fn upload_zip(zip: &str, url: &str, token: &str) -> Result<String, String> {
    if url.trim().is_empty() {
        return Err("не задан адрес сервера: впишите его в поле «Сервер приёма»".into());
    }
    if !Path::new(zip).is_file() {
        return Err(format!("ZIP не найден: {zip}"));
    }
    let ps = |s: &str| s.replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference='Stop'; $r = Invoke-WebRequest -Uri '{}' -Method Post -InFile '{}' -Headers @{{'x-token'='{}'}} -ContentType 'application/zip' -UseBasicParsing; $r.Content",
        ps(url),
        ps(zip),
        ps(token)
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .output()
        .map_err(|e| format!("не удалось запустить PowerShell: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "не удалось отправить ZIP".into()
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[tauri::command]
fn start_capture(
    app: tauri::AppHandle,
    state: State<CaptureState>,
    nick: String,
) -> Result<String, String> {
    let nick = safe_nick(&nick);
    if nick.is_empty() {
        return Err("Укажите ник: он попадёт в название папки записи.".into());
    }
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("Запись уже идёт.".into());
    }
    let root = app_root(&app)?;
    let folder = root.join(format!("{} {}", msk_stamp(), nick));
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let started_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    std::fs::write(folder.join("session_start.txt"), started_epoch.to_string())
        .map_err(|e| e.to_string())?;
    std::fs::write(folder.join("ник.txt"), &nick).map_err(|e| e.to_string())?;
    // Точный якорь времени (SNTP) в общем манифесте записи; без сети
    // остаются системные часы.
    pwcap::clock::write_manifest(
        &folder,
        "recorder",
        env!("CARGO_PKG_VERSION"),
        &nick,
        started_epoch,
    )
    .map_err(|e| e.to_string())?;

    let pcap = folder.join("запись.pcap");
    let writer = pwcap::pcapio::PcapWriter::create(&pcap.display().to_string(), 101)
        .map_err(|e| e.to_string())?;
    let writer = Arc::new(Mutex::new(writer));
    let stop = Arc::new(AtomicBool::new(false));
    let packets = Arc::new(AtomicU64::new(0));
    let bytes = Arc::new(AtomicU64::new(0));
    let skipped = Arc::new(AtomicU64::new(0));
    let started = Instant::now();

    pwcap::capture::refresh_firewall_rule();
    let ips = pwcap::capture::local_ipv4s();
    if ips.is_empty() {
        return Err("Не найден ни один IPv4-адрес. Проверьте сеть.".into());
    }
    let mut caps = Vec::new();
    let mut errors = Vec::new();
    for ip in ips {
        match pwcap::capture::RawCapture::open(ip) {
            Ok(cap) => caps.push(cap),
            Err(e) => errors.push(format!("{}: {e}", pwcap::net::ip_str(ip))),
        }
    }
    if caps.is_empty() {
        return Err(format!(
            "Не удалось начать захват. Запустите программу от имени администратора.\n{}",
            errors.join("\n")
        ));
    }
    let mut threads = Vec::new();
    for mut cap in caps {
        let writer = writer.clone();
        let stop = stop.clone();
        let packets = packets.clone();
        let bytes = bytes.clone();
        let skipped = skipped.clone();
        threads.push(std::thread::spawn(move || {
            let mut buf = vec![0u8; 65536];
            while !stop.load(Ordering::SeqCst) {
                match cap.recv(&mut buf) {
                    Ok(Some(n)) => {
                        // SIO_RCVALL видит весь трафик адаптера: браузер, Discord,
                        // обновления. В pcap пишем только TCP-поток игры, иначе
                        // запись за день вырастает до гигабайт.
                        if !pwcap::capture::is_game_packet(&buf[..n]) {
                            skipped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                        packets.fetch_add(1, Ordering::Relaxed);
                        bytes.fetch_add(n as u64, Ordering::Relaxed);
                        if let Ok(mut w) = writer.lock() {
                            let _ = w.write_packet(now_ts(), &buf[..n]);
                        }
                    }
                    Ok(None) => continue,
                    Err(_) => break,
                }
            }
        }));
    }
    *guard = Some(CaptureHandle {
        stop,
        threads,
        writer,
        pcap,
        folder: folder.clone(),
        nick: nick.clone(),
        packets,
        bytes,
        skipped,
        started,
        live: Arc::new(Mutex::new(LiveKeys {
            keys: 0,
            attempts: 0,
            last_size: 0,
            last_check: Instant::now(),
        })),
    });
    let mut s = load_settings(&app);
    s.nick = nick;
    let _ = save_settings(&app, &s);
    Ok(folder.display().to_string())
}

fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn finish(app: &tauri::AppHandle, h: CaptureHandle) -> Result<StopInfo, String> {
    h.stop.store(true, Ordering::SeqCst);
    for t in h.threads {
        let _ = t.join();
    }
    if let Ok(mut w) = h.writer.lock() {
        let _ = w.flush();
    }
    let keys = pwkeys::derive(&h.pcap);
    let text = keys_text(&keys);
    std::fs::write(h.folder.join("ключи.txt"), &text).map_err(|e| e.to_string())?;
    if let Ok(root) = app_root(app) {
        let _ = merge_keys(&root.join("ключи").join("keys.txt"), &text);
    }
    let seconds = h.started.elapsed().as_secs();
    let note = if keys.is_empty() {
        "Ключи не выведены: запись, вероятно, начата после входа в игру. Следующий раз начните запись до входа.\n"
    } else {
        "Ключи выведены из рукопожатия и лежат в ключи.txt.\n"
    };
    let info = format!(
        "PW Warden Recorder\nНик: {}\nНачало: {}\nДлительность: {} мин {} с\nПакетов игры: {}\nБайт игры: {}\nОтфильтровано посторонних пакетов: {}\n{}\nФайлы для отправки: запись.pcap, ключи.txt, session_start.txt, описание.txt\n",
        h.nick,
        h.folder.file_name().unwrap_or_default().to_string_lossy(),
        seconds / 60,
        seconds % 60,
        h.packets.load(Ordering::Relaxed),
        h.bytes.load(Ordering::Relaxed),
        h.skipped.load(Ordering::Relaxed),
        note,
    );
    std::fs::write(h.folder.join("описание.txt"), info).map_err(|e| e.to_string())?;
    // Сразу собираем ZIP: помощнику останется только отправить файл.
    let zip = pack_zip(app, &h.folder.display().to_string())
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    Ok(StopInfo {
        folder: h.folder.display().to_string(),
        keys: keys.len(),
        zip,
    })
}

#[tauri::command]
fn stop_capture(app: tauri::AppHandle, state: State<CaptureState>) -> Result<StopInfo, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let Some(h) = guard.take() else {
        return Err("Запись не идёт.".into());
    };
    finish(&app, h)
}

#[tauri::command]
fn capture_status(state: State<CaptureState>) -> Result<Status, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    Ok(match guard.as_ref() {
        Some(h) => {
            let mut live = h.live.lock().map_err(|e| e.to_string())?;
            if live.keys == 0 && live.attempts < 60 && live.last_check.elapsed().as_secs_f64() >= 2.0 {
                if let Ok(mut w) = h.writer.lock() {
                    let _ = w.flush();
                }
                let size = std::fs::metadata(&h.pcap).map(|m| m.len()).unwrap_or(0);
                if size > 24
                    && size < 64 * 1024 * 1024
                    && (size != live.last_size || live.attempts == 0)
                {
                    let derived = pwkeys::derive(&h.pcap);
                    live.keys = derived.len();
                    live.attempts += 1;
                    live.last_size = size;
                    live.last_check = Instant::now();
                }
            }
            let keys = live.keys;
            Status {
                running: true,
                packets: h.packets.load(Ordering::Relaxed),
                bytes: h.bytes.load(Ordering::Relaxed),
                skipped: h.skipped.load(Ordering::Relaxed),
                seconds: h.started.elapsed().as_secs_f64(),
                folder: h.folder.display().to_string(),
                nick: h.nick.clone(),
                handshakes: if keys > 0 { 1 } else { 0 },
                keys,
            }
        }
        None => Status {
            running: false,
            packets: 0,
            bytes: 0,
            skipped: 0,
            seconds: 0.0,
            folder: String::new(),
            nick: String::new(),
            handshakes: 0,
            keys: 0,
        },
    })
}

/// Упаковать папку записи в ZIP рядом с ней. Возвращает путь архива.
fn pack_zip(app: &tauri::AppHandle, path: &str) -> Result<PathBuf, String> {
    let root = app_root(app)?;
    let dir = PathBuf::from(path);
    let root = std::fs::canonicalize(&root).map_err(|e| e.to_string())?;
    let dir = std::fs::canonicalize(&dir).map_err(|e| format!("папка не найдена: {e}"))?;
    if !dir.starts_with(&root) || !dir.is_dir() {
        return Err("можно упаковывать только папки внутри записей Recorder".into());
    }
    let mut zip = dir.with_extension("zip");
    let mut n = 1;
    while zip.exists() {
        zip = dir.with_extension(format!("{n}.zip"));
        n += 1;
    }
    let ps = |p: &Path| p.display().to_string().replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
        ps(&dir),
        ps(&zip)
    );
    let status = std::process::Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .status()
        .map_err(|e| format!("не удалось запустить PowerShell: {e}"))?;
    if !status.success() {
        return Err("не удалось собрать ZIP".into());
    }
    Ok(zip)
}

#[tauri::command]
fn zip_recording(app: tauri::AppHandle, path: String) -> Result<String, String> {
    pack_zip(&app, &path).map(|p| p.display().to_string())
}

#[tauri::command]
fn open_folder(app: tauri::AppHandle, path: Option<String>) -> Result<(), String> {
    let dir = match path.filter(|p| !p.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => app_root(&app)?,
    };
    if !dir.is_dir() {
        return Err(format!("Папка не найдена: {}", dir.display()));
    }
    std::process::Command::new("explorer")
        .arg(&dir)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(CaptureState(Mutex::new(None)));
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::TrayIconBuilder;
            let open = MenuItem::with_id(app, "open", "Открыть Recorder", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("PW Warden Recorder")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        let state = app.state::<CaptureState>();
                        let active = state
                            .0
                            .lock()
                            .map(|guard| guard.is_some())
                            .unwrap_or(false);
                        if active {
                            let answer = rfd::MessageDialog::new()
                                .set_title("PW Warden Recorder")
                                .set_description(
                                    "Запись ещё не остановлена.\nОстановить запись и закрыть приложение?",
                                )
                                .set_buttons(rfd::MessageButtons::YesNo)
                                .show();
                            if !matches!(answer, rfd::MessageDialogResult::Yes) {
                                return;
                            }
                            let handle = {
                                let taken = match state.0.lock() {
                                    Ok(mut guard) => guard.take(),
                                    Err(_) => None,
                                };
                                taken
                            };
                            if let Some(h) = handle {
                                if let Err(e) = finish(app, h) {
                                    let _ = rfd::MessageDialog::new()
                                        .set_title("PW Warden Recorder")
                                        .set_description(format!("Не удалось сохранить запись: {e}"))
                                        .set_buttons(rfd::MessageButtons::Ok)
                                        .show();
                                    return;
                                }
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Крестик всегда сворачивает в трей; запись при этом продолжается.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            recording_root,
            settings_get,
            settings_save,
            start_capture,
            stop_capture,
            capture_status,
            zip_recording,
            upload_recording,
            open_folder
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска PW Warden Recorder");
}
