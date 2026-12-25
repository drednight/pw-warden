//! Rust-ядро PW Warden: читает данные записей, расшифровывает и разбирает их.
//!
//! Интерфейс на TypeScript вызывает эти команды через Tauri. Свои данные
//! лежат в `Данные`, записи — в `Данные\Записи`; PWtool читается только для импорта.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::io::BufWriter;
use std::process::{Child, Command, Stdio};
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

mod gvg;
mod arena;
mod gems;
mod ingest;
mod live;
mod localtunnel;
mod zone;
mod parse;
mod paths;
mod settings;
mod warden_server;
mod store;

use crate::parse::frame::PacketTimes;

/// Где лежат свои данные: `Данные` (переопределяется `PW_DATA_DIR`).
fn data_root() -> PathBuf {
    paths::data_root()
}

/// Папка своих записей: `Данные\Записи` (переопределяется `PW_RECORDINGS`).
fn recordings_root() -> PathBuf {
    paths::recordings_root()
}

/// Откуда читаются записи для списка: только своя папка.
fn recording_roots() -> Vec<PathBuf> {
    paths::recording_roots()
}

/// Папки базы: старая PWtool (только чтение) и своя `Данные\База`.
#[allow(dead_code)]
fn base_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(legacy) = paths::legacy_root() {
        dirs.push(legacy.join("База"));
    }
    let own = data_root().join("База");
    if !dirs.iter().any(|d| d == &own) {
        dirs.push(own);
    }
    dirs
}

/// Найти папку записи по полному пути или по имени.
fn resolve_session(session: &str) -> Result<PathBuf, String> {
    let direct = Path::new(session);
    if direct.is_dir() {
        return Ok(direct.to_path_buf());
    }
    safe_name(session)?;
    for root in recording_roots() {
        let p = root.join(session);
        if p.is_dir() {
            return Ok(p);
        }
    }
    Err(format!("запись не найдена: {session}"))
}

#[derive(Serialize)]
pub struct Recording {
    name: String,
    path: String,
    /// Полный путь к pcap/pcapng внутри папки записи.
    pcap: String,
    size: u64,
    decoded: bool,
    tables: Vec<String>,
    /// CSV в корне записи: damage, deaths, positions, structures, машины…
    files: Vec<String>,
    has_chat: bool,
    /// Время изменения папки: по нему сортируем записи разных форматов имён.
    modified: u64,
    /// Точное начало записи (Unix-секунды); 0 — неизвестно.
    started: i64,
    /// Запись исключена из базы, но остаётся на диске.
    excluded: bool,
    /// Запись лежит в папке присланных, а не в своих.
    incoming: bool,
    /// В папке есть pcap/pcapng.
    has_pcap: bool,
    /// В папке есть `ключи.txt` (обычно у записей Recorder).
    has_keys: bool,
    /// Ошибка последнего разбора, если была.
    error: String,
    /// Запись уже импортирована в базу.
    in_db: bool,
    /// pcap ещё копируется: изменён меньше 3 секунд назад.
    busy: bool,
}

#[derive(Serialize)]
pub struct TableData {
    pub(crate) header: Vec<String>,
    pub(crate) rows: Vec<Vec<String>>,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Stone {
    pub(crate) id: u32,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct EquipmentItem {
    pub(crate) slot: u32,
    pub(crate) item: u32,
    pub(crate) durability: u32,
    pub(crate) max_durability: u32,
    /// Камни в гнёздах с названиями из каталога.
    pub(crate) stones: Vec<Stone>,
    /// Запись, из которой взята экипировка.
    pub(crate) session: String,
}

/// Характеристики персонажа из карточки (cmd 273), последняя запись.
#[derive(Clone, Debug, Default, Serialize)]
pub struct CharacterStats {
    pub(crate) time: f64,
    pub(crate) session: String,
    pub(crate) level: i64,
    pub(crate) hp: i64,
    pub(crate) mp: i64,
    pub(crate) attack_level: i64,
    pub(crate) defense_level: i64,
    pub(crate) crit: i64,
    pub(crate) atk_min: i64,
    pub(crate) atk_max: i64,
    pub(crate) matk_min: i64,
    pub(crate) matk_max: i64,
    pub(crate) phys_def: i64,
    pub(crate) def_metal: i64,
    pub(crate) def_wood: i64,
    pub(crate) def_water: i64,
    pub(crate) def_fire: i64,
    pub(crate) def_earth: i64,
    pub(crate) accuracy: i64,
    pub(crate) dodge: i64,
    pub(crate) combat_spirit: i64,
    pub(crate) phys_pen: i64,
    pub(crate) magic_pen: i64,
}

#[derive(Serialize, Default)]
pub struct Character {
    pub(crate) id: u32,
    pub(crate) nick: String,
    pub(crate) cls: String,
    pub(crate) guild: String,
    pub(crate) guild_id: u32,
    pub(crate) level: String,
    pub(crate) post: String,
    pub(crate) merit: String,
    /// Другие ники этого же ID, встреченные в записях.
    pub(crate) prev_nicks: Vec<String>,
    /// Классы, в которых персонаж встречался, с датами.
    pub(crate) class_history: Vec<String>,
    /// Гильдии, в которых персонаж встречался (ID и название).
    pub(crate) clan_history: Vec<String>,
    /// Экипировка из последней карточки 30504.
    pub(crate) equipment: Vec<EquipmentItem>,
    /// Характеристики из последней открытой карточки (cmd 273).
    pub(crate) stats: Option<CharacterStats>,
}

#[derive(Serialize)]
pub struct Guild {
    pub(crate) id: u32,
    pub(crate) name: String,
    pub(crate) members: u32,
    pub(crate) unity: u32,
    pub(crate) rank: u32,
    pub(crate) master: u32,
}

fn dir_size(path: &Path) -> u64 {
    std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten()
                .map(|e| {
                    let p = e.path();
                    if p.is_dir() {
                        dir_size(&p)
                    } else {
                        e.metadata().map(|m| m.len()).unwrap_or(0)
                    }
                })
                .sum()
        })
        .unwrap_or(0)
}

/// Непустой файл: пустой `s2c.bin` после неудачной расшифровки не считается данными.
fn has_data(path: &Path) -> bool {
    path.metadata().map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
}

/// Ошибка последнего разбора из `разбор.json` (пустая строка, если её нет).
fn recording_error(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("разбор.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
        .filter(|e| !e.trim().is_empty())
        .unwrap_or_default()
}

/// Есть ли у записи непустые потоки или собранные таблицы.
fn recording_decoded(dir: &Path) -> bool {
    has_data(&dir.join("s2c.bin"))
        || has_data(&dir.join("расшифровка").join("s2c.bin"))
        || has_data(&dir.join("s2c_plain.bin"))
        || has_data(&dir.join("расшифровка").join("s2c_восстановленный.bin"))
        || has_data(&dir.join("s2c_восстановленный.bin"))
        || std::fs::read_dir(dir.join("таблицы"))
            .map(|rd| {
                rd.flatten()
                    .any(|e| e.file_name().to_string_lossy().ends_with(".csv"))
            })
            .unwrap_or(false)
}

/// Готов ли pcap к расшифровке: не пустой и не менялся последние 3 секунды.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PcapCheck {
    Ready,
    Busy,
    Empty,
}

fn pcap_check(path: &Path) -> PcapCheck {
    let Ok(meta) = std::fs::metadata(path) else {
        return PcapCheck::Empty;
    };
    if !meta.is_file() || meta.len() == 0 {
        return PcapCheck::Empty;
    }
    if let Ok(modified) = meta.modified() {
        if let Ok(age) = std::time::SystemTime::now().duration_since(modified) {
            if age.as_secs() < 3 {
                return PcapCheck::Busy;
            }
        }
    }
    PcapCheck::Ready
}

/// pcap/pcapng внутри папки записи: `запись.pcap`, иначе первый найденный.
fn pcap_in(dir: &Path) -> Option<PathBuf> {
    let own = dir.join("запись.pcap");
    if own.is_file() {
        return Some(own);
    }
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_file()
                        && p.extension()
                            .map(|x| {
                                let x = x.to_string_lossy().to_ascii_lowercase();
                                x == "pcap" || x == "pcapng"
                            })
                            .unwrap_or(false)
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files.into_iter().next()
}

/// Все папки записей, включая один уровень вложенности:
/// `Присланные\<ник>\<запись>`.
///
/// Папка-контейнер (ник) не считается записью, если внутри неё нет pcap,
/// таблиц или расшифровки; записи внутри неё находятся отдельно.
pub(crate) fn recording_folders() -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        if depth > 2 {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('_') {
                continue;
            }
            if pcap_in(&path).is_some()
                || path.join("таблицы").is_dir()
                || recording_decoded(&path)
            {
                out.push(path);
            } else {
                // Папка-контейнер: ник или распакованный ZIP.
                walk(&path, depth + 1, out);
            }
        }
    }
    let mut out = Vec::new();
    for root in recording_roots() {
        walk(&root, 0, &mut out);
    }
    out
}

/// Подпись записи для списка: `ник / дата-время`, если папка вложенная.
pub(crate) fn recording_label(path: &Path) -> String {
    recording_label_in(path, &recording_roots())
}

fn recording_label_in(path: &Path, roots: &[PathBuf]) -> String {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let Some(parent) = path.parent() else {
        return name;
    };
    if roots.iter().any(|r| r == parent) {
        return name;
    }
    let parent_name = parent
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    if parent_name.is_empty() {
        name
    } else {
        format!("{parent_name} / {name}")
    }
}

/// Все записи в папке `Данные\Записи`, свежие сверху.
#[tauri::command]
fn recordings(state: tauri::State<DbState>) -> Result<Vec<Recording>, String> {
    let (in_db, live) = match state.0.lock() {
        Ok(db) => (db.session_paths().unwrap_or_default(), live_recordings(&db)),
        Err(_) => (BTreeSet::new(), Vec::new()),
    };
    let mut list = recordings_inner(&in_db)?;
    // Принятые живые дельты показываем как псевдо-записи: их можно открыть на карте.
    list.extend(live);
    Ok(list)
}

/// Живые сессии из приёма дельт (`live/<ник>/<запуск>`) в общем списке записей.
fn live_recordings(db: &store::Db) -> Vec<Recording> {
    let conn = db.connection();
    let Ok(mut stmt) = conn.prepare(
        "SELECT path,name,modified,started_at FROM sessions WHERE path LIKE 'live/%' ORDER BY started_at DESC",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)? as u64,
            r.get::<_, i64>(3)?,
        ))
    }) else {
        return Vec::new();
    };
    rows.flatten()
        .map(|(path, name, modified, started)| Recording {
            name: if name.is_empty() { path.clone() } else { name },
            path,
            pcap: String::new(),
            size: 0,
            decoded: true,
            tables: Vec::new(),
            files: Vec::new(),
            has_chat: false,
            modified,
            started,
            excluded: false,
            incoming: false,
            has_pcap: false,
            has_keys: true,
            error: String::new(),
            in_db: true,
            busy: false,
        })
        .collect()
}

#[derive(Clone)]
struct RecordingMeta {
    stamp: u64,
    /// Полный путь к pcap/pcapng внутри папки записи.
    pcap: String,
    size: u64,
    decoded: bool,
    tables: Vec<String>,
    files: Vec<String>,
    has_chat: bool,
    modified: u64,
    started: i64,
    has_keys: bool,
    error: String,
}

fn recording_meta_cache() -> &'static Mutex<HashMap<String, RecordingMeta>> {
    static CACHE: OnceLock<Mutex<HashMap<String, RecordingMeta>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Отпечаток изменений папки записи: метаданные и содержимое ключевых файлов.
/// Содержимое pcap при копировании меняется без mtime папки, поэтому файл тоже.
fn recording_stamp(dir: &Path, pcap: Option<&Path>) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let mut add = |p: &Path| {
        match std::fs::metadata(p) {
            Ok(meta) => {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos() as u64)
                    .unwrap_or(0);
                (p.to_string_lossy().into_owned(), mtime, meta.len()).hash(&mut h);
            }
            Err(_) => (p.to_string_lossy().into_owned(), 0u64).hash(&mut h),
        }
    };
    add(dir);
    for sub in ["таблицы", "расшифровка"] {
        add(&dir.join(sub));
    }
    for file in [
        "чат_весь.csv",
        "ключи.txt",
        "разбор.json",
        "s2c.bin",
        "s2c_plain.bin",
        "s2c_восстановленный.bin",
    ] {
        add(&dir.join(file));
    }
    let ov = override_session_dir(dir);
    if ov != dir {
        add(&ov);
        add(&ov.join("таблицы"));
        add(&ov.join("чат_весь.csv"));
        add(&ov.join("ключи.txt"));
    }
    if let Some(pcap) = pcap {
        add(pcap);
    }
    h.finish()
}

fn compute_recording_meta(path: &Path, dir_name: &str, pcap: &Option<PathBuf>, stamp: u64) -> RecordingMeta {
    let mut tables: Vec<String> = std::fs::read_dir(path.join("таблицы"))
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".csv"))
                .collect()
        })
        .unwrap_or_default();
    tables.sort();
    let mut files: Vec<String> = std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".csv"))
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    let has_chat = path.join("чат_весь.csv").exists()
        || override_session_dir(path).join("чат_весь.csv").exists();
    let modified = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    RecordingMeta {
        stamp,
        pcap: pcap
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default(),
        size: dir_size(path),
        decoded: recording_decoded(path),
        tables,
        files,
        has_chat,
        modified,
        started: store::recording_started_at(path, dir_name),
        has_keys: path.join("ключи.txt").is_file()
            || override_session_dir(path).join("ключи.txt").is_file(),
        error: recording_error(path),
    }
}

fn recordings_inner(in_db: &BTreeSet<String>) -> Result<Vec<Recording>, String> {
    let mut out = Vec::new();
    let own = recordings_root();
    // Корни и настройки читаем один раз на список, а не на каждую запись.
    let roots = recording_roots();
    let excluded = paths::excluded_recordings();
    for path in recording_folders() {
        let root = roots
            .iter()
            .find(|r| path.starts_with(r))
            .cloned()
            .unwrap_or_else(|| own.clone());
        let dir_name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let name = recording_label_in(&path, &roots);
        let pcap_path = pcap_in(&path);
        // В своих записях показываем и уже расшифрованные папки без pcap;
        // в дополнительных — только то, что можно расшифровать.
        if pcap_path.is_none() && root != own {
            continue;
        }
        let path_str = path.display().to_string();
        let stamp = recording_stamp(&path, pcap_path.as_deref());
        let cached = recording_meta_cache()
            .lock()
            .ok()
            .and_then(|cache| cache.get(&path_str).filter(|m| m.stamp == stamp).cloned());
        let meta = match cached {
            Some(m) => m,
            None => {
                let m = compute_recording_meta(&path, &dir_name, &pcap_path, stamp);
                if let Ok(mut cache) = recording_meta_cache().lock() {
                    cache.insert(path_str.clone(), m.clone());
                }
                m
            }
        };
        let pcap = meta.pcap.clone();
        let has_pcap = !pcap.is_empty();
        let busy = has_pcap && pcap_check(Path::new(&pcap)) == PcapCheck::Busy;
        out.push(Recording {
            busy,
            started: meta.started,
            name,
            pcap,
            path: path_str.clone(),
            size: meta.size,
            decoded: meta.decoded,
            tables: meta.tables,
            files: meta.files,
            has_chat: meta.has_chat,
            modified: meta.modified,
            excluded: excluded.contains(&path_str),
            incoming: root != own,
            has_pcap,
            has_keys: meta.has_keys,
            error: meta.error,
            in_db: in_db.contains(&path_str),
        });
    }
    // Свежие сверху: по точному началу записи, иначе по времени изменения
    // (mixed-форматы имён ДД-ММ-ГГГГ и ГГГГ-ММ-ДД нельзя сравнивать строкой).
    out.sort_by(|a, b| {
        b.started
            .cmp(&a.started)
            .then_with(|| b.modified.cmp(&a.modified))
            .then_with(|| b.name.cmp(&a.name))
    });
    out.dedup_by(|a, b| a.path == b.path);
    Ok(out)
}

/// Подробная проверка папки записи: pcap, ключи, разбор и база.
#[tauri::command]
fn recording_check(state: tauri::State<DbState>, path: String) -> Result<TableData, String> {
    let dir = resolve_session(&path)?;
    let pcap = pcap_in(&dir);
    let check = pcap.as_ref().map(|p| pcap_check(p));
    let pcap_text = match (&pcap, check) {
        (Some(p), Some(PcapCheck::Ready)) => {
            let mb = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0) as f64 / 1024.0 / 1024.0;
            format!("готов · {mb:.1} МБ")
        }
        (Some(_), Some(PcapCheck::Busy)) => "ещё копируется".into(),
        (Some(_), Some(PcapCheck::Empty)) => "пустой или недоступен".into(),
        (Some(p), None) => p.display().to_string(),
        (None, _) => "нет pcap/pcapng".into(),
    };
    let local_keys = dir.join("ключи.txt").is_file()
        || override_session_dir(&dir).join("ключи.txt").is_file();
    let global_keys = paths::keys_path()
        .metadata()
        .map(|m| m.len() > 0)
        .unwrap_or(false);
    let decoded = recording_decoded(&dir);
    let tables = std::fs::read_dir(dir.join("таблицы"))
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_name().to_string_lossy().ends_with(".csv"))
                .count()
        })
        .unwrap_or(0);
    let chat = dir.join("чат_весь.csv").exists()
        || override_session_dir(&dir).join("чат_весь.csv").exists();
    let error = recording_error(&dir);
    let in_db = {
        let mut db = state.0.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        db.session_paths()?.contains(&dir.display().to_string())
    };
    let total = if pcap.is_none() {
        "нет файла записи".to_string()
    } else if check == Some(PcapCheck::Busy) {
        "ещё копируется — подождать".to_string()
    } else if check == Some(PcapCheck::Empty) {
        "pcap пустой — разбор невозможен".to_string()
    } else if !error.is_empty() {
        format!("ошибка прошлого разбора: {error}")
    } else if decoded {
        "расшифрована".to_string()
    } else {
        "готова к расшифровке".to_string()
    };
    let rows = vec![
        vec!["папка".into(), dir.display().to_string()],
        vec!["pcap".into(), pcap_text],
        vec![
            "ключи.txt".into(),
            if local_keys { "есть".into() } else { "нет".into() },
        ],
        vec![
            "общие ключи".into(),
            if global_keys { "есть".into() } else { "нет".into() },
        ],
        vec![
            "расшифровка".into(),
            if decoded { "есть".into() } else { "нет".into() },
        ],
        vec!["таблицы".into(), format!("{tables} CSV")],
        vec![
            "чат".into(),
            if chat { "есть".into() } else { "нет".into() },
        ],
        vec![
            "ошибка разбора".into(),
            if error.is_empty() { "нет".into() } else { error },
        ],
        vec![
            "в базе".into(),
            if in_db { "да".into() } else { "нет".into() },
        ],
        vec!["итог".into(), total],
    ];
    Ok(TableData {
        header: vec!["Проверка".into(), "Значение".into()],
        rows,
    })
}

/// Безопасное имя файла внутри папки: без переходов вверх по пути.
fn safe_name(name: &str) -> Result<(), String> {
    if name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err(format!("недопустимое имя файла: {name}"));
    }
    Ok(())
}

/// Папка своих правок для конкретной записи (не трогает исходные CSV).
fn override_session_dir(session: &Path) -> PathBuf {
    let name = session
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "запись".into());
    paths::overrides_dir().join("записи").join(name)
}

/// Файл с учётом ручной правки: сначала своя копия, потом исходная.
fn with_override(session: &Path, rel: &Path) -> PathBuf {
    let own = override_session_dir(session).join(rel);
    if own.exists() {
        own
    } else {
        session.join(rel)
    }
}

/// Таблица `таблицы\<name>` из записи (session — имя или полный путь).
#[tauri::command]
fn table(session: String, name: String) -> Result<TableData, String> {
    safe_name(&name)?;
    let dir = resolve_session(&session)?;
    let path = with_override(&dir, &Path::new("таблицы").join(name));
    let (header, rows) = read_csv(&path)?;
    Ok(TableData { header, rows })
}

/// Чат записи (`чат_весь.csv`, session — имя или полный путь).
#[tauri::command]
fn chat(session: String) -> Result<TableData, String> {
    let dir = resolve_session(&session)?;
    let path = with_override(&dir, Path::new("чат_весь.csv"));
    let (header, rows) = read_csv(&path)?;
    Ok(TableData { header, rows })
}

/// Последние сообщения чата из базы (обзор).
#[tauri::command]
fn recent_chat(state: tauri::State<DbState>, limit: Option<usize>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.recent_chat(limit.unwrap_or(8))
}

/// Слить таблицы нескольких записей по первому столбцу (обычно ID).
///
/// Порядок записей задаёт приоритет: первая запись считается самой свежей,
/// более старые только заполняют пустые ячейки. Так объединение не теряет
/// известные значения и не перезаписывает новое старым.
fn merge_table_data(items: Vec<TableData>) -> TableData {
    let mut header: Vec<String> = Vec::new();
    for t in &items {
        for h in &t.header {
            if !header.iter().any(|x| x == h) {
                header.push(h.clone());
            }
        }
    }
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut index: BTreeMap<String, usize> = BTreeMap::new();
    let mut seen: BTreeSet<Vec<String>> = BTreeSet::new();
    for t in items {
        // Сливаем по ID только там, где он действительно есть в заголовке.
        // У событий и дипломатии ID нет: там склеиваем лишь полностью
        // одинаковые строки, иначе разные события одного персонажа слиплись бы.
        let key_idx = t
            .header
            .iter()
            .position(|h| h.eq_ignore_ascii_case("id"));
        let map: Vec<Option<usize>> = header
            .iter()
            .map(|h| t.header.iter().position(|x| x == h))
            .collect();
        for r in t.rows {
            let row = map
                .iter()
                .map(|i| match i {
                    Some(i) => r.get(*i).map(|s| s.to_string()).unwrap_or_default(),
                    None => String::new(),
                })
                .collect::<Vec<_>>();
            let key = key_idx
                .and_then(|i| r.get(i).cloned())
                .unwrap_or_default();
            if key.is_empty() {
                if seen.insert(row.clone()) {
                    rows.push(row);
                }
                continue;
            }
            if let Some(&ri) = index.get(&key) {
                for (i, v) in row.iter().enumerate() {
                    if rows[ri][i].is_empty() && !v.is_empty() {
                        rows[ri][i] = v.clone();
                    }
                }
                continue;
            }
            index.insert(key, rows.len());
            rows.push(row);
        }
    }
    TableData { header, rows }
}

/// Таблица с одним именем из нескольких записей (`entities.csv` и т.п.).
#[tauri::command]
fn table_many(sessions: Vec<String>, name: String) -> Result<TableData, String> {
    safe_name(&name)?;
    let mut items = Vec::new();
    for session in &sessions {
        let dir = resolve_session(session)?;
        let path = with_override(&dir, &Path::new("таблицы").join(&name));
        if !path.is_file() {
            continue;
        }
        let (header, rows) = read_csv(&path)?;
        items.push(TableData { header, rows });
    }
    Ok(merge_table_data(items))
}

/// Строка объединённого чата с абсолютным временем и источником.
struct ChatRow {
    abs: f64,
    /// Начало записи известно: только тогда время сравнимо между записями.
    known: bool,
    /// Полный путь записи: по нему отличаем источники с одинаковыми именами.
    source: String,
    /// Канал/тип/автор/текст для поиска дублей.
    key: String,
    values: Vec<String>,
}

/// Допуск на расхождение времени между записями: имена папок часто
/// округлены до минуты, плюс возможен сдвиг часов у помощника.
const CHAT_DEDUPE_SECS: f64 = 120.0;

/// Убрать одинаковые реплики, попавшие в несколько записей.
///
/// Внутри одной записи повторы сохраняются: человек мог дважды написать
/// «+++». Дублем считается только сообщение из другого источника с тем же
/// каналом, типом, автором и текстом в пределах 120 секунд.
fn dedupe_chat(mut rows: Vec<ChatRow>) -> Vec<ChatRow> {
    rows.sort_by(|a, b| a.abs.partial_cmp(&b.abs).unwrap_or(std::cmp::Ordering::Equal));
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, row) in rows.iter().enumerate() {
        if !row.key.is_empty() {
            groups.entry(row.key.clone()).or_default().push(i);
        }
    }
    let mut used = vec![false; rows.len()];
    for idxs in groups.values() {
        for (pos, &i) in idxs.iter().enumerate() {
            if used[i] || !rows[i].known {
                continue;
            }
            for &j in idxs.iter().skip(pos + 1) {
                if used[j] || !rows[j].known {
                    continue;
                }
                if rows[j].abs - rows[i].abs > CHAT_DEDUPE_SECS {
                    break;
                }
                if rows[j].source == rows[i].source {
                    continue;
                }
                used[j] = true;
                break;
            }
        }
    }
    rows.into_iter()
        .enumerate()
        .filter_map(|(i, row)| if used[i] { None } else { Some(row) })
        .collect()
}

/// Чат нескольких записей.
///
/// В конец каждой строки добавляется «Запись»; строки сортируются по началу
/// записи плюс смещение из `чат_весь.csv`. Одинаковые реплики из разных
/// записей склеиваются, если совпали канал, тип, автор и текст и время
/// отличается не больше чем на 120 секунд. Повторы внутри одной записи
/// сохраняются.
#[tauri::command]
fn chat_many(sessions: Vec<String>) -> Result<TableData, String> {
    let mut sources: Vec<(String, String, i64, TableData)> = Vec::new();
    for session in &sessions {
        let dir = resolve_session(session)?;
        let path = with_override(&dir, Path::new("чат_весь.csv"));
        if !path.is_file() {
            continue;
        }
        let dir_name = dir
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let label = recording_label(&dir);
        let source = dir.display().to_string();
        let started = store::recording_started_at(&dir, &dir_name);
        let (header, rows) = read_csv(&path)?;
        sources.push((label, source, started, TableData { header, rows }));
    }
    let mut header: Vec<String> = Vec::new();
    for (_, _, _, t) in &sources {
        for col in &t.header {
            if !header.iter().any(|x| x == col) {
                header.push(col.clone());
            }
        }
    }
    header.push("Запись".into());
    let channel_idx = header.iter().position(|h| h.eq_ignore_ascii_case("канал"));
    let kind_idx = header.iter().position(|h| h.eq_ignore_ascii_case("тип"));
    let author_idx = header.iter().position(|h| h.eq_ignore_ascii_case("id"));
    let nick_idx = header.iter().position(|h| h.eq_ignore_ascii_case("автор"));
    let text_idx = header.iter().position(|h| h.eq_ignore_ascii_case("текст"));
    let mut out: Vec<ChatRow> = Vec::new();
    for (label, source, started, t) in sources {
        let time_idx = t
            .header
            .iter()
            .position(|x| x.eq_ignore_ascii_case("время"))
            .unwrap_or(0);
        for r in t.rows {
            let mut values = vec![String::new(); header.len()];
            for (ci, col) in t.header.iter().enumerate() {
                if let Some(dst) = header.iter().position(|x| x == col) {
                    values[dst] = r.get(ci).cloned().unwrap_or_default();
                }
            }
            let offset = r
                .get(time_idx)
                .and_then(|v| v.trim().parse::<f64>().ok())
                .unwrap_or(0.0);
            // Если начало записи неизвестно, остаётся смещение: внутри одной
            // записи порядок всё равно верный.
            let abs = if started > 0 {
                started as f64 + offset
            } else {
                offset
            };
            let key = match (channel_idx, text_idx) {
                (Some(ch), Some(tx)) => {
                    let author = author_idx
                        .and_then(|i| values.get(i))
                        .filter(|v| !v.is_empty())
                        .or_else(|| nick_idx.and_then(|i| values.get(i)))
                        .cloned()
                        .unwrap_or_default();
                    let kind = kind_idx
                        .and_then(|i| values.get(i))
                        .cloned()
                        .unwrap_or_default();
                    format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        values.get(ch).cloned().unwrap_or_default(),
                        kind,
                        author,
                        values.get(tx).cloned().unwrap_or_default()
                    )
                }
                _ => String::new(),
            };
            values[header.len() - 1] = label.clone();
            out.push(ChatRow {
                abs,
                known: started > 0,
                source: source.clone(),
                key,
                values,
            });
        }
    }
    let out = dedupe_chat(out);
    Ok(TableData {
        header,
        rows: out.into_iter().map(|r| r.values).collect(),
    })
}

/// Сохранить ручную правку таблицы записи (в `Данные\правки`).
#[tauri::command]
fn save_table(session: String, name: String, header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    safe_name(&name)?;
    let dir = resolve_session(&session)?;
    let out = override_session_dir(&dir).join("таблицы");
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    write_csv(&out.join(name), &header, &rows)
}

/// Сохранить ручную правку чата записи (в `Данные\правки`).
#[tauri::command]
fn save_chat(session: String, header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    let dir = resolve_session(&session)?;
    let out = override_session_dir(&dir);
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    write_csv(&out.join("чат_весь.csv"), &header, &rows)
}

/// Колонка CSV по имени заголовка.
#[allow(dead_code)]
fn col(header: &[String], name: &str) -> Option<usize> {
    header.iter().position(|h| h == name)
}

/// Значение ячейки по номеру колонки (пустая строка, если её нет).
#[allow(dead_code)]
fn get(row: &[String], i: Option<usize>) -> String {
    i.and_then(|i| row.get(i)).cloned().unwrap_or_default()
}

/// Слить поля персонажа: свежее перекрывает старое, старые ники и кланы копятся.
#[allow(dead_code)]
fn merge(
    chars: &mut BTreeMap<u32, Character>,
    prev_nicks: &mut BTreeMap<u32, BTreeSet<String>>,
    clan_seen: &mut BTreeMap<u32, BTreeSet<u32>>,
    c: Character,
) {
    let e = chars
        .entry(c.id)
        .or_insert_with(|| Character { id: c.id, ..Default::default() });
    if !c.nick.is_empty() {
        if !e.nick.is_empty() && e.nick != c.nick {
            prev_nicks.entry(c.id).or_default().insert(e.nick.clone());
        }
        e.nick = c.nick;
    }
    if !c.cls.is_empty() {
        e.cls = c.cls;
    }
    if c.guild_id != 0 {
        e.guild_id = c.guild_id;
        clan_seen.entry(c.id).or_default().insert(c.guild_id);
    }
    if !c.guild.is_empty() {
        e.guild = c.guild;
    }
    if !c.level.is_empty() {
        e.level = c.level;
    }
    if !c.post.is_empty() {
        e.post = c.post;
    }
    if !c.merit.is_empty() {
        e.merit = c.merit;
    }
}

/// Все персонажи из всех разборов и базы, слитые по ID.
///
/// Приоритет полей: role_faction (4817) > classes (108) > clan (4503) >
/// entities (92/108), старая база PWtool даёт начальные значения. Свои
/// ручные правки применяются поверх всего.
#[tauri::command]
fn characters(state: tauri::State<DbState>) -> Result<Vec<Character>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.characters()
}

#[derive(Serialize)]
pub struct NewInfo {
    characters: TableData,
    guilds: TableData,
    names: TableData,
    classes: TableData,
    clans: TableData,
    changes: TableData,
    note: String,
    /// Имя записи-источника.
    source: String,
    /// Начало записи (Unix-секунды); 0 — неизвестно.
    started: i64,
}

fn table_data(header: &[&str], rows: Vec<Vec<String>>) -> TableData {
    TableData {
        header: header.iter().map(|s| s.to_string()).collect(),
        rows,
    }
}

fn new_info_sections(info: &NewInfo) -> [(&'static str, &'static str, &TableData); 6] {
    [
        ("characters", "Персонажи", &info.characters),
        ("guilds", "Гильдии", &info.guilds),
        ("names", "Ники", &info.names),
        ("classes", "Классы", &info.classes),
        ("clans", "Кланы", &info.clans),
        ("changes", "Изменения", &info.changes),
    ]
}

fn build_new_info(db: &mut store::Db, session: &str) -> Result<NewInfo, String> {
    let rows = db.new_info(session)?.unwrap_or_default();
    let source = Path::new(session)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "запись".to_string());
    let started = store::recording_started_at(Path::new(session), &source);
    Ok(NewInfo {
        characters: table_data(
            &["id", "Ник", "Класс", "Уровень", "ID клана", "Клан", "Должность", "Доблесть"],
            rows.characters,
        ),
        guilds: table_data(
            &["ID", "Название", "Участников", "Единство", "Ранг", "Мастер"],
            rows.guilds,
        ),
        names: table_data(&["ID", "Текущий ник", "Новый ник"], rows.names),
        classes: table_data(&["ID", "Ник", "Новый класс"], rows.classes),
        clans: table_data(
            &["ID", "Ник", "ID клана", "Клан", "Должность"],
            rows.clans,
        ),
        changes: table_data(
            &["Объект", "ID", "Имя", "Поле", "Было", "Стало", "Дата"],
            rows.changes,
        ),
        note: "Показано, что эта запись добавила к базе по сравнению с более ранними записями. Повторные значения и уже известные объекты не считаются новыми; технические поля пакета (время, тип) в изменения не попадают. Дата — начало записи: отдельного времени у наблюдения нет.".into(),
        source,
        started,
    })
}

/// Что запись добавила к базе по сравнению с более ранними записями.
#[tauri::command]
fn new_info(state: tauri::State<DbState>, session: String) -> Result<NewInfo, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    build_new_info(&mut db, &session)
}

/// Выгрузить все разделы «Новой информации» в CSV и один Markdown.
///
/// В каждой строке CSV есть колонка «Источник», чтобы файл не терял
/// происхождение после пересылки.
#[tauri::command]
fn new_info_export(
    state: tauri::State<DbState>,
    session: String,
) -> Result<Vec<String>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let info = build_new_info(&mut db, &session)?;
    let dir = report_day_dir("Новая информация", &info.source, Some(info.started))
        .join(safe_folder_name(&info.source));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let mut files = Vec::new();
    let mut md = format!(
        "# Новая информация\n\nИсточник: `{}`\n\nНачало записи: {}\n\n{}\n",
        info.source,
        if info.started > 0 {
            format!("{} МСК", msk_date(info.started))
        } else {
            "неизвестно".to_string()
        },
        info.note
    );
    for (id, title, data) in new_info_sections(&info) {
        let mut header = data.header.clone();
        header.push("Источник".into());
        let rows = data
            .rows
            .iter()
            .map(|r| {
                let mut row = r.clone();
                row.push(info.source.clone());
                row
            })
            .collect::<Vec<_>>();
        let csv = dir.join(format!("{id}.csv"));
        write_csv(&csv, &header, &rows)?;
        files.push(csv.display().to_string());
        md.push_str(&format!("\n## {title}\n\n"));
        let head = header.iter().map(|s| s.as_str()).collect::<Vec<_>>();
        md.push_str(&gvg::md_table(&head, &rows));
    }
    let md_path = dir.join("новая_информация.md");
    std::fs::write(&md_path, md)
        .map_err(|e| format!("не удалось записать {}: {e}", md_path.display()))?;
    files.push(md_path.display().to_string());
    Ok(files)
}

#[derive(Serialize)]
pub struct MeritPoint {
    id: u32,
    nick: String,
    ts: i64,
    merit: i64,
}

#[derive(Serialize)]
pub struct UnityPoint {
    id: u32,
    name: String,
    ts: i64,
    unity: i64,
}

/// Доблесть состава клана по записям.
#[tauri::command]
fn merit_clan(state: tauri::State<DbState>) -> Result<Vec<MeritPoint>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    Ok(db
        .merit_points()?
        .into_iter()
        .map(|(id, nick, ts, merit)| MeritPoint { id, nick, ts, merit })
        .collect())
}

/// Рейтинг единства гильдий по записям.
#[tauri::command]
fn merit_unity(state: tauri::State<DbState>) -> Result<Vec<UnityPoint>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    Ok(db
        .unity_points()?
        .into_iter()
        .map(|(id, name, ts, unity)| UnityPoint { id, name, ts, unity })
        .collect())
}

/// Удалить строку из «Доблести»: персонажа или гильдию (можно вернуть в «Скрытых»).
#[tauri::command]
fn merit_hide(state: tauri::State<DbState>, entity: String, id: u32) -> Result<(), String> {
    let entity = match entity.as_str() {
        "character" => "merit_character",
        "guild" => "merit_guild",
        _ => return Err("неизвестный вид строки".into()),
    };
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.hide_entity(entity, id)
}

/// Выгрузить сравнение состава клана в CSV.
#[tauri::command]
fn roster_export(
    name: String,
    header: Vec<String>,
    rows: Vec<Vec<String>>,
) -> Result<String, String> {
    safe_name(&name)?;
    let dir = report_day_dir("Доблесть", &name, None);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let path = dir.join(&name);
    write_csv(&path, &header, &rows)?;
    Ok(path.display().to_string())
}

/// Гильдии из базы и всех записей, слитые по ID.
#[tauri::command]
fn guilds(state: tauri::State<DbState>) -> Result<Vec<Guild>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.guilds()
}
fn character_nicknames(db: &store::Db) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    let Ok(mut stmt) = db
        .connection()
        .prepare("SELECT id, nickname FROM characters")
    else {
        return map;
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
    }) else {
        return map;
    };
    for row in rows.flatten() {
        if !row.1.trim().is_empty() {
            map.insert(row.0, row.1);
        }
    }
    map
}

/// Учёт самоцветов грёз по всем своим персонажам из записей.
#[tauri::command]
fn gems_report(state: tauri::State<DbState>) -> Result<Vec<gems::GemSnapshot>, String> {
    let nicknames = {
        let db = state.0.lock().map_err(|e| e.to_string())?;
        character_nicknames(&db)
    };
    Ok(gems::report(&nicknames))
}

/// Персонажи и самоцветы в идущей прямо сейчас записи.
#[tauri::command]
fn live_characters(
    capture: tauri::State<CaptureState>,
    state: tauri::State<DbState>,
) -> Result<Vec<gems::GemSnapshot>, String> {
    let dir = {
        let guard = capture.0.lock().map_err(|e| e.to_string())?;
        guard
            .active
            .as_ref()
            .and_then(|h| h.pcap.parent().map(|p| p.to_path_buf()))
    };
    let Some(dir) = dir else {
        return Ok(Vec::new());
    };
    let nicknames = {
        let db = state.0.lock().map_err(|e| e.to_string())?;
        character_nicknames(&db)
    };
    Ok(gems::live_report(&dir, &nicknames))
}

/// Сохранить ручную правку персонажа (поверх всех записей).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn character_save(
    state: tauri::State<DbState>,
    id: u32,
    nick: String,
    cls: String,
    guild: String,
    guild_id: u32,
    level: String,
    post: String,
) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.save_character(id, &nick, &cls, &guild, guild_id, &level, &post)
}
/// Скрыть персонажа из базы (запись остаётся в CSV и восстанавливается вручную).
#[tauri::command]
fn character_delete(state: tauri::State<DbState>, id: u32) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.hide_entity("character", id)
}
/// Сохранить ручную правку гильдии.
#[tauri::command]
fn guild_save(
    state: tauri::State<DbState>,
    id: u32,
    name: String,
    members: u32,
    master: u32,
) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.save_guild(id, &name, members, master)
}
/// Скрыть гильдию из базы.
#[tauri::command]
fn guild_delete(state: tauri::State<DbState>, id: u32) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.hide_entity("guild", id)
}
/// Удалить запись: папка переезжает в `_Удалённые`, откуда её можно вернуть вручную.
#[tauri::command]
fn delete_recording(state: tauri::State<DbState>, path: String) -> Result<String, String> {
    let dir = resolve_session(&path)?;
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "запись".into());
    let root = recording_roots()
        .into_iter()
        .find(|r| dir.starts_with(r))
        .ok_or_else(|| "папка записи вне известных каталогов".to_string())?;
    let trash = root.join("_Удалённые");
    std::fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    let mut dst = trash.join(&name);
    if dst.exists() {
        dst = trash.join(format!("{name} {}", now_uniq()));
    }
    std::fs::rename(&dir, &dst).map_err(|e| e.to_string())?;
    // Записи в корзине не должны учитываться в базе.
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    let removed = db.remove_sessions(&[dir.display().to_string()])?;
    Ok(format!(
        "{}\nиз базы убрано сессий: {removed}",
        dst.display()
    ))
}

/// Удалить запись из корзины навсегда.
#[tauri::command]
fn delete_recording_forever(path: String) -> Result<String, String> {
    let dir = std::fs::canonicalize(&path)
        .map_err(|e| format!("папка не найдена: {path}: {e}"))?;
    let mut inside = false;
    for root in recording_roots() {
        let trash = root.join("_Удалённые");
        let Ok(trash) = std::fs::canonicalize(&trash) else {
            continue;
        };
        if dir.parent() == Some(trash.as_path()) {
            inside = true;
            break;
        }
    }
    if !inside {
        return Err("удалять навсегда можно только записи из корзины".into());
    }
    std::fs::remove_dir_all(&dir)
        .map_err(|e| format!("не удалось удалить {}: {e}", dir.display()))?;
    Ok(format!("удалено навсегда: {}", dir.display()))
}

/// Записи в `_Удалённые`: можно вернуть одной командой.
#[tauri::command]
fn deleted_recordings() -> Result<Vec<Recording>, String> {
    let mut out = Vec::new();
    let own = recordings_root();
    for root in recording_roots() {
        let trash = root.join("_Удалённые");
        let Ok(rd) = std::fs::read_dir(&trash) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let mut tables: Vec<String> = std::fs::read_dir(path.join("таблицы"))
                .map(|rd| {
                    rd.flatten()
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .filter(|n| n.ends_with(".csv"))
                        .collect()
                })
                .unwrap_or_default();
            tables.sort();
            let mut files: Vec<String> = std::fs::read_dir(&path)
                .map(|rd| {
                    rd.flatten()
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .filter(|n| n.ends_with(".csv"))
                        .collect()
                })
                .unwrap_or_default();
            files.sort();
            let decoded = recording_decoded(&path);
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let pcap = pcap_in(&path)
                .map(|p| p.display().to_string())
                .unwrap_or_default();
            let has_pcap = !pcap.is_empty();
            let has_keys = path.join("ключи.txt").is_file()
                || override_session_dir(&path).join("ключи.txt").is_file();
            out.push(Recording {
                started: store::recording_started_at(&path, &name),
                name,
                pcap,
                path: path.display().to_string(),
                size: dir_size(&path),
                decoded,
                tables,
                files,
                has_chat: path.join("чат_весь.csv").exists(),
                modified,
                excluded: false,
                incoming: root != own,
                has_pcap,
                has_keys,
                error: recording_error(&path),
                in_db: false,
                busy: false,
            });
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(out)
}

/// Вернуть запись из `_Удалённые` в основную папку.
#[tauri::command]
fn restore_recording(state: tauri::State<DbState>, path: String) -> Result<String, String> {
    let dst = restore_recording_files(&path)?;
    // Возвращённую запись сразу вносим обратно в базу.
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ingest_session(&dst)?;
    Ok(dst.display().to_string())
}

fn restore_recording_files(path: &str) -> Result<PathBuf, String> {
    let dir = PathBuf::from(path);
    if !dir.is_dir() {
        return Err(format!("нет папки {}", dir.display()));
    }
    let root = recording_roots()
        .into_iter()
        .find(|r| dir.starts_with(r.join("_Удалённые")))
        .ok_or_else(|| "папка не из корзины записей".to_string())?;
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| "не удалось определить имя записи".to_string())?;
    let mut dst = root.join(&name);
    if dst.exists() {
        dst = root.join(format!("{} {}", name, now_uniq()));
    }
    std::fs::rename(&dir, &dst).map_err(|e| e.to_string())?;
    Ok(dst)
}

/// Стандартная папка записей (в корне проекта).
#[tauri::command]
fn default_capture_dir() -> String {
    recordings_root().display().to_string()
}

/// Запустить живую ссылку на карту (HTTP + WebSocket на этой машине).
fn rpc_arg_str(v: &serde_json::Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(|s| s.to_string())
}

fn rpc_req_str(v: &serde_json::Value, key: &str) -> Result<String, String> {
    rpc_arg_str(v, key).ok_or_else(|| format!("RPC: нет строкового поля {key}"))
}

fn rpc_req_u32(v: &serde_json::Value, key: &str) -> Result<u32, String> {
    v.get(key)
        .and_then(|x| x.as_u64())
        .map(|x| x as u32)
        .ok_or_else(|| format!("RPC: нет целого поля {key}"))
}

fn rpc_strings(v: &serde_json::Value, key: &str) -> Result<Vec<String>, String> {
    serde_json::from_value(v.get(key).cloned().unwrap_or(serde_json::Value::Null))
        .map_err(|e| format!("RPC: поле {key}: {e}"))
}

fn rpc_out<T: Serialize>(value: T) -> Result<serde_json::Value, String> {
    serde_json::to_value(value).map_err(|e| e.to_string())
}

/// Локальный RPC для страницы живой ссылки: те же данные ГВГ, без выгрузок.
fn live_rpc_db(
    db: &store::Db,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    match cmd {
        "recent_chat" => rpc_out(db.recent_chat(
            args.get("limit").and_then(|v| v.as_u64()).unwrap_or(8) as usize,
        )?),
        "gvg_events" => rpc_out(gvg::event_list(db)?),
        "gvg_chronicle" => rpc_out(gvg::chronicle(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_report" => rpc_out(gvg::build(db, &rpc_req_str(&args, "session")?)?),
        "gvg_report_many" => rpc_out(gvg::build_many(db, &rpc_strings(&args, "sessions")?)?),
        "gvg_report_many_period" => rpc_out(gvg::build_period(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_coverage" => rpc_out(gvg::coverage_union(db, &rpc_strings(&args, "sessions")?)?),
        "gvg_history_many" => rpc_out(gvg::history_many(db, &rpc_strings(&args, "sessions")?)?),
        "gvg_structures" => rpc_out(gvg::structures(
            db,
            &rpc_req_str(&args, "session")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_structures_many" => rpc_out(gvg::structures_many(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_map" => rpc_out(gvg::map(
            db,
            &rpc_req_str(&args, "session")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_map_many" => rpc_out(gvg::map_many(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_focus" => rpc_out(gvg::focus_many(
            db,
            &rpc_strings(&args, "sessions")?,
            rpc_req_u32(&args, "id")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_journal" => rpc_out(gvg::journal_many(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_journal_pairs" => rpc_out(gvg::journal_pairs(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
            &rpc_req_str(&args, "kind")?,
            rpc_req_u32(&args, "skill")?,
        )?),
        "gvg_duel" => rpc_out(gvg::duel_many(
            db,
            &rpc_strings(&args, "sessions")?,
            rpc_req_u32(&args, "a")?,
            rpc_req_u32(&args, "b")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_assist" => rpc_out(gvg::assist_many(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
            &rpc_arg_str(&args, "query").unwrap_or_default(),
        )?),
        "gvg_deaths" => rpc_out(gvg::deaths(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_players" => rpc_out(gvg::players(
            db,
            &rpc_req_str(&args, "session")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_players_many" => rpc_out(gvg::players_many(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_heal" => rpc_out(gvg::heal_report(
            db,
            &rpc_strings(&args, "sessions")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        "gvg_effects" => rpc_out(gvg::effects(
            db,
            &rpc_strings(&args, "sessions")?,
            rpc_req_u32(&args, "id")?,
            &event_period(rpc_arg_str(&args, "period"), rpc_arg_str(&args, "date")),
        )?),
        other => Err(format!("RPC: неизвестная команда {other}")),
    }
}

#[tauri::command]
async fn live_start(
    state: tauri::State<'_, LiveState>,
    db: tauri::State<'_, DbState>,
    app: tauri::AppHandle,
    html: String,
    name: String,
) -> Result<String, String> {
    let old = state.0.lock().map_err(|e| e.to_string())?.take();
    drop(old);
    let dir = report_day_dir("ГВГ", &name, None).join(safe_folder_name(&name));
    let db_arc = db.0.clone();
    let rpc: live::RpcFn = Arc::new(move |cmd, args| {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        live_rpc_db(&db, cmd, args)
    });
    let mut handle = live::start(html, Some(dir.join("зарисовки.json")), Some(rpc)).await?;
    let local_url = handle.url.clone();
    let mut tunnel = None;
    if let Some(port) = parse_local_port(&local_url) {
        // localtunnel быстрый и работает там, где Cloudflare Tunnel недоступен; cloudflared — запасной.
        if let Ok((local, origin)) = localtunnel::start(port).await {
            handle.url = with_tunnel_origin(&local_url, &origin);
            tunnel = Some(LiveTunnel::Local(local));
        }
        if tunnel.is_none() {
            // Сначала ищем встроенный в ресурсы cloudflared.exe, затем в PATH.
            let mut bundled = vec![Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("cloudflared.exe")];
            if let Ok(res) = app.path().resource_dir() {
                bundled.push(res.join("resources").join("cloudflared.exe"));
                bundled.push(res.join("cloudflared.exe"));
            }
            let started = tauri::async_runtime::spawn_blocking(move || {
                launch_cloudflared(port, &bundled)
            })
            .await
            .ok()
            .flatten();
            if let Some((child, origin)) = started {
                handle.url = with_tunnel_origin(&local_url, &origin);
                tunnel = Some(LiveTunnel::Cloudflared(child));
            }
        }
    }
    let url = handle.url.clone();
    *state.0.lock().map_err(|e| e.to_string())? = Some(LiveSession { handle, tunnel });
    Ok(url)
}

/// Остановить живую ссылку.
#[tauri::command]
fn live_stop(state: tauri::State<LiveState>) -> Result<String, String> {
    let old = state.0.lock().map_err(|e| e.to_string())?.take();
    match old {
        Some(_session) => Ok("живая ссылка остановлена".into()),
        None => Ok("живая ссылка не запущена".into()),
    }
}

/// Разослать список ключевых таргетов всем зрителям живой ссылки.
#[tauri::command]
fn live_targets(state: tauri::State<LiveState>, list: Vec<String>) -> Result<(), String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    match guard.as_ref() {
        Some(session) => session.handle.set_targets(list),
        // Живая ссылка не запущена: рассылать некуда.
        None => Ok(()),
    }
}

/// Адрес запущенной живой ссылки.
#[tauri::command]
fn live_status(state: tauri::State<LiveState>) -> Option<String> {
    state
        .0
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.handle.url.clone()))
}

/// Живой сервер и (если найден) туннель.
struct LiveSession {
    handle: live::LiveHandle,
    tunnel: Option<LiveTunnel>,
}

enum LiveTunnel {
    Cloudflared(Child),
    Local(localtunnel::LocalTunnel),
}

impl Drop for LiveSession {
    fn drop(&mut self) {
        self.handle.stop();
        match self.tunnel.take() {
            Some(LiveTunnel::Cloudflared(mut child)) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            Some(LiveTunnel::Local(local)) => drop(local),
            None => {}
        }
    }
}

fn with_tunnel_origin(local_url: &str, origin: &str) -> String {
    let query = local_url
        .split_once('?')
        .map(|(_, q)| q)
        .unwrap_or_default();
    if query.is_empty() {
        format!("{origin}/")
    } else {
        format!("{origin}/?{query}")
    }
}

fn parse_local_port(url: &str) -> Option<u16> {
    let rest = url.split("://").nth(1)?;
    let host = rest.split('/').next()?;
    host.rsplit(':').next()?.parse().ok()
}

fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_tunnel_url(line: &str) -> Option<String> {
    let line = strip_ansi(line);
    for raw in line.split_whitespace() {
        let tok = raw.trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | ')' | ',' | ';'));
        if !tok.starts_with("https://") {
            continue;
        }
        if let Some(pos) = tok.find(".trycloudflare.com") {
            return Some(tok[..pos + ".trycloudflare.com".len()].to_string());
        }
    }
    None
}

fn find_cloudflared(extra: &[PathBuf]) -> Option<PathBuf> {
    for p in extra {
        if p.is_file() {
            return Some(p.clone());
        }
    }
    let names: &[&str] = if cfg!(windows) {
        &["cloudflared.exe", "cloudflared"]
    } else {
        &["cloudflared"]
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            for name in names {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    let mut cands = vec![
        PathBuf::from(r"C:\Program Files (x86)\cloudflared\cloudflared.exe"),
        PathBuf::from(r"C:\Program Files\cloudflared\cloudflared.exe"),
        PathBuf::from(r"C:\cloudflared\cloudflared.exe"),
    ];
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        cands.push(
            PathBuf::from(&local).join("Microsoft/WinGet/Links/cloudflared.exe"),
        );
        if let Ok(entries) = std::fs::read_dir(PathBuf::from(&local).join("Microsoft/WinGet/Packages")) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_lowercase();
                if name.contains("cloudflare") || name.contains("cloudflared") {
                    let direct = e.path().join("cloudflared.exe");
                    if direct.is_file() {
                        cands.push(direct);
                    }
                }
            }
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        cands.push(PathBuf::from(profile).join("scoop/shims/cloudflared.exe"));
    }
    cands.into_iter().find(|p| p.is_file())
}

fn pipe_lines<R: std::io::Read + Send + 'static>(
    reader: R,
    tx: std::sync::mpsc::Sender<String>,
) {
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(reader).lines().map_while(Result::ok) {
            let _ = tx.send(line);
        }
    });
}

fn launch_cloudflared(port: u16, extra: &[PathBuf]) -> Option<(Child, String)> {
    let exe = find_cloudflared(extra)?;
    let mut cmd = Command::new(&exe);
    cmd.args([
        "tunnel",
        "--url",
        &format!("http://127.0.0.1:{port}"),
        "--no-autoupdate",
        "--protocol",
        "http2",
    ]);
    // Go HTTP/2 к api.trycloudflare.com на части сетей/VPN зависает; HTTP/1.1 работает.
    cmd.env("GODEBUG", "http2client=0");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    if let Some(out) = child.stdout.take() {
        pipe_lines(out, tx.clone());
    }
    if let Some(err) = child.stderr.take() {
        pipe_lines(err, tx.clone());
    }
    drop(tx);
    // Ссылку отдаём только после регистрации на edge, иначе она какое-то время нерабочая.
    let deadline = Instant::now() + Duration::from_secs(40);
    let mut tunnel_url = None;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match rx.recv_timeout(left.min(Duration::from_millis(500))) {
            Ok(line) => {
                if tunnel_url.is_none() {
                    tunnel_url = parse_tunnel_url(&line);
                }
                if line.contains("Registered tunnel connection") {
                    if let Some(url) = &tunnel_url {
                        return Some((child, url.clone()));
                    }
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

/// Путь к clan.csv самой свежей записи, где он есть.
#[allow(dead_code)]
fn latest_clan_path() -> Option<PathBuf> {
    for rec in recordings_inner(&BTreeSet::new()).ok()? {
        let path = Path::new(&rec.path).join("таблицы").join("clan.csv");
        if path.exists() {
            return Some(path);
        }
    }
    None
}

/// Своя правка «Моего клана», не перезаписывающая CSV записи.
fn my_clan_override_path() -> PathBuf {
    data_root().join("База").join("мой_клан.csv")
}

/// Список клана: своя правка, иначе таблица `clan.csv` последней записи.
#[tauri::command]
fn my_clan(state: tauri::State<DbState>) -> Result<TableData, String> {
    let override_path = my_clan_override_path();
    if override_path.exists() {
        let (header, rows) = read_csv(&override_path)?;
        return Ok(TableData { header, rows });
    }
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.my_clan()?
        .ok_or_else(|| "в базе нет состава клана".to_string())
}
/// Сохранить свою правку списка клана (не трогая исходную запись).
#[tauri::command]
fn my_clan_save(header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    let path = my_clan_override_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    write_csv(&path, &header, &rows)
}

/// Отметка времени для имени папки, если такая уже есть.
fn now_uniq() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Прочитать CSV с разделителем «;» и BOM (формат выгрузок PWtool).
pub(crate) fn read_csv(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("не удалось прочитать {}: {e}", path.display()))?;
    let text = text.trim_start_matches('\u{feff}');
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let header: Vec<String> =
        parse_csv_line(lines.next().ok_or_else(|| format!("пустой файл: {}", path.display()))?);
    let rows = lines.map(parse_csv_line).collect();
    Ok((header, rows))
}

/// Разобрать строку CSV с кавычками и разделителем «;».
fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ';' if !quoted => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(c),
        }
    }
    out.push(cur.trim().to_string());
    out
}

/// Значение CSV: кавычки, если внутри есть разделитель.
fn csv_escape(s: &str) -> String {
    if s.contains(';') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Записать CSV в формате выгрузок PWtool (BOM + «;»).
pub(crate) fn write_csv(path: &Path, header: &[String], rows: &[Vec<String>]) -> Result<(), String> {
    let mut text = String::from("\u{feff}");
    text.push_str(&header.iter().map(|h| csv_escape(h)).collect::<Vec<_>>().join(";"));
    text.push('\n');
    for r in rows {
        text.push_str(&r.iter().map(|c| csv_escape(c)).collect::<Vec<_>>().join(";"));
        text.push('\n');
    }
    std::fs::write(path, text).map_err(|e| format!("не удалось записать {}: {e}", path.display()))
}

/// Выбрать папку системным проводником.
#[tauri::command]
fn pick_folder(start: Option<String>) -> Option<String> {
    let mut d = rfd::FileDialog::new();
    if let Some(s) = start.filter(|s| !s.is_empty()) {
        d = d.set_directory(s);
    }
    d.pick_folder().map(|p| p.display().to_string())
}

/// Открыть папку в проводнике Windows.
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("папка не найдена: {path}"));
    }
    std::process::Command::new("explorer")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("не удалось открыть {}: {e}", dir.display()))?;
    Ok(())
}

/// Выбрать файлы системным проводником (`filters` — расширения без точки).
#[tauri::command]
fn pick_files(filters: Vec<String>) -> Vec<String> {
    let refs: Vec<&str> = filters.iter().map(String::as_str).collect();
    let mut d = rfd::FileDialog::new();
    if !refs.is_empty() {
        d = d.add_filter("Файлы", &refs);
    }
    d.pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.display().to_string())
        .collect()
}


/// Идущая запись трафика в pcap.
struct LiveKeys {
    /// Сколько разных ключевых пар выведено (новые после перезахода растут).
    keys: usize,
}

/// Сообщение фоновому живому декодеру.
enum LiveMsg {
    Packet(f64, Vec<u8>),
    /// Барьер: дождаться обработки всех ранее отправленных пакетов.
    Flush(std::sync::mpsc::Sender<()>),
}

/// Живой декодер и захват: переживают остановку записи, чтобы следующая
/// запись продолжила RC4/MPPC-состояние текущего соединения без перезахода.
struct CaptureCore {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    live_thread: JoinHandle<()>,
    writer: Arc<Mutex<Option<pwcap::pcapio::PcapWriter<BufWriter<std::fs::File>>>>>,
    live_tx: std::sync::mpsc::Sender<LiveMsg>,
    target: Arc<Mutex<Option<LiveTarget>>>,
    packets: Arc<AtomicU64>,
    bytes: Arc<AtomicU64>,
    /// Сколько пакетов отброшено фильтром чужих протоколов/портов.
    skipped: Arc<AtomicU64>,
    /// Расшифровано пакетов живым декодером.
    decoded_packets: Arc<Mutex<u64>>,
    live: Arc<Mutex<LiveKeys>>,
    live_times: Arc<Mutex<BTreeMap<usize, PacketTimes>>>,
    /// Отсортированный набор IP, который слушает этот захват.
    targets: Vec<[u8; 4]>,
}

/// Текущая активная запись поверх живого захвата.
struct CaptureHandle {
    core: CaptureCore,
    pcap: PathBuf,
    started: Instant,
    /// Запись запущена внешним управлением (лаунчер/твиноферма):
    /// её можно автоматически остановить, когда закроются все окна игры.
    auto: bool,
    /// Последний сигнал «запустить запись» от Твинофермы: сбрасывает таймер
    /// автостопа, пока идут повторные запуски персонажей/пати.
    last_launch: Arc<Mutex<Instant>>,
}

struct CaptureInner {
    active: Option<CaptureHandle>,
    /// Тёплый захват после ручной остановки: пакеты продолжают проходить
    /// через движок в память, но не пишутся на диск.
    warm: Option<CaptureCore>,
}

/// Фоновый живой декодер: принимает сырые IP-пакеты во время записи,
/// сразу выводит ключи из рукопожатий и пишет расшифрованные потоки в
/// `<запись>\расшифровка\` + `времена.json`.
///
/// После остановки записи поток продолжает работать без цели (`target = None`):
/// так состояние RC4/MPPC не теряется к следующему старту.
#[allow(clippy::too_many_arguments)]
fn live_decoder_loop(
    live_rx: std::sync::mpsc::Receiver<LiveMsg>,
    keys_path: PathBuf,
    target: Arc<Mutex<Option<LiveTarget>>>,
    stop_live: Arc<AtomicBool>,
    live: Arc<Mutex<LiveKeys>>,
    _decoded_packets: Arc<Mutex<u64>>,
    live_times: Arc<Mutex<BTreeMap<usize, PacketTimes>>>,
) {
    let store = pwcap::KeyStore::new(Some(&keys_path.display().to_string()));
    let mut engine = pwcap::Engine::new(Some(store), 29000);
    engine.add_sink(Box::new(SwitchSink(target.clone())));
    let mut deriver = pwkeys::LiveDeriver::new();
    let mut key_pairs: HashSet<([u8; 16], [u8; 16])> = HashSet::new();
    let mut frames = 0u64;
    let mut last_times = Instant::now();
    let write_times = |times: &Arc<Mutex<BTreeMap<usize, PacketTimes>>>, dir: &Path| {
        write_times_file(times, dir);
    };
    let current_dir = |target: &Arc<Mutex<Option<LiveTarget>>>| -> Option<PathBuf> {
        target.lock().ok().and_then(|g| g.as_ref().map(|t| t.streams_dir.clone()))
    };
    loop {
        if stop_live.load(Ordering::SeqCst) {
            break;
        }
        match live_rx.recv_timeout(Duration::from_millis(150)) {
            Ok(LiveMsg::Packet(ts, data)) => {
                frames += 1;
                if let Some(seg) = pwcap::net::parse_frame(&data, 101, ts) {
                    let fresh = deriver.feed(&seg);
                    if !fresh.is_empty() {
                        let mut lines = Vec::new();
                        for k in &fresh {
                            if key_pairs.insert((k.kc, k.ks)) {
                                if let Ok(mut l) = live.lock() {
                                    l.keys = key_pairs.len();
                                }
                            }
                            lines.push(format!(
                                "conn={}|kc={}|ks={}",
                                k.conn,
                                pwkeys::hex(&k.kc),
                                pwkeys::hex(&k.ks)
                            ));
                        }
                        let _ = merge_key_lines(&keys_path, lines.clone());
                        // Ключи, выведенные во время записи, сохраняем и рядом с ней.
                        if let Some(local) = target
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().map(|t| t.local_keys.clone()))
                        {
                            let _ = merge_key_lines(&local, lines.clone());
                        }
                        if let Some(ks) = engine.keystore_mut() {
                            for line in &lines {
                                ks.add_line(line);
                            }
                        }
                        engine.poll();
                    }
                    engine.feed_segment(&seg);
                    if frames % 256 == 0 {
                        engine.poll();
                    }
                }
            }
            Ok(LiveMsg::Flush(ack)) => {
                engine.poll();
                if let Some(dir) = current_dir(&target) {
                    write_times(&live_times, &dir);
                }
                let _ = ack.send(());
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                engine.poll();
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if last_times.elapsed() >= Duration::from_millis(500) {
            if let Some(dir) = current_dir(&target) {
                write_times(&live_times, &dir);
            }
            last_times = Instant::now();
        }
    }
    engine.close();
    if let Some(dir) = current_dir(&target) {
        write_times(&live_times, &dir);
    }
}

/// Дождаться, пока живой декодер обработает все уже отправленные пакеты.
fn flush_live(tx: &std::sync::mpsc::Sender<LiveMsg>) {
    let (ack_tx, ack_rx) = std::sync::mpsc::channel();
    if tx.send(LiveMsg::Flush(ack_tx)).is_ok() {
        let _ = ack_rx.recv_timeout(Duration::from_secs(3));
    }
}

fn write_times_file(times: &Arc<Mutex<BTreeMap<usize, PacketTimes>>>, dir: &Path) {
    let Ok(t) = times.lock() else { return };
    if t.is_empty() {
        return;
    }
    let Ok(json) = serde_json::to_string(&*t) else { return };
    let tmp = dir.join("времена.json.tmp");
    let dst = dir.join("времена.json");
    if std::fs::write(&tmp, &json).is_ok() && std::fs::rename(&tmp, &dst).is_err() {
        let _ = std::fs::remove_file(&dst);
        let _ = std::fs::rename(&tmp, &dst);
    }
}

/// Подготовить папку новой записи (pcap создаётся отдельно).
fn prepare_capture_recording(dir: &str) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Каждый запуск записи — отдельная папка с датой и временем по Москве.
    let rec_dir = dir.join(msk_stamp());
    std::fs::create_dir_all(&rec_dir).map_err(|e| e.to_string())?;
    // Точное начало записи: по нему строятся времена в отчётах.
    let started_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    std::fs::write(rec_dir.join("session_start.txt"), started_epoch.to_string())
        .map_err(|e| e.to_string())?;
    // Точный якорь времени (SNTP) в общем манифесте записи; без сети
    // остаются системные часы.
    pwcap::clock::write_manifest(
        &rec_dir,
        "pw-warden",
        env!("CARGO_PKG_VERSION"),
        "",
        started_epoch,
    )
    .map_err(|e| e.to_string())?;
    let pcap = rec_dir.join("запись.pcap");
    let streams_dir = rec_dir.join("расшифровка");
    std::fs::create_dir_all(&streams_dir).map_err(|e| e.to_string())?;
    Ok((rec_dir, pcap, streams_dir))
}

/// Остановить тёплый захват совсем (освободить raw-сокеты и поток декодера).
fn shutdown_capture_core(core: CaptureCore) {
    core.stop.store(true, Ordering::SeqCst);
    if let Ok(mut w) = core.writer.lock() {
        let _ = w.take();
    }
    if let Ok(mut t) = core.target.lock() {
        let _ = t.take();
    }
    for t in core.threads {
        let _ = t.join();
    }
    let _ = core.live_thread.join();
}

/// Состояние записи для индикатора в интерфейсе.
#[derive(Serialize)]
struct CaptureStatus {
    running: bool,
    pcap: String,
    packets: u64,
    bytes: u64,
    /// Пакеты посторонних программ, которые не записываются.
    skipped: u64,
    seconds: f64,
    handshakes: usize,
    keys: usize,
    /// Сколько пакетов уже расшифровано в файлы во время записи.
    decoded_packets: u64,
}

/// Общее состояние записи: одновременно идёт не более одной.
#[derive(Clone)]
struct CaptureState(Arc<Mutex<CaptureInner>>);

/// Своя база: один писатель, чтение через те же команды.
struct DbState(Arc<Mutex<store::Db>>);

#[derive(Default)]
struct LiveState(Mutex<Option<LiveSession>>);

/// Одна задача разбора: папка записи и её pcap.
#[derive(Clone, Debug, PartialEq, Eq)]
struct DecodeJob {
    dir: PathBuf,
    pcap: PathBuf,
    name: String,
}

/// Очередь фоновых задач: одна выполняется, остальные ждут.
///
/// Раньше одновременно разрешалась только одна задача, и переразбор во время
/// пакетной расшифровки отклонялся. Теперь задачи встают в очередь.
struct DecodeState {
    queue: Arc<Mutex<std::collections::VecDeque<DecodeJob>>>,
    /// Задача, которую обрабатывают прямо сейчас.
    current: Arc<Mutex<Option<DecodeJob>>>,
    running: Arc<AtomicBool>,
    /// Отмена текущей задачи: после неё очередь продолжается.
    cancel: Arc<AtomicBool>,
    /// Полная остановка: очередь очищается, текущая задача обрывается.
    halt: Arc<AtomicBool>,
    progress: Arc<Mutex<DecodeProgress>>,
}

impl Default for DecodeState {
    fn default() -> Self {
        Self {
            queue: Arc::new(Mutex::new(std::collections::VecDeque::new())),
            current: Arc::new(Mutex::new(None)),
            running: Arc::new(AtomicBool::new(false)),
            cancel: Arc::new(AtomicBool::new(false)),
            halt: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(Mutex::new(DecodeProgress::default())),
        }
    }
}

#[derive(Clone, Default, Serialize)]
struct DecodeQueueItem {
    path: String,
    name: String,
    running: bool,
}

#[derive(Clone, Default, Serialize)]
struct DecodeProgress {
    done: usize,
    total: usize,
    /// Сколько задач ещё ждёт в очереди.
    queued: usize,
    name: String,
    /// Этап: start, keys, decode, tables, db, done, cancelled, error.
    status: String,
    /// Текст ошибки текущей записи, если этап завершился неудачно.
    error: String,
    /// Процент внутри этапа расшифровки (по прочитанным байтам pcap).
    percent: Option<u8>,
    /// Идёт ли задача прямо сейчас (для восстановления текста на странице).
    running: bool,
    /// Текущая задача и очередь: каждую запись можно отменить отдельно.
    items: Vec<DecodeQueueItem>,
}

/// Текущая задача и очередь для интерфейса.
fn decode_queue_items(job: &DecodeState) -> Vec<DecodeQueueItem> {
    let mut items = Vec::new();
    if let Ok(cur) = job.current.lock() {
        if let Some(j) = cur.as_ref() {
            items.push(DecodeQueueItem {
                path: j.dir.display().to_string(),
                name: j.name.clone(),
                running: true,
            });
        }
    }
    if let Ok(q) = job.queue.lock() {
        for j in q.iter() {
            items.push(DecodeQueueItem {
                path: j.dir.display().to_string(),
                name: j.name.clone(),
                running: false,
            });
        }
    }
    items
}

/// Поставить задачи в очередь без повторов.
///
/// Задача, которая уже выполняется или ждёт, второй раз не добавляется.
fn enqueue_decode_jobs(job: &DecodeState, jobs: Vec<DecodeJob>) -> usize {
    let current = job
        .current
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|j| j.dir.clone()));
    let Ok(mut q) = job.queue.lock() else {
        return 0;
    };
    let mut added = 0usize;
    for j in jobs {
        if current.as_deref() == Some(j.dir.as_path()) || q.iter().any(|x| x.dir == j.dir) {
            continue;
        }
        q.push_back(j);
        added += 1;
    }
    let len = q.len();
    drop(q);
    // Новая задача после «Стоп» снова запускает очередь.
    if added > 0 {
        job.halt.store(false, Ordering::SeqCst);
    }
    len
}

/// Запустить обработчик очереди, если он ещё не идёт.
///
/// `running` снимается под замком очереди: новая задача, добавленная в этот
/// момент, не потеряется между проверкой «пусто» и сбросом флага.
fn start_decode_worker(
    app: &tauri::AppHandle,
    db: &Arc<Mutex<store::Db>>,
    job: &DecodeState,
) {
    if job.running.swap(true, Ordering::SeqCst) {
        return;
    }
    job.cancel.store(false, Ordering::SeqCst);
    job.halt.store(false, Ordering::SeqCst);
    let app = app.clone();
    let db = db.clone();
    let queue = job.queue.clone();
    let current = job.current.clone();
    let running = job.running.clone();
    let cancel = job.cancel.clone();
    let halt = job.halt.clone();
    let progress = job.progress.clone();
    let items_state = DecodeState {
        queue: queue.clone(),
        current: current.clone(),
        running: running.clone(),
        cancel: cancel.clone(),
        halt: halt.clone(),
        progress: progress.clone(),
    };
    std::thread::spawn(move || {
        let mut done = 0usize;
        let mut summaries: Vec<String> = Vec::new();
        loop {
            if halt.load(Ordering::SeqCst) {
                if let Ok(mut q) = queue.lock() {
                    q.clear();
                }
                break;
            }
            let next = {
                let Ok(mut q) = queue.lock() else { break };
                match q.pop_front() {
                    Some(j) => j,
                    None => {
                        running.store(false, Ordering::SeqCst);
                        break;
                    }
                }
            };
            // Отмена относится к одной задаче: следующая стартует с чистым флагом.
            cancel.store(false, Ordering::SeqCst);
            if let Ok(mut c) = current.lock() {
                *c = Some(next.clone());
            }
            let remaining = queue.lock().map(|q| q.len()).unwrap_or(0);
            let done_now = done;
            let total = done_now + 1 + remaining;
            let items = decode_queue_items(&items_state);
            let emit = |status: &str, percent: Option<u8>, err: &str| {
                emit_decode_progress(
                    &app,
                    &progress,
                    DecodeProgress {
                        done: done_now,
                        total,
                        queued: remaining,
                        name: next.name.clone(),
                        status: status.into(),
                        error: err.into(),
                        percent,
                        running: true,
                        items: items.clone(),
                    },
                );
            };
            emit("keys", None, "");
            let res = decode_to_with_progress(
                Some(db.as_ref()),
                next.pcap.display().to_string(),
                Some(next.dir.display().to_string()),
                &|stage, pct| emit(stage, pct, ""),
                Some(cancel.as_ref()),
            );
            done += 1;
            match res {
                Ok(msg) => summaries.push(msg),
                Err(_) if cancel.load(Ordering::SeqCst) => {
                    summaries.push(format!("{}: остановлено", next.name));
                }
                Err(e) => {
                    emit("error", None, &e);
                    summaries.push(format!("{}: {e}", next.name));
                }
            }
            if let Ok(mut c) = current.lock() {
                *c = None;
            }
        }
        let cancelled = halt.load(Ordering::SeqCst);
        emit_decode_progress(
            &app,
            &progress,
            DecodeProgress {
                done,
                total: done,
                name: String::new(),
                status: if cancelled { "cancelled" } else { "done" }.into(),
                running: false,
                ..Default::default()
            },
        );
        let msg = if summaries.is_empty() {
            "очередь разбора пуста".to_string()
        } else {
            let mut m = summaries.join("\n");
            if cancelled {
                m.push_str("\n(остановлено)");
            }
            m
        };
        let _ = app.emit("decode-done", msg);
    });
}

/// Запомнить прогресс и отправить его в интерфейс.
fn emit_decode_progress(
    app: &tauri::AppHandle,
    progress: &Arc<Mutex<DecodeProgress>>,
    next: DecodeProgress,
) {
    if let Ok(mut cur) = progress.lock() {
        *cur = next.clone();
    }
    let _ = app.emit("decode-progress", next);
}

/// Простая защита от второго экземпляра: занятый локальный порт.
struct SingleInstance(#[allow(dead_code)] std::net::TcpListener);

/// Метка времени кадра.
fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Дата и время по Москве в виде `ДД-ММ-ГГГГ ЧЧ-ММ`.
///
/// Двоеточие в имени папки Windows запрещено, поэтому часы и минуты через дефис.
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

/// Дата по Москве из Unix-секунд: `(год, месяц, день)`.
pub(crate) fn msk_ymd(ts: i64) -> (i64, u32, u32) {
    let days = if ts > 0 { (ts + 3 * 3600).div_euclid(86_400) } else { 0 };
    civil_from_days(days)
}

/// Дата по Москве из Unix-секунд: `ДД.ММ.ГГГГ`.
pub(crate) fn msk_date(ts: i64) -> String {
    if ts <= 0 {
        return String::new();
    }
    let days = (ts + 3 * 3600) / 86_400;
    let (y, m, d) = civil_from_days(days);
    format!("{d:02}.{m:02}.{y}")
}

/// Дата и время по Москве из Unix-секунд: `ДД.ММ.ГГГГ ЧЧ:ММ:СС`.
pub(crate) fn msk_datetime(ts: i64) -> String {
    if ts <= 0 {
        return String::new();
    }
    let secs = ts + 3 * 3600;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{d:02}.{m:02}.{y} {:02}:{:02}:{:02}",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// То же с миллисекундами: `ДД.ММ.ГГГГ ЧЧ:ММ:СС.ммм`.
pub(crate) fn msk_datetime_ms(ts: f64) -> String {
    if !ts.is_finite() || ts <= 0.0 {
        return String::new();
    }
    let whole = ts.floor() as i64;
    let ms = ((ts - whole as f64) * 1000.0).round() as i64;
    let base = msk_datetime(whole);
    if ms > 0 {
        format!("{base}.{ms:03}")
    } else {
        base
    }
}

/// Гражданская дата из числа дней с 1970-01-01 (алгоритм Хиннанта).
pub(crate) fn civil_from_days(z0: i64) -> (i64, u32, u32) {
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

/// Число дней с 1970-01-01 для гражданской даты (обратный к `civil_from_days`).
pub(crate) fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Разобрать IPv4-адрес из строки.
fn parse_ipv4(s: &str) -> Option<[u8; 4]> {
    let p: Vec<u8> = s.split('.').filter_map(|x| x.parse().ok()).collect();
    if p.len() == 4 {
        Some([p[0], p[1], p[2], p[3]])
    } else {
        None
    }
}

/// IPv4-адреса локальных интерфейсов: из них выбирается адаптер.
#[tauri::command]
fn devices() -> Vec<String> {
    pwcap::capture::local_ipv4s()
        .iter()
        .map(|ip| pwcap::net::ip_str(*ip))
        .collect()
}

/// Начать запись трафика в папку `dir`.
///
/// В каждом потоке свой raw-сокет на локальный IPv4; пакеты пишутся в один pcap
/// под общим замком. Остановка выставляет флаг, ждёт завершения потоков и
/// сбрасывает буфер на диск, поэтому файл не обрывается на середине пакета.
#[tauri::command]
fn start_capture(
    state: tauri::State<CaptureState>,
    dir: String,
    ips: Vec<String>,
) -> Result<String, String> {
    start_capture_core(state.inner(), dir, ips, false)
}

const CONTINUATION_MARKER: &str = "продолжение.json";

fn start_capture_core(
    state: &CaptureState,
    dir: String,
    ips: Vec<String>,
    auto: bool,
) -> Result<String, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.active.is_some() {
        return Err("запись уже идёт".into());
    }
    paths::ensure_dirs().map_err(|e| e.to_string())?;
    let mut targets: Vec<[u8; 4]> = if ips.is_empty() {
        pwcap::capture::local_ipv4s()
    } else {
        ips.iter().filter_map(|s| parse_ipv4(s)).collect()
    };
    targets.sort();
    targets.dedup();
    if targets.is_empty() {
        return Err("не найдено ни одного IPv4-адреса".into());
    }
    // Тёплый захват подходит, только если слушает те же адреса.
    if let Some(warm) = guard.warm.as_ref() {
        if warm.targets != targets {
            let warm = guard.warm.take().unwrap();
            shutdown_capture_core(warm);
        }
    }
    if guard.warm.is_none() && !pwcap::capture::is_admin() {
        return Err(
            "Для захвата нужны права администратора. Закройте PW Warden и запустите его от имени администратора."
                .into(),
        );
    }

    let (rec_dir, pcap, streams_dir) = prepare_capture_recording(&dir)?;
    // linktype RAW (101): raw-сокет отдаёт IP-пакеты без Ethernet-заголовка.
    let writer = pwcap::pcapio::PcapWriter::create(&pcap.display().to_string(), 101)
        .map_err(|e| e.to_string())?;
    let started = Instant::now();

    if guard.warm.is_some() {
        // Продолжаем уже идущий захват: RC4/MPPC/сборка TCP не сбрасываются.
        std::fs::write(
            rec_dir.join(CONTINUATION_MARKER),
            "{\"schema\":1,\"mode\":\"live-continuation\"}\n",
        )
        .map_err(|e| e.to_string())?;
        let core = guard.warm.take().unwrap();
        let local_keys = rec_dir.join("ключи.txt");
        let sink = StreamSink {
            dir: streams_dir.clone(),
            files: BTreeMap::new(),
            conns: Arc::new(Mutex::new(BTreeMap::new())),
            packets: core.decoded_packets.clone(),
            times: core.live_times.clone(),
        };
        {
            let mut wg = core.writer.lock().map_err(|_| "замок pcap".to_string())?;
            // Барьер под замком pcap: пакеты до старта уже обработаны движком,
            // а новые, начиная со следующего, попадут и в pcap, и в потоки.
            flush_live(&core.live_tx);
            core.packets.store(0, Ordering::Relaxed);
            core.bytes.store(0, Ordering::Relaxed);
            core.skipped.store(0, Ordering::Relaxed);
            if let Ok(mut d) = core.decoded_packets.lock() {
                *d = 0;
            }
            if let Ok(mut t) = core.live_times.lock() {
                t.clear();
            }
            if let Ok(mut l) = core.live.lock() {
                l.keys = 0;
            }
            *wg = Some(writer);
            let mut tg = core.target.lock().map_err(|_| "замок потока".to_string())?;
            *tg = Some(LiveTarget {
                sink,
                streams_dir: streams_dir.clone(),
                local_keys,
            });
        }
        guard.active = Some(CaptureHandle {
            core,
            pcap: pcap.clone(),
            started,
            auto,
            last_launch: Arc::new(Mutex::new(Instant::now())),
        });
        return Ok(pcap.display().to_string());
    }

    if !pwcap::capture::is_admin() {
        return Err(
            "Для захвата нужны права администратора. Закройте PW Warden и запустите его от имени администратора."
                .into(),
        );
    }
    // Правило брандмауэра нужно до открытия сокетов, иначе входящие
    // пакеты (в том числе рукопожатие) могут не дойти.
    pwcap::capture::refresh_firewall_rule();
    let mut caps = Vec::new();
    let mut errors = Vec::new();
    for ip in &targets {
        match pwcap::capture::RawCapture::open(*ip) {
            Ok(cap) => caps.push(cap),
            Err(e) => errors.push(format!("{}: {e}", pwcap::net::ip_str(*ip))),
        }
    }
    if caps.is_empty() {
        return Err(format!(
            "Не удалось открыть захват. Запустите приложение от имени администратора.\n{}",
            errors.join("\n")
        ));
    }

    let stop = Arc::new(AtomicBool::new(false));
    let packets = Arc::new(AtomicU64::new(0));
    let bytes = Arc::new(AtomicU64::new(0));
    let skipped = Arc::new(AtomicU64::new(0));
    let writer = Arc::new(Mutex::new(Some(writer)));
    let decoded_packets = Arc::new(Mutex::new(0u64));
    let live_times = Arc::new(Mutex::new(BTreeMap::<usize, PacketTimes>::new()));
    let live = Arc::new(Mutex::new(LiveKeys { keys: 0 }));
    let sink = StreamSink {
        dir: streams_dir.clone(),
        files: BTreeMap::new(),
        conns: Arc::new(Mutex::new(BTreeMap::new())),
        packets: decoded_packets.clone(),
        times: live_times.clone(),
    };
    let target = Arc::new(Mutex::new(Some(LiveTarget {
        sink,
        streams_dir: streams_dir.clone(),
        local_keys: rec_dir.join("ключи.txt"),
    })));
    let (live_tx, live_rx) = std::sync::mpsc::channel::<LiveMsg>();
    let live_thread = {
        let keys_path = paths::keys_path();
        let target = target.clone();
        let stop_live = stop.clone();
        let live = live.clone();
        let decoded_packets = decoded_packets.clone();
        let live_times = live_times.clone();
        std::thread::spawn(move || {
            live_decoder_loop(
                live_rx,
                keys_path,
                target,
                stop_live,
                live,
                decoded_packets,
                live_times,
            );
        })
    };
    let mut threads = Vec::new();
    for mut cap in caps {
        let writer = writer.clone();
        let stop = stop.clone();
        let packets = packets.clone();
        let bytes = bytes.clone();
        let skipped = skipped.clone();
        let live_tx = live_tx.clone();
        threads.push(std::thread::spawn(move || {
            let mut buf = vec![0u8; 65536];
            while !stop.load(Ordering::SeqCst) {
                match cap.recv(&mut buf) {
                    Ok(Some(n)) => {
                        // SIO_RCVALL видит весь трафик адаптера. Пишем только
                        // игру, иначе запись за день вырастает на гигабайты.
                        if !pwcap::capture::is_game_packet(&buf[..n]) {
                            skipped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                        packets.fetch_add(1, Ordering::Relaxed);
                        bytes.fetch_add(n as u64, Ordering::Relaxed);
                        let ts = now_ts();
                        if let Ok(mut w) = writer.lock() {
                            if let Some(w) = w.as_mut() {
                                let _ = w.write_packet(ts, &buf[..n]);
                            }
                            // Отправка под тем же замком: stop_capture_inner
                            // ставит барьер и гарантирует, что всё из pcap уже
                            // обработано живым декодером.
                            let _ = live_tx.send(LiveMsg::Packet(ts, buf[..n].to_vec()));
                        }
                    }
                    Ok(None) => continue,
                    Err(_) => break,
                }
            }
        }));
    }
    let core = CaptureCore {
        stop,
        threads,
        live_thread,
        writer,
        live_tx,
        target,
        packets,
        bytes,
        skipped,
        decoded_packets,
        live,
        live_times,
        targets,
    };
    guard.active = Some(CaptureHandle {
        core,
        pcap: pcap.clone(),
        started,
        auto,
        last_launch: Arc::new(Mutex::new(Instant::now())),
    });
    Ok(pcap.display().to_string())
}

/// Есть ли права администратора (нужны для raw-сокета).
#[tauri::command]
fn is_admin() -> bool {
    pwcap::capture::is_admin()
}

/// Перезапустить приложение с запросом UAC.
#[tauri::command]
fn restart_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.display().to_string().replace('\'', "''");
    let script = format!("$ErrorActionPreference='Stop'; Start-Process -FilePath '{exe}' -Verb RunAs");
    let status = std::process::Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .status()
        .map_err(|e| format!("не удалось запросить права администратора: {e}"))?;
    if !status.success() {
        return Err("запуск от имени администратора отменён".into());
    }
    app.exit(0);
    Ok(())
}

/// Остановить запись, дождаться записи pcap и вернуть путь к файлу.
fn stop_capture_inner(state: &CaptureState) -> Result<Option<String>, String> {
    let handle = {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.active.take()
    };
    if let Some(h) = handle {
        // Отсоединяем текущую запись от тёплого захвата: под замком pcap
        // ставим барьер, чтобы все попавшие в pcap пакеты уже были расшифрованы
        // живым движком, и только потом закрываем потоки.
        {
            let mut wg = h.core.writer.lock().map_err(|_| "замок pcap".to_string())?;
            flush_live(&h.core.live_tx);
            if let Some(mut w) = wg.take() {
                let _ = w.flush();
            }
            if let Ok(mut tg) = h.core.target.lock() {
                *tg = None;
            }
        }
        // Дополнительно выводим ключи из полного pcap и сохраняем их рядом с
        // записью: живой вывод мог не успеть обработать хвост или рукопожатие,
        // а локальная копия защищает запись от перезаписи глобального keys.txt.
        if let Some(dir) = h.pcap.parent() {
            let derived = pwkeys::derive(&h.pcap);
            if !derived.is_empty() {
                let lines: Vec<String> = derived
                    .iter()
                    .map(|k| {
                        format!(
                            "conn={}|kc={}|ks={}",
                            k.conn,
                            pwkeys::hex(&k.kc),
                            pwkeys::hex(&k.ks)
                        )
                    })
                    .collect();
                let _ = merge_key_lines(&dir.join("ключи.txt"), lines.clone());
                let _ = merge_key_lines(&paths::keys_path(), lines);
            }
        }
        // Автозапись (лаунчер) закрывается полностью; ручную остановку
        // оставляем тёплой — следующая запись продолжится без перезахода.
        if h.auto {
            shutdown_capture_core(h.core);
        } else {
            let mut guard = state.0.lock().map_err(|e| e.to_string())?;
            if guard.warm.is_none() && guard.active.is_none() {
                guard.warm = Some(h.core);
            } else {
                drop(guard);
                shutdown_capture_core(h.core);
            }
        }
        return Ok(Some(h.pcap.display().to_string()));
    }
    Ok(None)
}

#[tauri::command]
fn stop_capture(state: tauri::State<CaptureState>) -> Result<Option<String>, String> {
    stop_capture_inner(&state)
}

/// Текущее состояние записи: пакеты, байты, секунды, ключи, живая расшифровка.
#[tauri::command]
fn capture_status(state: tauri::State<CaptureState>) -> Result<CaptureStatus, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(h) = guard.active.as_ref() {
        let keys = h.core.live.lock().map(|l| l.keys).unwrap_or(0);
        let decoded_packets = h.core.decoded_packets.lock().map(|n| *n).unwrap_or(0);
        Ok(CaptureStatus {
            running: true,
            pcap: h.pcap.display().to_string(),
            packets: h.core.packets.load(Ordering::Relaxed),
            bytes: h.core.bytes.load(Ordering::Relaxed),
            skipped: h.core.skipped.load(Ordering::Relaxed),
            seconds: h.started.elapsed().as_secs_f64(),
            handshakes: keys,
            keys,
            decoded_packets,
        })
    } else {
        Ok(CaptureStatus {
            running: false,
            pcap: String::new(),
            packets: 0,
            bytes: 0,
            skipped: 0,
            seconds: 0.0,
            handshakes: 0,
            keys: 0,
            decoded_packets: 0,
        })
    }
}

/// Проверка, запущен ли хоть один клиент игры (`elementclient*.exe`).
#[cfg(windows)]
fn game_clients_running() -> bool {
    use std::ffi::c_void;
    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> *mut c_void;
        fn Process32FirstW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot as isize == INVALID_HANDLE_VALUE {
            return false;
        }
        let size = std::mem::size_of::<ProcessEntry32W>() as u32;
        let mut entry: ProcessEntry32W = std::mem::zeroed();
        entry.dw_size = size;
        let mut found = false;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                let name = String::from_utf16_lossy(&entry.sz_exe_file);
                let name = name.trim_end_matches('\0');
                if name
                    .get(..13)
                    .is_some_and(|p| p.eq_ignore_ascii_case("elementclient"))
                {
                    found = true;
                    break;
                }
                entry.dw_size = size;
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
        found
    }
}

#[cfg(not(windows))]
fn game_clients_running() -> bool {
    false
}

fn http_reply(stream: &mut std::net::TcpStream, code: &str, body: &str) {
    use std::io::Write;
    let resp = format!(
        "HTTP/1.1 {code}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn capture_status_json(capture: &CaptureState) -> serde_json::Value {
    let Ok(guard) = capture.0.lock() else {
        return serde_json::json!({"running": false});
    };
    if let Some(h) = guard.active.as_ref() {
        let keys = h.core.live.lock().map(|l| l.keys).unwrap_or(0);
        let decoded_packets = h.core.decoded_packets.lock().map(|n| *n).unwrap_or(0);
        serde_json::json!({
            "ok": true,
            "running": true,
            "auto": h.auto,
            "pcap": h.pcap.display().to_string(),
            "packets": h.core.packets.load(Ordering::Relaxed),
            "bytes": h.core.bytes.load(Ordering::Relaxed),
            "keys": keys,
            "decoded_packets": decoded_packets,
        })
    } else {
        serde_json::json!({"ok": true, "running": false, "auto": false})
    }
}

/// Локальный HTTP-пульт для Твинофермы: запуск записи при запуске персонажей.
/// Слушает только 127.0.0.1:47832. Если запись уже идёт — ничего не делает.
fn start_capture_control(capture: CaptureState) {
    std::thread::spawn(move || {
        let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:47832") else {
            return;
        };
        for mut stream in listener.incoming().flatten() {
            use std::io::Read;
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let mut parts = req.lines().next().unwrap_or("").split_whitespace();
            let method = parts.next().unwrap_or("");
            let path = parts.next().unwrap_or("");
            match (method, path) {
                ("GET", "/capture/status") => {
                    let body = capture_status_json(&capture).to_string();
                    http_reply(&mut stream, "200 OK", &body);
                }
                ("POST", "/capture/start") => {
                    let already = capture
                        .0
                        .lock()
                        .map(|g| g.active.is_some())
                        .unwrap_or(false);
                    if already {
                        // Повторный запуск из Твинофермы: запись не дублируем,
                        // но продлеваем ожидание автостопа после запуска новых окон.
                        if let Ok(guard) = capture.0.lock() {
                            if let Some(h) = guard.active.as_ref().filter(|h| h.auto) {
                                if let Ok(mut t) = h.last_launch.lock() {
                                    *t = Instant::now();
                                }
                            }
                        }
                        let mut body = capture_status_json(&capture);
                        if let Some(obj) = body.as_object_mut() {
                            obj.insert("already".into(), serde_json::json!(true));
                        }
                        http_reply(&mut stream, "200 OK", &body.to_string());
                        continue;
                    }
                    let dir = paths::recordings_root().display().to_string();
                    match start_capture_core(&capture, dir, Vec::new(), true) {
                        Ok(pcap) => {
                            let body = serde_json::json!({
                                "ok": true, "already": false, "running": true, "pcap": pcap
                            })
                            .to_string();
                            http_reply(&mut stream, "200 OK", &body);
                        }
                        Err(e) => {
                            let body = serde_json::json!({"ok": false, "error": e}).to_string();
                            http_reply(&mut stream, "500 Internal Server Error", &body);
                        }
                    }
                }
                ("POST", "/capture/stop") => {
                    let auto = capture
                        .0
                        .lock()
                        .ok()
                        .and_then(|g| g.active.as_ref().map(|h| h.auto))
                        .unwrap_or(false);
                    if !auto {
                        let body = serde_json::json!({
                            "ok": false,
                            "error": "запись запущена вручную или не идёт"
                        })
                        .to_string();
                        http_reply(&mut stream, "409 Conflict", &body);
                        continue;
                    }
                    match stop_capture_inner(&capture) {
                        Ok(pcap) => {
                            let body = serde_json::json!({"ok": true, "pcap": pcap}).to_string();
                            http_reply(&mut stream, "200 OK", &body);
                        }
                        Err(e) => {
                            let body = serde_json::json!({"ok": false, "error": e}).to_string();
                            http_reply(&mut stream, "500 Internal Server Error", &body);
                        }
                    }
                }
                ("OPTIONS", _) => {
                    use std::io::Write;
                    let _ = stream.write_all(
                        b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n",
                    );
                }
                _ => {
                    let body = serde_json::json!({"ok": false, "error": "unknown endpoint"}).to_string();
                    http_reply(&mut stream, "404 Not Found", &body);
                }
            }
        }
    });
}

/// Автостоп записи, запущенной лаунчером: когда все окна игры закрыты
/// и новых запусков не было, через 20 секунд запись останавливается.
fn start_auto_stop_watchdog(capture: CaptureState, db: Arc<Mutex<store::Db>>) {
    std::thread::spawn(move || {
        const GRACE: Duration = Duration::from_secs(20);
        const FIRST_WAIT: Duration = Duration::from_secs(90);
        let mut was_auto = false;
        let mut auto_started = Instant::now();
        let mut seen_client = false;
        let mut last_seen = Instant::now();
        let mut warm_without_game_since: Option<Instant> = None;
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let (active_info, has_warm) = capture
                .0
                .lock()
                .ok()
                .map(|g| {
                    let info = g.active.as_ref().map(|h| {
                        (
                            h.auto,
                            Some(h.pcap.clone()),
                            *h.last_launch.lock().unwrap_or_else(|e| e.into_inner()),
                        )
                    });
                    (info, g.warm.is_some())
                })
                .unwrap_or((None, false));
            let (is_auto, pcap, last_launch) =
                active_info.unwrap_or((false, None, Instant::now()));
            if !is_auto {
                was_auto = false;
                seen_client = false;
                // Тёплый захват ручной записи закрываем, если игра уже не запущена.
                if has_warm {
                    if game_clients_running() {
                        warm_without_game_since = None;
                    } else {
                        let since = *warm_without_game_since.get_or_insert_with(Instant::now);
                        if since.elapsed() >= Duration::from_secs(60) {
                            let warm = capture
                                .0
                                .lock()
                                .ok()
                                .and_then(|mut g| g.warm.take());
                            if let Some(w) = warm {
                                shutdown_capture_core(w);
                            }
                            warm_without_game_since = None;
                        }
                    }
                } else {
                    warm_without_game_since = None;
                }
                continue;
            }
            warm_without_game_since = None;
            if !was_auto {
                was_auto = true;
                auto_started = Instant::now();
                seen_client = false;
                last_seen = Instant::now();
            }
            if game_clients_running() {
                seen_client = true;
                last_seen = Instant::now();
                continue;
            }
            // Свежий запуск персонажей/пати продлевает жизнь записи, даже если
            // клиентские окна ещё не успели появиться в списке процессов.
            let fresh_launch = last_launch.elapsed() < GRACE;
            if seen_client && last_seen.elapsed() < GRACE {
                continue;
            }
            if fresh_launch {
                continue;
            }
            let expired = if seen_client {
                last_seen.elapsed() >= GRACE
            } else {
                auto_started.elapsed() >= FIRST_WAIT && last_launch.elapsed() >= GRACE
            };
            if !expired {
                continue;
            }
            let stopped = stop_capture_inner(&capture).ok().flatten();
            was_auto = false;
            seen_client = false;
            if let Some(pcap) = stopped.or(pcap.map(|p| p.display().to_string())) {
                let dir = Path::new(&pcap)
                    .parent()
                    .map(|p| p.display().to_string());
                let db = db.clone();
                std::thread::spawn(move || {
                    let _ = decode_to(Some(db.as_ref()), pcap, dir);
                });
            }
        }
    });
}

/// Откуда читать запись: pcap или pcapng.
enum PcapInput {
    Pcap(pwcap::pcapio::PcapReader<std::io::BufReader<std::fs::File>>),
    Ng(pwcap::pcapio::PcapNgReader<std::fs::File>),
}

impl PcapInput {
    fn open(path: &str) -> Result<Self, String> {
        use std::io::Read;
        let mut magic = [0u8; 4];
        std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut magic))
            .map_err(|e| format!("{path}: {e}"))?;
        // pcapng начинается с блока-заголовка 0A 0D 0D 0A.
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

    /// Открыть классический pcap и перейти к байту `offset`.
    /// pcapng не поддерживает продолжение: для него возвращается None.
    fn open_at(path: &str, offset: u64) -> Result<Option<Self>, String> {
        use std::io::Read;
        let mut magic = [0u8; 4];
        std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut magic))
            .map_err(|e| format!("{path}: {e}"))?;
        if magic == [0x0a, 0x0d, 0x0d, 0x0a] {
            return Ok(None);
        }
        let mut r = pwcap::pcapio::PcapReader::open(path).map_err(|e| e.to_string())?;
        r.seek_to(offset).map_err(|e| e.to_string())?;
        Ok(Some(PcapInput::Pcap(r)))
    }

    fn next(&mut self) -> std::io::Result<Option<(f64, Vec<u8>)>> {
        match self {
            PcapInput::Pcap(r) => r.next_packet(),
            PcapInput::Ng(r) => r.next_packet(),
        }
    }
}

/// Приёмник движка: пишет расшифрованные потоки файлами в папку
/// и запоминает время каждого пакета для последующего разбора.
///
/// Потоки разных соединений пишутся раздельно (`s2c_1.bin`, `s2c_2.bin`, …),
/// иначе два параллельных окна клиента перемешиваются в одном файле и разбор
/// теряет данные.
struct StreamSink {
    dir: PathBuf,
    files: BTreeMap<String, std::fs::File>,
    /// Соединение → номер потока (1, 2, …). Общий с вызывающим кодом:
    /// при продолжении расшифровки нумерация должна совпадать с прошлым запуском.
    conns: Arc<Mutex<BTreeMap<String, usize>>>,
    packets: Arc<Mutex<u64>>,
    /// Времена пакетов по номеру потока.
    times: Arc<Mutex<BTreeMap<usize, PacketTimes>>>,
}

impl StreamSink {
    fn index(&mut self, conn: &pwcap::ConnKey) -> usize {
        let key = pwcap::net::conn_str(conn);
        let mut conns = match self.conns.lock() {
            Ok(c) => c,
            Err(_) => return 0,
        };
        if let Some(i) = conns.get(&key) {
            return *i;
        }
        let i = conns.len() + 1;
        conns.insert(key, i);
        i
    }
}

impl pwcap::Sink for StreamSink {
    fn on_stream(&mut self, conn: &pwcap::ConnKey, name: &str, data: &[u8]) {
        use std::io::Write;
        let idx = self.index(conn);
        let key = format!("{name}_{idx}");
        if !self.files.contains_key(&key) {
            let _ = std::fs::create_dir_all(&self.dir);
            // append: при продолжении расшифровки дописываем в существующий поток.
            if let Ok(f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join(format!("{key}.bin")))
            {
                self.files.insert(key.clone(), f);
            }
        }
        if let Some(f) = self.files.get_mut(&key) {
            let _ = f.write_all(data);
        }
    }

    fn on_packet(&mut self, conn: &pwcap::ConnKey, pkt: &pwcap::Packet) {
        if let Ok(mut n) = self.packets.lock() {
            *n += 1;
        }
        let idx = self.index(conn);
        if let Ok(mut times) = self.times.lock() {
            times
                .entry(idx)
                .or_default()
                .push(pkt.direction.as_str(), pkt.opcode, pkt.ts);
        }
    }
}

/// Текущая цель живой расшифровки: куда писать потоки и локальные ключи.
struct LiveTarget {
    sink: StreamSink,
    streams_dir: PathBuf,
    local_keys: PathBuf,
}

/// Приёмник, который можно переключать между записями. Когда запись
/// остановлена, цель пуста: движок продолжает читать пакеты и обновлять
/// RC4/MPPC, но ничего не пишет на диск.
struct SwitchSink(Arc<Mutex<Option<LiveTarget>>>);

impl pwcap::Sink for SwitchSink {
    fn on_stream(&mut self, conn: &pwcap::ConnKey, name: &str, data: &[u8]) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(target) = guard.as_mut() {
                pwcap::Sink::on_stream(&mut target.sink, conn, name, data);
            }
        }
    }

    fn on_packet(&mut self, conn: &pwcap::ConnKey, pkt: &pwcap::Packet) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(target) = guard.as_mut() {
                pwcap::Sink::on_packet(&mut target.sink, conn, pkt);
            }
        }
    }
}

/// Базовые имена потоков (`s2c`, `c2s`, …) и номера соединений.
fn stream_files(streams: &Path) -> (BTreeSet<String>, BTreeSet<usize>) {
    let mut names = BTreeSet::new();
    let mut indexes = BTreeSet::new();
    let Ok(rd) = std::fs::read_dir(streams) else {
        return (names, indexes);
    };
    for e in rd.flatten() {
        let fname = e.file_name().to_string_lossy().into_owned();
        let Some(stem) = fname.strip_suffix(".bin") else {
            continue;
        };
        let Some((base, idx)) = stem.rsplit_once('_') else {
            continue;
        };
        let Ok(i) = idx.parse::<usize>() else {
            continue;
        };
        names.insert(base.to_string());
        indexes.insert(i);
    }
    (names, indexes)
}

/// Первые `n` байт файла.
fn file_prefix(path: &Path, n: u64) -> Vec<u8> {
    use std::io::Read;
    let mut buf = Vec::new();
    if let Ok(f) = std::fs::File::open(path) {
        let _ = f.take(n).read_to_end(&mut buf);
    }
    buf
}

/// Одинаковые ли потоки: сравниваем начало файлов (рукопожатие уникально).
fn same_stream(streams: &Path, base: &str, a: usize, b: usize) -> bool {
    let pa = streams.join(format!("{base}_{a}.bin"));
    let pb = streams.join(format!("{base}_{b}.bin"));
    if !pa.is_file() || !pb.is_file() {
        return false;
    }
    let x = file_prefix(&pa, 64 * 1024);
    let y = file_prefix(&pb, 64 * 1024);
    !x.is_empty() && x == y
}

fn stream_size(streams: &Path, base: &str, idx: usize) -> u64 {
    std::fs::metadata(streams.join(format!("{base}_{idx}.bin")))
        .map(|m| m.len())
        .unwrap_or(0)
}

/// Разобрать потоки всех соединений и свести результат в одну папку.
fn parse_streams(
    out: &Path,
    streams: &Path,
    times: &BTreeMap<usize, PacketTimes>,
) -> Result<parse::ParseReport, String> {
    let (names, indexes) = stream_files(streams);
    if indexes.is_empty() {
        return Err("нет расшифрованных потоков".into());
    }
    // Одно и то же соединение может быть снято дважды с разных интерфейсов:
    // потоки совпадают по началу, а один короче. Оставляем самую полную копию,
    // но файлы не переименовываем: иначе продолжение расшифровки теряет точку.
    let mut keep: Vec<usize> = Vec::new();
    for idx in indexes {
        let same = keep
            .iter()
            .copied()
            .find(|&k| same_stream(streams, "c2s", k, idx) || same_stream(streams, "s2c", k, idx));
        match same {
            Some(k) => {
                let pos = keep.iter().position(|x| *x == k).unwrap();
                if stream_size(streams, "s2c", idx) > stream_size(streams, "s2c", k) {
                    keep[pos] = idx;
                }
            }
            None => keep.push(idx),
        }
    }
    if keep.len() == 1 {
        // Одно соединение: рядом с привычными именами s2c.bin / c2s.bin.
        // Не переносим, а связываем: оригиналы нужны продолжению расшифровки.
        let idx = keep[0];
        for base in &names {
            let src = streams.join(format!("{base}_{idx}.bin"));
            if src.is_file() {
                let dst = streams.join(format!("{base}.bin"));
                if dst.exists() {
                    let _ = std::fs::remove_file(&dst);
                }
                if std::fs::hard_link(&src, &dst).is_err() {
                    std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
                }
            }
        }
        let t = times.get(&idx).cloned().unwrap_or_default();
        return parse::process(out, &t);
    }

    // Несколько соединений (например, два окна клиента): каждое разбираем
    // отдельно, иначе потоки перемешиваются.
    let mut reports: Vec<(PathBuf, parse::ParseReport)> = Vec::new();
    let mut temps: Vec<PathBuf> = Vec::new();
    for idx in keep {
        let tdir = out.join(format!(".conn{idx}"));
        let tstreams = tdir.join("расшифровка");
        std::fs::create_dir_all(&tstreams).map_err(|e| e.to_string())?;
        for base in &names {
            let src = streams.join(format!("{base}_{idx}.bin"));
            if src.is_file() {
                let dst = tstreams.join(format!("{base}.bin"));
                // Жёсткая ссылка вместо переноса: исходные потоки остаются
                // в папке записи после разбора.
                if std::fs::hard_link(&src, &dst).is_err() {
                    std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
                }
            }
        }
        if !tstreams.join("s2c.bin").is_file() && !tstreams.join("c2s.bin").is_file() {
            let _ = std::fs::remove_dir_all(&tdir);
            continue;
        }
        let t = times.get(&idx).cloned().unwrap_or_default();
        match parse::process(&tdir, &t) {
            Ok(rep) => {
                reports.push((tdir.clone(), rep));
                temps.push(tdir);
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tdir);
                return Err(e);
            }
        }
    }
    let merged = merge_parses(out, &reports)?;
    for t in temps {
        let _ = std::fs::remove_dir_all(t);
    }
    Ok(merged)
}

/// Слить таблицы разных соединений: строки объединяются, точные дубли убираются.
fn concat_tables(items: Vec<TableData>) -> TableData {
    let mut header: Vec<String> = Vec::new();
    for t in &items {
        for h in &t.header {
            if !header.iter().any(|x| x == h) {
                header.push(h.clone());
            }
        }
    }
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut seen: BTreeSet<Vec<String>> = BTreeSet::new();
    for t in items {
        let map: Vec<Option<usize>> = header
            .iter()
            .map(|h| t.header.iter().position(|x| x == h))
            .collect();
        for r in t.rows {
            let row: Vec<String> = map
                .iter()
                .map(|i| match i {
                    Some(i) => r.get(*i).cloned().unwrap_or_default(),
                    None => String::new(),
                })
                .collect();
            if seen.insert(row.clone()) {
                rows.push(row);
            }
        }
    }
    TableData { header, rows }
}

/// Слить таблицы `питомцы.csv` из разных потоков по WID: владелец/вид/кличка
/// берутся из первой непустой ячейки, навыки объединяются.
fn merge_pets_tables(items: Vec<TableData>) -> TableData {
    #[derive(Default)]
    struct Acc {
        wid: String,
        owner: String,
        owner_nick: String,
        kind: String,
        template: String,
        pet_name: String,
        skills: BTreeSet<String>,
        first: String,
        last: String,
    }
    let mut header: Vec<String> = Vec::new();
    let mut rows: BTreeMap<String, Acc> = BTreeMap::new();
    for t in items {
        if header.is_empty() {
            header = t.header.clone();
        }
        let idx = |name: &str| header.iter().position(|h| h == name);
        let (Some(wi), Some(oi), Some(ni), Some(ki), Some(ti), Some(pi), Some(si), Some(fi), Some(li)) = (
            idx("WID"),
            idx("Владелец"),
            idx("Владелец ник"),
            idx("Вид"),
            idx("Шаблон"),
            idx("Кличка"),
            idx("Навыки"),
            idx("Первое появление"),
            idx("Последнее"),
        ) else {
            return concat_tables(vec![t]);
        };
        for r in t.rows {
            let get = |i: usize| r.get(i).cloned().unwrap_or_default();
            let wid = get(wi).trim().to_string();
            if wid.is_empty() {
                continue;
            }
            let e = rows.entry(wid.clone()).or_default();
            e.wid = wid;
            let assign = |dst: &mut String, src: String| {
                if dst.is_empty() && !src.is_empty() {
                    *dst = src;
                }
            };
            assign(&mut e.owner, get(oi));
            assign(&mut e.owner_nick, get(ni));
            assign(&mut e.kind, get(ki));
            assign(&mut e.template, get(ti));
            assign(&mut e.pet_name, get(pi));
            for s in get(si).split(';') {
                let s = s.trim();
                if !s.is_empty() {
                    e.skills.insert(s.to_string());
                }
            }
            let first = get(fi);
            if !first.is_empty() && (e.first.is_empty() || first < e.first) {
                e.first = first;
            }
            let last = get(li);
            if last > e.last {
                e.last = last;
            }
        }
    }
    if header.is_empty() {
        return TableData {
            header,
            rows: Vec::new(),
        };
    }
    let idx = |name: &str| header.iter().position(|h| h == name);
    let mut out_rows = Vec::new();
    for a in rows.into_values() {
        let mut row = vec![String::new(); header.len()];
        for (name, value) in [
            ("WID", a.wid),
            ("Владелец", a.owner),
            ("Владелец ник", a.owner_nick),
            ("Вид", a.kind),
            ("Шаблон", a.template),
            ("Кличка", a.pet_name),
            ("Навыки", a.skills.into_iter().collect::<Vec<_>>().join("; ")),
            ("Первое появление", a.first),
            ("Последнее", a.last),
        ] {
            if let Some(i) = idx(name) {
                row[i] = value;
            }
        }
        out_rows.push(row);
    }
    TableData {
        header,
        rows: out_rows,
    }
}

/// Слить простой событийный CSV (применения навыков/эффекты) из нескольких
/// потоков: владельцы призывов переносятся, строки сортируются по времени,
/// дубли из разных потоков в пределах `tol` секунд отбрасываются.
fn merge_event_csv(
    dst: &Path,
    reports: &[(PathBuf, parse::ParseReport)],
    file: &str,
    key_names: &[&str],
    shifts: &HashMap<String, f64>,
    tol: f64,
) -> Result<usize, String> {
    let mut header: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for (dir, _) in reports {
        if let Ok((h, rs)) = read_csv(&dir.join(file)) {
            if header.is_empty() {
                header = h;
                header.push("поток".into());
            }
            let idx = dir
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| n.strip_prefix(".conn"))
                .unwrap_or("0")
                .to_string();
            rows.extend(rs.into_iter().map(|mut r| {
                r.push(idx.clone());
                r
            }));
        }
    }
    if rows.is_empty() {
        let _ = std::fs::remove_file(dst.join(file));
        return Ok(0);
    }
    let col = |name: &str| header.iter().position(|x| x == name);
    for (id_name, owner_name) in [("источник", "источник_владелец"), ("цель", "цель_владелец")] {
        let (Some(ii), Some(oi)) = (col(id_name), col(owner_name)) else {
            continue;
        };
        let mut owners: HashMap<String, String> = HashMap::new();
        for r in &rows {
            let id = r.get(ii).cloned().unwrap_or_default();
            let own = r.get(oi).cloned().unwrap_or_default();
            if !id.is_empty() && !own.is_empty() {
                owners.entry(id).or_insert(own);
            }
        }
        for r in &mut rows {
            let id = r.get(ii).cloned().unwrap_or_default();
            if let Some(own) = owners.get(&id) {
                if r.get(oi).map(String::as_str).unwrap_or_default().is_empty() {
                    if let Some(slot) = r.get_mut(oi) {
                        *slot = own.clone();
                    }
                }
            }
        }
    }
    let ti = col("время").unwrap_or(0);
    rows.sort_by(|a, b| {
        let av: f64 = a.get(ti).and_then(|x| x.parse().ok()).unwrap_or(0.0);
        let bv: f64 = b.get(ti).and_then(|x| x.parse().ok()).unwrap_or(0.0);
        av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
    });
    let pi = col("поток");
    let keys: Vec<usize> = key_names.iter().filter_map(|n| col(n)).collect();
    if let (Some(ti), Some(pi), Some(_)) = (col("время"), pi, keys.first()) {
        // Выравниваем часы потоков: наблюдатели видят одно событие с разбросом.
        let norm_local = |stream: &str, t: f64| t - shifts.get(stream).copied().unwrap_or(0.0);
        let mut recent: HashMap<Vec<String>, Vec<(f64, String)>> = HashMap::new();
        rows.retain(|r| {
            let t: f64 = r.get(ti).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            let stream = r.get(pi).cloned().unwrap_or_default();
            let nt = norm_local(&stream, t);
            let k: Vec<String> = keys
                .iter()
                .map(|&i| r.get(i).cloned().unwrap_or_default())
                .collect();
            let entries = recent.entry(k).or_default();
            entries.retain(|(et, _)| t - *et <= tol + 12.0);
            let duplicate = entries
                .iter()
                .any(|(et, es)| es != &stream && (nt - norm_local(es, *et)).abs() <= tol);
            if duplicate {
                return false;
            }
            entries.push((t, stream));
            true
        });
    }
    write_csv(&dst.join(file), &header, &rows)?;
    Ok(rows.len())
}

/// Добавить строки CSV как свидетельства для выравнивания часов потоков.
fn add_rows_evidence(
    ev: &mut crate::gvg::ClockEvidence,
    rows: &[Vec<String>],
    time: usize,
    stream: usize,
    key: &[usize],
) {
    ev.add(rows.iter().filter_map(|r| {
        let t: f64 = r.get(time)?.parse().ok()?;
        let s: i64 = r.get(stream)?.parse().ok()?;
        let mut h = [0u64; 4];
        for (i, c) in key.iter().enumerate().take(4) {
            h[i] = crate::fnv64(r.get(*c).map(String::as_str).unwrap_or("").as_bytes());
        }
        Some((
            (0usize, s),
            t,
            (h[0] as u32, h[1] as u32, h[2] as u32, h[3]),
        ))
    }));
}

/// Исправить классы в объединённой папке по применённым классовым навыкам.
///
/// Отдельные потоки могли записать класс раньше, чем стал виден классовый
/// навык; после слияния правило применяется ко всей таблице целиком.
fn fix_merged_classes(dst: &Path) -> Result<(), String> {
    let classes = dst.join("таблицы").join("classes.csv");
    let casts = dst.join("skill_casts.csv");
    if !classes.is_file() || !casts.is_file() {
        return Ok(());
    }
    let (ch, mut crows) = read_csv(&classes)?;
    let (kh, krows) = read_csv(&casts)?;
    let id_col = ch.iter().position(|x| x == "id");
    let class_col = ch.iter().position(|x| x == "Класс");
    let src_col = kh.iter().position(|x| x == "источник");
    let skill_col = kh.iter().position(|x| x == "навык");
    let off_col = kh.iter().position(|x| x == "смещение");
    let (Some(id_col), Some(class_col), Some(src_col), Some(skill_col)) =
        (id_col, class_col, src_col, skill_col)
    else {
        return Ok(());
    };
    let pairs: Vec<(u32, u32, usize)> = krows
        .iter()
        .filter_map(|r| {
            Some((
                r.get(src_col)?.parse().ok()?,
                r.get(skill_col)?.parse().ok()?,
                off_col
                    .and_then(|i| r.get(i))
                    .and_then(|x| x.parse().ok())
                    .unwrap_or(0),
            ))
        })
        .collect();
    let fixes = parse::tables::class_fixes(&pairs);
    if fixes.is_empty() {
        return Ok(());
    }
    for row in &mut crows {
        if let Some(id) = row.get(id_col).and_then(|x| x.parse::<u32>().ok()) {
            if let Some((class, _)) = fixes.get(&id) {
                if let Some(cell) = row.get_mut(class_col) {
                    *cell = class.to_string();
                }
            }
        }
    }
    for (id, (class, _)) in &fixes {
        let key = id.to_string();
        if !crows
            .iter()
            .any(|r| r.get(id_col).map(|x| x == &key).unwrap_or(false))
        {
            let mut row = vec![String::new(); ch.len()];
            row[id_col] = key;
            row[class_col] = class.to_string();
            crows.push(row);
        }
    }
    write_csv(&classes, &ch, &crows)
}

/// Свести разборы отдельных соединений в общую папку.
fn merge_parses(
    dst: &Path,
    reports: &[(PathBuf, parse::ParseReport)],
) -> Result<parse::ParseReport, String> {
    let mut report = parse::ParseReport {
        parser_version: parse::PARSER_VERSION.to_string(),
        ..Default::default()
    };
    // Таблицы.
    let mut tables: BTreeMap<String, Vec<TableData>> = BTreeMap::new();
    let mut prov: BTreeMap<String, String> = BTreeMap::new();
    for (dir, _) in reports {
        let tdir = dir.join("таблицы");
        let Ok(rd) = std::fs::read_dir(&tdir) else {
            continue;
        };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".provenance.jsonl") {
                if let Ok(text) = std::fs::read_to_string(e.path()) {
                    prov.entry(name).or_default().push_str(&text);
                }
            } else if name.ends_with(".csv") {
                if let Ok((header, rows)) = read_csv(&e.path()) {
                    tables.entry(name).or_default().push(TableData { header, rows });
                }
            }
        }
    }
    let out_tables = dst.join("таблицы");
    std::fs::create_dir_all(&out_tables).map_err(|e| e.to_string())?;
    if let Ok(rd) = std::fs::read_dir(&out_tables) {
        for e in rd.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
    for (name, items) in tables {
        let merged = if name == "питомцы.csv" {
            merge_pets_tables(items)
        } else {
            concat_tables(items)
        };
        write_csv(&out_tables.join(&name), &merged.header, &merged.rows)?;
        report
            .tables
            .insert(name.trim_end_matches(".csv").to_string(), merged.rows.len());
    }
    for (name, text) in prov {
        let _ = std::fs::write(out_tables.join(name), text);
    }

    // Номер потока: по нему видно, из какого соединения строка, ведь
    // байтовые смещения у разных потоков не сравнимы.
    let conn_of = |dir: &Path| -> String {
        dir.file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix(".conn"))
            .unwrap_or("0")
            .to_string()
    };

    // Чат: строки всех соединений, по времени МСК.
    let mut chat_header: Vec<String> = Vec::new();
    let mut chat_rows: Vec<Vec<String>> = Vec::new();
    for (dir, _) in reports {
        if let Ok((h, rows)) = read_csv(&dir.join("чат_весь.csv")) {
            if chat_header.is_empty() {
                chat_header = h;
                chat_header.push("поток".into());
            }
            let idx = conn_of(dir);
            chat_rows.extend(rows.into_iter().map(|mut r| {
                r.push(idx.clone());
                r
            }));
        }
    }
    if !chat_rows.is_empty() {
        let key = chat_header
            .iter()
            .position(|x| x == "Время МСК")
            .unwrap_or(0);
        chat_rows.sort_by(|a, b| a.get(key).cmp(&b.get(key)));
        // Одна реплика видна нескольким наблюдателям. Серверное время у них
        // одинаково, а часы записи расходятся: сравниваем по «Время МСК».
        let stream_col = chat_header.iter().position(|x| x == "поток");
        let key_cols: Vec<usize> = ["Время МСК", "тип", "канал", "id", "автор", "текст"]
            .iter()
            .filter_map(|n| chat_header.iter().position(|x| x == n))
            .collect();
        if let (Some(sc), true) = (stream_col, key_cols.len() >= 3) {
            let mut seen: HashMap<Vec<String>, String> = HashMap::new();
            chat_rows.retain(|r| {
                let k: Vec<String> = key_cols
                    .iter()
                    .map(|i| r.get(*i).cloned().unwrap_or_default())
                    .collect();
                let stream = r.get(sc).cloned().unwrap_or_default();
                match seen.get(&k) {
                    Some(s) if s != &stream => false,
                    _ => {
                        seen.insert(k, stream);
                        true
                    }
                }
            });
        }
        write_csv(&dst.join("чат_весь.csv"), &chat_header, &chat_rows)?;
    }
    report.chat = chat_rows.len();

    // Урон: строки всех соединений, по времени.
    let mut dmg_header: Vec<String> = Vec::new();
    let mut dmg_rows: Vec<Vec<String>> = Vec::new();
    for (dir, _) in reports {
        if let Ok((h, rows)) = read_csv(&dir.join("damage.csv")) {
            if dmg_header.is_empty() {
                dmg_header = h;
                dmg_header.push("поток".into());
            }
            let idx = conn_of(dir);
            dmg_rows.extend(rows.into_iter().map(|mut r| {
                r.push(idx.clone());
                r
            }));
        }
    }
    // Общее выравнивание часов по всем свидетельствам: удары (плотно) и
    // HP строений (точные общие маркеры: ID строения и значение HP).
    let mut clock = crate::gvg::ClockEvidence::default();
    {
        let col = |name: &str| dmg_header.iter().position(|x| x == name);
        if let (Some(ti), Some(ai), Some(gi), Some(si), Some(di), Some(pi)) = (
            col("время"),
            col("атакующий"),
            col("цель"),
            col("навык"),
            col("урон"),
            col("поток"),
        ) {
            add_rows_evidence(&mut clock, &dmg_rows, ti, pi, &[ai, gi, si, di]);
        }
        for (dir, _) in reports {
            let Ok((h, rows)) = read_csv(&dir.join("structure_hp.csv")) else {
                continue;
            };
            let col = |name: &str| h.iter().position(|x| x == name);
            let (Some(ti), Some(si), Some(hi)) = (col("время"), col("строение"), col("HP")) else {
                continue;
            };
            let stream = conn_of(dir).parse::<i64>().unwrap_or(0);
            clock.add(rows.iter().filter_map(|r| {
                let t: f64 = r.get(ti)?.parse().ok()?;
                Some((
                    (0usize, stream),
                    t,
                    (
                        crate::fnv64(r.get(si)?.as_bytes()) as u32,
                        crate::fnv64(r.get(hi)?.as_bytes()) as u32,
                        0,
                        0,
                    ),
                ))
            }));
        }
    }
    let clock_shifts = clock.solve();
    let shifts_by_stream: HashMap<String, f64> = clock_shifts
        .iter()
        .map(|((_, s), v)| (s.to_string(), *v))
        .collect();
    let norm_clock = |stream: &str, t: f64| {
        t - shifts_by_stream.get(stream).copied().unwrap_or(0.0)
    };

    if !dmg_rows.is_empty() {
        // Владелец призыва мог быть записан только в одном из потоков одного
        // боя — перенесём его на все удары того же атакующего WID.
        let att_col = dmg_header.iter().position(|x| x == "атакующий");
        let own_col = dmg_header.iter().position(|x| x == "владелец");
        if let (Some(ai), Some(oi)) = (att_col, own_col) {
            let mut owners: HashMap<String, String> = HashMap::new();
            for r in &dmg_rows {
                let att = r.get(ai).cloned().unwrap_or_default();
                let own = r.get(oi).cloned().unwrap_or_default();
                if !att.is_empty() && !own.is_empty() {
                    owners.entry(att).or_insert(own);
                }
            }
            for r in &mut dmg_rows {
                let att = r.get(ai).cloned().unwrap_or_default();
                if let Some(own) = owners.get(&att) {
                    if r.get(oi).map(String::as_str).unwrap_or_default().is_empty() {
                        if let Some(slot) = r.get_mut(oi) {
                            *slot = own.clone();
                        }
                    }
                }
            }
        }
        let key = dmg_header.iter().position(|x| x == "время").unwrap_or(0);
        dmg_rows.sort_by(|a, b| {
            let av: f64 = a.get(key).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            let bv: f64 = b.get(key).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
        });
        // Объединённый pcap от нескольких обзерверов содержит одни и те же
        // события в разных соединениях. Часы наблюдателей расходятся почти на
        // две секунды, поэтому сравниваем не полусекундные корзины, а ключ
        // удара с допуском 2 с. Повторы внутри одного потока остаются.
        let col = |name: &str| dmg_header.iter().position(|x| x == name);
        if let (Some(ti), Some(ai), Some(gi), Some(si), Some(di), Some(pi)) = (
            col("время"),
            col("атакующий"),
            col("цель"),
            col("навык"),
            col("урон"),
            col("поток"),
        ) {
            const TOL: f64 = 2.0;
            let mut recent: HashMap<(String, String, String, String), Vec<(f64, String)>> =
                HashMap::new();
            dmg_rows.retain(|r| {
                let t: f64 = r.get(ti).and_then(|x| x.parse().ok()).unwrap_or(0.0);
                let stream = r.get(pi).cloned().unwrap_or_default();
                let nt = norm_clock(&stream, t);
                let k = (
                    r.get(ai).cloned().unwrap_or_default(),
                    r.get(gi).cloned().unwrap_or_default(),
                    r.get(si).cloned().unwrap_or_default(),
                    r.get(di).cloned().unwrap_or_default(),
                );
                let entries = recent.entry(k).or_default();
                entries.retain(|(et, _)| t - *et <= TOL + 12.0);
                let duplicate = entries
                    .iter()
                    .any(|(et, es)| es != &stream && (nt - norm_clock(es, *et)).abs() <= TOL);
                if duplicate {
                    return false;
                }
                entries.push((t, stream));
                true
            });
        }
        write_csv(&dst.join("damage.csv"), &dmg_header, &dmg_rows)?;
    }
    report.damage = dmg_rows.len();

    // Лечение: строки всех соединений, по времени.
    let mut heal_header: Vec<String> = Vec::new();
    let mut heal_rows: Vec<Vec<String>> = Vec::new();
    for (dir, _) in reports {
        if let Ok((h, rows)) = read_csv(&dir.join("heal_events.csv")) {
            if heal_header.is_empty() {
                heal_header = h;
                heal_header.push("поток".into());
            }
            let idx = conn_of(dir);
            heal_rows.extend(rows.into_iter().map(|mut r| {
                r.push(idx.clone());
                r
            }));
        }
    }
    if !heal_rows.is_empty() {
        let col = |name: &str| heal_header.iter().position(|x| x == name);
        let propagate = |rows: &mut Vec<Vec<String>>, id_name: &str, owner_name: &str| {
            let (Some(ii), Some(oi)) = (col(id_name), col(owner_name)) else {
                return;
            };
            let mut owners: HashMap<String, String> = HashMap::new();
            for r in rows.iter() {
                let id = r.get(ii).cloned().unwrap_or_default();
                let own = r.get(oi).cloned().unwrap_or_default();
                if !id.is_empty() && !own.is_empty() {
                    owners.entry(id).or_insert(own);
                }
            }
            for r in rows.iter_mut() {
                let id = r.get(ii).cloned().unwrap_or_default();
                if let Some(own) = owners.get(&id) {
                    if r.get(oi).map(String::as_str).unwrap_or_default().is_empty() {
                        if let Some(slot) = r.get_mut(oi) {
                            *slot = own.clone();
                        }
                    }
                }
            }
        };
        propagate(&mut heal_rows, "источник", "источник_владелец");
        propagate(&mut heal_rows, "цель", "цель_владелец");
        let key = col("время").unwrap_or(0);
        heal_rows.sort_by(|a, b| {
            let av: f64 = a.get(key).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            let bv: f64 = b.get(key).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
        });
        if let (Some(ti), Some(si), Some(gi), Some(ki), Some(ai), Some(pi)) = (
            col("время"),
            col("источник"),
            col("цель"),
            col("навык"),
            col("лечение"),
            col("поток"),
        ) {
            const TOL: f64 = 2.0;
            let mut recent: HashMap<(String, String, String, String), Vec<(f64, String)>> =
                HashMap::new();
            heal_rows.retain(|r| {
                let t: f64 = r.get(ti).and_then(|x| x.parse().ok()).unwrap_or(0.0);
                let stream = r.get(pi).cloned().unwrap_or_default();
                let nt = norm_clock(&stream, t);
                let k = (
                    r.get(si).cloned().unwrap_or_default(),
                    r.get(gi).cloned().unwrap_or_default(),
                    r.get(ki).cloned().unwrap_or_default(),
                    r.get(ai).cloned().unwrap_or_default(),
                );
                let entries = recent.entry(k).or_default();
                entries.retain(|(et, _)| t - *et <= TOL + 12.0);
                let duplicate = entries
                    .iter()
                    .any(|(et, es)| es != &stream && (nt - norm_clock(es, *et)).abs() <= TOL);
                if duplicate {
                    return false;
                }
                entries.push((t, stream));
                true
            });
        }
        write_csv(&dst.join("heal_events.csv"), &heal_header, &heal_rows)?;
    } else {
        let _ = std::fs::remove_file(dst.join("heal_events.csv"));
    }
    report.casts = merge_event_csv(
        dst,
        reports,
        "skill_casts.csv",
        &["источник", "цель", "навык"],
        &shifts_by_stream,
        2.0,
    )?;
    report.effects = merge_event_csv(
        dst,
        reports,
        "effect_events.csv",
        &["источник", "цель", "навык", "флаги"],
        &shifts_by_stream,
        2.0,
    )?;
    // Класс мог быть записан до появления классового навыка: сверяем после слияния.
    fix_merged_classes(dst)?;


    // Смерти игроков: один и тот же бой из разных потоков не складываем.
    report.deaths = merge_event_csv(
        dst,
        reports,
        "deaths.csv",
        &["убийца", "жертва"],
        &shifts_by_stream,
        5.0,
    )?;

    // Возрождения: одно событие из нескольких потоков не удваиваем.
    report.revivals = merge_event_csv(
        dst,
        reports,
        "возрождения.csv",
        &["игрок"],
        &shifts_by_stream,
        2.5,
    )?;

    // Позиции: точки всех потоков, часы выровнены, повторы убраны.
    report.positions = merge_event_csv(
        dst,
        reports,
        "positions.csv",
        &["id"],
        &shifts_by_stream,
        2.0,
    )?;

    // Строения: одинаковые обновления HP из разных потоков — одно событие.
    report.structures = merge_event_csv(
        dst,
        reports,
        "structures.csv",
        &["ключ", "значение"],
        &shifts_by_stream,
        2.0,
    )?;

    report.structure_attacks = merge_event_csv(
        dst,
        reports,
        "structure_attacks.csv",
        &["строение", "атакующий"],
        &shifts_by_stream,
        2.0,
    )?;

    report.structure_hp = merge_event_csv(
        dst,
        reports,
        "structure_hp.csv",
        &["строение", "HP"],
        &shifts_by_stream,
        2.0,
    )?;

    report.structure_targets = merge_event_csv(
        dst,
        reports,
        "structure_targets.csv",
        &["игрок", "цель"],
        &shifts_by_stream,
        2.0,
    )?;

    report.machine_binds = merge_event_csv(
        dst,
        reports,
        "machine_binds.csv",
        &["машина", "игрок"],
        &shifts_by_stream,
        2.0,
    )?;

    report.machine_controls = merge_event_csv(
        dst,
        reports,
        "machine_controls.csv",
        &["игрок", "машина", "предмет"],
        &shifts_by_stream,
        2.0,
    )?;

    // Покрытие и отчёт.
    for (_, r) in reports {
        report.s2c.total += r.s2c.total;
        report.s2c.covered += r.s2c.covered;
        report.s2c.lost += r.s2c.lost;
        report.s2c.known += r.s2c.known;
        report.s2c.unknown += r.s2c.unknown;
        report.s2c.packets += r.s2c.packets;
        report.c2s.total += r.c2s.total;
        report.c2s.covered += r.c2s.covered;
        report.c2s.lost += r.c2s.lost;
        report.c2s.known += r.c2s.known;
        report.c2s.unknown += r.c2s.unknown;
        report.c2s.packets += r.c2s.packets;
        report.gaps += r.gaps;
        if !r.error.is_empty() {
            if !report.error.is_empty() {
                report.error.push_str("; ");
            }
            report.error.push_str(&r.error);
        }
    }
    parse::write_coverage(&dst.join("покрытие.csv"), &report.s2c, &report.c2s)?;
    parse::write_report(&dst.join("разбор.json"), &report)?;
    Ok(report)
}

/// Расшифровать pcap/pcapng и сразу разобрать таблицы и чат.
///
/// Потоки пишутся в `<out>\расшифровка`, результаты разбора — в `<out>\таблицы`,
/// `чат_весь.csv`, `покрытие.csv` и `разбор.json`.
#[tauri::command]
fn decode_pcap(
    state: tauri::State<DbState>,
    path: String,
    out_dir: Option<String>,
) -> Result<String, String> {
    decode_to(Some(&state.0), path, out_dir)
}

/// Переразобрать запись: заново расшифровать pcap и обновить базу.
///
/// Если очередь уже идёт, задача встаёт в неё, а не отклоняется.
#[tauri::command]
fn reparse_recording(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    job: tauri::State<DecodeState>,
    path: String,
) -> Result<String, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("нет папки записи: {path}"));
    }
    let pcap = pcap_in(&dir).ok_or_else(|| format!("в папке нет pcap/pcapng: {path}"))?;
    if job.running.load(Ordering::SeqCst) && job.cancel.load(Ordering::SeqCst) {
        return Err("очередь останавливается: дождитесь окончания".into());
    }
    let name = recording_label(&dir);
    let added = enqueue_decode_jobs(
        &job,
        vec![DecodeJob {
            dir,
            pcap,
            name: name.clone(),
        }],
    );
    start_decode_worker(&app, &state.0, &job);
    Ok(if added > 0 {
        format!("в очереди: переразбор {name}")
    } else {
        format!("{name} уже в очереди")
    })
}

/// Собрать задачи расшифровки: записи с pcap, без разбора и не копирующиеся.
fn collect_pending_jobs() -> (Vec<DecodeJob>, usize, usize, Vec<String>) {
    let mut jobs = Vec::new();
    let mut skipped = 0usize;
    let mut waiting = 0usize;
    let mut errors = Vec::new();
    for dir in recording_folders() {
        let Some(pcap) = pcap_in(&dir) else {
            continue;
        };
        if recording_decoded(&dir) {
            skipped += 1;
            continue;
        }
        let name = recording_label(&dir);
        match pcap_check(&pcap) {
            PcapCheck::Ready => {}
            PcapCheck::Busy => {
                waiting += 1;
                continue;
            }
            PcapCheck::Empty => {
                errors.push(format!("{name}: pcap пустой или недоступен"));
                continue;
            }
        }
        jobs.push(DecodeJob { dir, pcap, name });
    }
    (jobs, skipped, waiting, errors)
}

/// Записи для повторного разбора: все с таблицами или только старые.
fn collect_reparse_jobs(all: bool) -> (Vec<DecodeJob>, usize, usize) {
    let mut jobs = Vec::new();
    let mut waiting = 0usize;
    let mut skipped = 0usize;
    for dir in recording_folders() {
        let Some(pcap) = pcap_in(&dir) else { continue };
        if !dir.join("таблицы").is_dir() {
            continue; // ещё не разбиралась: это задача decode_pending
        }
        if !all {
            let version = std::fs::read_to_string(dir.join("разбор.json"))
                .ok()
                .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                .and_then(|v| v.get("parser_version").and_then(|x| x.as_str()).map(str::to_string))
                .unwrap_or_default();
            if version == parse::PARSER_VERSION {
                skipped += 1;
                continue;
            }
        }
        match pcap_check(&pcap) {
            PcapCheck::Ready => jobs.push(DecodeJob {
                dir: dir.clone(),
                pcap,
                name: recording_label(&dir),
            }),
            PcapCheck::Busy => waiting += 1,
            PcapCheck::Empty => {}
        }
    }
    (jobs, waiting, skipped)
}

fn enqueue_reparse(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    job: tauri::State<DecodeState>,
    all: bool,
) -> Result<String, String> {
    if job.running.load(Ordering::SeqCst) && job.cancel.load(Ordering::SeqCst) {
        return Err("очередь останавливается: дождитесь окончания".into());
    }
    let (jobs, waiting, skipped) = collect_reparse_jobs(all);
    let added = enqueue_decode_jobs(&job, jobs);
    start_decode_worker(&app, &state.0, &job);
    let mut msg = if added > 0 {
        format!("в очереди на переразбор: {added}")
    } else if all {
        "записей для переразбора нет".to_string()
    } else {
        "старых разборов нет".to_string()
    };
    if waiting > 0 {
        msg.push_str(&format!("; ещё копируются: {waiting}"));
    }
    if skipped > 0 && !all {
        msg.push_str(&format!(
            "; уже на {}: {skipped}",
            parse::PARSER_VERSION
        ));
    }
    Ok(msg)
}

/// Переразобрать все записи, разобранные старой версией парсера.
#[tauri::command]
fn reparse_stale(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    job: tauri::State<DecodeState>,
) -> Result<String, String> {
    enqueue_reparse(app, state, job, false)
}

/// Переразобрать все записи заново текущим парсером.
#[tauri::command]
fn reparse_all(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    job: tauri::State<DecodeState>,
) -> Result<String, String> {
    enqueue_reparse(app, state, job, true)
}

/// Расшифровать все записи, у которых есть pcap, но нет потоков или таблиц.
///
/// Задачи встают в общую очередь; прогресс приходит событиями
/// `decode-progress`, итог — `decode-done`.
#[tauri::command]
fn decode_pending(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    job: tauri::State<DecodeState>,
) -> Result<String, String> {
    if job.running.load(Ordering::SeqCst) && job.cancel.load(Ordering::SeqCst) {
        return Err("очередь останавливается: дождитесь окончания".into());
    }
    let (jobs, skipped, waiting, errors) = collect_pending_jobs();
    let added = enqueue_decode_jobs(&job, jobs);
    // Даже пустая очередь запускает обработчик: он пришлёт итог `decode-done`,
    // и интерфейс не останется в состоянии «идёт».
    start_decode_worker(&app, &state.0, &job);
    let mut msg = if added > 0 {
        format!("в очереди задач: {added}")
    } else {
        "новых записей для расшифровки нет".to_string()
    };
    if skipped > 0 {
        msg.push_str(&format!("; уже разобрано: {skipped}"));
    }
    if waiting > 0 {
        msg.push_str(&format!("; ещё копируются: {waiting}"));
    }
    if !errors.is_empty() {
        msg.push_str(&format!("; ошибок: {}", errors.len()));
        for e in errors.iter().take(5) {
            msg.push_str(&format!("\n• {e}"));
        }
    }
    Ok(msg)
}

/// Полностью остановить очередь: текущая запись обрывается, ожидающие снимаются.
#[tauri::command]
fn cancel_decode(job: tauri::State<DecodeState>) -> bool {
    job.halt.store(true, Ordering::SeqCst);
    job.cancel.store(true, Ordering::SeqCst);
    if let Ok(mut q) = job.queue.lock() {
        q.clear();
    }
    job.running.load(Ordering::SeqCst)
}

/// Отменить одну задачу: текущую — остановить, ожидающую — убрать из очереди.
fn cancel_decode_job_inner(job: &DecodeState, path: &str) -> Result<String, String> {
    let target = PathBuf::from(path);
    if let Ok(cur) = job.current.lock() {
        if let Some(c) = cur.as_ref() {
            if c.dir == target {
                job.cancel.store(true, Ordering::SeqCst);
                return Ok(format!("останавливаю: {}", c.name));
            }
        }
    }
    let mut q = job.queue.lock().map_err(|e| e.to_string())?;
    if let Some(pos) = q.iter().position(|j| j.dir == target) {
        let j = q.remove(pos).ok_or_else(|| "задача уже снята".to_string())?;
        return Ok(format!("убрано из очереди: {}", j.name));
    }
    Err(format!("задача не найдена: {path}"))
}

#[tauri::command]
fn cancel_decode_job(job: tauri::State<DecodeState>, path: String) -> Result<String, String> {
    cancel_decode_job_inner(&job, &path)
}

/// Идёт ли фоновая расшифровка прямо сейчас.
#[tauri::command]
fn decode_status(job: tauri::State<DecodeState>) -> bool {
    job.running.load(Ordering::SeqCst)
}

/// Последний прогресс расшифровки: позволяет восстановить текст после
/// переключения страницы.
#[tauri::command]
fn decode_progress(job: tauri::State<DecodeState>) -> DecodeProgress {
    let mut p = job
        .progress
        .lock()
        .map(|p| p.clone())
        .unwrap_or_default();
    p.running = job.running.load(Ordering::SeqCst);
    p.queued = job.queue.lock().map(|q| q.len()).unwrap_or(0);
    p.items = decode_queue_items(&job);
    p
}

/// Запустить приём записей от Recorder.
#[tauri::command]
async fn ingest_start(
    state: tauri::State<'_, ingest::IngestState>,
    db: tauri::State<'_, DbState>,
    port: u16,
    token: String,
) -> Result<String, String> {
    // Дельты сразу пишутся в базу как живая сессия.
    ingest::start_in(
        &state,
        port,
        token,
        ingest::default_live_dir(),
        Some(db.0.clone()),
    )
    .await
}

/// Остановить приём записей.
#[tauri::command]
fn ingest_stop(state: tauri::State<ingest::IngestState>) -> bool {
    ingest::stop(&state)
}

/// Адрес запущенного приёма, если он идёт.
#[tauri::command]
fn ingest_status(state: tauri::State<ingest::IngestState>) -> Option<String> {
    ingest::status(&state)
}

/// Распаковать присланный ZIP в `Данные\Записи\Присланные`.
///
/// Проверяет каждый путь внутри архива, чтобы не выйти за папку назначения.
/// shortcut: symlink-записи ZIP не проверяются отдельно — для записей друзей
/// это не критично, при работе с недоверенными архивами нужен отдельный разбор.
#[tauri::command]
fn import_incoming_zip(path: String) -> Result<String, String> {
    let zip = PathBuf::from(&path);
    if !zip.is_file() {
        return Err(format!("файл не найден: {path}"));
    }
    let root = paths::incoming_root();
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let stem = zip
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "присланная".to_string());
    // Распаковываем в подпапку дня: Присланные\ГГГГ-ММ-ДД.
    let root = day_dir(&root, &stem, path_epoch(&zip));
    let root = std::fs::canonicalize(&root).map_err(|e| e.to_string())?;
    // canonicalize на Windows даёт `\\?\C:\…`, а Join-Path такой путь не принимает.
    let root = plain_path(root);
    let quote = |s: &str| s.replace('\'', "''");
    let script = r#"$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath='__ZIP__'
$root='__ROOT__'
$stem='__STEM__'
$zip=[IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $entries=@($zip.Entries | Where-Object { $_.FullName -and $_.FullName -ne '/' })
  if ($entries.Count -eq 0) { throw 'архив пуст' }
  if (-not ($entries | Where-Object { $_.Name -match '\.pcap(ng)?$' })) { throw 'в архиве нет pcap/pcapng' }
  $top=(($entries[0].FullName.Replace('\','/')) -split '/')[0]
  $single=$true
  foreach ($e in $entries) {
    $fn=$e.FullName.Replace('\','/').TrimEnd('/')
    if ($fn -ne $top -and $fn -notlike "$top/*") { $single=$false; break }
  }
  if ($single) { $dest=$root; $rec=Join-Path $root $top } else { $dest=Join-Path $root $stem; $rec=$dest }
  $destFull=[IO.Path]::GetFullPath($dest)
  $recFull=[IO.Path]::GetFullPath($rec)
  if (-not $recFull.StartsWith($destFull, [StringComparison]::OrdinalIgnoreCase)) { throw 'небезопасное имя папки' }
  foreach ($e in $entries) {
    $t=[IO.Path]::GetFullPath((Join-Path $destFull $e.FullName))
    if (-not $t.StartsWith($destFull, [StringComparison]::OrdinalIgnoreCase)) { throw "небезопасный путь: $($e.FullName)" }
  }
  if (Test-Path $rec) { throw "папка уже существует: $rec" }
} finally { $zip.Dispose() }
Expand-Archive -LiteralPath $zipPath -DestinationPath $dest -Force
Write-Output $rec
"#
    .replace("__ZIP__", &quote(&zip.display().to_string()))
    .replace("__ROOT__", &quote(&root.display().to_string()))
    .replace("__STEM__", &quote(&stem));
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .output()
        .map_err(|e| format!("не удалось запустить PowerShell: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "не удалось распаковать ZIP".into()
        } else {
            err
        });
    }
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if dir.is_empty() {
        return Err("ZIP распакован, но папка записи не найдена".into());
    }
    Ok(dir)
}

/// Убрать Windows-префикс длинных путей `\\?\`: PowerShell-команды его не понимают.
fn plain_path(p: PathBuf) -> PathBuf {
    let text = p.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn safe_dir_name(name: &str) -> String {    let mut out = String::new();
    for ch in name.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let out = out.trim().trim_end_matches('.').to_string();
    if out.is_empty() {
        "запись".to_string()
    } else {
        out
    }
}

fn key_lines_from_file(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("conn="))
        .map(str::to_string)
        .collect()
}

/// Собрать папку `Данные-записи`: pcap/pcapng выбранных записей и ключи.
///
/// На другом ПК достаточно скопировать папку в `Данные\Записи\Присланные`
/// (или в любую папку записей) и нажать «Обновить».
#[tauri::command]
fn export_recording_bundle(sessions: Vec<String>, dest: String) -> Result<String, String> {
    let parent = PathBuf::from(&dest);
    if !parent.is_dir() {
        return Err(format!("папка назначения не найдена: {dest}"));
    }
    let mut root = parent.join("Данные-записи");
    let mut n = 2usize;
    while root.exists() {
        root = parent.join(format!("Данные-записи {n}"));
        n += 1;
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;

    let mut all_keys = key_lines_from_file(&paths::keys_path());
    let mut exported = 0usize;
    let mut pcap_count = 0usize;
    let mut used_names: BTreeSet<String> = BTreeSet::new();

    for session in &sessions {
        let src = Path::new(session);
        if !src.is_dir() {
            continue;
        }
        let mut pcaps: Vec<PathBuf> = std::fs::read_dir(src)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .map(|x| {
                            let x = x.to_string_lossy().to_ascii_lowercase();
                            x == "pcap" || x == "pcapng"
                        })
                        .unwrap_or(false)
            })
            .collect();
        pcaps.sort();
        if pcaps.is_empty() {
            continue;
        }
        let base = {
            let name = src.file_name().unwrap_or_default().to_string_lossy();
            safe_dir_name(&name)
        };
        let mut dir = root.join(&base);
        let mut k = 2usize;
        while used_names.contains(&dir.file_name().unwrap_or_default().to_string_lossy().to_string())
            || dir.exists()
        {
            dir = root.join(format!("{base} ({k})"));
            k += 1;
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        used_names.insert(
            dir.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
        );

        let mut local_keys = key_lines_from_file(&src.join("ключи.txt"));
        for pcap in &pcaps {
            let name = pcap.file_name().unwrap_or_default();
            std::fs::copy(pcap, dir.join(name)).map_err(|e| {
                format!("не удалось скопировать {}: {e}", pcap.display())
            })?;
            pcap_count += 1;
            for key in pwkeys::derive(pcap) {
                let line = format!(
                    "conn={}|kc={}|ks={}",
                    key.conn,
                    pwkeys::hex(&key.kc),
                    pwkeys::hex(&key.ks)
                );
                local_keys.push(line.clone());
                all_keys.push(line);
            }
        }
        if !local_keys.is_empty() {
            merge_key_lines(&dir.join("ключи.txt"), local_keys)?;
        }
        exported += 1;
    }

    if exported == 0 {
        return Err("в выбранных записях нет pcap/pcapng".to_string());
    }
    if !all_keys.is_empty() {
        merge_key_lines(&root.join("ключи.txt"), all_keys)?;
    }
    let readme = format!(
        "Данные-записи для расшифровки на другом ПК\n\
         =======================================\n\n\
         Записей: {exported}\n\
         Pcap-файлов: {pcap_count}\n\n\
         Что внутри:\n\
         - <запись>\\*.pcap или *.pcapng — исходный трафик;\n\
         - <запись>\\ключи.txt — ключи этой записи;\n\
         - ключи.txt — общие ключи всех записей.\n\n\
         Как расшифровать:\n\
         1. Скопируй всю папку «Данные-записи» в папку записей PW Warden,\n\
            например: Данные\\Записи\\Присланные\\Данные-записи.\n\
         2. Открой PW Warden → «Разборы» → «Обновить».\n\
         3. Если ключи не подхватились: «Импорт ключей» → выбери\n\
            ключи.txt из корня этой папки (или ключи.txt внутри записи).\n\
         4. Выбери запись и нажми «Расшифровать» или «Переразобрать».\n"
    );
    std::fs::write(root.join("КАК_РАСШИФРОВАТЬ.txt"), readme)
        .map_err(|e| e.to_string())?;
    Ok(root.display().to_string())
}

/// Имя папки без символов, запрещённых в Windows.
fn safe_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() {
        "присланная".into()
    } else {
        cleaned.to_string()
    }
}

/// Дата записи как `ГГГГ-ММ-ДД` (МСК): из имени папки, иначе из времени файла.
fn day_folder_name(hint: &str, ts: Option<i64>) -> String {
    let p = |a: &str, b: &str, c: &str| -> Option<(i64, u32, u32)> {
        let n = |s: &str| s.parse::<u32>().ok();
        Some((a.parse::<i64>().ok()?, n(b)?, n(c)?))
    };
    // ДД-ММ-ГГГГ / ДД.ММ.ГГГГ / ГГГГ-ММ-ДД в любом месте имени.
    let mut date: Option<(i64, u32, u32)> = None;
    let toks: Vec<&str> = hint
        .split(|c: char| !(c.is_ascii_digit() || c == '-' || c == '.'))
        .filter(|t| !t.is_empty())
        .collect();
    for t in &toks {
        let parts: Vec<&str> = t.split(|c| c == '-' || c == '.').collect();
        if parts.len() != 3 {
            continue;
        }
        if let Some(d) = p(parts[2], parts[1], parts[0]) {
            if (2000..=2100).contains(&d.0) && (1..=31).contains(&d.2) {
                date = Some(d);
                break;
            }
        }
        if let Some(d) = p(parts[0], parts[1], parts[2]) {
            if (2000..=2100).contains(&d.0) && (1..=31).contains(&d.2) {
                date = Some(d);
                break;
            }
        }
    }
    // Слитные токены вида 13-12-2026 внутри более длинного слова.
    if date.is_none() {
        for w in hint.split_whitespace() {
            let digits: Vec<&str> = w
                .split(|c: char| !c.is_ascii_digit())
                .filter(|t| !t.is_empty())
                .collect();
            for trio in digits.windows(3) {
                if trio[2].len() == 4 {
                    if let Some(d) = p(trio[2], trio[1], trio[0]) {
                        if (2000..=2100).contains(&d.0) && (1..=31).contains(&d.2) {
                            date = Some(d);
                            break;
                        }
                    }
                }
            }
            if date.is_some() {
                break;
            }
        }
    }
    let (y, m, d) = match date {
        Some(v) => v,
        None => {
            let ts = ts.unwrap_or_else(|| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0)
            });
            let (a, b, c) = crate::msk_ymd(ts);
            (a, b, c)
        }
    };
    format!("{y:04}-{m:02}-{d:02}")
}

/// Подпапка дня внутри корня записей: `Присланные\2026-12-13`.
fn day_dir(root: &Path, hint: &str, ts: Option<i64>) -> PathBuf {
    let dir = root.join(day_folder_name(hint, ts));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Подсказка даты для отчётов: `13.12` без года дополняется текущим годом,
/// иначе такой отчёт уходил бы в папку сегодняшнего дня.
fn report_day_hint(hint: &str) -> String {
    let toks: Vec<&str> = hint
        .split(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
        .filter(|t| !t.is_empty())
        .collect();
    if toks.iter().any(|t| t.split(['.', '-']).any(|p| p.len() == 4)) {
        return hint.to_string();
    }
    for t in toks {
        let parts: Vec<&str> = t.split(['.', '-']).collect();
        if parts.len() != 2 {
            continue;
        }
        let (Ok(d), Ok(m)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) else {
            continue;
        };
        if !(1..=31).contains(&d) || !(1..=12).contains(&m) {
            continue;
        }
        let (y, ..) = msk_ymd(now_ts() as i64);
        return hint.replacen(t, &format!("{t}.{y}"), 1);
    }
    hint.to_string()
}

/// Папка отчётов раздела за день: `Данные\отчёты\<раздел>\ГГГГ-ММ-ДД`.
/// Все PDF, CSV и Markdown одного дня лежат вместе, внутри своего раздела.
fn report_day_dir(section: &str, hint: &str, ts: Option<i64>) -> PathBuf {
    day_dir(
        &data_root().join("отчёты").join(section),
        &report_day_hint(hint),
        ts,
    )
}

/// Раздел отчётов по имени файла: ГВГ, Арена, Чат или Прочее.
fn report_section(name: &str) -> &'static str {
    if name.contains("ГВГ")
        || name.contains("Дракон")
        || name.contains("Хроника")
        || name.contains("карта")
        || name.contains("смерт")
    {
        "ГВГ"
    } else if name.starts_with("Арена") {
        "Арена"
    } else if name.contains("Чат") {
        "Чат"
    } else {
        "Прочее"
    }
}

/// Начало записи из базы (Unix-секунды), если известно: по нему дата
/// отчёта, когда в имени записи нет даты.
fn session_started_at(db: &store::Db, session: &str) -> Option<i64> {
    let ts: i64 = db
        .connection()
        .query_row(
            "SELECT started_at FROM sessions WHERE path=?1",
            [session],
            |r| r.get(0),
        )
        .ok()?;
    (ts > 0).then_some(ts)
}

/// Время изменения файла или папки в секундах эпохи.
fn path_epoch(path: &Path) -> Option<i64> {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

/// Свободная папка: `имя`, `имя (2)`, …
fn unique_dir(root: &Path, name: &str) -> PathBuf {
    let first = root.join(name);
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let p = root.join(format!("{name} ({n})"));
        if !p.exists() {
            return p;
        }
    }
    root.join(format!("{name} (новый)"))
}

/// Завести присланную запись: `Присланные\<имя>\запись.pcap` и `ключи.txt`.
///
/// Ключи копируются рядом с записью и сразу вливаются в общий `ключи\keys.txt`,
/// чтобы запись читалась и после повторной расшифровки.
#[tauri::command]
fn import_incoming_recording(pcap: String, keys: Option<String>) -> Result<String, String> {
    let src = PathBuf::from(&pcap);
    if !src.is_file() {
        return Err(format!("файл не найден: {pcap}"));
    }
    let root = paths::incoming_root();
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    // Присланные записи лежат по дням: Присланные\ГГГГ-ММ-ДД\<имя>.
    let root = day_dir(&root, &stem, path_epoch(&src));
    let dir = unique_dir(&root, &safe_folder_name(&stem));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::copy(&src, dir.join("запись.pcap"))
        .map_err(|e| format!("не удалось скопировать {pcap}: {e}"))?;
    if let Some(k) = keys.filter(|k| !k.trim().is_empty()) {
        if Path::new(&k).is_file() {
            std::fs::copy(&k, dir.join("ключи.txt"))
                .map_err(|e| format!("не удалось скопировать ключи {k}: {e}"))?;
            import_keys(k)?;
        }
    }
    Ok(dir.display().to_string())
}

/// Скопировать папку с записями в общий пул `Присланные`.
///
/// Можно выбрать как одну запись, так и папку с несколькими записями.
#[tauri::command]
fn import_incoming_folder(dir: String) -> Result<String, String> {
    let src = PathBuf::from(&dir);
    if !src.is_dir() {
        return Err(format!("папка не найдена: {dir}"));
    }
    let root = paths::incoming_root();
    if src.starts_with(&root) {
        return Err("эта папка уже лежит в Данные\\Записи\\Присланные".into());
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let mut folders = Vec::new();
    collect_recordings(&src, 0, &mut folders);
    if folders.is_empty() {
        return Err("в выбранной папке нет записей (pcap/pcapng или таблицы)".into());
    }
    let mut added = Vec::new();
    for folder in folders {
        let name = folder
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "присланная".to_string());
        // Каждая запись попадает в папку своего дня.
        let day = day_dir(&root, &name, path_epoch(&folder));
        let dst = unique_dir(&day, &safe_folder_name(&name));
        copy_dir_all(&folder, &dst)?;
        let keys = folder.join("ключи.txt");
        if keys.is_file() {
            let _ = import_keys(keys.display().to_string());
        }
        added.push(dst.file_name().unwrap_or_default().to_string_lossy().into_owned());
    }
    // Ключи из корня выбранной папки (например, `ключи/keys.txt`).
    for k in [
        src.join("ключи").join("keys.txt"),
        src.join("ключи.txt"),
        src.join("keys.txt"),
    ] {
        if k.is_file() {
            let _ = import_keys(k.display().to_string());
        }
    }
    Ok(format!(
        "добавлено в Присланные: {} — {}",
        added.len(),
        added.join(", ")
    ))
}

fn is_recording_folder(path: &Path) -> bool {
    pcap_in(path).is_some()
        || path.join("таблицы").is_dir()
        || path.join("расшифровка").is_dir()
}

fn collect_recordings(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 3 {
        return;
    }
    if is_recording_folder(dir) {
        out.push(dir.to_path_buf());
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('_') || name == "ключи" {
            continue;
        }
        collect_recordings(&path, depth + 1, out);
    }
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_all(&path, &target)?;
        } else {
            std::fs::copy(&path, &target)
                .map_err(|e| format!("не удалось скопировать {}: {e}", path.display()))?;
        }
    }
    Ok(())
}

/// Слить несколько pcap/pcapng в один pcap по времени.
fn merge_pcap_files(paths: &[String], out: &Path) -> Result<usize, String> {
    if paths.is_empty() {
        return Err("не выбрано ни одного pcap".into());
    }
    let mut readers: Vec<(PcapInput, Option<(f64, Vec<u8>)>)> = Vec::new();
    let mut linktype = None;
    for path in paths {
        let mut reader = PcapInput::open(path)?;
        let lt = reader.linktype();
        match linktype {
            None => linktype = Some(lt),
            Some(expected) if expected != lt => {
                return Err(format!(
                    "разные типы кадров в pcap: {expected} и {lt} ({path})"
                ))
            }
            _ => {}
        }
        let first = reader.next().map_err(|e| e.to_string())?;
        readers.push((reader, first));
    }
    let Some(linktype) = linktype else {
        return Err("не удалось определить тип кадров".into());
    };
    let mut writer = pwcap::pcapio::PcapWriter::create(&out.display().to_string(), linktype)
        .map_err(|e| e.to_string())?;
    let mut written = 0usize;
    loop {
        let next = readers
            .iter()
            .enumerate()
            .filter_map(|(i, (_, pkt))| pkt.as_ref().map(|(t, _)| (i, *t)))
            .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
        let Some((i, t)) = next else { break };
        let (_, pkt) = readers[i].1.take().unwrap();
        writer
            .write_packet(t, &pkt)
            .map_err(|e| format!("не удалось записать merged pcap: {e}"))?;
        written += 1;
        readers[i].1 = readers[i].0.next().map_err(|e| e.to_string())?;
    }
    writer.flush().map_err(|e| e.to_string())?;
    if written == 0 {
        let _ = std::fs::remove_file(out);
        return Err("в выбранных pcap нет пакетов".into());
    }
    Ok(written)
}

/// Слить несколько сторонних pcap в одну запись в «Присланные».
#[tauri::command]
fn merge_pcaps(
    paths: Vec<String>,
    keys: Option<String>,
    name: Option<String>,
) -> Result<String, String> {
    if paths.len() < 2 {
        return Err("выберите хотя бы два pcap".into());
    }
    let first = Path::new(&paths[0]);
    if !first.is_file() {
        return Err(format!("файл не найден: {}", paths[0]));
    }
    let root = paths::incoming_root();
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let stem = first
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "объединённая".to_string());
    let requested = name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("{stem} объединённая"));
    let name = safe_folder_name(&requested);
    // Объединённая запись тоже попадает в папку своего дня.
    let day = day_dir(&root, &requested, path_epoch(first));
    let dir = unique_dir(&day, &name);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out = dir.join("запись.pcap");
    merge_pcap_files(&paths, &out)?;
    // Ключи из папок выбранных записей: чтобы повторная расшифровка работала.
    let mut local_keys = Vec::new();
    for path in &paths {
        if let Some(parent) = Path::new(path).parent() {
            local_keys.extend(key_lines_from_file(&parent.join("ключи.txt")));
        }
    }
    if !local_keys.is_empty() {
        merge_key_lines(&dir.join("ключи.txt"), local_keys.clone())?;
        merge_key_lines(&paths::keys_path(), local_keys)?;
    }
    if let Some(k) = keys.filter(|k| !k.trim().is_empty()) {
        if Path::new(&k).is_file() {
            std::fs::copy(&k, dir.join("ключи.txt"))
                .map_err(|e| format!("не удалось скопировать ключи {k}: {e}"))?;
            import_keys(k)?;
        }
    }
    Ok(dir.display().to_string())
}

/// Отдельный архив исходных pcap: `Записи\_pcap\<ГГГГ-ММ-ДД>\<имя>.pcap`.
///
/// Начинается с `_`, поэтому в списки разборов не попадает. Pcap лежат
/// по датам и с понятными именами, а тяжёлые таблицы источников удаляются.
fn pcap_archive_root() -> PathBuf {
    data_root().join("Записи").join("_pcap")
}

/// Разложить pcap источников по датам и убрать их старые разборы.
///
/// Объединённая запись остаётся на месте, а её источники чистятся:
/// pcap переносится в `_pcap\<дата>\<имя>.pcap`, остальные файлы
/// (таблицы, расшифровка, чат) удаляются, сессии убираются из базы.
#[tauri::command]
fn archive_merged_sources(
    state: tauri::State<DbState>,
    sources: Vec<String>,
    merged: String,
) -> Result<String, String> {
    if sources.is_empty() {
        return Err("не выбраны записи для архива".into());
    }
    let roots = recording_roots();
    let merged_dir = PathBuf::from(&merged);
    let root = pcap_archive_root();
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let mut moved = 0usize;
    let mut moved_paths = Vec::new();
    let mut skipped = Vec::new();
    let mut pcap_dirs: BTreeSet<String> = BTreeSet::new();
    for source in &sources {
        let dir = PathBuf::from(source);
        if !dir.is_dir() {
            skipped.push(format!("{source}: папки нет"));
            continue;
        }
        if dir == merged_dir {
            continue;
        }
        if !roots.iter().any(|r| dir.starts_with(r)) {
            skipped.push(format!("{source}: вне папок записей"));
            continue;
        }
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "запись".to_string());
        // Сначала pcap в архив по дате, только потом удаляем разбор.
        if let Some(pcap) = pcap_in(&dir) {
            let day = day_dir(&root, &name, path_epoch(&pcap).or_else(|| path_epoch(&dir)));
            let dst = unique_dir(&day, &format!("{}.pcap", safe_folder_name(&name)));
            match std::fs::rename(&pcap, &dst) {
                Ok(()) => {}
                Err(_) => {
                    std::fs::copy(&pcap, &dst)
                        .map_err(|e| format!("не удалось скопировать {}: {e}", pcap.display()))?;
                    std::fs::remove_file(&pcap)
                        .map_err(|e| format!("скопировано, но не удалён {}: {e}", pcap.display()))?;
                }
            }
            pcap_dirs.insert(day.display().to_string());
        }
        std::fs::remove_dir_all(&dir)
            .map_err(|e| format!("не удалось удалить старый разбор {}: {e}", dir.display()))?;
        moved += 1;
        moved_paths.push(source.clone());
    }
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    let removed = db.remove_sessions(&moved_paths)?;
    let stats = db.ensure_synced()?;
    let mut msg = format!(
        "источников убрано: {moved}; pcap разложены по датам в {}\nиз базы убрано сессий: {removed}; осталось записей: {}",
        root.display(),
        stats.sessions
    );
    for d in &pcap_dirs {
        msg.push_str(&format!("\n  {}", d));
    }
    if !skipped.is_empty() {
        msg.push_str("\nпропущено:\n");
        msg.push_str(&skipped.join("\n"));
    }
    Ok(msg)
}

/// Общая часть расшифровки: используется командой и тестами.
fn times_sidecar(streams: &Path) -> Option<BTreeMap<usize, PacketTimes>> {
    let text = std::fs::read_to_string(streams.join("времена.json")).ok()?;
    let map: BTreeMap<usize, PacketTimes> = serde_json::from_str(&text).ok()?;
    (!map.is_empty()).then_some(map)
}

/// Сохранённые времена пакетов записи (без расшифровки pcap).
pub(crate) fn sidecar_times(dir: &Path) -> Option<BTreeMap<usize, PacketTimes>> {
    times_sidecar(&dir.join("расшифровка"))
}

struct TimeSink {
    conns: BTreeMap<String, usize>,
    times: Arc<Mutex<BTreeMap<usize, PacketTimes>>>,
}

impl TimeSink {
    fn index(&mut self, conn: &pwcap::ConnKey) -> usize {
        let key = pwcap::net::conn_str(conn);
        if let Some(i) = self.conns.get(&key) {
            return *i;
        }
        let i = self.conns.len() + 1;
        self.conns.insert(key, i);
        i
    }
}

impl pwcap::Sink for TimeSink {
    fn on_stream(&mut self, conn: &pwcap::ConnKey, _name: &str, _data: &[u8]) {
        let _ = self.index(conn);
    }

    fn on_packet(&mut self, conn: &pwcap::ConnKey, pkt: &pwcap::Packet) {
        let idx = self.index(conn);
        if let Ok(mut times) = self.times.lock() {
            times
                .entry(idx)
                .or_default()
                .push(pkt.direction.as_str(), pkt.opcode, pkt.ts);
        }
    }
}

/// Времена пакетов из pcap: для старых записей, где «времена.json» ещё нет.
fn decode_times_from_pcap(pcap: &Path) -> BTreeMap<usize, PacketTimes> {
    let keys = paths::keys_path();
    let mut store = pwcap::KeyStore::new(Some(&keys.display().to_string()));
    if let Some(dir) = pcap.parent() {
        if let Ok(text) = std::fs::read_to_string(dir.join("ключи.txt")) {
            for line in text.lines() {
                store.add_line(line);
            }
        }
    }
    for k in pwkeys::derive(pcap) {
        store.add_line(&format!(
            "conn={}|kc={}|ks={}",
            k.conn,
            pwkeys::hex(&k.kc),
            pwkeys::hex(&k.ks)
        ));
    }
    let times = Arc::new(Mutex::new(BTreeMap::<usize, PacketTimes>::new()));
    let mut engine = pwcap::Engine::new(Some(store), 29000);
    engine.add_sink(Box::new(TimeSink {
        conns: BTreeMap::new(),
        times: times.clone(),
    }));
    let Ok(mut rd) = PcapInput::open(&pcap.display().to_string()) else {
        return BTreeMap::new();
    };
    let linktype = rd.linktype();
    while let Ok(Some((ts, data))) = rd.next() {
        if let Some(seg) = pwcap::net::parse_frame(&data, linktype, ts) {
            engine.feed_segment(&seg);
            engine.poll();
        }
    }
    engine.close();
    times.lock().map(|t| t.clone()).unwrap_or_default()
}

/// Времена пакетов записи; при отсутствии файла один раз строит и сохраняет его из pcap.
pub(crate) fn packet_times_for_dir(dir: &Path) -> BTreeMap<usize, PacketTimes> {
    let streams = dir.join("расшифровка");
    if let Some(map) = times_sidecar(&streams) {
        return map;
    }
    let Some(pcap) = pcap_in(dir) else {
        return BTreeMap::new();
    };
    let map = decode_times_from_pcap(&pcap);
    if !map.is_empty() {
        if let Ok(json) = serde_json::to_string(&map) {
            let _ = std::fs::write(streams.join("времена.json"), json);
        }
    }
    map
}

/// Версия формата контрольной точки расшифровки.
const DECODE_CHECKPOINT_VERSION: u32 = 1;

/// Точка продолжения расшифровки: сколько pcap уже прочитано и в каком
/// состоянии был движок. Лежит рядом с потоками в `расшифровка\`.
#[derive(Clone, Serialize, Deserialize)]
struct DecodeCheckpoint {
    version: u32,
    /// Размер pcap на момент сохранения.
    pcap_len: u64,
    /// Сколько байт pcap прочитано (включая 24-байтный заголовок файла).
    offset: u64,
    /// Отпечатки начала файла и 64 байт перед `offset`: ловят подмену записи.
    head: u64,
    tail: u64,
    /// Всего расшифровано пакетов за все запуски.
    packets: u64,
    /// Всего прочитано кадров pcap за все запуски.
    frames: u64,
    /// Соединение → номер потока: нумерация файлов не меняется между запусками.
    conns: BTreeMap<String, usize>,
    /// Размеры файлов потоков на момент сохранения: после сбоя их можно откатить.
    streams: BTreeMap<String, u64>,
    /// Времена пакетов: в `времена.json` их дописывать из JSON неудобно.
    times: BTreeMap<usize, PacketTimes>,
}

fn fnv64(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Отпечатки начала pcap и хвоста перед `offset`: читаются только эти байты.
fn pcap_fingerprint(path: &Path, offset: u64) -> Option<(u64, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    if offset < 24 {
        return None;
    }
    let mut f = std::fs::File::open(path).ok()?;
    let span = offset.min(64) as usize;
    let mut head = vec![0u8; span];
    f.read_exact(&mut head).ok()?;
    let mut tail = vec![0u8; span];
    f.seek(SeekFrom::Start(offset - span as u64)).ok()?;
    f.read_exact(&mut tail).ok()?;
    Some((fnv64(&head), fnv64(&tail)))
}

fn checkpoint_files(streams: &Path) -> (PathBuf, PathBuf) {
    (
        streams.join("чекпоинт.json"),
        streams.join("чекпоинт.bin"),
    )
}

/// Нумерованный файл расшифрованного потока (`s2c_1.bin`, `c2s_plain_2.bin`).
/// Псевдонимы `s2c.bin`, копии `_dup` и восстановленный поток сюда не входят.
fn is_stream_file(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".bin") else {
        return false;
    };
    let Some((base, idx)) = stem.rsplit_once('_') else {
        return false;
    };
    (base == "s2c" || base == "c2s" || base == "s2c_plain" || base == "c2s_plain")
        && !idx.is_empty()
        && idx.chars().all(|c| c.is_ascii_digit())
}

fn clear_decode_checkpoint(streams: &Path) {
    let (json, bin) = checkpoint_files(streams);
    let _ = std::fs::remove_file(json);
    let _ = std::fs::remove_file(bin);
}

/// Загрузить точку продолжения, если она подходит к этому pcap и потокам.
fn load_decode_checkpoint(streams: &Path, pcap: &Path) -> Option<(DecodeCheckpoint, Vec<u8>)> {
    // pcapng нельзя дочитать с байтового смещения: работаем только с classic pcap.
    {
        use std::io::Read;
        let mut magic = [0u8; 4];
        std::fs::File::open(pcap).ok()?.read_exact(&mut magic).ok()?;
        if magic == [0x0a, 0x0d, 0x0d, 0x0a] {
            return None;
        }
    }
    let (json_path, bin_path) = checkpoint_files(streams);
    let cp: DecodeCheckpoint = serde_json::from_slice(&std::fs::read(&json_path).ok()?).ok()?;
    if cp.version != DECODE_CHECKPOINT_VERSION {
        return None;
    }
    let snapshot = std::fs::read(&bin_path).ok()?;
    let len = std::fs::metadata(pcap).ok()?.len();
    if len < cp.offset || len < cp.pcap_len {
        return None;
    }
    let (head, tail) = pcap_fingerprint(pcap, cp.offset)?;
    if head != cp.head || tail != cp.tail {
        return None;
    }
    // Потоки не должны быть короче сохранённых: иначе продолжение потеряет данные.
    for (name, size) in &cp.streams {
        let cur = std::fs::metadata(streams.join(name)).map(|m| m.len()).unwrap_or(0);
        if cur < *size {
            return None;
        }
    }
    // Лишние потоки означают, что после контрольной точки что-то писалось.
    if let Ok(rd) = std::fs::read_dir(streams) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_stream_file(&name) && !cp.streams.contains_key(&name) {
                return None;
            }
        }
    }
    Some((cp, snapshot))
}

/// Сохранить точку продолжения: снимок движка и состояние потоков.
fn save_decode_checkpoint(
    streams: &Path,
    pcap: &Path,
    offset: u64,
    frames: u64,
    packets: u64,
    conns: &BTreeMap<String, usize>,
    times: &BTreeMap<usize, PacketTimes>,
    engine: &pwcap::Engine,
) -> Result<(), String> {
    let (head, tail) =
        pcap_fingerprint(pcap, offset).ok_or_else(|| "не удалось снять отпечаток pcap".to_string())?;
    let pcap_len = std::fs::metadata(pcap).map(|m| m.len()).unwrap_or(offset);
    let mut sizes = BTreeMap::new();
    if let Ok(rd) = std::fs::read_dir(streams) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_stream_file(&name) {
                // Имя из списка каталога на Windows может отдавать устаревший
                // размер, пока файл открыт на запись: спрашиваем по пути.
                if let Ok(m) = std::fs::metadata(e.path()) {
                    sizes.insert(name, m.len());
                }
            }
        }
    }
    let cp = DecodeCheckpoint {
        version: DECODE_CHECKPOINT_VERSION,
        pcap_len,
        offset,
        head,
        tail,
        packets,
        frames,
        conns: conns.clone(),
        streams: sizes,
        times: times.clone(),
    };
    let (json_path, bin_path) = checkpoint_files(streams);
    // Сначала снимок, потом JSON: JSON — признак готовой точки.
    std::fs::write(&bin_path, engine.snapshot()).map_err(|e| e.to_string())?;
    std::fs::write(
        &json_path,
        serde_json::to_vec(&cp).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

fn decode_to(
    db: Option<&Mutex<store::Db>>,
    path: String,
    out_dir: Option<String>,
) -> Result<String, String> {
    decode_to_with_progress(db, path, out_dir, &|_, _| {}, None)
}

/// Расшифровка с сообщением об этапе: ключи → расшифровка → таблицы → база.
///
/// `cancel` проверяется в цикле чтения pcap, поэтому «Стоп» останавливает и
/// одну длинную запись, а не только очередь между записями.
///
/// Повторный запуск по той же записи продолжает с контрольной точки: pcap
/// дочитывается только с нового места, потоки дописываются. Если pcap или
/// потоки изменились несовместимо, точка сбрасывается и разбор идёт заново.
fn decode_to_with_progress<F: Fn(&str, Option<u8>)>(
    db: Option<&Mutex<store::Db>>,
    path: String,
    out_dir: Option<String>,
    on_stage: &F,
    cancel: Option<&AtomicBool>,
) -> Result<String, String> {
    let out = out_dir
        .map(PathBuf::from)
        .or_else(|| Path::new(&path).parent().map(|p| p.to_path_buf()))
        .ok_or_else(|| "не удалось определить папку результата".to_string())?;
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let streams = out.join("расшифровка");
    std::fs::create_dir_all(&streams).map_err(|e| e.to_string())?;
    // Запись, начатая поверх тёплого движка: pcap не содержит рукопожатия,
    // а потоки уже расшифрованы живым декодером. Пере-расшифровка pcap с нуля
    // здесь невозможна — только разбираем готовые потоки и обновляем базу.
    if out.join(CONTINUATION_MARKER).is_file() {
        let has_streams = std::fs::read_dir(&streams)
            .map(|rd| {
                rd.flatten().any(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    is_stream_file(&name)
                        && e.metadata().map(|m| m.len() > 0).unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if !has_streams {
            return Err(format!(
                "расшифровка не дала пакетов: живая запись продолжения не содержит потоков. Файлы: {}",
                out.display()
            ));
        }
        on_stage("tables", None);
        let times_by_conn = times_sidecar(&streams).unwrap_or_default();
        let parsed = match parse_streams(&out, &streams, &times_by_conn) {
            Ok(report) => {
                on_stage("db", None);
                if let Some(db) = db {
                    if let Ok(mut db) = db.lock() {
                        let _ = db.ingest_session(&out);
                    }
                }
                format!("; {}", parse::summary(&report))
            }
            Err(e) => format!("; разбор не выполнен: {e}"),
        };
        return Ok(format!(
            "расшифровано (продолжение живой записи): потоки уже готовы; результат в {}{}",
            out.display(),
            parsed
        ));
    }
    let pcap_path = PathBuf::from(&path);
    let checkpoint = load_decode_checkpoint(&streams, &pcap_path);
    let resuming = checkpoint.is_some();
    if let Some((cp, _)) = &checkpoint {
        // Прошлый запуск мог оборваться: откатываем потоки к сохранённым размерам,
        // чтобы повторно обработанные пакеты не задвоили данные.
        for (name, size) in &cp.streams {
            let p = streams.join(name);
            if let Ok(m) = std::fs::metadata(&p) {
                if m.len() > *size {
                    if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&p) {
                        let _ = f.set_len(*size);
                    }
                }
            }
        }
    } else {
        // Старые потоки этой записи удаляем: иначе после повторного разбора
        // останутся файлы прошлого запуска (с другим числом соединений).
        if let Ok(rd) = std::fs::read_dir(&streams) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if (name.starts_with("s2c") || name.starts_with("c2s"))
                    && name != "s2c_восстановленный.bin"
                {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        clear_decode_checkpoint(&streams);
        // Старые времена не должны пережить провалившуюся расшифровку.
        let _ = std::fs::remove_file(streams.join("времена.json"));
        // Потоки будут перезаписаны: инкрементальный разбор к ним не применим.
        parse::incremental::clear(&out);
    }
    on_stage("keys", None);
    let keys = paths::keys_path();
    if let Some(parent) = keys.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Ключи конкретной записи лежат рядом с её pcap (`ключи.txt`). Это
    // основной источник для расшифровки: глобальный keys.txt может содержать
    // ключ другого соединения с тем же 4-tuple.
    let local_keys = out.join("ключи.txt");
    // Ключи из рукопожатия этой записи: без них серверный поток не читается.
    // При продолжении тоже нужен разбор всего pcap: во второй половине могут
    // быть рукопожатия новых соединений, которых не было в первой части.
    // Ключи выводим из всего pcap и на продолжении: новые соединения,
    // начавшиеся во второй половине записи, без рукопожатия остались бы
    // недешифруемыми, если брать только ключи прошлого запуска.
    let derived = pwkeys::derive(Path::new(&path));
    let derived_lines: Vec<String> = derived
        .iter()
        .map(|k| {
            format!(
                "conn={}|kc={}|ks={}",
                k.conn,
                pwkeys::hex(&k.kc),
                pwkeys::hex(&k.ks)
            )
        })
        .collect();
    if !derived_lines.is_empty() {
        // Сохраняем ключи в папке записи для будущих переразборов.
        let _ = merge_key_lines(&local_keys, derived_lines.clone());
    }
    let derived_n = derived.len();
    on_stage("decode", Some(0));
    let mut store = pwcap::KeyStore::new(Some(&keys.display().to_string()));
    let local_key_lines = key_lines_from_file(&local_keys);
    let has_local_keys = !local_key_lines.is_empty();
    for line in &local_key_lines {
        // Локальный ключ перекрывает глобальный для этого же соединения.
        store.add_line(line);
    }
    for line in &derived_lines {
        store.add_line(line);
    }
    let keys_known = !store.entries.is_empty();
    let start_offset = checkpoint.as_ref().map(|(c, _)| c.offset).unwrap_or(24);
    let frames_done = checkpoint.as_ref().map(|(c, _)| c.frames).unwrap_or(0);
    let packets = Arc::new(Mutex::new(
        checkpoint.as_ref().map(|(c, _)| c.packets).unwrap_or(0),
    ));
    let times = Arc::new(Mutex::new(
        checkpoint
            .as_ref()
            .map(|(c, _)| c.times.clone())
            .unwrap_or_default(),
    ));
    let conns = Arc::new(Mutex::new(
        checkpoint
            .as_ref()
            .map(|(c, _)| c.conns.clone())
            .unwrap_or_default(),
    ));
    let mut engine = match &checkpoint {
        Some((_, snapshot)) => pwcap::Engine::restore(snapshot, Some(store))?,
        None => pwcap::Engine::new(Some(store), 29000),
    };
    engine.add_sink(Box::new(StreamSink {
        dir: streams.clone(),
        files: BTreeMap::new(),
        conns: conns.clone(),
        packets: packets.clone(),
        times: times.clone(),
    }));
    if resuming {
        // Ключи могли появиться после прошлого запуска.
        engine.poll();
    }
    let mut rd = match &checkpoint {
        Some((cp, _)) => PcapInput::open_at(&path, cp.offset)?
            .ok_or_else(|| "pcapng не поддерживает продолжение разбора".to_string())?,
        None => PcapInput::open(&path)?,
    };
    let linktype = rd.linktype();
    let pcap_size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    // read — прочитанные байты после 24-байтного заголовка pcap.
    let mut read = start_offset.saturating_sub(24);
    let mut frames = 0u64;
    while let Some((ts, data)) = rd.next().map_err(|e| e.to_string())? {
        let total_frames = frames_done + frames + 1;
        if total_frames % 4096 == 0 {
            if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
                let conns_now = conns.lock().map(|c| c.clone()).unwrap_or_default();
                let times_now = times.lock().map(|t| t.clone()).unwrap_or_default();
                let packets_now = packets.lock().map(|n| *n).unwrap_or(0);
                // Точка до текущего кадра: он ещё не отдан движку.
                let _ = save_decode_checkpoint(
                    &streams,
                    &pcap_path,
                    24 + read,
                    frames_done + frames,
                    packets_now,
                    &conns_now,
                    &times_now,
                    &engine,
                );
                return Err("расшифровка отменена".into());
            }
            if pcap_size > 0 {
                let pct = (((24 + read) * 100) / pcap_size).min(100) as u8;
                on_stage("decode", Some(pct));
            }
        }
        frames += 1;
        // 16 байт заголовка записи pcap + сами данные: приблизительный процент.
        read += 16 + data.len() as u64;
        if let Some(seg) = pwcap::net::parse_frame(&data, linktype, ts) {
            engine.feed_segment(&seg);
            engine.poll();
        }
    }
    let offset = 24 + read;
    let n = packets.lock().map(|n| *n).unwrap_or(0);
    let packets_before = checkpoint.as_ref().map(|(c, _)| c.packets).unwrap_or(0);
    let conns_now = conns.lock().map(|c| c.clone()).unwrap_or_default();
    let times_now = times.lock().map(|t| t.clone()).unwrap_or_default();
    if frames > 0 || !resuming {
        save_decode_checkpoint(
            &streams,
            &pcap_path,
            offset,
            frames_done + frames,
            n,
            &conns_now,
            &times_now,
            &engine,
        )?;
    }
    let no_keys = if resuming {
        !keys_known
    } else {
        derived_n == 0 && !has_local_keys
    };
    if n == 0 {
        let reason = if no_keys {
            "рукопожатие не найдено: запись, вероятно, начата после входа, ключи не выведены"
        } else {
            "ключи есть, но пакетов порта 29000 в записи не найдено"
        };
        return Err(format!(
            "расшифровка не дала пакетов: {reason}. Файлы: {}",
            out.display()
        ));
    }
    let times_by_conn = times_now;
    // Времена пакетов рядом с потоками: по ним страница «Арена» строит
    // таймлайн ударов без повторной расшифровки pcap.
    if let Ok(json) = serde_json::to_string(&times_by_conn) {
        let _ = std::fs::write(streams.join("времена.json"), json);
    }
    // Новых пакетов не было и разбор уже текущей версией: таблицы не трогаем.
    let parse_current = std::fs::read_to_string(out.join("разбор.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| {
            v.get("parser_version")
                .and_then(|x| x.as_str())
                .map(str::to_string)
        })
        .map(|v| v == parse::PARSER_VERSION)
        .unwrap_or(false);
    if resuming && frames == 0 && n == packets_before && parse_current {
        return Ok(format!(
            "новых пакетов нет; разбор актуален: {}",
            out.display()
        ));
    }
    on_stage("tables", None);
    let parsed = match parse_streams(&out, &streams, &times_by_conn) {
        Ok(report) => {
            on_stage("db", None);
            if let Some(db) = db {
                if let Ok(mut db) = db.lock() {
                    let _ = db.ingest_session(&out);
                }
            }
            format!("; {}", parse::summary(&report))
        }
        Err(e) => format!("; разбор не выполнен: {e}"),
    };
    let key_note = if no_keys {
        "; ключи из рукопожатия не найдены — возможно, запись начата после входа"
    } else {
        ""
    };
    Ok(format!(
        "расшифровано: {} кадров (+{} новых), {n} пакетов; ключей из pcap: {derived_n}; результат в {}{}{}",
        frames_done + frames,
        frames,
        out.display(),
        parsed,
        key_note
    ))
}

/// Реплики игрока с указанным ником из чатов всех записей.
#[tauri::command]
fn player_lines(state: tauri::State<DbState>, nick: String) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.player_lines(&nick)
}
/// Одноразово перенести старые ключи и CSV-базу PWtool в свои папки.
#[tauri::command]
fn import_legacy() -> Result<String, String> {
    let copied = paths::migrate_legacy_once();
    if copied.is_empty() {
        Ok("новых данных PWtool для переноса нет".into())
    } else {
        Ok(format!(
            "перенесено {} файл(ов):\n{}",
            copied.len(),
            copied.join("\n")
        ))
    }
}

/// Настройки приложения.
#[tauri::command]
fn settings_get() -> settings::Settings {
    settings::Settings::load()
}

#[tauri::command]
fn settings_save(
    my_nick: String,
    auto_decode: bool,
    map_stand_sec: u32,
    map_towers: Option<bool>,
    ingest_port: Option<u16>,
    ingest_token: Option<String>,
) -> Result<(), String> {
    let mut s = settings::Settings::load();
    s.my_nick = my_nick;
    s.auto_decode = auto_decode;
    s.map_stand_sec = map_stand_sec.clamp(5, 3600);
    if let Some(v) = map_towers {
        s.map_towers = v;
    }
    if let Some(v) = ingest_port {
        s.ingest_port = v;
    }
    if let Some(v) = ingest_token {
        s.ingest_token = v;
    }
    s.save()
}

/// Дополнительные папки с записями.
#[tauri::command]
fn recording_dirs() -> Vec<String> {
    settings::Settings::load().recording_dirs
}

#[tauri::command]
fn recording_dir_add(dir: String) -> Result<Vec<String>, String> {
    let path = Path::new(&dir);
    if !path.is_dir() {
        return Err(format!("папка не найдена: {dir}"));
    }
    let mut s = settings::Settings::load();
    if !s.recording_dirs.iter().any(|d| Path::new(d) == path) {
        s.recording_dirs.push(dir);
    }
    s.save()?;
    Ok(s.recording_dirs)
}

#[tauri::command]
fn recording_dir_remove(dir: String) -> Result<Vec<String>, String> {
    let mut s = settings::Settings::load();
    s.recording_dirs.retain(|d| d != &dir);
    s.save()?;
    Ok(s.recording_dirs)
}

/// Отчёт ГВГ по записи: драконы, кланы, игроки, навыки.
#[tauri::command]
fn gvg_report(state: tauri::State<DbState>, session: String) -> Result<gvg::GvgReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::build(&db, &session)
}

/// Кто держал персонажа в ассисте (выделял целью) в записях.
#[tauri::command]
fn gvg_assist(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    query: String,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgAssist, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::assist_many(
        &db,
        &sessions,
        &event_period(period, date),
        &query,
    )
}

/// Период ГВГ с датой: `13.12.2026 22:00`, если дата передана.
fn event_period(period: Option<String>, date: Option<String>) -> String {
    let p = period.unwrap_or_default();
    let d = date.unwrap_or_default();
    match (p.trim().is_empty(), d.trim().is_empty()) {
        (false, false) => format!("{} {}", d.trim(), p.trim()),
        (false, true) => p,
        (true, false) => d,
        _ => String::new(),
    }
}

/// Лог смертей игроков по одной или нескольким записям (с периодом ГВГ).
#[tauri::command]
fn gvg_deaths(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgDeaths, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::deaths(&db, &sessions, &event_period(period, date))
}

/// Декодер base64 для PNG из canvas (без внешних крейтов).
fn b64_decode(s: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut val = 0u32;
    let mut bits = 0u32;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => continue,
        };
        val = (val << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((val >> bits) as u8);
            val &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/// Сохранить карту (canvas → PNG) через диалог проводника.
#[tauri::command]
fn save_map_png(base64: String, name: String) -> Result<String, String> {
    let dir = report_day_dir(report_section(&name), &name, None);
    let Some(path) = rfd::FileDialog::new()
        .set_directory(dir)
        .set_file_name(&name)
        .add_filter("PNG", &["png"])
        .save_file()
    else {
        return Ok(String::new());
    };
    let data = b64_decode(&base64)?;
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Сохранить произвольный текст (CSV/JSON) через диалог проводника.
#[tauri::command]
fn save_text_file(text: String, name: String, ext: String) -> Result<String, String> {
    let dir = report_day_dir(report_section(&name), &name, None);
    let Some(path) = rfd::FileDialog::new()
        .set_directory(dir)
        .set_file_name(&name)
        .add_filter(ext.to_uppercase(), &[ext.as_str()])
        .save_file()
    else {
        return Ok(String::new());
    };
    std::fs::write(&path, text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Сохранить бинарные данные (PNG/WebM) через диалог проводника.
#[tauri::command]
fn save_media(base64: String, name: String, ext: String) -> Result<String, String> {
    let dir = report_day_dir(report_section(&name), &name, None);
    let Some(path) = rfd::FileDialog::new()
        .set_directory(dir)
        .set_file_name(&name)
        .add_filter(ext.to_uppercase(), &[ext.as_str()])
        .save_file()
    else {
        return Ok(String::new());
    };
    let data = b64_decode(&base64)?;
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Сохранить готовый HTML-отчёт как PDF в `Данные\отчёты\<раздел>\<дата>`.
/// Раздел определяется по имени отчёта, дата берётся из него же.
#[tauri::command]
fn save_html_pdf(html: String, name: String) -> Result<String, String> {
    let stem = safe_folder_name(&name);
    let dir = report_day_dir(report_section(&stem), &stem, None);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let html_path = dir.join(format!("{stem}.html"));
    std::fs::write(&html_path, html.as_bytes())
        .map_err(|e| format!("не удалось записать {}: {e}", html_path.display()))?;
    let pdf = dir.join(format!("{stem}.pdf"));
    print_html_to_pdf(&html_path, &pdf)?;
    Ok(pdf.display().to_string())
}

/// История HP башен и кристаллов.
#[tauri::command]
fn gvg_structures(
    state: tauri::State<DbState>,
    session: String,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::StructuresReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::structures(&db, &session, &event_period(period, date))
}

/// Строения ГВГ по нескольким записям без задвоений.
#[tauri::command]
async fn gvg_structures_many(
    state: tauri::State<'_, DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::StructuresReport, String> {
    let db_arc = state.0.clone();
    let period = event_period(period, date);
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        gvg::structures_many(&db, &sessions, &period)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Карта ГВГ по позициям X/Z.
#[tauri::command]
fn gvg_map(
    state: tauri::State<DbState>,
    session: String,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgMap, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::map(&db, &session, &event_period(period, date))
}

/// Карта ГВГ по нескольким записям без задвоения точек.
#[tauri::command]
fn gvg_map_many(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgMap, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::map_many(&db, &sessions, &event_period(period, date))
}

/// Разбор ГВГ вокруг одного персонажа: кто его бил и кого бил он.
///
/// `period` — пусто (всё), `20:00` или `22:00` (окно ГВГ).
#[tauri::command]
async fn gvg_focus(
    state: tauri::State<'_, DbState>,
    sessions: Vec<String>,
    id: u32,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgFocus, String> {
    let db_arc = state.0.clone();
    let period = event_period(period, date);
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        gvg::focus_many(&db, &sessions, id, &period)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Единый журнал ГВГ: урон, лечение, эффекты и смерти одной таблицей.
#[tauri::command]
fn gvg_journal(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgJournal, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::journal_many(&db, &sessions, &event_period(period, date))
}

/// Пары «кто → кого» для строки журнала ГВГ.
#[tauri::command]
async fn gvg_journal_pairs(
    state: tauri::State<'_, DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
    kind: String,
    skill: u32,
) -> Result<gvg::GvgJournalPairs, String> {
    let db_arc = state.0.clone();
    let period = event_period(period, date);
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        gvg::journal_pairs(&db, &sessions, &period, &kind, skill)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Сводка по игрокам: урон, полученный урон, машины, убийства/смерти.
#[tauri::command]
fn gvg_players(
    state: tauri::State<DbState>,
    session: String,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::PlayersReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::players(&db, &session, &event_period(period, date))
}

/// Сводка по игрокам из нескольких записей без задвоений.
#[tauri::command]
fn gvg_players_many(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::PlayersReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::players_many(&db, &sessions, &event_period(period, date))
}

/// Выгрузить разбор фокуса ГВГ в файлы (CSV + Markdown).
#[tauri::command]
fn gvg_focus_export(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    id: u32,
    period: Option<String>,
    date: Option<String>,
) -> Result<Vec<String>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let name = if sessions.len() == 1 {
        std::path::Path::new(&sessions[0])
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "ГВГ".to_string())
    } else {
        "объединённый".to_string()
    };
    let ts = sessions.first().and_then(|s| session_started_at(&db, s));
    let hint = date.clone().or(period.clone()).unwrap_or_else(|| name.clone());
    let dir = report_day_dir("ГВГ", &hint, ts).join("фокус").join(name);
    let files = gvg::export_focus_many(
        &db,
        &sessions,
        id,
        &event_period(period, date),
        &dir,
    )?;
    Ok(files
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>())
}

/// Подробный разбор лечения и поддержки ГВГ по выбранным записям.
#[tauri::command]
fn gvg_heal(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgHealReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::heal_report(&db, &sessions, &event_period(period, date))
}

/// Эффекты навыков на выбранном персонаже для таймлайна бафов/дебафов.
#[tauri::command]
fn gvg_effects(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    id: u32,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgEffects, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::effects(&db, &sessions, id, &event_period(period, date))
}

/// Удары между двумя персонажами: A по B и B по A.
#[tauri::command]
fn gvg_duel(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    a: u32,
    b: u32,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::FocusDuel, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::duel_many(&db, &sessions, a, b, &event_period(period, date))
}

/// Отчёт ГВГ по выбранным записям без двойного счёта.
#[tauri::command]
fn gvg_report_many(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
) -> Result<gvg::GvgReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::build_many(&db, &sessions)
}

/// Отчёт ГВГ по выбранным записям только за один период (`20:00`/`22:00`).
#[tauri::command]
fn gvg_report_many_period(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: String,
    date: Option<String>,
) -> Result<gvg::GvgReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::build_period(&db, &sessions, &event_period(Some(period), date))
}

/// Сохранить HTML-отчёт Арены как PDF в `Данные\отчёты\Арена\<дата>`.
#[tauri::command]
fn arena_pdf(html: String, name: String) -> Result<String, String> {
    let stem = safe_folder_name(&name);
    let dir = report_day_dir("Арена", &stem, None);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let html_path = dir.join(format!("{stem}.html"));
    std::fs::write(&html_path, html.as_bytes())
        .map_err(|e| format!("не удалось записать {}: {e}", html_path.display()))?;
    let pdf = dir.join(format!("{stem}.pdf"));
    print_html_to_pdf(&html_path, &pdf)?;
    Ok(pdf.display().to_string())
}

#[tauri::command]
fn arena_report(state: tauri::State<DbState>) -> Result<arena::ArenaReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let mut skill_names: HashMap<u32, String> = HashMap::new();
    if let Ok(mut stmt) = db.connection().prepare("SELECT id,name FROM skill_names") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, name) in rows.flatten() {
                if !name.trim().is_empty() {
                    skill_names.insert(id, name);
                }
            }
        }
    }
    Ok(arena::build_report(&skill_names))
}

/// Список ГВГ-событий (дата + окно) со всеми источниками.
#[tauri::command]
async fn gvg_events(state: tauri::State<'_, DbState>) -> Result<Vec<gvg::GvgEventRef>, String> {
    let db_arc = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        gvg::event_list(&db)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// «ГВГ · Хроника»: отчёт, игроки, лечение, журнал, смерти и карта за один
/// вызов. Команда асинхронная, чтобы тяжёлые запросы не блокировали UI.
#[tauri::command]
async fn gvg_chronicle(
    state: tauri::State<'_, DbState>,
    sessions: Vec<String>,
    period: Option<String>,
    date: Option<String>,
) -> Result<gvg::GvgChronicle, String> {
    let db_arc = state.0.clone();
    let period = event_period(period, date);
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = db_arc.lock().map_err(|e| e.to_string())?;
        db.ensure_synced()?;
        gvg::chronicle(&db, &sessions, &period)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Выгрузить разбор ГВГ в `Данные\отчёты\ГВГ\<дата>\<запись>`.
#[tauri::command]
fn gvg_export(state: tauri::State<DbState>, session: String) -> Result<Vec<String>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let name = std::path::Path::new(&session)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "ГВГ".to_string());
    let ts = session_started_at(&db, &session);
    let dir = report_day_dir("ГВГ", &name, ts).join(safe_folder_name(&name));
    let files = gvg::export(&db, &session, &dir)?;
    Ok(files
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>())
}

/// Выгрузить объединённый разбор выбранных записей.
#[tauri::command]
fn gvg_export_many(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
) -> Result<Vec<String>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let ts = sessions.first().and_then(|s| session_started_at(&db, s));
    let hint = sessions.first().cloned().unwrap_or_default();
    let dir = report_day_dir("ГВГ", &hint, ts).join("объединённый");
    let files = gvg::export_many(&db, &sessions, &dir)?;
    Ok(files
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>())
}

#[tauri::command]
fn gvg_coverage(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
) -> Result<gvg::GvgCoverageUnion, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::coverage_union(&db, &sessions)
}

/// История ГВГ по выбранным записям.
#[tauri::command]
fn gvg_history_many(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
) -> Result<gvg::GvgHistory, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::history_many(&db, &sessions)
}

/// ГВГ по всем записям: объединённая история.
#[tauri::command]
fn gvg_history(state: tauri::State<DbState>) -> Result<gvg::GvgHistory, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    gvg::history(&db)
}

/// Выгрузить историю ГВГ в CSV.
#[tauri::command]
fn gvg_history_export(state: tauri::State<DbState>) -> Result<String, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    // История охватывает все даты: отдельная папка, а не день.
    let dir = data_root().join("отчёты").join("ГВГ").join("все_ГВГ");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let path = dir.join("история_ГВГ.csv");
    gvg::history_export(&db, &path)?;
    Ok(path.display().to_string())
}

/// Общий PDF по всем записям ГВГ.
#[tauri::command]
fn gvg_history_pdf(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
) -> Result<String, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let hist = if sessions.is_empty() {
        gvg::history(&db)?
    } else {
        gvg::history_many(&db, &sessions)?
    };
    let report = gvg::history_report_from(hist)?;
    if report.events.is_empty() {
        return Err("в базе нет ГВГ".to_string());
    }
    let dir = data_root().join("отчёты").join("ГВГ").join("все_ГВГ");
    let pdf = write_gvg_pdf(&report, &dir)?;
    Ok(pdf.display().to_string())
}

/// Найти браузер с headless-печатью PDF (Edge есть на Windows по умолчанию).
fn find_pdf_browser() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut cands: Vec<PathBuf> = vec![
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".into(),
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe".into(),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe".into(),
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".into(),
        ];
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            cands.push(Path::new(&local).join("Microsoft/Edge/Application/msedge.exe"));
            cands.push(Path::new(&local).join("Google/Chrome/Application/chrome.exe"));
        }
        if let Ok(pf) = std::env::var("PROGRAMFILES") {
            cands.push(Path::new(&pf).join("Microsoft/Edge/Application/msedge.exe"));
            cands.push(Path::new(&pf).join("Google/Chrome/Application/chrome.exe"));
        }
        return cands.into_iter().find(|p| p.is_file());
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// `file:///C:/путь/файл.html` с процентным кодированием.
fn file_url(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file:///");
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/' | b':') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Собрать PDF-разбор ГВГ через headless Edge/Chrome.
fn write_gvg_pdf(report: &gvg::GvgReport, dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let html = dir.join("ГВГ_разбор.html");
    std::fs::write(&html, gvg::html(report))
        .map_err(|e| format!("не удалось записать {}: {e}", html.display()))?;

    let pdf = dir.join("ГВГ_разбор.pdf");
    print_html_to_pdf(&html, &pdf)?;
    Ok(pdf)
}

/// Напечатать HTML в PDF через headless Edge/Chrome.
fn print_html_to_pdf(html: &Path, pdf: &Path) -> Result<(), String> {
    let browser = find_pdf_browser()
        .ok_or_else(|| "не найден Microsoft Edge или Chrome для печати PDF".to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut last_err = String::new();
    for attempt in 0..2u32 {
        let _ = std::fs::remove_file(pdf);
        let profile = std::env::temp_dir().join(format!(
            "pwwarden-pdf-{}-{stamp}-{attempt}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&profile);
        let out = std::process::Command::new(&browser)
            .arg("--headless=new")
            .arg("--disable-gpu")
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--no-pdf-header-footer")
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("--print-to-pdf={}", pdf.display()))
            .arg(file_url(html))
            .output();
        let status_err = match &out {
            Ok(o) if o.status.success() => String::new(),
            Ok(o) => String::from_utf8_lossy(&o.stderr).trim().to_string(),
            Err(e) => format!("не удалось запустить {}: {e}", browser.display()),
        };

        // Edge может вернуть управление раньше, чем допишет PDF: ждём файл.
        let started = std::time::Instant::now();
        let mut size = 0u64;
        while started.elapsed() < std::time::Duration::from_secs(25) {
            size = std::fs::metadata(pdf).map(|m| m.len()).unwrap_or(0);
            if size > 0 {
                std::thread::sleep(std::time::Duration::from_millis(400));
                let again = std::fs::metadata(pdf).map(|m| m.len()).unwrap_or(0);
                if again == size {
                    break;
                }
                size = again;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let _ = std::fs::remove_dir_all(&profile);
        if size > 0 {
            return Ok(());
        }
        last_err = if status_err.is_empty() {
            "браузер не создал PDF".to_string()
        } else {
            status_err
        };
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    Err(format!("PDF не создан: {last_err}"))
}

/// Монитор зоны по записи: кто был в локации и что о нём известно.
#[tauri::command]
fn zone_report(state: tauri::State<DbState>, session: String) -> Result<zone::ZoneReport, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    zone::build(&db, &session)
}

/// Выгрузить монитор зоны в `Данные\отчёты\Зоны\<запись>`.
#[tauri::command]
fn zone_export(state: tauri::State<DbState>, session: String) -> Result<Vec<String>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let report = zone::build(&db, &session)?;
    let name = Path::new(&session)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Зона".to_string());
    let ts = session_started_at(&db, &session);
    let dir = report_day_dir("Зоны", &name, ts).join(safe_folder_name(&name));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let csv = dir.join("Зоны_игроки.csv");
    zone::write_csv(&csv, &report)?;
    let md = dir.join("Зоны_разбор.md");
    zone::write_markdown(&md, &report)?;
    Ok(vec![
        csv.display().to_string(),
        md.display().to_string(),
    ])
}

/// Путь к генератору отчёта: собранный exe или Python-скрипт.
fn gvg_tool_path(app: &tauri::AppHandle) -> Option<(PathBuf, bool)> {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
    let dev_exe = dev.join("gvg_report.exe");
    if dev_exe.is_file() {
        return Some((dev_exe, true));
    }
    let dev_py = dev.join("gvg_report_app.py");
    if dev_py.is_file() {
        return Some((dev_py, false));
    }
    let res = app.path().resource_dir().ok()?;
    // Tauri кладёт ресурсы с сохранением относительного пути
    // (`resources/gvg_report.exe`), но в некоторых сборках файл лежит прямо
    // в корне ресурсов. Проверяем оба места.
    for dir in [res.clone(), res.join("resources")] {
        let exe = dir.join("gvg_report.exe");
        if exe.is_file() {
            return Some((exe, true));
        }
        let py = dir.join("gvg_report_app.py");
        if py.is_file() {
            return Some((py, false));
        }
    }
    None
}

fn python_exe() -> Option<PathBuf> {
    for name in ["python.exe", "python", "py.exe", "py"] {
        let p = PathBuf::from(name);
        if std::process::Command::new(&p)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(p);
        }
    }
    None
}

/// Точный PDF через gvg_report.py, но данные — из базы PW Warden.
fn write_gvg_pdf_script(
    app: &tauri::AppHandle,
    db_path: &Path,
    session: &str,
    dir: &Path,
) -> Result<PathBuf, String> {
    let (tool, is_exe) = gvg_tool_path(app).ok_or_else(|| "не найден генератор отчёта".to_string())?;
    let pdf = dir.join("ГВГ_разбор.pdf");
    let _ = std::fs::remove_file(&pdf);
    let mut cmd = if is_exe {
        std::process::Command::new(&tool)
    } else {
        let python = python_exe().ok_or_else(|| "не найден Python (python.exe)".to_string())?;
        let mut cmd = std::process::Command::new(python);
        cmd.arg(&tool);
        cmd
    };
    cmd.arg("--app-db")
        .arg(db_path)
        .arg("--session")
        .arg(session)
        .arg("--out")
        .arg(dir);
    if let Some(root) = paths::legacy_root() {
        let refdb = root.join("База").join("pwtool.db");
        if refdb.is_file() {
            cmd.arg("--ref-db").arg(refdb);
        }
    }
    let out = cmd
        .output()
        .map_err(|e| format!("не удалось запустить генератор: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "скрипт завершился с ошибкой: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    if !pdf.is_file() {
        return Err("скрипт не создал PDF".to_string());
    }
    Ok(pdf)
}

#[derive(serde::Serialize)]
pub struct PdfResult {
    pub path: String,
    pub engine: String,
    pub warning: String,
}

#[derive(serde::Serialize)]
pub struct PdfCheck {
    pub ready: bool,
    pub detail: String,
}

fn python_modules_ok(python: &Path) -> Result<(), String> {
    let out = std::process::Command::new(python)
        .args(["-c", "import reportlab, matplotlib"])
        .output()
        .map_err(|e| format!("не удалось запустить Python: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            "в Python нет reportlab/matplotlib".to_string()
        } else {
            err
        })
    }
}

/// Полный PDF-отчёт по ГВГ за один период (`20:00`/`22:00`): драконы, игроки,
/// навыки, смерти, строения и машины.
#[tauri::command]
fn gvg_period_pdf(
    state: tauri::State<DbState>,
    sessions: Vec<String>,
    period: String,
    date: Option<String>,
) -> Result<PdfResult, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    // Фильтр может быть с датой, а подписи в PDF остаются по окну ГВГ.
    let filter = event_period(Some(period.clone()), date.clone());
    let report = gvg::build_period(&db, &sessions, &filter)?;
    if report.events.is_empty() {
        return Err(format!("нет ГВГ за период {period}"));
    }
    let death_info = gvg::deaths(&db, &sessions, &filter)?;
    let death_all = gvg::deaths(&db, &sessions, "")?;
    let structs = gvg::structures_many(&db, &sessions, &filter)?;
    let ts = sessions.first().and_then(|s| session_started_at(&db, s));
    drop(db);
    let dir = report_day_dir("ГВГ", &filter, ts);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;
    let tag = match date {
        Some(d) if !d.trim().is_empty() => format!("{}_{}", d.replace('.', "-"), period.replace(':', "-")),
        _ => period.replace(':', "-"),
    };
    let html_path = dir.join(format!("ГВГ_{tag}_полный.html"));
    std::fs::write(&html_path, gvg::html_full(&report, &period, Some(&death_info), Some(&structs), Some(&death_all)))
        .map_err(|e| format!("не удалось записать {}: {e}", html_path.display()))?;
    let pdf = dir.join(format!("ГВГ_{tag}_полный.pdf"));
    print_html_to_pdf(&html_path, &pdf)?;
    Ok(PdfResult {
        path: pdf.display().to_string(),
        engine: "html".to_string(),
        warning: String::new(),
    })
}

/// Проверка, готов ли точный PDF: скрипт, Python и пакеты.
#[tauri::command]
fn gvg_pdf_check(app: tauri::AppHandle) -> PdfCheck {
    let Some((_tool, is_exe)) = gvg_tool_path(&app) else {
        return PdfCheck {
            ready: false,
            detail: "не найден генератор отчёта".to_string(),
        };
    };
    if is_exe {
        return PdfCheck {
            ready: true,
            detail: "встроенный генератор".to_string(),
        };
    }
    let Some(python) = python_exe() else {
        return PdfCheck {
            ready: false,
            detail: "не найден Python".to_string(),
        };
    };
    match python_modules_ok(&python) {
        Ok(()) => PdfCheck {
            ready: true,
            detail: format!("Python: {}", python.display()),
        },
        Err(e) => PdfCheck {
            ready: false,
            detail: e,
        },
    }
}

/// PDF-разбор ГВГ: сначала скрипт (точная вёрстка), затем HTML-резерв.
#[tauri::command]
fn gvg_pdf(
    app: tauri::AppHandle,
    state: tauri::State<DbState>,
    session: String,
) -> Result<PdfResult, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    let report = gvg::build(&db, &session)?;
    if report.events.is_empty() {
        return Err("в записи нет драконов ГВГ".to_string());
    }
    let ts = session_started_at(&db, &session);
    let db_path = db.path().to_path_buf();
    drop(db);
    let name = Path::new(&session)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "ГВГ".to_string());
    let dir = report_day_dir("ГВГ", &name, ts).join(safe_folder_name(&name));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("не удалось создать {}: {e}", dir.display()))?;

    match write_gvg_pdf_script(&app, &db_path, &session, &dir) {
        Ok(pdf) => Ok(PdfResult {
            path: pdf.display().to_string(),
            engine: "script".to_string(),
            warning: String::new(),
        }),
        Err(e) => {
            let pdf = write_gvg_pdf(&report, &dir)?;
            Ok(PdfResult {
                path: pdf.display().to_string(),
                engine: "html".to_string(),
                warning: e,
            })
        }
    }
}

/// Сводка по своей базе.
#[tauri::command]
fn db_stats(state: tauri::State<DbState>) -> Result<String, String> {    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    let r = db.ensure_synced()?;
    Ok(format!(
        "{}: записей {}, персонажей {}, гильдий {}, сообщений чата {}",
        db.path().display(),
        r.sessions,
        r.characters,
        r.guilds,
        r.chat
    ))
}

/// Занятое место на диске по разделам приложения.
#[derive(Serialize)]
pub struct DiskStats {
    pub own: u64,
    pub incoming: u64,
    pub trash: u64,
    pub archive: u64,
    pub reports: u64,
    pub database: u64,
    pub backups: u64,
    pub total: u64,
}

#[tauri::command]
fn disk_stats() -> DiskStats {
    let roots = recording_roots();
    let trash: u64 = roots.iter().map(|r| dir_size(&r.join("_Удалённые"))).sum();
    let own_total = dir_size(&recordings_root());
    let own = own_total.saturating_sub(trash);
    let incoming = dir_size(&paths::incoming_root());
    let archive = dir_size(&data_root().join("Записи").join("_Объединённые"))
        + dir_size(&data_root().join("Записи").join("_Архив"));
    let reports = dir_size(&data_root().join("отчёты"));
    let db_dir = data_root();
    let database = ["pwwarden.db", "pwwarden.db-wal", "pwwarden.db-shm"]
        .iter()
        .map(|f| {
            std::fs::metadata(db_dir.join(f))
                .map(|m| m.len())
                .unwrap_or(0)
        })
        .sum();
    let backups = dir_size(&paths::backups_dir());
    let total = own + incoming + trash + archive + reports + database + backups;
    DiskStats {
        own,
        incoming,
        trash,
        archive,
        reports,
        database,
        backups,
        total,
    }
}

/// Поиск по персонажам и чату во всей базе.
#[tauri::command]
fn db_search(state: tauri::State<DbState>, query: String) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.search(&query)
}

/// Один персонаж по ID — для карточки в сырых таблицах.
#[tauri::command]
fn db_character(state: tauri::State<DbState>, id: u32) -> Result<Option<Character>, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.character(id)
}

/// Единая лента событий чата.
#[tauri::command]
fn db_events(state: tauri::State<DbState>, limit: Option<usize>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.events(limit.unwrap_or(1000))
}

/// События гильдий 4505.
#[tauri::command]
fn db_guild_events(state: tauri::State<DbState>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.guild_events()
}

/// Удары из всех записей.
#[tauri::command]
fn db_damage(state: tauri::State<DbState>, limit: Option<usize>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.damage(limit.unwrap_or(5000))
}

/// Каталог ID → имя из elements.data.
#[tauri::command]
fn db_catalog(state: tauri::State<DbState>, query: String, limit: Option<usize>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.catalog(&query, limit.unwrap_or(1000))
}

/// Дипломатия гильдий 851.
#[tauri::command]
fn db_diplomacy(state: tauri::State<DbState>) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.diplomacy()
}

/// Записи с потерями/gaps/неполным покрытием.
#[tauri::command]
fn db_anomalies() -> Result<TableData, String> {
    store::anomalies_report()
}

/// Сравнение двух записей по таблицам.
#[tauri::command]
fn db_compare(a: String, b: String) -> Result<TableData, String> {
    store::compare_sessions(&a, &b)
}

/// Сравнение двух записей по наблюдениям: новые объекты и изменения полей.
#[tauri::command]
fn db_compare_new(
    state: tauri::State<DbState>,
    a: String,
    b: String,
) -> Result<TableData, String> {
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.ensure_synced()?;
    db.compare_new(&a, &b)
}

/// Происхождение значений: откуда взято поле персонажа или гильдии.
#[tauri::command]
fn db_observations(
    state: tauri::State<DbState>,
    entity: String,
    key: String,
) -> Result<TableData, String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.observations(&entity, &key)
}

/// Скрытые строки базы.
#[tauri::command]
fn db_hidden(state: tauri::State<DbState>) -> Result<TableData, String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.hidden()
}

/// Вернуть скрытую строку в базу.
#[tauri::command]
fn db_restore(state: tauri::State<DbState>, entity: String, id: u32) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.restore_entity(&entity, id)
}

/// Удалить скрытую строку навсегда.
#[tauri::command]
fn db_delete_hidden(state: tauri::State<DbState>, entity: String, id: u32) -> Result<(), String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.delete_hidden_entity(&entity, id)
}

/// Сделать снимок базы в `Данные\бэкапы`.
#[tauri::command]
fn db_backup(state: tauri::State<DbState>) -> Result<String, String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    db.backup()
}

/// Оставить `keep` самых свежих бэкапов базы, остальные удалить.
#[tauri::command]
fn db_prune_backups(state: tauri::State<DbState>, keep: usize) -> Result<String, String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    let (removed, freed) = db.prune_backups(keep.max(1))?;
    Ok(format!(
        "удалено снимков: {removed}, освобождено {:.1} МБ",
        freed as f64 / 1_000_000.0
    ))
}

/// Удалить исходный pcap записи, оставив расшифровку и таблицы.
#[tauri::command]
fn drop_recording_pcap(path: String) -> Result<String, String> {
    let dir = PathBuf::from(&path);
    if !recording_roots().iter().any(|r| dir.starts_with(r)) {
        return Err("запись вне папок записей".into());
    }
    let Some(pcap) = pcap_in(&dir) else {
        return Err("в записи нет pcap".into());
    };
    let size = std::fs::metadata(&pcap).map(|m| m.len()).unwrap_or(0);
    std::fs::remove_file(&pcap).map_err(|e| e.to_string())?;
    Ok(format!(
        "удалён {} ({:.1} МБ)",
        pcap.file_name().unwrap_or_default().to_string_lossy(),
        size as f64 / 1_000_000.0
    ))
}

/// Ручные пометки «это ГВГ» по дням: `дата → true/false`.
#[tauri::command]
fn gvg_marks(state: tauri::State<DbState>) -> Result<std::collections::BTreeMap<String, bool>, String> {
    let db = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .connection()
        .prepare("SELECT date,marked FROM gvg_marks")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut out = std::collections::BTreeMap::new();
    for row in rows.flatten() {
        out.insert(row.0, row.1 != 0);
    }
    Ok(out)
}

/// Поставить ручную пометку дню: `marked = true/false`, `null` убирает пометку.
#[tauri::command]
fn gvg_mark(state: tauri::State<DbState>, date: String, marked: Option<bool>) -> Result<String, String> {
    if date.trim().is_empty() {
        return Err("не указана дата".into());
    }
    let db = state.0.lock().map_err(|e| e.to_string())?;
    let conn = db.connection();
    match marked {
        Some(v) => {
            conn.execute(
                "INSERT INTO gvg_marks(date,marked,updated_at) VALUES(?1,?2,?3)
                 ON CONFLICT(date) DO UPDATE SET marked=excluded.marked, updated_at=excluded.updated_at",
                rusqlite::params![date, if v { 1 } else { 0 }, msk_datetime(now_ts() as i64)],
            )
            .map_err(|e| e.to_string())?;
            Ok(format!("{}: {}", date, if v { "ГВГ" } else { "не ГВГ" }))
        }
        None => {
            conn.execute("DELETE FROM gvg_marks WHERE date=?1", rusqlite::params![date])
                .map_err(|e| e.to_string())?;
            Ok(format!("{date}: пометка снята"))
        }
    }
}

fn key_conn(line: &str) -> Option<&str> {
    line.strip_prefix("conn=")
        .and_then(|rest| rest.split('|').next())
        .filter(|conn| !conn.is_empty())
}

/// Дописать/заменить строки `conn=...` в keys.txt.
///
/// Если для соединения уже была строка (например, сначала записался чужой
/// ключ), она заменяется новой, а не игнорируется.
fn merge_key_lines(dst: &Path, lines: impl IntoIterator<Item = String>) -> Result<usize, String> {
    let mut ordered: Vec<(String, String)> = Vec::new();
    let mut index: BTreeMap<String, usize> = BTreeMap::new();
    let existing = std::fs::read_to_string(dst).unwrap_or_default();
    for line in existing.lines().filter(|line| !line.trim().is_empty()) {
        if let Some(conn) = key_conn(line) {
            let conn = conn.to_string();
            if let Some(&i) = index.get(&conn) {
                ordered[i].1 = line.to_string();
            } else {
                index.insert(conn.clone(), ordered.len());
                ordered.push((conn, line.to_string()));
            }
        } else {
            ordered.push((String::new(), line.to_string()));
        }
    }
    let mut changed = 0usize;
    for line in lines {
        let line = line.trim();
        let Some(conn) = key_conn(line).map(str::to_string) else {
            continue;
        };
        if let Some(&i) = index.get(&conn) {
            if ordered[i].1 != line {
                ordered[i].1 = line.to_string();
                changed += 1;
            }
        } else {
            index.insert(conn.clone(), ordered.len());
            ordered.push((conn, line.to_string()));
            changed += 1;
        }
    }
    if changed > 0 {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let text: String = ordered
            .into_iter()
            .map(|(_, line)| format!("{line}\n"))
            .collect();
        std::fs::write(dst, text).map_err(|e| e.to_string())?;
    }
    Ok(changed)
}

/// Импортировать ключи из файла в локальный keys.txt (старые записи не удаляются).
#[tauri::command]
fn import_keys(path: String) -> Result<String, String> {
    let src = std::fs::read_to_string(&path)
        .map_err(|e| format!("не удалось прочитать {path}: {e}"))?;
    let dst = paths::keys_path();
    let lines = src
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("conn="))
        .map(str::to_string)
        .collect::<Vec<_>>();
    let added = merge_key_lines(&dst, lines)?;
    Ok(format!("добавлено ключей: {added} → {}", dst.display()))
}

/// Учитывать запись в базе или исключить её (запись остаётся на диске).
#[tauri::command]
fn set_recording_excluded(
    state: tauri::State<DbState>,
    path: String,
    excluded: bool,
) -> Result<String, String> {
    paths::set_recording_excluded(&path, excluded)?;
    let mut db = state.0.lock().map_err(|e| e.to_string())?;
    db.rebuild_without_excluded()?;
    Ok(if excluded {
        "Запись исключена из базы. Файлы и разбор остались на диске.".to_string()
    } else {
        "Запись снова учитывается в базе.".to_string()
    })
}

/// Найти ключи во всех записях: вывести их из рукопожатия и дописать в keys.txt.
#[tauri::command]
fn derive_keys(dir: Option<String>) -> Result<String, String> {
    let roots = match dir.filter(|d| !d.is_empty()) {
        Some(d) => vec![PathBuf::from(d)],
        None => paths::recording_roots(),
    };
    let mut folders = BTreeSet::new();
    for root in roots {
        if pcap_in(&root).is_some() {
            folders.insert(root.clone());
        }
        let Ok(rd) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('_') {
                continue;
            }
            if path.is_dir() && pcap_in(&path).is_some() {
                folders.insert(path);
            }
        }
    }
    let mut lines = Vec::new();
    let mut with_keys = 0usize;
    for folder in &folders {
        let Some(pcap) = pcap_in(folder) else { continue };
        let derived = pwkeys::derive(&pcap);
        if !derived.is_empty() {
            with_keys += 1;
        }
        let folder_lines: Vec<String> = derived
            .iter()
            .map(|k| {
                format!(
                    "conn={}|kc={}|ks={}",
                    k.conn,
                    pwkeys::hex(&k.kc),
                    pwkeys::hex(&k.ks)
                )
            })
            .collect();
        if !folder_lines.is_empty() {
            let _ = merge_key_lines(&folder.join("ключи.txt"), folder_lines.clone());
            lines.extend(folder_lines);
        }
    }
    let dst = paths::keys_path();
    let added = merge_key_lines(&dst, lines)?;
    Ok(format!(
        "записей просмотрено: {}; с ключами: {}; ключей в локальных файлах и {}: {} → {}",
        folders.len(),
        with_keys,
        dst.file_name().and_then(|s| s.to_str()).unwrap_or("keys.txt"),
        added,
        dst.display()
    ))
}

/// Восстановить ключ для записи без рукопожатия.
///
/// Собирает серверные TCP-потоки порта 29000, перебирает ключи из `keys.txt`
/// и сдвиги ключевого потока RC4 и проверяет, что после расшифровки поток
/// читается как последовательность GNET-пакетов. Найденный поток сохраняется
/// рядом с записью как `s2c_восстановленный.bin`.
#[tauri::command]
fn recover_key(dir: String) -> Result<String, String> {
    const SERVER_PORT: u16 = 29000;
    const PROBE: usize = 64;
    const CONFIRM: usize = 8192;
    const MAX_SKIP: usize = 1_000_000;

    let pcap = Path::new(&dir).join("запись.pcap");
    let mut rd = PcapInput::open(&pcap.display().to_string())?;
    let linktype = rd.linktype();
    // Потоки сервер → клиент по соединениям.
    let mut streams: BTreeMap<String, (pwcap::stream::Reassembler, Vec<u8>)> = BTreeMap::new();
    while let Some((ts, data)) = rd.next().map_err(|e| e.to_string())? {
        let Some(seg) = pwcap::net::parse_frame(&data, linktype, ts) else { continue };
        if seg.sport != SERVER_PORT && seg.dport != SERVER_PORT {
            continue;
        }
        let server_first = seg.sport == SERVER_PORT;
        let conn = if server_first {
            pwcap::ConnKey {
                server_ip: seg.src,
                server_port: seg.sport,
                client_ip: seg.dst,
                client_port: seg.dport,
            }
        } else {
            pwcap::ConnKey {
                server_ip: seg.dst,
                server_port: seg.dport,
                client_ip: seg.src,
                client_port: seg.sport,
            }
        };
        let entry = streams
            .entry(pwcap::net::conn_str(&conn))
            .or_insert_with(|| (pwcap::stream::Reassembler::new(), Vec::new()));
        if server_first {
            let (out, _) = entry.0.add(seg.seq, &seg.payload, false);
            entry.1.extend_from_slice(&out);
        }
    }
    if streams.is_empty() {
        return Err("в записи нет TCP-потоков порта 29000".into());
    }
    let keys_path = paths::keys_path();
    let mut store = pwcap::KeyStore::new(Some(&keys_path.display().to_string()));
    // Локальные ключи записи приоритетнее глобального keys.txt.
    for line in key_lines_from_file(&Path::new(&dir).join("ключи.txt")) {
        store.add_line(&line);
    }
    if store.entries.is_empty() {
        return Err(format!("нет ключей в {} или в папке записи", keys_path.display()));
    }

    // Лучший вариант: (ключ, сдвиг, длина цепочки, соединение).
    let mut best: Option<(usize, usize, usize, String)> = None;
    for (conn, (_re, stream)) in streams.iter() {
        if stream.len() < PROBE * 2 {
            continue;
        }
        let max_skip = (stream.len().saturating_sub(CONFIRM)).min(MAX_SKIP);
        for (ki, entry) in store.entries.iter().enumerate() {
            if entry.ks.len() != 16 {
                continue;
            }
            // Ключевой поток считается один раз на весь диапазон перебора.
            let mut ks = vec![0u8; max_skip + CONFIRM];
            pwcap::crypto::Rc4::new(&entry.ks).crypt(&mut ks);
            for skip in 0..=max_skip {
                let probe: Vec<u8> = stream[skip..skip + PROBE]
                    .iter()
                    .zip(&ks[skip..skip + PROBE])
                    .map(|(a, b)| a ^ b)
                    .collect();
                if pwcap::protocol::looks_like_packets(&probe).is_none() {
                    continue;
                }
                let long: Vec<u8> = stream[skip..skip + CONFIRM]
                    .iter()
                    .zip(&ks[skip..skip + CONFIRM])
                    .map(|(a, b)| a ^ b)
                    .collect();
                if let Some(chain) = pwcap::protocol::looks_like_packets(&long) {
                    if best.as_ref().map(|b| chain > b.2).unwrap_or(true) {
                        best = Some((ki, skip, chain, conn.clone()));
                    }
                }
            }
        }
    }

    let Some((ki, skip, chain, conn)) = best else {
        return Err("ключ не подошёл: ни один сдвиг не дал читаемого потока".into());
    };
    let entry = &store.entries[ki];
    let stream = &streams[&conn].1;
    let mut ks = vec![0u8; skip + stream.len()];
    pwcap::crypto::Rc4::new(&entry.ks).crypt(&mut ks);
    // Найденное совпадение начинается со `skip`: сохраняем именно поток,
    // который читается как GNET-пакеты, а не открытую часть до него.
    let plain: Vec<u8> = stream[skip..]
        .iter()
        .zip(&ks[skip..])
        .map(|(a, b)| a ^ b)
        .collect();
    let out = Path::new(&dir).join("s2c_восстановленный.bin");
    std::fs::write(&out, &plain).map_err(|e| e.to_string())?;
    let streams = Path::new(&dir).join("расшифровка");
    let _ = std::fs::create_dir_all(&streams);
    let _ = std::fs::write(streams.join("s2c_восстановленный.bin"), &plain);
    let parsed = match parse::process(Path::new(&dir), &PacketTimes::default()) {
        Ok(report) => format!("; {}", parse::summary(&report)),
        Err(e) => format!("; разбор: {e}"),
    };
    Ok(format!(
        "поток {conn}: ключ {} ← {}, сдвиг {skip}, цепочка {chain}; сохранено {} байт в {}{}",
        pwcap::net::ip_str(entry.conn.client_ip),
        pwcap::net::ip_str(entry.conn.server_ip),
        plain.len(),
        out.display(),
        parsed
    ))
}

/// Следить за `Данные\Записи\Присланные` и сообщать интерфейсу о новой папке.
///
/// Раньше список обновлялся только опросом раз в 10 секунд. Теперь watcher
/// присылает событие сразу, а опрос остаётся запасным вариантом.
fn start_incoming_watcher(app: tauri::AppHandle) {
    std::thread::Builder::new()
        .name("incoming-watch".into())
        .spawn(move || {
            use notify::Watcher;
            let root = paths::incoming_root();
            let _ = std::fs::create_dir_all(&root);
            let (tx, rx) = std::sync::mpsc::channel();
            let mut watcher = match notify::recommended_watcher(
                move |res: notify::Result<notify::Event>| {
                    if let Ok(event) = res {
                        let _ = tx.send(event);
                    }
                },
            ) {
                Ok(w) => w,
                Err(_) => return,
            };
            if watcher
                .watch(&root, notify::RecursiveMode::Recursive)
                .is_err()
            {
                return;
            }
            // Склеиваем пачку событий при копировании папки: ждём тишину.
            loop {
                if rx.recv().is_err() {
                    return;
                }
                loop {
                    match rx.recv_timeout(std::time::Duration::from_millis(700)) {
                        Ok(_) => continue,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }
                let _ = app.emit("incoming-changed", ());
            }
        })
        .ok();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CaptureState(Arc::new(Mutex::new(CaptureInner {
                active: None,
                warm: None,
            }))))
        .setup(|app| {
            // Свои папки и одноразовый перенос ключей/CSV из PWtool.
            let _ = paths::ensure_dirs();
            let _ = paths::migrate_legacy_once();
            start_incoming_watcher(app.handle().clone());
            // Второй экземпляр не должен писать в ту же базу/записи.
            let listener = std::net::TcpListener::bind("127.0.0.1:47831").map_err(|_| {
                std::io::Error::new(
                    std::io::ErrorKind::AddrInUse,
                    "PW Warden уже запущен",
                )
            })?;
            app.manage(SingleInstance(listener));
            let db = store::Db::open()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let db_arc = Arc::new(Mutex::new(db));
            app.manage(DbState(db_arc.clone()));
            app.manage(LiveState::default());
            app.manage(ingest::IngestState::default());
            app.manage(DecodeState::default());
            // Пульт и автостоп для запуска записи из Твинофермы.
            let capture_state = app.state::<CaptureState>().inner().clone();
            start_capture_control(capture_state.clone());
            start_auto_stop_watchdog(capture_state, db_arc);
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::TrayIconBuilder;
            let open = MenuItem::with_id(app, "open", "Открыть PW Warden", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("PW Warden")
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
                            .map(|guard| guard.active.is_some())
                            .unwrap_or(false);
                        if active {
                            let answer = rfd::MessageDialog::new()
                                .set_title("PW Warden")
                                .set_description(
                                    "Запись трафика ещё не остановлена.\nОстановить запись и закрыть приложение?",
                                )
                                .set_buttons(rfd::MessageButtons::YesNo)
                                .show();
                            if !matches!(answer, rfd::MessageDialogResult::Yes) {
                                return;
                            }
                            if let Err(e) = stop_capture_inner(&state) {
                                let _ = rfd::MessageDialog::new()
                                    .set_title("PW Warden")
                                    .set_description(format!("Не удалось остановить запись: {e}"))
                                    .set_buttons(rfd::MessageButtons::Ok)
                                    .show();
                                return;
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
            // Крестик прячет окно в трей, а не завершает программу.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            recordings, recording_check, disk_stats, table, table_many, chat, chat_many, characters, guilds, merit_clan, merit_unity, merit_hide, roster_export, new_info, new_info_export, pick_folder, pick_files, open_folder, start_capture, stop_capture, capture_status, is_admin, restart_as_admin, player_lines, devices, decode_pcap, reparse_recording, reparse_stale, reparse_all, decode_pending, cancel_decode, cancel_decode_job, decode_status, decode_progress, import_incoming_zip, export_recording_bundle, import_incoming_recording, import_incoming_folder, merge_pcaps, archive_merged_sources, live_start, live_stop, live_status, live_targets, ingest_start, ingest_stop, ingest_status, import_keys, import_legacy, db_stats, db_backup, db_search, db_character, db_events, db_guild_events, db_diplomacy, db_damage, db_catalog, gvg_report, gvg_assist, gvg_deaths, gvg_period_pdf, gvg_map, gvg_map_many, gvg_structures, gvg_structures_many, save_map_png, save_text_file, save_media, save_html_pdf, arena_pdf, gvg_focus, gvg_focus_export, gvg_players, gvg_players_many, gvg_heal, gvg_effects, gvg_duel, gvg_report_many, gvg_report_many_period, gvg_events, gvg_chronicle, gvg_coverage, gvg_export, gvg_export_many, gvg_pdf, gvg_pdf_check, gvg_history, gvg_history_many, gvg_history_export, gvg_history_pdf, arena_report, zone_report, zone_export, db_anomalies, db_compare, db_compare_new, db_observations, db_hidden, db_restore, db_delete_hidden, settings_get, settings_save, recover_key, derive_keys, set_recording_excluded, recent_chat, gvg_journal, gvg_journal_pairs, db_prune_backups, drop_recording_pcap, gvg_marks, gvg_mark,
            save_table, delete_recording, delete_recording_forever, deleted_recordings, restore_recording, default_capture_dir, my_clan,
            gems_report, live_characters,
            warden_server::warden_server_config_get,
            warden_server::warden_server_config_set,
            warden_server::warden_server_generate_key,
            warden_server::warden_server_import,
            save_chat, my_clan_save,
            recording_dirs, recording_dir_add, recording_dir_remove,
            character_save, character_delete, guild_save, guild_delete
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска PW Warden");
}


#[cfg(test)]
mod tests {
    use super::*;

    /// Локальная служебная команда: переразобрать все записи в `Данные\Записи`.
    /// Запускается только явно: `PW_REPARSE_ALL=1 cargo test --lib reparse_all_recordings_if_requested`.
    #[test]
    fn reparse_all_recordings_if_requested() {
        if std::env::var_os("PW_REPARSE_ALL").is_none() {
            return;
        }
        let db = Mutex::new(store::Db::open().unwrap());
        let filter = std::env::var("PW_REPARSE_FILTER").unwrap_or_default();
        let stale_only = std::env::var_os("PW_REPARSE_STALE_ONLY").is_some();
        for dir in recording_folders() {
            let Some(pcap) = pcap_in(&dir) else { continue };
            let name = recording_label(&dir);
            if !filter.is_empty() && !name.contains(&filter) {
                continue;
            }
            if stale_only {
                let version = std::fs::read_to_string(dir.join("разбор.json"))
                    .ok()
                    .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                    .and_then(|v| v.get("parser_version").and_then(|x| x.as_str()).map(str::to_string))
                    .unwrap_or_default();
                if version == parse::PARSER_VERSION {
                    continue;
                }
            }
            println!("== переразбор {name}");
            match decode_to(
                Some(&db),
                pcap.display().to_string(),
                Some(dir.display().to_string()),
            ) {
                Ok(msg) => println!("   {msg}"),
                Err(e) => println!("   ОШИБКА: {e}"),
            }
        }
    }

    /// Диагностика лечения/поддержки и эффектов ГВГ:
    /// `PW_GVG_HEAL=1 PW_GVG_SESSION="...\13.12 ГВГ объединенный" cargo test --lib print_gvg_heal_if_requested -- --nocapture`.
    #[test]
    fn print_gvg_heal_if_requested() {
        if std::env::var_os("PW_GVG_HEAL").is_none() {
            return;
        }
        let session = std::env::var("PW_GVG_SESSION").expect("PW_GVG_SESSION");
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let r = gvg::heal_report(&db, std::slice::from_ref(&session), "").unwrap();
        println!(
            "лечение: {} · событий 602: {} · применений 85: {} · эффектов 139: {} · игроков: {} · пар: {}",
            r.total_heal, r.total_events, r.total_casts, r.total_effects, r.players.len(), r.pairs.len()
        );
        for p in r.players.iter().take(12) {
            println!(
                "  {} ({}) · вылечил {} · принял {} · событ. {} · прим. {} · эфф. {} · очист {} · рассеив {} · спас {} · контроль {} · целей {} · навыков {}",
                p.nick, p.class, p.heal_out, p.heal_in, p.heal_events_out, p.casts_out, p.effects_out,
                p.cleanse, p.dispel, p.save, p.control, p.targets, p.skills.len()
            );
        }
        let dispellers: Vec<&gvg::GvgHealPlayer> = r.players.iter().filter(|p| p.dispel > 0).collect();
        println!(
            "рассеиватели ({}): {}",
            dispellers.len(),
            dispellers.iter().take(8).map(|p| format!("{}:{}", p.nick, p.dispel)).collect::<Vec<_>>().join(", ")
        );
        if let Some(first) = r.players.first() {
            let e = gvg::effects(&db, std::slice::from_ref(&session), first.id, "").unwrap();
            println!(
                "эффекты {}: событий {}, span {:.1}, первые: {:?}",
                first.nick,
                e.events.len(),
                e.span,
                e.events.iter().take(5).map(|x| format!("{:.1} {} [{}] от {}", x.t, x.name, x.kind, x.source_nick)).collect::<Vec<_>>()
            );
        }
    }

    /// Дамп полной хроники ГВГ в JSON для проверки/генерации PDF:
    /// `PW_GVG_CHRONICLE_OUT="...json" PW_GVG_SESSIONS_JSON='["..."]' PW_GVG_PERIOD="22:00" cargo test --lib dump_gvg_chronicle_if_requested -- --nocapture`.
    #[test]
    fn dump_gvg_chronicle_if_requested() {
        let Ok(out) = std::env::var("PW_GVG_CHRONICLE_OUT") else {
            return;
        };
        let sessions: Vec<String> = serde_json::from_str(
            &std::env::var("PW_GVG_SESSIONS_JSON").expect("PW_GVG_SESSIONS_JSON"),
        )
        .expect("sessions json");
        let period = std::env::var("PW_GVG_PERIOD").unwrap_or_default();
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let ch = gvg::chronicle(&db, &sessions, &period).unwrap();
        std::fs::write(&out, serde_json::to_string(&ch).unwrap()).unwrap();
        println!(
            "хроника: событий {}, игроков {}, смертей {}",
            ch.report.events.len(),
            ch.players.players.len(),
            ch.deaths.deaths.len()
        );
    }

    /// Проверка живой расшифровки на готовом pcap:
    /// `PW_LIVE_REPLAY=1 PW_LIVE_PCAP="...\запись.pcap" cargo test --lib live_decode_replay_if_requested -- --nocapture`.
    #[test]
    fn live_decode_replay_if_requested() {
        if std::env::var_os("PW_LIVE_REPLAY").is_none() {
            return;
        }
        let pcap = std::env::var("PW_LIVE_PCAP").expect("PW_LIVE_PCAP");
        let dir = std::env::temp_dir().join(format!(
            "pw-live-replay-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        let streams = dir.join("расшифровка");
        std::fs::create_dir_all(&streams).unwrap();
        // Пустой файл ключей: проверяем, что живой анализатор сам выводит
        // ключи из рукопожатия в потоке.
        let keys = dir.join("keys.txt");
        std::fs::write(&keys, "").unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<LiveMsg>();
        let stop = Arc::new(AtomicBool::new(false));
        let live = Arc::new(Mutex::new(LiveKeys { keys: 0 }));
        let decoded = Arc::new(Mutex::new(0u64));
        let times = Arc::new(Mutex::new(BTreeMap::<usize, PacketTimes>::new()));
        let target = Arc::new(Mutex::new(Some(LiveTarget {
            sink: StreamSink {
                dir: streams.clone(),
                files: BTreeMap::new(),
                conns: Arc::new(Mutex::new(BTreeMap::new())),
                packets: decoded.clone(),
                times: times.clone(),
            },
            streams_dir: streams.clone(),
            local_keys: keys.clone(),
        })));
        let target2 = target.clone();
        let keys2 = keys.clone();
        let stop2 = stop.clone();
        let live2 = live.clone();
        let decoded2 = decoded.clone();
        let times2 = times.clone();
        let handle = std::thread::spawn(move || {
            live_decoder_loop(rx, keys2, target2, stop2, live2, decoded2, times2);
        });
        let mut rd = PcapInput::open(&pcap).unwrap();
        let linktype = rd.linktype();
        let mut n = 0usize;
        while let Ok(Some((ts, data))) = rd.next() {
            if linktype == 101 {
                tx.send(LiveMsg::Packet(ts, data)).unwrap();
                n += 1;
            }
        }
        drop(tx);
        handle.join().unwrap();
        println!(
            "live replay: кадров {}, ключей {}, пакетов {}, файлов потоков {}, времена: {}",
            n,
            live.lock().unwrap().keys,
            *decoded.lock().unwrap(),
            std::fs::read_dir(&streams).map(|rd| rd.flatten().count()).unwrap_or(0),
            streams.join("времена.json").is_file()
        );
        if linktype == 101 {
            assert!(streams.join("времена.json").is_file(), "нет времена.json");
            assert!(
                std::fs::read_dir(&streams)
                    .unwrap()
                    .flatten()
                    .any(|e| e.file_name().to_string_lossy().starts_with("s2c")),
                "нет расшифрованного s2c"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Диагностика Арены: `PW_ARENA_CHECK=1 cargo test --lib print_arena_check_if_requested -- --nocapture`.
    #[test]
    fn print_arena_check_if_requested() {
        if std::env::var_os("PW_ARENA_CHECK").is_none() {
            return;
        }
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let mut names: HashMap<u32, String> = HashMap::new();
        if let Ok(mut stmt) = db.connection().prepare("SELECT id,name FROM skill_names") {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))) {
                for (id, name) in rows.flatten() {
                    names.insert(id, name);
                }
            }
        }
        let report = arena::build_report(&names);
        println!("матчей: {}, записей: {}", report.matches.len(), report.sessions);
        let session_filter =
            std::env::var("PW_ARENA_SESSION").unwrap_or_else(|_| "16-12-2026 22-30".into());
        let name_filter = std::env::var("PW_ARENA_NAME").unwrap_or_default();
        let mut selected: Vec<&arena::ArenaMatch> = report
            .matches
            .iter()
            .filter(|m| m.session.contains(&session_filter))
            .collect();
        if !name_filter.is_empty() {
            selected.retain(|m| {
                m.participants
                    .iter()
                    .any(|p| p.name.to_lowercase().contains(&name_filter.to_lowercase()))
            });
        }
        for m in &selected {
            println!(
                "БОЙ {} поток {} · команды {:?} · счёт {:?} · начало {:?} · время {} · урон {} · скрипт {} ({} уд.) · лечение {} событ. · прим. 85: {} · эффектов 139: {} · статусов 125: {} · поддержка: {}",
                m.session, m.stream, m.teams, m.score, m.started_at, m.duration, m.hits,
                m.script_damage, m.script_hits,
                m.heal_events.len(), m.heal_casts.len(), m.effects.len(),
                m.status_events.len(),
                m.support_casts.len()
            );
            for p in &m.participants {
                let heal_out: u64 = m
                    .heal_events
                    .iter()
                    .filter(|h| h.caster_name == p.name)
                    .map(|h| h.amount)
                    .sum();
                let heal_in: u64 = m
                    .heal_events
                    .iter()
                    .filter(|h| h.target_name == p.name)
                    .map(|h| h.amount)
                    .sum();
                println!(
                    "  ИГРОК {} [{}] {} · урон {}/{} · лечение {}/{}",
                    p.name, p.class, p.clan, p.damage_out, p.damage_in, heal_out, heal_in
                );
            }
            let mut heals: Vec<_> = m.heal_events.iter().collect();
            heals.sort_by(|a, b| {
                a.t.unwrap_or(f64::INFINITY)
                    .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            for h in heals {
                println!(
                    "  ЛЕЧЕНИЕ t={:?} {} -> {} · {} ({}) · +{}",
                    h.t, h.caster_name, h.target_name, h.name, h.skill, h.amount
                );
            }
            for c in &m.heal_casts {
                println!(
                    "  ПРИМЕНЕНИЕ t={:?} {} -> {} · {} ({})",
                    c.t, c.caster_name, c.target_name, c.name, c.skill
                );
            }
        }
        if std::env::var_os("PW_ARENA_DUMP").is_some() {
            let dir = data_root().join("отчёты").join("Арена");
            let _ = std::fs::create_dir_all(&dir);
            let path = dir.join("debug_matches.json");
            if let Ok(text) = serde_json::to_string_pretty(&selected) {
                let _ = std::fs::write(&path, text);
                println!("дамп: {}", path.display());
            }
        }
    }

    /// Локальная генерация полных PDF по периодам ГВГ для выбранной записи.
    /// `PW_GVG_PDF=1 PW_GVG_SESSION="...\13.12 ГВГ объединенный" cargo test --lib generate_full_gvg_pdfs_if_requested`.
    #[test]
    fn generate_full_gvg_pdfs_if_requested() {
        if std::env::var_os("PW_GVG_PDF").is_none() {
            return;
        }
        let session = std::env::var("PW_GVG_SESSION").expect("PW_GVG_SESSION");
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let name = Path::new(&session)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "ГВГ".to_string());
        let dir = data_root().join("отчёты").join("ГВГ").join(safe_folder_name(&name));
        std::fs::create_dir_all(&dir).unwrap();
        for period in ["20:00", "22:00"] {
            let report = gvg::build_period(&db, std::slice::from_ref(&session), period).unwrap();
            println!(
                "ГВГ {period}: событий {}, драконов {}",
                report.events.len(),
                report.events.iter().map(|e| e.dragons.len()).sum::<usize>()
            );
            let death_info = gvg::deaths(&db, std::slice::from_ref(&session), period).unwrap();
            let death_all = gvg::deaths(&db, std::slice::from_ref(&session), "").unwrap();
            println!("  смертей: {}", death_info.deaths.len());
            let st = gvg::structures_many(&db, std::slice::from_ref(&session), period).unwrap();
            println!(
                "  машин: {}, окон: {}, потерь: {}",
                st.machine_totals.len(),
                st.machines.len(),
                st.losses.iter().map(|x| x.count).sum::<u32>()
            );
            let tag = period.replace(':', "-");
            let html_path = dir.join(format!("ГВГ_{tag}_полный.html"));
            std::fs::write(
                &html_path,
                gvg::html_full(&report, period, Some(&death_info), Some(&st), Some(&death_all)),
            )
            .unwrap();
            let pdf = dir.join(format!("ГВГ_{tag}_полный.pdf"));
            print_html_to_pdf(&html_path, &pdf).unwrap();
            println!("  PDF: {}", pdf.display());
            println!(
                "  кланы: {}",
                death_info
                    .clan_stats
                    .iter()
                    .map(|c| format!("{} {}/{}", c.name, c.kills, c.deaths))
                    .collect::<Vec<_>>()
                    .join("; ")
            );
        }
        match gvg::export(&db, &session, &dir) {
            Ok(files) => {
                println!("  экспорт: {} файлов", files.len());
                for f in files {
                    println!("   {}", f.display());
                }
            }
            Err(e) => println!("  экспорт не удался: {e}"),
        }
    }

    /// Полная сверка и пересборка базы по текущим записям и настройкам.
    /// `PW_DB_REBUILD=1 cargo test --lib rebuild_real_db_if_requested -- --nocapture`.
    #[test]
    fn rebuild_real_db_if_requested() {
        if std::env::var_os("PW_DB_REBUILD").is_none() {
            return;
        }
        let started = Instant::now();
        let mut db = store::Db::open().unwrap();
        let before = db.ensure_synced().unwrap();
        let folders = recording_folders();
        let in_db = db.session_paths().unwrap();
        let folder_paths: BTreeSet<String> =
            folders.iter().map(|p| p.display().to_string()).collect();
        let missing = folder_paths.difference(&in_db).count();
        let extra = in_db.difference(&folder_paths).count();
        let (pending, decoded, waiting, pending_errors) = collect_pending_jobs();
        let (stale, stale_waiting, fresh) = collect_reparse_jobs(false);
        println!(
            "до: записей {}, персонажей {}, гильдий {}, чата {}",
            before.sessions, before.characters, before.guilds, before.chat
        );
        println!(
            "папок записей: {}, сессий в базе: {}, нет в базе: {}, лишних: {}",
            folder_paths.len(),
            in_db.len(),
            missing,
            extra
        );
        println!(
            "не разобрано: {}, уже разобрано: {}, старых разборов: {}, свежих: {}, ждут копирования: {}", 
            pending.len(),
            decoded,
            stale.len(),
            fresh,
            waiting + stale_waiting
        );
        for e in pending_errors.iter().take(5) {
            println!("  проблема: {e}");
        }
        println!("пересобираю базу (с автобэкапом)…");
        db.rebuild_without_excluded().unwrap();
        let after = db.ensure_synced().unwrap();
        println!(
            "после: записей {}, персонажей {}, гильдий {}, чата {}",
            after.sessions, after.characters, after.guilds, after.chat
        );
        println!("готово за {:?}", started.elapsed());
    }

    /// Доразобрать записи с pcap, у которых ещё нет таблиц.
    /// `PW_DECODE_MISSING=1 cargo test --lib decode_missing_if_requested -- --nocapture`.
    #[test]
    fn decode_missing_if_requested() {
        if std::env::var_os("PW_DECODE_MISSING").is_none() {
            return;
        }
        let db = Mutex::new(store::Db::open().unwrap());
        db.lock().unwrap().ensure_synced().unwrap();
        for dir in recording_folders() {
            let Some(pcap) = pcap_in(&dir) else { continue };
            if recording_decoded(&dir) {
                continue;
            }
            if pcap_check(&pcap) != PcapCheck::Ready {
                println!("пропуск (файл ещё пишется): {}", dir.display());
                continue;
            }
            println!("разбираю: {}", dir.display());
            match decode_to(
                Some(&db),
                pcap.display().to_string(),
                Some(dir.display().to_string()),
            ) {
                Ok(msg) => println!("  {msg}"),
                Err(e) => println!("  ОШИБКА: {e}"),
            }
        }
        println!(
            "сессий в базе: {}",
            db.lock().unwrap().session_paths().unwrap().len()
        );
    }

    /// Диагностика карты ГВГ: `PW_GVG_MAP=1 PW_GVG_SESSION="...\13.12 ГВГ объединенный" cargo test --lib print_gvg_map_if_requested -- --nocapture`.
    #[test]
    fn print_gvg_map_if_requested() {
        if std::env::var_os("PW_GVG_MAP").is_none() {
            return;
        }
        let session = std::env::var("PW_GVG_SESSION").expect("PW_GVG_SESSION");
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let m = gvg::map(&db, &session, "").unwrap();
        let rep = gvg::build(&db, &session).unwrap();
        for e in &rep.events {
            println!("событие {} {}: драконов {}", e.event, e.date, e.dragons.len());
            for d in &e.dragons {
                println!(
                    "  {} #{} старт {} ({}) конец {}",
                    d.title, d.mob, d.start_ts, d.start, d.end_ts
                );
            }
        }
        println!(
            "все ГВГ: точек {}, треков {}, драконов {}, интервалов {}, периодов {:?}",
            m.points,
            m.tracks.len(),
            m.dragons.len(),
            m.intervals.len(),
            m.periods
        );
        for period in &m.periods {
            let pm = gvg::map(&db, &session, period).unwrap();
            println!("период {period}: интервалов {}", pm.intervals.len());
            for i in &pm.intervals {
                println!(
                    "  {} #{} {:.0}–{:.0} (спавн {:?}, победа {:?})",
                    i.name, i.mob, i.start, i.end, i.spawn, i.win
                );
            }
        }
    }

    /// Полная пересборка базы из записей:
    /// `PW_REBUILD=1 cargo test --lib rebuild_db_if_requested -- --nocapture`.
    #[test]
    fn rebuild_db_if_requested() {
        if std::env::var_os("PW_REBUILD").is_none() {
            return;
        }
        let mut db = store::Db::open().unwrap();
        db.rebuild_without_excluded().unwrap();
        let stats = db.ensure_synced().unwrap();
        let _ = db.connection().execute_batch("ANALYZE;");
        println!(
            "база пересобрана: записей {}, персонажей {}, гильдий {}, чата {}",
            stats.sessions, stats.characters, stats.guilds, stats.chat
        );
    }

    /// Убрать чат из базы: `PW_DROP_CHAT=1 cargo test --lib drop_chat_if_requested -- --nocapture`.
    #[test]
    fn drop_chat_if_requested() {
        if std::env::var_os("PW_DROP_CHAT").is_none() {
            return;
        }
        let db = store::Db::open().unwrap();
        let conn = db.connection();
        let n: i64 = conn
            .query_row("SELECT count(*) FROM chat_messages", [], |r| r.get(0))
            .unwrap();
        conn.execute_batch(
            "DELETE FROM chat_messages;
             INSERT INTO chat_fts(chat_fts) VALUES('rebuild');",
        )
        .unwrap();
        // Пытаемся ужать файл; если приложение держит базу — просто пропускаем.
        let path = crate::paths::data_root().join("pwwarden.db");
        let before = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        match conn.execute_batch("VACUUM;") {
            Ok(()) => {
                let after = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                println!("VACUUM: {:.0} МБ -> {:.0} МБ", before as f64 / 1e6, after as f64 / 1e6);
            }
            Err(e) => println!("VACUUM пропущен (база занята): {e}"),
        }
        println!("чат убран из базы: {n} сообщений");
    }

    /// Диагностика списка ГВГ-событий: `PW_GVG_EVENTS=1 cargo test --lib print_gvg_events_if_requested -- --nocapture`.
    #[test]
    fn print_gvg_events_if_requested() {
        if std::env::var_os("PW_GVG_EVENTS").is_none() {
            return;
        }
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        for e in gvg::event_list(&db).unwrap() {
            println!(
                "{} · окна {} · источников {} · смертей {} · драконов {} · ники {} · {}",
                e.date,
                e.windows.join(", "),
                e.sessions.len(),
                e.deaths,
                e.dragons,
                e.recorders.join("+"),
                e.sessions_names.join("; ")
            );
        }
    }

    /// Замер импорта одной записи в базу:
    /// `PW_TIME_INGEST=1 PW_INGEST_SESSION="...\13.12 ГВГ объединенный" cargo test --lib time_ingest_if_requested -- --nocapture`.
    #[test]
    fn time_ingest_if_requested() {
        if std::env::var_os("PW_TIME_INGEST").is_none() {
            return;
        }
        let session = std::env::var("PW_INGEST_SESSION").expect("PW_INGEST_SESSION");
        let mut db = store::Db::open().unwrap();
        db.ensure_synced().unwrap();
        let t = Instant::now();
        db.ingest_session(Path::new(&session)).unwrap();
        println!("импорт {}: {:?}", session, t.elapsed());
    }

    /// Поднять живой сервер для проверки в браузере:
    /// `PW_LIVE_TEST=1 PW_LIVE_HTML="..." cargo test --lib live_server_if_requested -- --nocapture`.
    #[test]
    fn live_server_if_requested() {
        if std::env::var_os("PW_LIVE_TEST").is_none() {
            return;
        }
        let html_path = std::env::var("PW_LIVE_HTML").expect("PW_LIVE_HTML");
        let html = std::fs::read_to_string(html_path).unwrap();
        let url_file = std::env::temp_dir().join("pw-live-url.txt");
        let _ = std::fs::remove_file(&url_file);
        let handle = tauri::async_runtime::block_on(live::start(html, None, None)).unwrap();
        std::fs::write(&url_file, &handle.url).unwrap();
        println!("живая ссылка: {}", handle.url);
        // Держим сервер, пока идёт проверка из браузера.
        tauri::async_runtime::block_on(async {
            tokio::time::sleep(std::time::Duration::from_secs(240)).await
        });
    }

    #[test]
    fn cloudflared_url_parsing() {
        assert_eq!(parse_local_port("http://192.168.0.10:54321/?t=abc"), Some(54321));
        assert_eq!(
            parse_tunnel_url("Your quick Tunnel has been created! Visit it at https://abc-def.trycloudflare.com"),
            Some("https://abc-def.trycloudflare.com".into())
        );
        assert_eq!(
            parse_tunnel_url("\x1b[32mhttps://x.trycloudflare.com\x1b[0m"),
            Some("https://x.trycloudflare.com".into())
        );
    }

    #[test]
    fn civil_epoch() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_000), (2024, 10, 4));
    }

    #[test]
    fn msk_stamp_has_date_and_time() {
        let s = msk_stamp();
        assert_eq!(s.len(), 16, "{s}");
        assert!(s.contains(' '));
    }

    #[test]
    fn real_data_smoke() {
        // Читает настоящие данные только по явному запросу: PW_REAL=1 cargo test --lib.
        if std::env::var_os("PW_REAL").is_none() {
            return;
        }
        // Для локальной проверки: старые записи лежат в папке разработки.
        let dev_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("Запись");
        if dev_root.is_dir() && std::env::var_os("PW_RECORDINGS").is_none() {
            std::env::set_var("PW_RECORDINGS", &dev_root);
        }
        let recs = recordings_inner(&BTreeSet::new()).unwrap();
        let mut db = store::Db::open().unwrap();
        let sync = db.ensure_synced().unwrap();
        let chars = db.characters().unwrap();
        let g = db.guilds().unwrap();
        let merits = db.merit_points().unwrap();
        let unity = db.unity_points().unwrap();
        assert!(!merits.is_empty(), "нет точек доблести");
        assert!(!unity.is_empty(), "нет точек единства");
        let clan = db.my_clan().unwrap().unwrap();
        let lines = db.player_lines("GeroStraz").unwrap();
        let found = db.search("GeroStraz").unwrap();
        assert!(!found.rows.is_empty(), "поиск по GeroStraz пуст");
        let cat = db.search("A_A11").unwrap();
        assert!(cat.rows.iter().any(|r| r[0] == "предмет"), "каталог не ищется");
        let cat2 = db.catalog("A_A11", 10).unwrap();
        assert!(!cat2.rows.is_empty(), "каталог пуст");
        let events = db.events(10).unwrap();
        assert!(!events.rows.is_empty(), "лента событий пуста");
        assert!(!db.guild_events().unwrap().rows.is_empty(), "нет событий гильдий");
        assert!(!db.diplomacy().unwrap().rows.is_empty(), "нет дипломатии");
        assert!(!db.damage(10).unwrap().rows.is_empty(), "нет ударов");
        let _ = store::anomalies_report().unwrap();
        // Запись ищем во всех корнях, включая старую папку разработки.
        let find_rec = |name: &str| {
            let mut roots = recording_roots();
            roots.push(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .unwrap()
                    .join("Запись"),
            );
            roots
                .into_iter()
                .map(|r| r.join(name))
                .find(|p| p.is_dir())
                .unwrap_or_else(|| panic!("нет записи {name}"))
        };
        let a = find_rec("06-12-2026 20-17");
        let b = find_rec("07-12-2026 19-44");
        let cmp = store::compare_sessions(&a.display().to_string(), &b.display().to_string()).unwrap();
        assert!(!cmp.rows.is_empty(), "сравнение пусто");
        let gvg = crate::gvg::build(&db, &a.display().to_string()).unwrap();
        assert!(!gvg.events.is_empty(), "отчёт ГВГ пуст");
        let dragons: usize = gvg.events.iter().map(|e| e.dragons.len()).sum();
        println!("ГВГ: событий {}, драконов {}", gvg.events.len(), dragons);
        let many = crate::gvg::build_many(
            &db,
            &[a.display().to_string(), b.display().to_string()],
        )
        .unwrap();
        assert!(!many.events.is_empty(), "объединённый отчёт ГВГ пуст");
        let ni = db.new_info(&a.display().to_string()).unwrap().unwrap();
        println!(
            "Новое: персонажи {}, гильдии {}, ники {}, классы {}, кланы {}, изменения {}",
            ni.characters.len(),
            ni.guilds.len(),
            ni.names.len(),
            ni.classes.len(),
            ni.clans.len(),
            ni.changes.len()
        );
        println!(
            "ГВГ объединённый: событий {}, драконов {}",
            many.events.len(),
            many.events.iter().map(|e| e.dragons.len()).sum::<usize>()
        );
        let twice = crate::gvg::build_many(
            &db,
            &[a.display().to_string(), a.display().to_string()],
        )
        .unwrap();
        let one_total: u64 = gvg.events.iter().flat_map(|e| e.dragons.iter()).map(|d| d.total).sum();
        let two_total: u64 = twice.events.iter().flat_map(|e| e.dragons.iter()).map(|d| d.total).sum();
        assert_eq!(one_total, two_total, "повтор записи удвоил урон");
        for ev in &gvg.events {
            for d in &ev.dragons {
                println!(
                    "  {} · {} · {} · всего {} · локация {}",
                    ev.event,
                    d.title,
                    d.clans
                        .iter()
                        .map(|c| format!("{} {}", c.name, c.damage))
                        .collect::<Vec<_>>()
                        .join(" / "),
                    d.total,
                    d.location
                        .as_ref()
                        .map(|l| l.label.clone())
                        .unwrap_or_else(|| "нет отметки".to_string())
                );
            }
        }
        let with_loc = gvg
            .events
            .iter()
            .flat_map(|e| e.dragons.iter())
            .filter(|d| d.location.is_some())
            .count();
        assert!(with_loc > 0, "ни у одного дракона нет локации");
        let zones = crate::zone::build(&db, &a.display().to_string()).unwrap();
        println!("Зоны: {}", zones.zones.len());
        for z in &zones.zones {
            println!(
                "  {} ({}–{}): {} игроков, урон {}, появления {}, чат {}",
                z.name, z.from, z.to, z.players, z.damage_players, z.seen_players, z.chat_authors
            );
        }
        let zdir = std::env::temp_dir().join("pw-warden-zones");
        std::fs::create_dir_all(&zdir).unwrap();
        let zcsv = zdir.join("Зоны_игроки.csv");
        crate::zone::write_csv(&zcsv, &zones).unwrap();
        assert!(zcsv.is_file(), "не создан CSV монитора зоны");
        let hist = crate::gvg::history(&db).unwrap();
        println!(
            "История ГВГ: записей {}, событий {}, драконов {}",
            hist.sessions,
            hist.entries.len(),
            hist.dragons
        );
        assert!(!hist.entries.is_empty(), "история ГВГ пуста");
        let hrep = crate::gvg::history_report_from(hist.clone()).unwrap();
        assert!(!hrep.events.is_empty(), "общий PDF-отчёт пуст");
        assert!(hrep.events.iter().any(|e| e.session.is_some()), "в истории нет подписи записи");
        let hpdf = crate::write_gvg_pdf(&hrep, &zdir).unwrap();
        assert!(hpdf.is_file(), "общий PDF истории не создан");
        let hcsv = zdir.join("история_ГВГ.csv");
        crate::gvg::history_export(&db, &hcsv).unwrap();
        assert!(hcsv.is_file(), "не создана история ГВГ");
        assert_eq!(gvg.summary.dragons.len(), dragons, "сводка: не все драконы");
        let summary_players: usize = gvg.summary.clans.iter().map(|c| c.rows.len()).sum();
        assert!(summary_players > 0, "сводка пуста");
        for c in &gvg.summary.clans {
            for p in &c.rows {
                assert!(p.damage > 0, "в сводку попал игрок без урона: {}", p.nick);
                assert_eq!(p.damage, p.by_dragon.iter().sum::<u64>(), "урон не сходится: {}", p.nick);
            }
        }
        println!("Сводка: {} игроков", summary_players);
        for ev in &gvg.events {
            if let Some(c) = &ev.coverage {
                println!(
                    "Покрытие {}: {} игроков (урон {}, появления {}, чат {})",
                    ev.event, c.players, c.damage, c.seen, c.chat
                );
            }
        }
        let out = std::env::temp_dir().join("pw-warden-gvg-export");
        let files = crate::gvg::export(&db, &a.display().to_string(), &out).unwrap();
        assert!(files.iter().any(|f| f.extension().map(|e| e == "md").unwrap_or(false)), "нет Markdown");
        assert!(
            files.iter().any(|f| f.file_name().map(|n| n.to_string_lossy().contains("урон_по_драконам")).unwrap_or(false)),
            "нет сводки по драконам"
        );
        println!("Экспорт: {} файлов в {}", files.len(), out.display());
        let pdf = crate::write_gvg_pdf(&gvg, &out).unwrap();
        assert!(pdf.is_file(), "PDF не создан");
        println!("PDF: {}", pdf.display());
        let obs = db.observations("character", "4976").unwrap();
        assert!(!obs.rows.is_empty(), "нет наблюдений по 4976");
        db.hide_entity("character", 4976).unwrap();
        assert!(db.hidden().unwrap().rows.iter().any(|r| r[0] == "character" && r[1] == "4976"));
        db.restore_entity("character", 4976).unwrap();
        assert!(!db.hidden().unwrap().rows.iter().any(|r| r[0] == "character" && r[1] == "4976"));
        let backup = db.backup().unwrap();
        assert!(Path::new(&backup).is_file(), "нет бэкапа {backup}");
        println!(
            "записей {}, сессий в базе {}, персонажей {}, гильдий {}, чат {}, строк клана {}, реплик GeroStraz {}",
            recs.len(),
            sync.sessions,
            chars.len(),
            g.len(),
            sync.chat,
            clan.rows.len(),
            lines.rows.len()
        );
        assert!(!recs.is_empty() && !chars.is_empty() && !g.is_empty());
    }

    #[test]
    fn recording_stamp_changes_with_folder_contents() {
        let dir = std::env::temp_dir().join(format!(
            "pw-stamp-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let s1 = recording_stamp(&dir, None);
        std::fs::write(dir.join("разбор.json"), r#"{"error":"x"}"#).unwrap();
        let s2 = recording_stamp(&dir, None);
        assert_ne!(s1, s2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recording_error_reads_report() {
        let dir = std::env::temp_dir().join(format!(
            "pw-report-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("разбор.json"), r#"{"error":"ключи не найдены"}"#).unwrap();
        assert_eq!(recording_error(&dir), "ключи не найдены");
        std::fs::write(dir.join("разбор.json"), r#"{"error":""}"#).unwrap();
        assert_eq!(recording_error(&dir), "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn incoming_folder_name_is_safe_and_unique() {
        assert_eq!(safe_folder_name("13-12-2026 20-13"), "13-12-2026 20-13");
        assert_eq!(safe_folder_name("a/b:c*?"), "a_b_c__");
        assert_eq!(safe_folder_name("  ..  "), "присланная");
        let root = std::env::temp_dir().join(format!(
            "pw-incoming-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(root.join("имя")).unwrap();
        assert_eq!(unique_dir(&root, "имя"), root.join("имя (2)"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn merge_pcap_files_orders_by_time() {
        let dir = std::env::temp_dir().join(format!(
            "pw-merge-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.pcap");
        let b = dir.join("b.pcap");
        {
            let mut w = pwcap::pcapio::PcapWriter::create(&a.display().to_string(), 1).unwrap();
            w.write_packet(2.0, b"b").unwrap();
            w.write_packet(4.0, b"d").unwrap();
            w.flush().unwrap();
        }
        {
            let mut w = pwcap::pcapio::PcapWriter::create(&b.display().to_string(), 1).unwrap();
            w.write_packet(1.0, b"a").unwrap();
            w.write_packet(3.0, b"c").unwrap();
            w.flush().unwrap();
        }
        let out = dir.join("out.pcap");
        let n = merge_pcap_files(
            &[a.display().to_string(), b.display().to_string()],
            &out,
        )
        .unwrap();
        assert_eq!(n, 4);
        let mut reader = PcapInput::open(&out.display().to_string()).unwrap();
        let mut packets = Vec::new();
        while let Some((_, data)) = reader.next().unwrap() {
            packets.push(data);
        }
        assert_eq!(
            packets,
            vec![b"a".to_vec(), b"b".to_vec(), b"c".to_vec(), b"d".to_vec()]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decode_checkpoint_roundtrip_and_invalidation() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!(
            "pw-cp-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        let streams = dir.join("расшифровка");
        std::fs::create_dir_all(&streams).unwrap();
        let pcap = dir.join("запись.pcap");
        {
            let mut w = pwcap::pcapio::PcapWriter::create(&pcap.display().to_string(), 1).unwrap();
            w.write_packet(1.0, b"0123456789").unwrap();
            w.write_packet(2.0, b"abcdefghij").unwrap();
            w.flush().unwrap();
        }
        std::fs::write(streams.join("s2c_1.bin"), b"0123456789").unwrap();
        let engine = pwcap::Engine::new(None, 29000);
        let conns = BTreeMap::from([("c".to_string(), 1usize)]);
        let mut times = BTreeMap::new();
        times.insert(1usize, PacketTimes::default());
        // 24 байта заголовка + 16 заголовок записи + 10 данных первого пакета.
        save_decode_checkpoint(&streams, &pcap, 50, 1, 7, &conns, &times, &engine).unwrap();
        let (cp, snap) = load_decode_checkpoint(&streams, &pcap).expect("точка должна читаться");
        assert_eq!(cp.offset, 50);
        assert_eq!(cp.packets, 7);
        assert_eq!(cp.frames, 1);
        assert_eq!(cp.conns.get("c"), Some(&1));
        assert!(!snap.is_empty());

        // Дописанный pcap не мешает продолжению.
        std::fs::OpenOptions::new()
            .append(true)
            .open(&pcap)
            .unwrap()
            .write_all(b"tail")
            .unwrap();
        assert!(load_decode_checkpoint(&streams, &pcap).is_some());

        // Поток короче сохранённого — точка не годится.
        std::fs::write(streams.join("s2c_1.bin"), b"012").unwrap();
        assert!(load_decode_checkpoint(&streams, &pcap).is_none());
        std::fs::write(streams.join("s2c_1.bin"), b"0123456789").unwrap();

        // Подменённое начало pcap ломает отпечаток.
        {
            use std::io::{Seek, SeekFrom};
            let mut f = std::fs::OpenOptions::new().write(true).open(&pcap).unwrap();
            f.seek(SeekFrom::Start(0)).unwrap();
            f.write_all(&[0xff]).unwrap();
        }
        assert!(load_decode_checkpoint(&streams, &pcap).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pcap_input_seeks_to_offset() {
        let dir = std::env::temp_dir().join(format!(
            "pw-seek-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pcap = dir.join("a.pcap");
        {
            let mut w = pwcap::pcapio::PcapWriter::create(&pcap.display().to_string(), 101).unwrap();
            w.write_packet(1.0, b"aa").unwrap();
            w.write_packet(2.0, b"bb").unwrap();
            w.write_packet(3.0, b"cc").unwrap();
            w.flush().unwrap();
        }
        let mut rd = PcapInput::open_at(&pcap.display().to_string(), 24 + 16 + 2)
            .unwrap()
            .unwrap();
        assert_eq!(rd.next().unwrap().unwrap().1, b"bb");
        assert_eq!(rd.next().unwrap().unwrap().1, b"cc");
        assert!(rd.next().unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_pcap_is_an_error_not_decoded() {
        let dir = std::env::temp_dir().join(format!(
            "pw-empty-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pcap = dir.join("запись.pcap");
        // Заголовок pcap без единой записи.
        let header = [
            0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 1,
            0, 0, 0,
        ];
        std::fs::write(&pcap, header).unwrap();
        let err = decode_to(
            None,
            pcap.display().to_string(),
            Some(dir.join("out").display().to_string()),
        )
        .unwrap_err();
        assert!(err.contains("не дала пакетов"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn continuation_recording_parses_live_streams_without_pcap() {
        let dir = std::env::temp_dir().join(format!(
            "pw-cont-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        let rec = dir.join("запись");
        let streams = rec.join("расшифровка");
        std::fs::create_dir_all(&streams).unwrap();
        // Простейший GNET-кадр: opcode 0x53, пустое тело.
        let mut frame = Vec::new();
        pwcap::protocol::write_cuint(0x53, &mut frame);
        pwcap::protocol::write_cuint(0, &mut frame);
        std::fs::write(streams.join("s2c_1.bin"), &frame).unwrap();
        std::fs::write(rec.join(CONTINUATION_MARKER), "{}\n").unwrap();
        // pcap может отсутствовать: продолжение живой записи уже расшифровано.
        let msg = decode_to(
            None,
            rec.join("запись.pcap").display().to_string(),
            Some(rec.display().to_string()),
        )
        .unwrap();
        assert!(msg.contains("продолжение живой записи"), "{msg}");
        assert!(rec.join("разбор.json").is_file(), "нет разбор.json");
        assert!(rec.join("покрытие.csv").is_file(), "нет покрытие.csv");
        assert!(streams.join("s2c_1.bin").is_file(), "живой поток удалён");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chat_dedupe_keeps_repeats_and_drops_other_sources() {
        let row = |abs: f64, source: &str, known: bool, key: &str| ChatRow {
            abs,
            known,
            source: source.into(),
            key: key.into(),
            values: vec![source.into()],
        };
        // A и B слышали одну реплику; у A был ещё повтор.
        let out = dedupe_chat(vec![
            row(1000.0, "a", true, "k"),
            row(1010.0, "b", true, "k"),
            row(1020.0, "a", true, "k"),
        ]);
        assert_eq!(out.len(), 2, "должен остаться повтор внутри A");
        assert_eq!(out[0].source, "a");
        assert_eq!(out[1].source, "a");

        // Два повтора у B и один у A: остаётся максимум — два сообщения.
        let out = dedupe_chat(vec![
            row(1000.0, "a", true, "k"),
            row(1010.0, "b", true, "k"),
            row(1020.0, "b", true, "k"),
        ]);
        assert_eq!(out.len(), 2, "должен остаться один повтор B");
        assert_eq!(out[0].source, "a");
        assert_eq!(out[1].source, "b");

        // Без известного начала записи время несравнимо: не склеиваем.
        let out = dedupe_chat(vec![
            row(1.0, "a", false, "k"),
            row(2.0, "b", false, "k"),
        ]);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn pcap_check_rejects_empty_and_fresh_files() {
        let dir = std::env::temp_dir().join(format!(
            "pw-ready-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pcap = dir.join("запись.pcap");
        std::fs::write(&pcap, b"").unwrap();
        assert_eq!(pcap_check(&pcap), PcapCheck::Empty);
        std::fs::write(&pcap, b"data").unwrap();
        assert_eq!(pcap_check(&pcap), PcapCheck::Busy);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nested_recording_label_keeps_person_folder() {
        let nested = Path::new("C:\\Присланные\\Ник\\06-12-2026 20-17");
        assert_eq!(recording_label(nested), "Ник / 06-12-2026 20-17");
        let plain = recordings_root().join("06-12-2026 20-17");
        assert_eq!(recording_label(&plain), "06-12-2026 20-17");
    }

    #[test]
    fn concat_tables_keeps_distinct_rows() {
        let a = TableData {
            header: vec!["id".into(), "Слот".into(), "Камни".into()],
            rows: vec![vec!["7".into(), "2".into(), "68156".into()]],
        };
        let b = TableData {
            header: vec!["id".into(), "Слот".into(), "Камни".into()],
            rows: vec![
                vec!["7".into(), "2".into(), "68156".into()],
                vec!["7".into(), "3".into(), "38155".into()],
            ],
        };
        let m = concat_tables(vec![a, b]);
        assert_eq!(m.header.len(), 3);
        assert_eq!(m.rows.len(), 2, "{:?}", m.rows);
        assert!(m.rows.iter().any(|r| r[1] == "3"));
    }

    #[test]
    fn merge_tables_fills_gaps_without_overwriting() {
        let fresh = TableData {
            header: vec!["id".into(), "Ник".into(), "Клан".into()],
            rows: vec![
                vec!["1".into(), "Новый".into(), "".into()],
                vec!["2".into(), "Второй".into(), "".into()],
            ],
        };
        let old = TableData {
            header: vec!["id".into(), "Ник".into(), "Клан".into(), "Уровень".into()],
            rows: vec![
                vec!["1".into(), "Старый".into(), "Клан".into(), "50".into()],
                vec!["3".into(), "Третий".into(), "".into(), "40".into()],
            ],
        };
        let merged = merge_table_data(vec![fresh, old]);
        assert_eq!(
            merged.header,
            vec!["id", "Ник", "Клан", "Уровень"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        );
        assert_eq!(merged.rows.len(), 3);
        assert_eq!(
            merged.rows[0],
            vec!["1", "Новый", "Клан", "50"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            merged.rows[1],
            vec!["2", "Второй", "", ""]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            merged.rows[2],
            vec!["3", "Третий", "", "40"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn merge_tables_uses_id_column_not_first() {
        let fresh = TableData {
            header: vec!["Сцена".into(), "ID".into(), "Название".into()],
            rows: vec![vec!["1".into(), "6".into(), "Новое".into()]],
        };
        let old = TableData {
            header: vec!["Сцена".into(), "ID".into(), "Название".into()],
            rows: vec![
                vec!["2".into(), "6".into(), "Старое".into()],
                vec!["2".into(), "7".into(), "Другое".into()],
            ],
        };
        let merged = merge_table_data(vec![fresh, old]);
        assert_eq!(merged.rows.len(), 2);
        // Сцена у свежей строки своя, название не перезаписано старым.
        assert_eq!(merged.rows[0][0], "1");
        assert_eq!(merged.rows[0][2], "Новое");
        assert_eq!(merged.rows[1][1], "7");
    }

    #[test]
    fn decode_queue_dedups_jobs() {
        let job = DecodeState::default();
        let a = DecodeJob {
            dir: PathBuf::from("a"),
            pcap: PathBuf::from("a/запись.pcap"),
            name: "a".into(),
        };
        let b = DecodeJob {
            dir: PathBuf::from("b"),
            pcap: PathBuf::from("b/запись.pcap"),
            name: "b".into(),
        };
        assert_eq!(enqueue_decode_jobs(&job, vec![a.clone(), b.clone(), a.clone()]), 2);
        assert_eq!(enqueue_decode_jobs(&job, vec![a.clone()]), 2);
        // Текущая задача тоже не дублируется.
        *job.current.lock().unwrap() = Some(a.clone());
        assert_eq!(enqueue_decode_jobs(&job, vec![a.clone()]), 2);
        // Отмена ожидающей задачи убирает только её.
        assert!(cancel_decode_job_inner(&job, "b").unwrap().contains("b"));
        assert_eq!(job.queue.lock().unwrap().len(), 1);
        // Отмена текущей выставляет флаг, но не трогает очередь.
        job.queue.lock().unwrap().push_back(b);
        assert!(cancel_decode_job_inner(&job, "a").unwrap().contains("a"));
        assert!(job.cancel.load(Ordering::SeqCst));
        assert_eq!(job.queue.lock().unwrap().len(), 2);
        // Полная остановка очищает очередь.
        job.halt.store(true, Ordering::SeqCst);
        job.queue.lock().unwrap().clear();
        assert_eq!(job.queue.lock().unwrap().len(), 0);
    }

    #[test]
    fn msk_date_formats_changes() {
        assert_eq!(msk_date(0), "");
        // 06.12.2026 20:17:10 МСК = 1_796_577_430.
        assert_eq!(msk_date(1_796_577_430), "06.12.2026");
    }

    #[test]
    fn report_names_map_to_day_folders() {
        // Имена отчётов и записей → папка даты отчётов.
        assert_eq!(day_folder_name("ГВГ_Хроника_17.12.2026_20_00", None), "2026-12-17");
        assert_eq!(day_folder_name("13-12-2026 21-52 мeшок", None), "2026-12-13");
        assert_eq!(day_folder_name("Арена_16-12-2026_22-30", None), "2026-12-16");
        // Период без даты: дата берётся из начала записи.
        assert_eq!(day_folder_name("20:00", Some(1_796_577_430)), "2026-12-06");
        // Дата без года дополняется текущим годом.
        let (y, ..) = msk_ymd(now_ts() as i64);
        assert_eq!(
            day_folder_name(&report_day_hint("13.12 ГВГ объединенный"), None),
            format!("{y}-12-13")
        );
        // Полная дата не меняется.
        assert_eq!(
            report_day_hint("ГВГ_Хроника_17.12.2026_20_00"),
            "ГВГ_Хроника_17.12.2026_20_00"
        );
        assert_eq!(report_section("ГВГ_Хроника_17.12.2026_20_00"), "ГВГ");
        assert_eq!(report_section("Арена_16-12-2026_22-30"), "Арена");
        assert_eq!(report_section("Чат"), "Чат");
        assert_eq!(report_section("нечто"), "Прочее");
    }

    #[test]
    fn decode_reports_stage_progress() {
        let dir = std::env::temp_dir().join(format!(
            "pw-stages-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pcap = dir.join("запись.pcap");
        let header = [
            0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 1,
            0, 0, 0,
        ];
        std::fs::write(&pcap, header).unwrap();
        let stages = Mutex::new(Vec::new());
        let err = decode_to_with_progress(
            None,
            pcap.display().to_string(),
            Some(dir.join("out").display().to_string()),
            &|stage, _pct| stages.lock().unwrap().push(stage.to_string()),
            None,
        )
        .unwrap_err();
        assert!(err.contains("не дала пакетов"), "{err}");
        assert_eq!(
            stages.into_inner().unwrap(),
            vec!["keys".to_string(), "decode".to_string()]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_pcap_decodes_and_parses() {
        // Тяжёлая проверка только по явному запросу: PW_REAL=1 cargo test --lib.
        if std::env::var_os("PW_REAL").is_none() {
            return;
        }
        let session = std::env::var_os("PW_REAL_SESSION")
            .map(PathBuf::from)
            .unwrap_or_else(|| paths::recordings_root().join("02-12-2026 20-04"));
        let pcap = session.join("запись.pcap");
        assert!(pcap.is_file(), "нет {}", pcap.display());
        let out = if std::env::var_os("PW_REAL_INPLACE").is_some() {
            session.clone()
        } else {
            std::env::temp_dir().join("pw-warden-real-parse")
        };
        if std::env::var_os("PW_REAL_INPLACE").is_none() {
            let _ = std::fs::remove_dir_all(&out);
        }
        let msg = decode_to(None, pcap.display().to_string(), Some(out.display().to_string())).unwrap();
        println!("{msg}");
        let tables = out.join("таблицы");
        let has_any = ["entities.csv", "clan.csv", "guilds.csv", "classes.csv"]
            .iter()
            .any(|n| tables.join(n).is_file());
        assert!(has_any, "после разбора нет ни одной таблицы: {}", tables.display());
        assert!(out.join("покрытие.csv").is_file());
        assert!(out.join("разбор.json").is_file());
        if let Ok(head) = std::fs::read_to_string(tables.join("entities.csv")) {
            let first = head.lines().next().unwrap_or("");
            assert!(first.contains("Время МСК"), "нет колонки времени МСК: {first}");
        }
        if let Ok(head) = std::fs::read_to_string(out.join("чат_весь.csv")) {
            let first = head.lines().next().unwrap_or("");
            assert!(first.contains("Время МСК"), "нет колонки времени МСК: {first}");
        }
    }

    #[test]
    fn incremental_decode_matches_full_if_requested() {
        // Тяжёлая проверка только по явному запросу: PW_REAL=1 cargo test --lib.
        if std::env::var_os("PW_REAL").is_none() {
            return;
        }
        let pcap = std::env::var_os("PW_REAL_PCAP")
            .map(PathBuf::from)
            .or_else(|| recording_folders().into_iter().find_map(|d| pcap_in(&d)))
            .expect("нет pcap для проверки");
        let root = std::env::temp_dir().join(format!(
            "pw-inc-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        let inc = root.join("inc");
        let full = root.join("full");
        std::fs::create_dir_all(&inc).unwrap();
        std::fs::create_dir_all(&full).unwrap();
        let bytes = std::fs::read(&pcap).unwrap();

        // Режем pcap ровно по границе записи (заголовок 16 байт + данные).
        let split = {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = std::fs::File::open(&pcap).unwrap();
            let mut header = [0u8; 24];
            f.read_exact(&mut header).unwrap();
            let mut off = 24u64;
            let target = bytes.len() as u64 / 2;
            loop {
                let mut h = [0u8; 16];
                if f.read_exact(&mut h).is_err() {
                    break;
                }
                let incl = u32::from_le_bytes([h[8], h[9], h[10], h[11]]) as usize;
                f.seek(SeekFrom::Current(incl as i64)).unwrap();
                off += 16 + incl as u64;
                if off >= target {
                    break;
                }
            }
            off
        };
        let inc_pcap = inc.join("запись.pcap");
        std::fs::write(&inc_pcap, &bytes[..split as usize]).unwrap();
        let msg1 = decode_to(
            None,
            inc_pcap.display().to_string(),
            Some(inc.display().to_string()),
        )
        .unwrap();
        println!("первый проход: {msg1}");
        if !inc.join("расшифровка").join("чекпоинт.json").is_file() {
            // Дубли потоков (VPN+LAN) переименовываются: продолжение по точке
            // для такой записи недоступно, следующий разбор будет полным.
            println!("пропуск: в записи дубли потоков");
            let _ = std::fs::remove_dir_all(&root);
            return;
        }

        {
            use std::io::Write;
            let mut w = std::fs::OpenOptions::new()
                .append(true)
                .open(&inc_pcap)
                .unwrap();
            w.write_all(&bytes[split as usize..]).unwrap();
        }
        let msg2 = decode_to(
            None,
            inc_pcap.display().to_string(),
            Some(inc.display().to_string()),
        )
        .unwrap();
        println!("продолжение: {msg2}");
        assert!(msg2.contains("+"), "второй проход должен дочитать новые пакеты: {msg2}");

        let msg3 = decode_to(
            None,
            pcap.display().to_string(),
            Some(full.display().to_string()),
        )
        .unwrap();
        println!("полный проход: {msg3}");

        let streams = |dir: &Path| -> BTreeMap<String, Vec<u8>> {
            let mut m = BTreeMap::new();
            if let Ok(rd) = std::fs::read_dir(dir.join("расшифровка")) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if is_stream_file(&name) {
                        m.insert(name, std::fs::read(e.path()).unwrap());
                    }
                }
            }
            m
        };
        let a = streams(&inc);
        let b = streams(&full);
        assert!(!b.is_empty(), "полный проход не дал потоков");
        assert_eq!(a.len(), b.len(), "разное число потоков");
        for (name, data) in &b {
            assert_eq!(a.get(name), Some(data), "поток {name} отличается от полного разбора");
        }
        let tables = |dir: &Path| -> BTreeMap<String, Vec<u8>> {
            let mut m = BTreeMap::new();
            if let Ok(rd) = std::fs::read_dir(dir.join("таблицы")) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().into_owned();
                    m.insert(name, std::fs::read(e.path()).unwrap());
                }
            }
            m
        };
        assert_eq!(tables(&inc), tables(&full), "таблицы после продолжения отличаются");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn incremental_parse_matches_full_if_requested() {
        // Тяжёлая проверка только по явному запросу: PW_REAL=1 cargo test --lib.
        if std::env::var_os("PW_REAL").is_none() {
            return;
        }
        let session = std::env::var_os("PW_REAL_PARSED")
            .map(PathBuf::from)
            .or_else(|| {
                recording_folders().into_iter().find(|d| {
                    let s = d.join("расшифровка");
                    s.join("s2c.bin").is_file() || s.join("s2c_1.bin").is_file()
                })
            })
            .expect("нет записи с расшифрованными потоками");
        let src = session.join("расшифровка");
        let times = times_sidecar(&src)
            .and_then(|m| m.into_iter().next().map(|(_, v)| v))
            .unwrap_or_default();
        let root = std::env::temp_dir().join(format!(
            "pw-incparse-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        let a = root.join("a");
        let b = root.join("b");
        for d in [&a, &b] {
            std::fs::create_dir_all(d.join("расшифровка")).unwrap();
            for e in std::fs::read_dir(&src).unwrap().flatten() {
                if e.path().is_file() {
                    std::fs::copy(e.path(), d.join("расшифровка").join(e.file_name())).unwrap();
                }
            }
        }
        // Разбор читает s2c.bin / c2s.bin: при одном соединении это псевдонимы.
        for d in [&a, &b] {
            for base in ["s2c", "c2s"] {
                let dst = d.join("расшифровка").join(format!("{base}.bin"));
                if !dst.is_file() {
                    let srcf = d.join("расшифровка").join(format!("{base}_1.bin"));
                    if srcf.is_file() {
                        std::fs::copy(&srcf, &dst).unwrap();
                    }
                }
            }
        }
        let full = |base: &str, d: &Path| -> Vec<u8> {
            std::fs::read(d.join("расшифровка").join(format!("{base}.bin"))).unwrap_or_default()
        };
        // Граница целого пакета около половины потока.
        let cut = |bytes: &[u8]| -> usize {
            let target = bytes.len() / 2;
            let mut best = 0usize;
            let mut i = 0usize;
            while i < target {
                match pwcap::protocol::next_frame(bytes, i) {
                    pwcap::protocol::Frame::Ok(_, _, e) => {
                        best = e;
                        i = e;
                    }
                    _ => break,
                }
            }
            best
        };
        let s2c_full = full("s2c", &b);
        let c2s_full = full("c2s", &b);
        let s2c_cut = cut(&s2c_full);
        let c2s_cut = cut(&c2s_full);
        if s2c_cut == 0 && c2s_cut == 0 {
            let _ = std::fs::remove_dir_all(&root);
            return;
        }
        std::fs::write(b.join("расшифровка").join("s2c.bin"), &s2c_full[..s2c_cut]).unwrap();
        std::fs::write(b.join("расшифровка").join("c2s.bin"), &c2s_full[..c2s_cut]).unwrap();

        parse::process(&a, &times).unwrap();
        parse::process(&b, &times).unwrap();
        // Дописываем остаток: второй разбор должен дочитать только новое.
        std::fs::write(b.join("расшифровка").join("s2c.bin"), &s2c_full).unwrap();
        std::fs::write(b.join("расшифровка").join("c2s.bin"), &c2s_full).unwrap();
        assert!(
            parse::incremental::load(&b, &s2c_full, &c2s_full).is_some(),
            "точка разбора не сохранилась"
        );
        parse::process(&b, &times).unwrap();

        let collect = |dir: &Path| -> BTreeMap<String, Vec<u8>> {
            let mut out = BTreeMap::new();
            for sub in ["", "таблицы"] {
                let d = if sub.is_empty() { dir.to_path_buf() } else { dir.join(sub) };
                if let Ok(rd) = std::fs::read_dir(&d) {
                    for e in rd.flatten() {
                        let name = e.file_name().to_string_lossy().into_owned();
                        if name == parse::incremental::FILE || !e.path().is_file() {
                            continue;
                        }
                        if name.ends_with(".csv")
                            || name.ends_with(".provenance.jsonl")
                            || name == "разбор.json"
                        {
                            let key = if sub.is_empty() { name } else { format!("{sub}/{name}") };
                            out.insert(key, std::fs::read(e.path()).unwrap());
                        }
                    }
                }
            }
            out
        };
        let fa = collect(&a);
        let fb = collect(&b);
        assert!(!fa.is_empty());
        assert_eq!(
            fa.keys().collect::<Vec<_>>(),
            fb.keys().collect::<Vec<_>>(),
            "набор файлов после продолжения другой"
        );
        for (name, data) in &fa {
            assert_eq!(fb.get(name), Some(data), "файл {name} отличается от полного разбора");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn plain_path_strips_verbatim_prefix() {
        assert_eq!(
            plain_path(PathBuf::from(r"\\?\C:\a\b")),
            PathBuf::from(r"C:\a\b")
        );
        assert_eq!(
            plain_path(PathBuf::from(r"\\?\UNC\srv\share")),
            PathBuf::from(r"\\srv\share")
        );
        assert_eq!(plain_path(PathBuf::from(r"C:\a")), PathBuf::from(r"C:\a"));
    }

    /// ГВГ за 20.12.2026 по окнам 20:00/22:00 из объединённой записи.
    /// `PW_DEBUG_2026_12_20=1` печатает итоги, `PW_EXPORT_2026_12_20=1`
    /// выгружает CSV/Markdown/PDF в `Данные\отчёты\ГВГ`.
    #[test]
    fn gvg_2026_12_20_windows_if_requested() {
        if std::env::var_os("PW_DEBUG_2026_12_20").is_none() {
            return;
        }
        let db = crate::store::Db::open().unwrap();
        let conn = db.connection();
        let (sid, path): (i64, String) = conn
            .query_row(
                "SELECT id,path FROM sessions WHERE path LIKE '%2026-12-20%' ORDER BY id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        println!("session {sid}: {path}");
        let mut stmt = conn
            .prepare("SELECT COALESCE(stream,0),COUNT(*),COALESCE(SUM(damage),0) FROM damage_hits WHERE session_id=?1 GROUP BY stream ORDER BY stream")
            .unwrap();
        let rows: Vec<(i64, i64, i64)> = stmt
            .query_map([sid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .flatten()
            .collect();
        for (stream, n, dmg) in &rows {
            println!("  поток {stream}: ударов {n}, урон {dmg}");
        }
        let total: (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*),COALESCE(SUM(damage),0) FROM damage_hits WHERE session_id=?1",
                [sid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let uniq: (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*),COALESCE(SUM(damage),0) FROM (SELECT DISTINCT attacker,target,skill,damage,ROUND(time,1) AS t,packet FROM damage_hits WHERE session_id=?1)",
                [sid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        println!("всего: {} ударов, урон {}", total.0, total.1);
        println!("уникальных: {} ударов, урон {}", uniq.0, uniq.1);
        // Перекрытие потоков: один и тот же удар у разных наблюдателей.
        let mut stmt = conn
            .prepare("SELECT COALESCE(stream,0),attacker,target,skill,damage,time FROM damage_hits WHERE session_id=?1 AND time IS NOT NULL")
            .unwrap();
        let hits: Vec<(i64, u32, u32, u32, u64, f64)> = stmt
            .query_map([sid], |r| {
                Ok((
                    r.get(0)?,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, i64>(2)? as u32,
                    r.get::<_, i64>(3)? as u32,
                    r.get::<_, i64>(4)? as u64,
                    r.get(5)?,
                ))
            })
            .unwrap()
            .flatten()
            .collect();
        let streams: Vec<i64> = rows.iter().map(|r| r.0).collect();
        for (i, a) in streams.iter().enumerate() {
            for b in streams.iter().skip(i + 1) {
                let mut index: HashMap<(u32, u32, u32, u64), Vec<f64>> = HashMap::new();
                for h in hits.iter().filter(|h| h.0 == *b) {
                    index.entry((h.1, h.2, h.3, h.4)).or_default().push(h.5);
                }
                for v in index.values_mut() {
                    v.sort_by(|x, y| x.partial_cmp(y).unwrap());
                }
                let mine: Vec<&(i64, u32, u32, u32, u64, f64)> =
                    hits.iter().filter(|h| h.0 == *a).collect();
                if mine.is_empty() || index.is_empty() {
                    continue;
                }
                let near = |tol: f64| -> usize {
                    mine.iter()
                        .filter(|h| {
                            index
                                .get(&(h.1, h.2, h.3, h.4))
                                .map(|ts| ts.iter().any(|t| (t - h.5).abs() <= tol))
                                .unwrap_or(false)
                        })
                        .count()
                };
                let n = mine.len();
                let (n2, n5, n10) = (near(2.0), near(5.0), near(10.0));
                if n2 * 100 / n >= 20 || n10 * 100 / n >= 20 {
                    println!(
                        "  потоки {a}~{b}: {n} ударов, совпало 2с {}%, 5с {}%, 10с {}%",
                        n2 * 100 / n,
                        n5 * 100 / n,
                        n10 * 100 / n
                    );
                }
            }
        }
        for period in ["20:00", "22:00"] {
            let r = crate::gvg::build_period(&db, &[path.clone()], period).unwrap();
            let dmg: u64 = r.summary.clans.iter().map(|c| c.damage).sum();
            println!("--- период {period}: клановый урон {dmg}");
            for d in r.events.iter().flat_map(|e| &e.dragons) {
                println!("  {}: total={} игроков={}", d.title, d.total, d.players);
            }
        }
        if std::env::var_os("PW_EXPORT_2026_12_20").is_some() {
            for period in ["20:00", "22:00"] {
                let dir = data_root()
                    .join("отчёты")
                    .join("ГВГ")
                    .join(format!("20.12.2026 {}", period.replace(':', "-")));
                std::fs::create_dir_all(&dir).unwrap();
                let files =
                    crate::gvg::export_period_many(&db, &[path.clone()], period, &dir).unwrap();
                println!("--- выгрузка {period}: {} файлов в {}", files.len(), dir.display());
                for f in &files {
                    println!("  {}", f.display());
                }
                let r = crate::gvg::build_period(&db, &[path.clone()], period).unwrap();
                match crate::write_gvg_pdf(&r, &dir) {
                    Ok(p) => println!("  PDF: {}", p.display()),
                    Err(e) => println!("  PDF не создан: {e}"),
                }
            }
        }
    }

    #[test]
    fn ingest_server_rejects_bad_token() {
        use std::io::{Read, Write};
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let state = ingest::IngestState::default();
        rt.block_on(async {
            // Свободный порт: слушаем 0, затем отпускаем.
            let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = probe.local_addr().unwrap().port();
            drop(probe);
            ingest::start(&state, port, "секрет".into()).await.unwrap();
            // Клиент в отдельном потоке: блокирующее чтение не должно
            // останавливать сервер на том же потоке.
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut sock = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
                sock.set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let body = "PK";
                let req = format!(
                    "POST /upload HTTP/1.1\r\nHost: localhost\r\nx-token: чужой\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                sock.write_all(req.as_bytes()).unwrap();
                let mut resp = String::new();
                let _ = sock.read_to_string(&mut resp);
                let _ = tx.send(resp);
            });
            let resp = tokio::task::spawn_blocking(move || rx.recv())
                .await
                .unwrap()
                .unwrap();
            assert!(resp.contains("401"), "{resp}");
        });
        assert!(ingest::stop(&state));
    }

    #[test]
    fn ingest_live_deltas_seq_ack() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let state = ingest::IngestState::default();
        let dir = std::env::temp_dir().join(format!(
            "pw-live-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let live_db = std::sync::Arc::new(std::sync::Mutex::new(
            store::Db::open_at(&dir.join("live.db")).unwrap(),
        ));
        rt.block_on(async {
            async fn post(port: u16, body: &str) -> String {
                use std::io::{Read, Write};
                let body = body.to_string();
                let (tx, rx) = std::sync::mpsc::channel();
                std::thread::spawn(move || {
                    let mut sock = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
                    sock.set_read_timeout(Some(std::time::Duration::from_secs(5)))
                        .unwrap();
                    let req = format!(
                        "POST /live HTTP/1.1\r\nHost: localhost\r\nx-token: s3cret\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    sock.write_all(req.as_bytes()).unwrap();
                    let mut resp = String::new();
                    let _ = sock.read_to_string(&mut resp);
                    let _ = tx.send(resp);
                });
                tokio::task::spawn_blocking(move || rx.recv())
                    .await
                    .unwrap()
                    .unwrap()
            }
            let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = probe.local_addr().unwrap().port();
            drop(probe);
            ingest::start_in(&state, port, "s3cret".into(), dir.clone(), Some(live_db.clone()))
                .await
                .unwrap();
            let d1 = r#"{"source":"Тест","run":"r1","seq":1,"clock":{"true":1796577430.5},"positions":[{"wid":111,"t":1796577431.0,"x":1.5,"z":2.5}],"deaths":[{"t":1796577432.0,"victim":111,"killer":222}]}"#;
            assert!(post(port, d1).await.contains(r#""ack":1"#));
            // Повтор не пишется второй раз.
            assert!(post(port, d1).await.contains("duplicate"));
            // Пропуск номера: сервер просит дослать с ack+1.
            let gap = post(port, r#"{"source":"Тест","run":"r1","seq":3}"#).await;
            assert!(gap.contains("409") && gap.contains("gap"), "{gap}");
            assert!(post(port, r#"{"source":"Тест","run":"r1","seq":2}"#)
                .await
                .contains(r#""ack":2"#));
        });
        let text = std::fs::read_to_string(dir.join("Тест").join("r1.jsonl")).unwrap();
        assert_eq!(text.lines().count(), 2, "{text}");
        assert!(text.contains(r#""seq":1"#));
        // Дельта стала живой сессией в базе.
        {
            let db = live_db.lock().unwrap();
            let conn = db.connection();
            let path: String = conn
                .query_row("SELECT path FROM sessions", [], |r| r.get(0))
                .unwrap();
            assert_eq!(path, "live/Тест/r1");
            let n: i64 = conn
                .query_row("SELECT count(*) FROM positions", [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 1);
            let n: i64 = conn
                .query_row("SELECT count(*) FROM deaths", [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 1);
        }
        assert!(ingest::stop(&state));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merged_classes_follow_class_skills() {
        let dir = std::env::temp_dir().join(format!(
            "pw-class-fix-{}-{}",
            std::process::id(),
            now_uniq()
        ));
        std::fs::create_dir_all(dir.join("таблицы")).unwrap();
        let classes = dir.join("таблицы").join("classes.csv");
        write_csv(
            &classes,
            &["id".into(), "Никнейм".into(), "Класс".into()],
            &[
                vec!["1".into(), "А".into(), "Воин".into()],
                vec!["2".into(), "Б".into(), "Маг".into()],
            ],
        )
        .unwrap();
        write_csv(
            &dir.join("skill_casts.csv"),
            &["смещение".into(), "источник".into(), "навык".into()],
            &[
                vec!["10".into(), "1".into(), "7879".into()],
                vec!["11".into(), "1".into(), "7879".into()],
                vec!["12".into(), "1".into(), "7879".into()],
                vec!["20".into(), "3".into(), "3786".into()],
                vec!["21".into(), "3".into(), "3786".into()],
                vec!["22".into(), "3".into(), "3786".into()],
            ],
        )
        .unwrap();
        fix_merged_classes(&dir).unwrap();
        let (_, rows) = read_csv(&classes).unwrap();
        assert_eq!(rows[0][2], "Убийца", "прежний класс должен исправиться");
        assert_eq!(rows[1][2], "Маг", "чужие классы не трогаем");
        assert!(rows.iter().any(|r| r[0] == "3" && r[2] == "Убийца"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn debug_classes_if_requested() {
        if std::env::var_os("PW_DEBUG_CLASSES").is_none() {
            return;
        }
        let db = crate::store::Db::open().unwrap();
        let conn = db.connection();
        println!("== ГИЛЬДИИ ПО КЛАССАМ ==");
        let show_guilds = std::env::var_os("PW_DEBUG_GUILDS").is_some();
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(g.name,'?'), COALESCE(NULLIF(c.class,''),'?'), COUNT(*)
                 FROM characters c LEFT JOIN guilds g ON g.id=c.guild_id
                 GROUP BY 1,2 ORDER BY 1,3 DESC",
            )
            .unwrap();
        let rows: Vec<(String, String, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .flatten()
            .collect();
        let mut by_guild: BTreeMap<String, Vec<(String, i64)>> = BTreeMap::new();
        for (g, cl, n) in rows {
            if cl == "?" {
                continue;
            }
            by_guild.entry(g).or_default().push((cl, n));
        }
        let mut guilds: Vec<(String, Vec<(String, i64)>, i64)> = by_guild
            .into_iter()
            .map(|(g, v)| {
                let total = v.iter().map(|(_, n)| *n).sum();
                (g, v, total)
            })
            .filter(|(_, _, total)| *total >= 10)
            .collect();
        guilds.sort_by(|a, b| b.2.cmp(&a.2));
        if show_guilds {
            for (g, v, total) in guilds.into_iter().take(25) {
                println!("{g}\tвсего {total}");
                for (cl, n) in v {
                    println!("  {cl}\t{n}");
                }
            }
        }
        println!("== НАВЫКИ ПО КЛАССАМ ==");
        let mut stmt = conn
            .prepare(
                "SELECT c.class, sc.skill, COUNT(*)
                 FROM skill_casts sc JOIN characters c
                   ON c.id = CASE WHEN sc.source_owner IS NOT NULL AND sc.source_owner<>0
                                  THEN sc.source_owner ELSE (sc.source & 2147483647) END
                 WHERE c.class <> ''
                 GROUP BY 1,2",
            )
            .unwrap();
        let rows: Vec<(String, u32, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .flatten()
            .collect();
        let mut names: HashMap<u32, String> = HashMap::new();
        if let Ok(mut st) = conn.prepare("SELECT id,name FROM skill_names") {
            if let Ok(it) = st.query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))) {
                for (id, name) in it.flatten() {
                    names.insert(id, name);
                }
            }
        }
        let mut by_skill: BTreeMap<u32, BTreeMap<String, i64>> = BTreeMap::new();
        for (class, skill, n) in rows {
            *by_skill.entry(skill).or_default().entry(class).or_default() += n;
        }
        let mut out: Vec<(u32, String, i64, i64)> = Vec::new();
        for (skill, by) in by_skill {
            let total: i64 = by.values().sum();
            if total < 10 {
                continue;
            }
            let name = names.get(&skill).cloned().unwrap_or_default();
            let (class, n) = by.into_iter().max_by_key(|(_, n)| *n).unwrap();
            if n * 100 >= total * 95 {
                out.push((skill, class, n, total));
            }
            let _ = name;
        }
        out.sort_by(|a, b| b.3.cmp(&a.3));
        for (skill, class, n, total) in out {
            println!(
                "{}\t{}\t{}\t{}/{}\t{}%",
                skill,
                class,
                names.get(&skill).cloned().unwrap_or_default(),
                n,
                total,
                n * 100 / total
            );
        }
    }

    #[test]
    fn trash_round_trip() {
        let root = recordings_root();
        let trash = root.join("_Удалённые");
        let name = format!("__test_trash_{}_{}", std::process::id(), now_uniq());
        let dir = trash.join(&name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("запись.pcap"), b"test").unwrap();
        let list = deleted_recordings().unwrap();
        assert!(list.iter().any(|r| r.name == name), "нет тестовой записи в корзине");
        let restored = restore_recording_files(&dir.display().to_string()).unwrap();
        assert!(restored.is_dir(), "запись не вернулась: {}", restored.display());
        let _ = std::fs::remove_dir_all(&restored);
    }

    #[test]
    fn export_bundle_copies_pcap_and_keys() {
        let dir = std::env::temp_dir().join(format!("pw-bundle-{}-{}", std::process::id(), now_uniq()));
        let session = dir.join("13-12-2026 20-13");
        let out = dir.join("out");
        std::fs::create_dir_all(&session).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(
            session.join("запись.pcap"),
            [
                0xd4u8, 0xc3, 0xb2, 0xa1, 0x02, 0x00, 0x04, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
                0xff, 0xff, 0, 0, 1, 0, 0, 0,
            ],
        )
        .unwrap();
        std::fs::write(session.join("ключи.txt"), "conn=a|kc=11|ks=22\n").unwrap();
        let root = export_recording_bundle(
            vec![session.display().to_string()],
            out.display().to_string(),
        )
        .unwrap();
        let root = PathBuf::from(root);
        assert!(root.join("ключи.txt").is_file());
        assert!(root.join("13-12-2026 20-13").join("запись.pcap").is_file());
        assert!(root.join("13-12-2026 20-13").join("ключи.txt").is_file());
        let keys = std::fs::read_to_string(root.join("13-12-2026 20-13").join("ключи.txt")).unwrap();
        assert!(keys.contains("conn=a|kc=11|ks=22"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_keys_dedups_connections() {
        let dir = std::env::temp_dir().join(format!("pw-keys-dedup-{}-{}", std::process::id(), now_uniq()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("keys.txt");
        std::fs::write(&path, "conn=a|kc=11|ks=22\n").unwrap();
        let added = merge_key_lines(
            &path,
            vec![
                "conn=a|kc=11|ks=22".to_string(),
                "conn=b|kc=33|ks=44".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(added, 1);
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.matches("conn=a").count(), 1);
        assert!(text.contains("conn=b|kc=33|ks=44"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_key_lines_replaces_key_for_same_connection() {
        let dir = std::env::temp_dir().join(format!("pw-keys-replace-{}-{}", std::process::id(), now_uniq()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("keys.txt");
        let wrong = "conn=92.38.244.103:29000-192.168.0.5:60002|kc=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|ks=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let right = "conn=92.38.244.103:29000-192.168.0.5:60002|kc=11111111111111111111111111111111|ks=22222222222222222222222222222222";
        std::fs::write(&path, format!("{wrong}\n")).unwrap();
        assert_eq!(merge_key_lines(&path, vec![right.to_string()]).unwrap(), 1);
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, format!("{right}\n"));
        assert_eq!(merge_key_lines(&path, vec![right.to_string()]).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn csv_round_trip_keeps_semicolons() {
        let dir = std::env::temp_dir().join("pw-warden-csv-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.csv");
        let header = vec!["id".to_string(), "Текст".to_string()];
        let rows = vec![vec!["1".to_string(), "a;b \"c\"".to_string()]];
        write_csv(&path, &header, &rows).unwrap();
        let (h, r) = read_csv(&path).unwrap();
        assert_eq!(h, header);
        assert_eq!(r, rows);
    }
}
