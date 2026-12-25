//! Своя база PW Warden: SQLite, канонические персонажи/гильдии, чат и
//! происхождение значений.
//!
//! CSV остаются артефактами конкретной записи. База — источник истины для
//! «Базы» и сквозного чата. Ручные правки лежат отдельно (`manual_overrides`)
//! и никогда не перезаписываются импортом.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::{Character, CharacterStats, EquipmentItem, Guild, Stone, TableData};

pub const SCHEMA_VERSION: i64 = 23;

/// Сколько автоматических бэкапов перед пересборкой хранить.
const KEEP_AUTO_BACKUPS: usize = 5;
/// Потолок места под автоматические бэкапы: старые удаляются, даже если
/// их меньше KEEP_AUTO_BACKUPS (база растёт, и 5 копий могут весить много).
const AUTO_BACKUPS_MAX_BYTES: u64 = 1_200_000_000;

pub struct Db {
    conn: Connection,
    path: PathBuf,
    synced: bool,
}

#[derive(Clone, Debug, Default)]
pub struct SyncReport {
    pub sessions: usize,
    pub characters: usize,
    pub guilds: usize,
    pub chat: usize,
}

#[derive(Clone, Debug, Default)]
pub struct NewInfoRows {
    pub characters: Vec<Vec<String>>,
    pub guilds: Vec<Vec<String>>,
    pub names: Vec<Vec<String>>,
    pub classes: Vec<Vec<String>>,
    pub clans: Vec<Vec<String>>,
    pub changes: Vec<Vec<String>>,
}

fn ingest_version() -> String {
    // Версия парсера намеренно не входит: после обновления парсера запись
    // переразбирается отдельным действием («Переразобрать старые»), а здесь
    // важна только изменённость папки записи и версия формата импорта.
    // Иначе каждый запуск новой версии заново импортировал бы все записи.
    "store 5".to_string()
}

fn now_iso() -> String {    // Для БД достаточно Unix-времени строкой; форматирование — задача UI.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    secs.to_string()
}

/// Дата наблюдения (МСК) для истории полей.
fn hist_value(value: &str, seen: &str) -> String {
    let Ok(ts) = seen.parse::<i64>() else {
        return value.to_string();
    };
    if ts <= 0 {
        return value.to_string();
    }
    let days = (ts + 3 * 3600) / 86_400;
    let (y, m, d) = crate::civil_from_days(days);
    format!("{value} · {d:02}.{m:02}.{y}")
}

/// Понятное значение для таблицы изменений: вместо ID — ник или клан.
fn change_value(conn: &Connection, entity: &str, field: &str, value: &str) -> String {
    let ok = value.trim().parse::<i64>().ok();
    if entity == "guild" && field == "Мастер" {
        if let Some(id) = ok {
            let nick: Option<String> = conn
                .query_row(
                    "SELECT nickname FROM characters WHERE id=?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            if let Some(nick) = nick {
                return format!("{nick} ({id})");
            }
        }
    }
    if entity == "character" && (field == "Клан" || field == "Гильдия") {
        if let Some(id) = ok {
            if id == 0 {
                return "без клана".to_string();
            }
            let name: Option<String> = conn
                .query_row("SELECT name FROM guilds WHERE id=?1", params![id], |r| r.get(0))
                .optional()
                .ok()
                .flatten();
            if let Some(name) = name {
                return format!("{name} ({id})");
            }
        }
    }
    value.to_string()
}

fn dir_modified(path: &Path) -> i64 {
    // Важно смотреть самый новый файл, а не mtime папки: переразбор
    // перезаписывает positions.csv/damage.csv, но сама папка не меняется.
    fn newest(p: &Path) -> Option<std::time::SystemTime> {
        let meta = std::fs::metadata(p).ok()?;
        let own = meta.modified().ok();
        if !meta.is_dir() {
            return own;
        }
        let mut best = own;
        for e in std::fs::read_dir(p).ok()?.flatten() {
            if let Some(t) = newest(&e.path()) {
                best = Some(best.map_or(t, |b| b.max(t)));
            }
        }
        best
    }
    newest(path)
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Добавить колонку, если её ещё нет (SQLite не умеет ADD COLUMN IF NOT EXISTS).
fn ensure_column(conn: &Connection, table: &str, column: &str, ddl: &str) -> Result<(), String> {
    // В очень старых/урезанных базах таблицы может ещё не быть: тогда
    // колонку добавит CREATE TABLE при следующем открытии.
    let table_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
            params![table],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if table_exists == 0 {
        return Ok(());
    }
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name=?2",
            params![table, column],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists == 0 {
        conn.execute_batch(ddl).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Версионные миграции: шаг N применяется, если в базе версия меньше N.
fn migrate(conn: &Connection, from: i64) -> Result<(), String> {
    let mut version = from;
    if version < 2 {
        ensure_column(
            conn,
            "sessions",
            "started_at",
            "ALTER TABLE sessions ADD COLUMN started_at INTEGER NOT NULL DEFAULT 0;",
        )?;
        version = 2;
    }
    if version < 3 {
        for (table, column, ddl) in [
            ("character_names", "first_seen", "ALTER TABLE character_names ADD COLUMN first_seen TEXT NOT NULL DEFAULT '';"),
            ("character_names", "last_seen", "ALTER TABLE character_names ADD COLUMN last_seen TEXT NOT NULL DEFAULT '';"),
            ("guild_membership", "seen_at", "ALTER TABLE guild_membership ADD COLUMN seen_at TEXT NOT NULL DEFAULT '';"),
        ] {
            ensure_column(conn, table, column, ddl)?;
        }
        version = 3;
    }
    if version < 4 {
        // Таблица card_items создаётся идемпотентно в основной схеме
        // (CREATE TABLE IF NOT EXISTS), отдельный ALTER не нужен.
        version = 4;
    }
    if version < 5 {
        ensure_column(
            conn,
            "card_items",
            "stones",
            "ALTER TABLE card_items ADD COLUMN stones TEXT NOT NULL DEFAULT '';",
        )?;
        version = 5;
    }
    if version < 6 {
        // Таблица positions создаётся идемпотентно в основной схеме.
        version = 6;
    }
    if version < 7 {
        // Таблица structures создаётся идемпотентно в основной схеме.
        version = 7;
    }
    if version < 8 {
        // Таблица structure_attacks создаётся идемпотентно в основной схеме.
        version = 8;
    }
    if version < 9 {
        // Таблица structure_hp создаётся идемпотентно в основной схеме.
        version = 9;
    }
    if version < 10 {
        // Таблица structure_targets создаётся идемпотентно в основной схеме.
        version = 10;
    }
    if version < 11 {
        // Таблица machine_binds создаётся идемпотентно в основной схеме.
        version = 11;
    }
    if version < 12 {
        // Таблица machine_controls создаётся идемпотентно в основной схеме.
        version = 12;
    }
    if version < 13 {
        ensure_column(
            conn,
            "damage_hits",
            "stream",
            "ALTER TABLE damage_hits ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;",
        )?;
        version = 13;
    }
    if version < 14 {
        // Таблица deaths создаётся идемпотентно в основной схеме.
        version = 14;
    }
    if version < 15 {
        // Поток соединения для позиций: в объединённых записях один WID
        // может приходить от нескольких наблюдателей.
        ensure_column(
            conn,
            "positions",
            "stream",
            "ALTER TABLE positions ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;",
        )?;
        version = 15;
    }
    if version < 16 {
        // Владелец удара призыва/питомца (WID игрока из команды 16).
        ensure_column(
            conn,
            "damage_hits",
            "owner",
            "ALTER TABLE damage_hits ADD COLUMN owner INTEGER;",
        )?;
        version = 16;
    }
    if version < 17 {
        // Таблица heal_events создаётся идемпотентно в основной схеме.
        version = 17;
    }
    if version < 18 {
        // Таблицы skill_casts и effect_events создаются идемпотентно в основной схеме.
        version = 18;
    }
    if version < 19 {
        // «Гост» — историческое имя того же класса, что «Призрак».
        for sql in [
            "UPDATE characters SET class='Призрак' WHERE class='Гост'",
            "UPDATE character_classes SET class='Призрак' WHERE class='Гост'",
            "UPDATE clan_members SET class='Призрак' WHERE class='Гост'",
        ] {
            match conn.execute(sql, []) {
                Ok(_) => {}
                // В урезанной базе (тесты) таблицы может не быть.
                Err(e) if e.to_string().contains("no such table") => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        version = 19;
    }
    if version < 20 {
        // Колонки, добавленные в старые таблицы без отдельного шага миграции:
        // без них импорт новой записи падает (например, effect_events.flags).
        for (table, column, ddl) in [
            ("effect_events", "flags", "ALTER TABLE effect_events ADD COLUMN flags TEXT NOT NULL DEFAULT '';"),
            ("effect_events", "source_owner", "ALTER TABLE effect_events ADD COLUMN source_owner INTEGER;"),
            ("effect_events", "target_owner", "ALTER TABLE effect_events ADD COLUMN target_owner INTEGER;"),
            ("effect_events", "stream", "ALTER TABLE effect_events ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;"),
            ("skill_casts", "source_owner", "ALTER TABLE skill_casts ADD COLUMN source_owner INTEGER;"),
            ("skill_casts", "target_owner", "ALTER TABLE skill_casts ADD COLUMN target_owner INTEGER;"),
            ("skill_casts", "stream", "ALTER TABLE skill_casts ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;"),
            ("heal_events", "source_owner", "ALTER TABLE heal_events ADD COLUMN source_owner INTEGER;"),
            ("heal_events", "target_owner", "ALTER TABLE heal_events ADD COLUMN target_owner INTEGER;"),
            ("heal_events", "stream", "ALTER TABLE heal_events ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;"),
            ("deaths", "stream", "ALTER TABLE deaths ADD COLUMN stream INTEGER NOT NULL DEFAULT 0;"),
        ] {
            ensure_column(conn, table, column, ddl)?;
        }
        version = 20;
    }
    if version < 21 {
        // Таблица revivals (возрождения из команды 29) создаётся идемпотентно
        // в основной схеме; здесь только поднимаем версию.
        version = 21;
    }
    if version < 22 {
        // Таблица character_stats (характеристики из карточки cmd 273).
        version = 22;
    }
    if version < 23 {
        // Питомцы и призывы (таблица `питомцы.csv`): для уже
        // импортированных записей заполняем метаданные без переразбора.
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS pets (
                session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                wid INTEGER NOT NULL,
                owner_id INTEGER NOT NULL DEFAULT 0,
                owner_nick TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT '',
                template INTEGER NOT NULL DEFAULT 0,
                pet_name TEXT NOT NULL DEFAULT '',
                skills TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (session_id, wid)
             );",
        )
        .map_err(|e| e.to_string())?;
        if let Ok(mut stmt) = conn.prepare("SELECT id,path FROM sessions") {
            let rows: Vec<(i64, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map(|it| it.flatten().collect())
                .unwrap_or_default();
            for (sid, path) in rows {
                let tables = Path::new(&path).join("таблицы");
                let _ = ingest_pets_table(conn, sid, &tables);
            }
        }
        version = 23;
    }
    if version != from {
        conn.execute_batch(&format!("PRAGMA user_version = {version};"))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Загрузить метаданные питомцев записи из `таблицы/питомцы.csv`.
fn ingest_pets_table(conn: &Connection, sid: i64, tables: &Path) -> Result<(), String> {
    let Some((h, rows)) = read_table(&tables.join("питомцы.csv")) else {
        return Ok(());
    };
    let c_wid = col(&h, "WID");
    let c_owner = col(&h, "Владелец");
    let c_owner_nick = col(&h, "Владелец ник");
    let c_kind = col(&h, "Вид");
    let c_template = col(&h, "Шаблон");
    let c_name = col(&h, "Кличка");
    let c_skills = col(&h, "Навыки");
    for r in &rows {
        let Ok(wid) = text(r, c_wid).parse::<i64>() else {
            continue;
        };
        if wid <= 0 {
            continue;
        }
        conn.execute(
            "INSERT OR REPLACE INTO pets(session_id,wid,owner_id,owner_nick,kind,template,pet_name,skills)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                sid,
                wid,
                text(r, c_owner).parse::<i64>().unwrap_or(0),
                text(r, c_owner_nick),
                text(r, c_kind),
                text(r, c_template).parse::<i64>().unwrap_or(0),
                text(r, c_name),
                text(r, c_skills),
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Порядок разбора: старые записи раньше новых, чтобы история полей шла по времени.
fn session_sort_key(path: &Path) -> (i64, i64) {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let started = recording_started_at(path, &name);
    let modified = dir_modified(path);
    (if started > 0 { started } else { modified }, modified)
}

/// Имя записи -> (год, месяц, день, час, минута, секунда).
/// Понимает `06-12-2026 20-17[-10]` и `2026-12-06_20-17-10`.
fn parse_rec_name(name: &str) -> Option<(i64, u32, u32, u32, u32, u32)> {
    let (date, rest) = name.split_once(' ').or_else(|| name.split_once('_'))?;
    // После времени может стоять ник: `06-12-2026 20-17 Ник`.
    let time = rest.split_whitespace().next()?;
    let dp: Vec<&str> = date.split('-').collect();
    let tp: Vec<&str> = time.split('-').collect();
    if dp.len() != 3 || tp.len() < 2 {
        return None;
    }
    let (y, m, d) = if dp[0].len() == 4 {
        (dp[0], dp[1], dp[2])
    } else {
        (dp[2], dp[1], dp[0])
    };
    let y: i64 = y.parse().ok()?;
    let m: u32 = m.parse().ok()?;
    let d: u32 = d.parse().ok()?;
    let h: u32 = tp[0].parse().ok()?;
    let mi: u32 = tp[1].parse().ok()?;
    let s: u32 = tp.get(2).and_then(|x| x.parse().ok()).unwrap_or(0);
    Some((y, m, d, h, mi, s))
}

/// Время по Москве (UTC+3) -> Unix-секунды.
fn msk_epoch(p: (i64, u32, u32, u32, u32, u32)) -> i64 {
    crate::days_from_civil(p.0, p.1, p.2) * 86_400
        + p.3 as i64 * 3600
        + p.4 as i64 * 60
        + p.5 as i64
        - 3 * 3600
}

/// Точное начало записи: файл старта, иначе имя папки.
/// Если у имени нет секунд, пробуем точное имя из базы PWtool.
/// Точное время старта из общего манифеста записи (`clock.true`).
fn manifest_started_at(dir: &Path) -> Option<i64> {
    let text = std::fs::read_to_string(dir.join("манифест.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let t = v
        .get("clock")
        .and_then(|c| c.get("true"))
        .and_then(|x| x.as_f64())?;
    (t > 0.0).then(|| t.round() as i64)
}

pub(crate) fn recording_started_at(dir: &Path, name: &str) -> i64 {
    // Манифест важнее: в нём время сверено с NTP.
    if let Some(t) = manifest_started_at(dir) {
        return t;
    }
    if let Ok(text) = std::fs::read_to_string(dir.join("session_start.txt")) {
        if let Ok(v) = text.trim().parse::<i64>() {
            if v > 0 {
                return v;
            }
        }
    }
    let Some(p) = parse_rec_name(name) else {
        return 0;
    };
    if p.5 == 0 {
        if let Some(exact) = legacy_exact_name(name) {
            return msk_epoch(exact);
        }
    }
    msk_epoch(p)
}

/// Ищет в старой базе PWtool запись с теми же датой/часом/минутой и секундами.
///
/// Старая база читается один раз на запуск: иначе список записей открывал
/// бы её заново для каждой папки без секунд в имени.
fn legacy_exact_name(name: &str) -> Option<(i64, u32, u32, u32, u32, u32)> {
    let p = parse_rec_name(name)?;
    let seconds = legacy_exact_names().get(&(p.0, p.1, p.2, p.3, p.4))?;
    Some((p.0, p.1, p.2, p.3, p.4, *seconds))
}

fn legacy_exact_names() -> &'static BTreeMap<(i64, u32, u32, u32, u32), u32> {
    static CACHE: OnceLock<BTreeMap<(i64, u32, u32, u32, u32), u32>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let mut out = BTreeMap::new();
        let Some(root) = crate::paths::legacy_root() else {
            return out;
        };
        let db = root.join("База").join("pwtool.db");
        if !db.is_file() {
            return out;
        }
        let Ok(conn) = Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        else {
            return out;
        };
        let Ok(mut stmt) = conn.prepare("SELECT name FROM sessions") else {
            return out;
        };
        let Ok(names) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
            return out;
        };
        for name in names.flatten() {
            let Some(q) = parse_rec_name(&name) else { continue };
            let key = (q.0, q.1, q.2, q.3, q.4);
            let slot = out.entry(key).or_insert(q.5);
            if q.5 > *slot {
                *slot = q.5;
            }
        }
        out
    })
}

fn text(row: &[String], i: Option<usize>) -> String {
    i.and_then(|i| row.get(i)).cloned().unwrap_or_default()
}

/// Значение ячейки по индексу колонки без копирования.
fn cell<'a>(row: &'a [String], i: Option<usize>) -> &'a str {
    i.and_then(|i| row.get(i)).map(String::as_str).unwrap_or("")
}

fn col(header: &[String], name: &str) -> Option<usize> {
    header.iter().position(|h| h == name)
}

#[derive(Clone, Debug, Default)]
struct ProvCell {
    offset: i64,
    length: i64,
}

#[derive(Clone, Debug, Default)]
struct ProvRow {
    packet: i64,
    cells: BTreeMap<String, ProvCell>,
}

fn read_provenance(path: &Path) -> BTreeMap<usize, ProvRow> {
    let mut out = BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return out;
    };
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(row) = v.get("row").and_then(Value::as_u64) else {
            continue;
        };
        let mut pr = ProvRow {
            packet: v.get("packet").and_then(Value::as_i64).unwrap_or(0),
            ..Default::default()
        };
        if let Some(cells) = v.get("cells").and_then(Value::as_array) {
            for c in cells {
                let Some(field) = c.get("field").and_then(Value::as_str) else {
                    continue;
                };
                pr.cells.insert(
                    field.to_string(),
                    ProvCell {
                        offset: c.get("offset").and_then(Value::as_i64).unwrap_or(0),
                        length: c.get("length").and_then(Value::as_i64).unwrap_or(0),
                    },
                );
            }
        }
        out.insert(row as usize, pr);
    }
    out
}

fn read_table(path: &Path) -> Option<(Vec<String>, Vec<Vec<String>>)> {
    crate::read_csv(path).ok()
}

impl Db {
    pub fn open() -> Result<Db, String> {
        Self::open_at(&crate::paths::db_path())
    }

    pub fn open_at(path: &Path) -> Result<Db, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path)
            .map_err(|e| format!("не удалось открыть {}: {e}", path.display()))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA foreign_keys=ON;
             PRAGMA busy_timeout=5000;
             PRAGMA cache_size=-131072;
             PRAGMA temp_store=MEMORY;",
        )
        .map_err(|e| e.to_string())?;
        let db = Db {
            conn,
            path: path.to_path_buf(),
            synced: false,
        };
        db.ensure_schema()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn ensure_schema(&self) -> Result<(), String> {
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        if version > SCHEMA_VERSION {
            return Err(format!(
                "база новее приложения: схема {version}, поддерживается {SCHEMA_VERSION}. Обновите PW Warden."
            ));
        }
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS sessions (
                    id INTEGER PRIMARY KEY,
                    path TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL DEFAULT '',
                    modified INTEGER NOT NULL DEFAULT 0,
                    parser_version TEXT NOT NULL DEFAULT '',
                    coverage REAL NOT NULL DEFAULT 0,
                    imported_at TEXT NOT NULL DEFAULT '',
                    started_at INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE TABLE IF NOT EXISTS observations (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    parser TEXT NOT NULL,
                    entity TEXT NOT NULL,
                    entity_key TEXT NOT NULL DEFAULT '',
                    field TEXT NOT NULL,
                    value TEXT NOT NULL DEFAULT '',
                    packet_offset INTEGER,
                    value_offset INTEGER,
                    value_length INTEGER
                 );
                 CREATE TABLE IF NOT EXISTS characters (
                    id INTEGER PRIMARY KEY,
                    nickname TEXT NOT NULL DEFAULT '',
                    class TEXT NOT NULL DEFAULT '',
                    guild_id INTEGER,
                    level TEXT NOT NULL DEFAULT '',
                    post TEXT NOT NULL DEFAULT '',
                    merit TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE IF NOT EXISTS character_names (
                    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
                    nickname TEXT NOT NULL,
                    first_seen TEXT NOT NULL DEFAULT '',
                    last_seen TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (character_id, nickname)
                 );
                 CREATE TABLE IF NOT EXISTS character_classes (
                    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
                    class TEXT NOT NULL,
                    first_seen TEXT NOT NULL DEFAULT '',
                    last_seen TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (character_id, class)
                 );
                 CREATE TABLE IF NOT EXISTS guilds (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL DEFAULT '',
                    members INTEGER NOT NULL DEFAULT 0,
                    unity INTEGER NOT NULL DEFAULT 0,
                    rank INTEGER NOT NULL DEFAULT 0,
                    master_id INTEGER,
                    updated_at TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE IF NOT EXISTS guild_names (
                    guild_id INTEGER NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    PRIMARY KEY (guild_id, name)
                 );
                 CREATE TABLE IF NOT EXISTS guild_membership (
                    character_id INTEGER NOT NULL,
                    guild_id INTEGER NOT NULL,
                    post TEXT NOT NULL DEFAULT '',
                    session_id INTEGER NOT NULL,
                    seen_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (character_id, guild_id, session_id)
                 );
                 CREATE TABLE IF NOT EXISTS clan_members (
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    character_id INTEGER NOT NULL,
                    nickname TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    level TEXT NOT NULL DEFAULT '',
                    class TEXT NOT NULL DEFAULT '',
                    post TEXT NOT NULL DEFAULT '',
                    merit TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (session_id, character_id)
                 );
                 CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    ts TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL DEFAULT '',
                    channel INTEGER NOT NULL DEFAULT 0,
                    emotion INTEGER NOT NULL DEFAULT 0,
                    author_id INTEGER,
                    author TEXT NOT NULL DEFAULT '',
                    text TEXT NOT NULL DEFAULT '',
                    packet_offset INTEGER,
                    UNIQUE(session_id, packet_offset)
                 );
                 CREATE TABLE IF NOT EXISTS guild_events (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    character_id INTEGER NOT NULL DEFAULT 0,
                    second_id INTEGER NOT NULL DEFAULT 0,
                    guild_id INTEGER NOT NULL DEFAULT 0,
                    event INTEGER NOT NULL DEFAULT 0,
                    kind INTEGER NOT NULL DEFAULT 0,
                    nickname TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE IF NOT EXISTS diplomacy (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    number INTEGER NOT NULL DEFAULT 0,
                    kind INTEGER NOT NULL DEFAULT 0,
                    value INTEGER NOT NULL DEFAULT 0,
                    guild_name TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE IF NOT EXISTS damage_hits (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    attacker INTEGER,
                    target INTEGER NOT NULL DEFAULT 0,
                    packet_target INTEGER NOT NULL DEFAULT 0,
                    skill INTEGER NOT NULL DEFAULT 0,
                    damage INTEGER NOT NULL DEFAULT 0,
                    flag INTEGER NOT NULL DEFAULT 0,
                    extra INTEGER NOT NULL DEFAULT 0,
                    variant INTEGER NOT NULL DEFAULT 0,
                    direction INTEGER NOT NULL DEFAULT 2,
                    packet INTEGER NOT NULL DEFAULT 0,
                    -- Номер соединения в объединённой записи. Нужен, чтобы
                    -- не складывать один и тот же удар двух наблюдателей.
                    stream INTEGER NOT NULL DEFAULT 0,
                    -- Владелец призыва/питомца, если известен из команды 16.
                    owner INTEGER
                 );
                 CREATE TABLE IF NOT EXISTS deaths (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    killer INTEGER NOT NULL DEFAULT 0,
                    victim INTEGER NOT NULL DEFAULT 0,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS deaths_session ON deaths(session_id, time);
                 CREATE TABLE IF NOT EXISTS revivals (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    player INTEGER NOT NULL DEFAULT 0,
                    kind INTEGER NOT NULL DEFAULT 0,
                    x REAL,
                    y REAL,
                    z REAL,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS revivals_session ON revivals(session_id, time);
                 CREATE INDEX IF NOT EXISTS revivals_player ON revivals(player, time);
                 CREATE TABLE IF NOT EXISTS character_stats (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    character_id INTEGER NOT NULL,
                    time REAL,
                    level INTEGER NOT NULL DEFAULT 0,
                    hp INTEGER NOT NULL DEFAULT 0,
                    mp INTEGER NOT NULL DEFAULT 0,
                    attack_level INTEGER NOT NULL DEFAULT 0,
                    defense_level INTEGER NOT NULL DEFAULT 0,
                    crit INTEGER NOT NULL DEFAULT 0,
                    atk_min INTEGER NOT NULL DEFAULT 0,
                    atk_max INTEGER NOT NULL DEFAULT 0,
                    matk_min INTEGER NOT NULL DEFAULT 0,
                    matk_max INTEGER NOT NULL DEFAULT 0,
                    phys_def INTEGER NOT NULL DEFAULT 0,
                    def_metal INTEGER NOT NULL DEFAULT 0,
                    def_wood INTEGER NOT NULL DEFAULT 0,
                    def_water INTEGER NOT NULL DEFAULT 0,
                    def_fire INTEGER NOT NULL DEFAULT 0,
                    def_earth INTEGER NOT NULL DEFAULT 0,
                    accuracy INTEGER NOT NULL DEFAULT 0,
                    dodge INTEGER NOT NULL DEFAULT 0,
                    combat_spirit INTEGER NOT NULL DEFAULT 0,
                    phys_pen INTEGER NOT NULL DEFAULT 0,
                    magic_pen INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS character_stats_char ON character_stats(character_id, time);
                 CREATE INDEX IF NOT EXISTS character_stats_session ON character_stats(session_id, time);
                 CREATE INDEX IF NOT EXISTS damage_session ON damage_hits(session_id, time);
                 CREATE INDEX IF NOT EXISTS damage_cap ON damage_hits(session_id, target, time) WHERE damage=100000;
                 CREATE TABLE IF NOT EXISTS heal_events (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    source INTEGER NOT NULL DEFAULT 0,
                    target INTEGER NOT NULL DEFAULT 0,
                    skill INTEGER NOT NULL DEFAULT 0,
                    amount INTEGER NOT NULL DEFAULT 0,
                    source_owner INTEGER,
                    target_owner INTEGER,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS heal_events_session ON heal_events(session_id, time);
                 CREATE TABLE IF NOT EXISTS skill_casts (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    source INTEGER NOT NULL DEFAULT 0,
                    target INTEGER NOT NULL DEFAULT 0,
                    skill INTEGER NOT NULL DEFAULT 0,
                    source_owner INTEGER,
                    target_owner INTEGER,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS skill_casts_session ON skill_casts(session_id, time);
                 CREATE TABLE IF NOT EXISTS effect_events (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    offset INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    source INTEGER NOT NULL DEFAULT 0,
                    target INTEGER NOT NULL DEFAULT 0,
                    skill INTEGER NOT NULL DEFAULT 0,
                    flags TEXT NOT NULL DEFAULT '',
                    source_owner INTEGER,
                    target_owner INTEGER,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS effect_events_session ON effect_events(session_id, time);
                 CREATE INDEX IF NOT EXISTS effect_events_target ON effect_events(session_id, target, time);
                 CREATE TABLE IF NOT EXISTS positions (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    character_id INTEGER NOT NULL,
                    x REAL NOT NULL DEFAULT 0,
                    y REAL NOT NULL DEFAULT 0,
                    z REAL NOT NULL DEFAULT 0,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0,
                    stream INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS positions_session ON positions(session_id, time);
                 CREATE INDEX IF NOT EXISTS positions_character ON positions(character_id, time);
                 CREATE INDEX IF NOT EXISTS positions_session_stream ON positions(session_id, stream, time);
                 CREATE TABLE IF NOT EXISTS structures (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    key INTEGER NOT NULL,
                    value INTEGER NOT NULL,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS structures_session ON structures(session_id, key, time);
                 CREATE TABLE IF NOT EXISTS structure_attacks (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    structure INTEGER NOT NULL,
                    attacker INTEGER NOT NULL,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS structure_attacks_session ON structure_attacks(session_id, time);
                 CREATE TABLE IF NOT EXISTS structure_hp (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    structure INTEGER NOT NULL,
                    hp INTEGER NOT NULL,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS structure_hp_session ON structure_hp(session_id, structure, time);
                 CREATE TABLE IF NOT EXISTS structure_targets (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    player INTEGER NOT NULL,
                    target INTEGER NOT NULL,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS structure_targets_session ON structure_targets(session_id, player, time);
                 CREATE TABLE IF NOT EXISTS machine_binds (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    machine INTEGER NOT NULL,
                    player INTEGER NOT NULL,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS machine_binds_session ON machine_binds(session_id, player, time);
                 CREATE TABLE IF NOT EXISTS machine_controls (
                    id INTEGER PRIMARY KEY,
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    player INTEGER NOT NULL,
                    machine INTEGER NOT NULL,
                    item INTEGER NOT NULL DEFAULT 0,
                    cooldown INTEGER NOT NULL DEFAULT 0,
                    time REAL,
                    packet_offset INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS machine_controls_session ON machine_controls(session_id, time);
                 CREATE TABLE IF NOT EXISTS card_items (
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    character_id INTEGER NOT NULL,
                    slot INTEGER NOT NULL DEFAULT 0,
                    item_id INTEGER NOT NULL DEFAULT 0,
                    durability INTEGER NOT NULL DEFAULT 0,
                    max_durability INTEGER NOT NULL DEFAULT 0,
                    stones TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (session_id, character_id, slot)
                 );
                 CREATE INDEX IF NOT EXISTS card_items_character ON card_items(character_id);
                 CREATE TABLE IF NOT EXISTS catalog_items (
                    section INTEGER NOT NULL DEFAULT 0,
                    id INTEGER NOT NULL,
                    name TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (section, id)
                 );
                 CREATE TABLE IF NOT EXISTS skill_names (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT '',
                    priority INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE TABLE IF NOT EXISTS pets (
                    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    wid INTEGER NOT NULL,
                    owner_id INTEGER NOT NULL DEFAULT 0,
                    owner_nick TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL DEFAULT '',
                    template INTEGER NOT NULL DEFAULT 0,
                    pet_name TEXT NOT NULL DEFAULT '',
                    skills TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (session_id, wid)
                 );
                 CREATE TABLE IF NOT EXISTS manual_overrides (
                    entity TEXT NOT NULL,
                    entity_id INTEGER NOT NULL,
                    field TEXT NOT NULL,
                    value TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (entity, entity_id, field)
                 );
                 CREATE TABLE IF NOT EXISTS hidden_entities (
                    entity TEXT NOT NULL,
                    entity_id INTEGER NOT NULL,
                    excluded_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (entity, entity_id)
                 );
                 CREATE TABLE IF NOT EXISTS gvg_marks (
                    date TEXT PRIMARY KEY,
                    marked INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE IF NOT EXISTS deleted_entities (
                    entity TEXT NOT NULL,
                    entity_id INTEGER NOT NULL,
                    deleted_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (entity, entity_id)
                 );
                 CREATE INDEX IF NOT EXISTS obs_session ON observations(session_id);
                 CREATE INDEX IF NOT EXISTS obs_entity ON observations(entity, entity_key);
                 CREATE INDEX IF NOT EXISTS chat_session ON chat_messages(session_id, packet_offset);
                 CREATE INDEX IF NOT EXISTS chat_author ON chat_messages(author);
                 CREATE INDEX IF NOT EXISTS clan_session ON clan_members(session_id);
                 CREATE INDEX IF NOT EXISTS membership_character ON guild_membership(character_id);\n                 CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(text,author,content='chat_messages',content_rowid='id');\n                 CREATE VIRTUAL TABLE IF NOT EXISTS character_fts USING fts5(nickname,content='characters',content_rowid='id');\n                 CREATE TRIGGER IF NOT EXISTS chat_ai AFTER INSERT ON chat_messages BEGIN\n                   INSERT INTO chat_fts(rowid,text,author) VALUES(new.id,new.text,new.author);\n                 END;\n                 CREATE TRIGGER IF NOT EXISTS chat_ad AFTER DELETE ON chat_messages BEGIN\n                   INSERT INTO chat_fts(chat_fts,rowid,text,author) VALUES('delete',old.id,old.text,old.author);\n                 END;\n                 CREATE TRIGGER IF NOT EXISTS chat_au AFTER UPDATE ON chat_messages BEGIN\n                   INSERT INTO chat_fts(chat_fts,rowid,text,author) VALUES('delete',old.id,old.text,old.author);\n                   INSERT INTO chat_fts(rowid,text,author) VALUES(new.id,new.text,new.author);\n                 END;\n                 CREATE TRIGGER IF NOT EXISTS characters_ai AFTER INSERT ON characters BEGIN\n                   INSERT INTO character_fts(rowid,nickname) VALUES(new.id,new.nickname);\n                 END;\n                 CREATE TRIGGER IF NOT EXISTS characters_ad AFTER DELETE ON characters BEGIN\n                   INSERT INTO character_fts(character_fts,rowid,nickname) VALUES('delete',old.id,old.nickname);\n                 END;\n                 CREATE TRIGGER IF NOT EXISTS characters_au AFTER UPDATE ON characters BEGIN\n                   INSERT INTO character_fts(character_fts,rowid,nickname) VALUES('delete',old.id,old.nickname);\n                   INSERT INTO character_fts(rowid,nickname) VALUES(new.id,new.nickname);\n                 END;",
            )
            .map_err(|e| e.to_string())?;
        // Версионные миграции схемы: каждый шаг применяется один раз.
        migrate(&self.conn, version)?;
        if self.meta("fts_built").is_none() {
            self.conn
                .execute_batch(
                    "INSERT INTO chat_fts(chat_fts) VALUES('rebuild');
                     INSERT INTO character_fts(character_fts) VALUES('rebuild');",
                )
                .map_err(|e| e.to_string())?;
            self.set_meta("fts_built", "1")?;
        }
        Ok(())
    }

    fn meta(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key=?1", params![key], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
    }

    fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO meta(key,value) VALUES(?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Первичная синхронизация: база PWtool (один раз) и все записи с таблицами.
    pub fn ensure_synced(&mut self) -> Result<SyncReport, String> {
        if self.synced {
            return self.stats();
        }
        // v2: каталог пересобран полной распаковкой записей elements.data.
        // Каталог переимпортируется, когда меняется его CSV: после обновления
        // игры справочник пересобирается, а старый флаг больше не мешает.
        let catalog_stamp = crate::paths::references_dir()
            .join("elements_id_имена.csv")
            .metadata()
            .ok()
            .map(|m| {
                format!(
                    "{}-{}",
                    m.len(),
                    m.modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0)
                )
            })
            .unwrap_or_default();
        let catalog_fresh = !catalog_stamp.is_empty()
            && self.meta("catalog_stamp").as_deref() == Some(catalog_stamp.as_str());
        if !catalog_fresh && self.import_catalog()? {
            self.set_meta("catalog_imported_v2", "1")?;
            self.set_meta("catalog_stamp", &catalog_stamp)?;
        }
        if self.meta("skills_imported_v2").is_none() && self.import_skill_names()? {
            self.set_meta("skills_imported_v2", "1")?;
        }
        self.backfill_started_at()?;
        let excluded = crate::paths::excluded_recordings();
        let mut dirs: Vec<PathBuf> = crate::recording_folders()
            .into_iter()
            .filter(|p| {
                p.join("таблицы").is_dir() && !excluded.contains(&p.display().to_string())
            })
            .collect();
        dirs.sort_by_key(|p| session_sort_key(p));
        for dir in dirs {
            let path = dir.display().to_string();
            let modified = dir_modified(&dir);
            if self.session_is_current(&path, modified) {
                continue;
            }
            let t = std::time::Instant::now();
            let res = self.ingest_session(&dir);
            if let Err(e) = res {
                eprintln!("[ingest] {} — ошибка: {e}", dir.display());
            } else {
                eprintln!("[ingest] {} — {:.1} с", dir.display(), t.elapsed().as_secs_f64());
            }
        }
        self.synced = true;
        // Собираем статистику планировщика после массового импорта:
        // следующие запросы выбирают индексы точнее.
        let _ = self.conn.execute_batch("PRAGMA optimize;");
        self.stats()
    }

    /// Убрать из базы сессии перенесённых записей.
    ///
    /// Строки сессии удаляются каскадом; общие карточки персонажей и гильдий
    /// остаются, потому что объединённая запись содержит те же пакеты.
    pub fn remove_sessions(&mut self, paths: &[String]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for path in paths {
            let sid: Option<i64> = tx
                .query_row("SELECT id FROM sessions WHERE path=?1", params![path], |r| {
                    r.get(0)
                })
                .optional()
                .map_err(|e| e.to_string())?;
            let Some(sid) = sid else { continue };
            // У членства нет внешнего ключа на сессию: чистим вручную.
            tx.execute(
                "DELETE FROM guild_membership WHERE session_id=?1",
                params![sid],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM sessions WHERE id=?1", params![sid])
                .map_err(|e| e.to_string())?;
            removed += 1;
        }
        // После каскадных удалений переиндексируем поиск.
        if removed > 0 {
            tx.execute_batch(
                "INSERT INTO chat_fts(chat_fts) VALUES('rebuild');
                 INSERT INTO character_fts(character_fts) VALUES('rebuild');",
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// Пересобрать базу без исключённых записей.
    ///
    /// Очищает всё, что пришло из записей, и заново импортирует старую базу
    /// PWtool и все неисключённые записи. Ручные правки и скрытые строки
    /// остаются: они лежат в отдельных таблицах.
    pub fn rebuild_without_excluded(&mut self) -> Result<(), String> {
        // Бэкап до удаления: пересборка не должна быть точкой потери данных.
        let backup = self.backup_auto()?;
        self.set_meta("last_rebuild_backup", &backup)?;
        self.clear_imported()?;
        let excluded = crate::paths::excluded_recordings();
        let mut dirs: Vec<PathBuf> = crate::recording_folders()
            .into_iter()
            .filter(|p| {
                p.join("таблицы").is_dir() && !excluded.contains(&p.display().to_string())
            })
            .collect();
        dirs.sort_by_key(|p| session_sort_key(p));
        for dir in dirs {
            let t = std::time::Instant::now();
            self.ingest_session(&dir)?;
            eprintln!("[rebuild] {} — {:.1} с", dir.display(), t.elapsed().as_secs_f64());
        }
        let _ = self.conn.execute_batch(
            "INSERT INTO character_fts(character_fts) VALUES('rebuild');
             INSERT INTO chat_fts(chat_fts) VALUES('rebuild');",
        );
        self.synced = true;
        Ok(())
    }

    /// Удалить всё, что пришло из записей. Ручные правки и скрытые строки
    /// лежат в отдельных таблицах и не затрагиваются.
    fn clear_imported(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "DELETE FROM observations;
                 DELETE FROM chat_messages;
                 DELETE FROM card_items;
                 DELETE FROM clan_members;
                 DELETE FROM guild_membership;
                 DELETE FROM guild_events;
                 DELETE FROM diplomacy;
                 DELETE FROM damage_hits;
                 DELETE FROM heal_events;
                 DELETE FROM skill_casts;
                 DELETE FROM effect_events;
                 DELETE FROM deaths;
                 DELETE FROM revivals;
                 DELETE FROM character_stats;
                 DELETE FROM positions;
                 DELETE FROM structures;
                 DELETE FROM structure_attacks;
                 DELETE FROM structure_hp;
                 DELETE FROM structure_targets;
                 DELETE FROM machine_binds;
                 DELETE FROM machine_controls;
                 DELETE FROM character_names;
                 DELETE FROM guild_names;
                 DELETE FROM characters;
                 DELETE FROM guilds;
                 DELETE FROM sessions;",
            )
            .map_err(|e| e.to_string())
    }

    /// Дозаполняет точное время старта у уже импортированных записей.
    fn backfill_started_at(&mut self) -> Result<(), String> {
        let rows: Vec<(i64, String, String)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, path, name FROM sessions WHERE started_at=0")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?;
            it.flatten().collect()
        };
        for (id, path, name) in rows {
            let ts = recording_started_at(Path::new(&path), &name);
            if ts > 0 {
                self.conn
                    .execute("UPDATE sessions SET started_at=?1 WHERE id=?2", params![ts, id])
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    fn import_skill_names(&mut self) -> Result<bool, String> {
        let Some(root) = crate::paths::legacy_root() else {
            return Ok(false);
        };
        let path = root.join("База").join("pwtool.db");
        if !path.is_file() {
            return Ok(false);
        }
        let src = Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|e| format!("не удалось открыть {}: {e}", path.display()))?;
        // Точные имена (priority 3) должны перезаписать кандидатов с тем же id.
        let mut stmt = src
            .prepare("SELECT id,name,status,priority FROM skill_names ORDER BY priority ASC, id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut n = 0usize;
        {
            let mut ins = tx
                .prepare("INSERT OR REPLACE INTO skill_names(id,name,status,priority) VALUES(?1,?2,?3,?4)")
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, name, status, priority) = row.map_err(|e| e.to_string())?;
                ins.execute(params![id, name, status, priority])
                    .map_err(|e| e.to_string())?;
                n += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// Импорт `elements.data` ID → имя. Возвращает false, если файла нет.
    fn import_catalog(&mut self) -> Result<bool, String> {
        let path = crate::paths::references_dir().join("elements_id_имена.csv");
        if !path.is_file() {
            return Ok(false);
        }
        let Some((h, rows)) = read_table(&path) else {
            return Ok(false);
        };
        let (sec_i, id_i, name_i) = (
            col(&h, "секция"),
            col(&h, "id"),
            col(&h, "имя"),
        );
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        // Каталог приходит целиком из одного файла: старые строки другой
        // версии клиента не должны остаться рядом с новыми.
        tx.execute("DELETE FROM catalog_items", [])
            .map_err(|e| e.to_string())?;
        for r in &rows {
            let Ok(id) = text(r, id_i).trim().parse::<i64>() else {
                continue;
            };
            let section = text(r, sec_i).trim().parse::<i64>().unwrap_or(0);
            let name = text(r, name_i);
            if name.is_empty() {
                continue;
            }
            tx.execute(
                "INSERT OR REPLACE INTO catalog_items(section,id,name) VALUES(?1,?2,?3)",
                params![section, id, name],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Официальное имя класса: «Гост» исторически то же, что «Призрак».
    fn canon_class(name: &str) -> String {
        match name.trim() {
            "Гост" => "Призрак".to_string(),
            other => other.to_string(),
        }
    }

    fn upsert_character(
        conn: &Connection,
        id: u32,
        nick: &str,
        class: &str,
        guild_id: u32,
        level: &str,
        post: &str,
        merit: &str,
        seen_at: &str,
    ) -> Result<(), String> {
        let class = Self::canon_class(class);
        let class = class.as_str();
        let now = now_iso();
        let current: Option<(String, String)> = conn
            .query_row(
                "SELECT nickname,class FROM characters WHERE id=?1",
                params![id as i64],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((old_nick, old_class)) = &current {
            if !old_nick.is_empty() && !nick.is_empty() && old_nick != nick && !seen_at.is_empty() {
                conn.execute(
                    "UPDATE character_names SET last_seen=?1
                     WHERE character_id=?2 AND nickname=?3 AND last_seen=''",
                    params![seen_at, id as i64, old_nick],
                )
                .map_err(|e| e.to_string())?;
            }
            if !old_class.is_empty() && !class.is_empty() && old_class != class && !seen_at.is_empty() {
                conn.execute(
                    "UPDATE character_classes SET last_seen=?1
                     WHERE character_id=?2 AND class=?3 AND last_seen=''",
                    params![seen_at, id as i64, old_class],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        conn.execute(
                "INSERT INTO characters(id,nickname,class,guild_id,level,post,merit,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
                 ON CONFLICT(id) DO UPDATE SET
                   nickname=CASE WHEN excluded.nickname<>'' THEN excluded.nickname ELSE characters.nickname END,
                   class=CASE WHEN excluded.class<>'' THEN excluded.class ELSE characters.class END,
                   guild_id=CASE WHEN excluded.guild_id IS NOT NULL AND excluded.guild_id<>0 THEN excluded.guild_id ELSE characters.guild_id END,
                   level=CASE WHEN excluded.level<>'' THEN excluded.level ELSE characters.level END,
                   post=CASE WHEN excluded.post<>'' THEN excluded.post ELSE characters.post END,
                   merit=CASE WHEN excluded.merit<>'' THEN excluded.merit ELSE characters.merit END,
                   updated_at=excluded.updated_at",
                params![
                    id as i64,
                    nick,
                    class,
                    if guild_id == 0 { None } else { Some(guild_id as i64) },
                    level,
                    post,
                    merit,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        if !nick.is_empty() {
            conn.execute(
                "INSERT OR IGNORE INTO character_names(character_id,nickname,first_seen,last_seen)
                 VALUES(?1,?2,?3,'')",
                params![id as i64, nick, seen_at],
            )
            .map_err(|e| e.to_string())?;
            if !seen_at.is_empty() {
                conn.execute(
                    "UPDATE character_names SET first_seen=?1
                     WHERE character_id=?2 AND nickname=?3 AND first_seen=''",
                    params![seen_at, id as i64, nick],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        if !class.is_empty() {
            conn.execute(
                "INSERT OR IGNORE INTO character_classes(character_id,class,first_seen,last_seen)
                 VALUES(?1,?2,?3,'')",
                params![id as i64, class, seen_at],
            )
            .map_err(|e| e.to_string())?;
            if !seen_at.is_empty() {
                conn.execute(
                    "UPDATE character_classes SET first_seen=?1
                     WHERE character_id=?2 AND class=?3 AND first_seen=''",
                    params![seen_at, id as i64, class],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    /// Записать наблюдение «персонаж в клане» (0 — без клана).
    fn insert_membership(
        conn: &Connection,
        id: u32,
        guild_id: u32,
        post: &str,
        session_id: i64,
        seen_at: &str,
    ) -> Result<(), String> {
        if guild_id == 0 {
            let current: Option<i64> = conn
                .query_row(
                    "SELECT guild_id FROM characters WHERE id=?1",
                    params![id as i64],
                    |r| r.get::<_, Option<i64>>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            if current.unwrap_or(0) == 0 {
                return Ok(());
            }
            conn.execute(
                "UPDATE characters SET guild_id=NULL WHERE id=?1",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT OR REPLACE INTO guild_membership(character_id,guild_id,post,session_id,seen_at)
             VALUES(?1,?2,?3,?4,?5)",
            params![id as i64, guild_id as i64, post, session_id, seen_at],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn upsert_guild(
        conn: &Connection,
        id: u32,
        name: &str,
        members: u32,
        unity: u32,
        rank: u32,
        master: u32,
    ) -> Result<(), String> {
        let now = now_iso();
        conn.execute(
                "INSERT INTO guilds(id,name,members,unity,rank,master_id,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)
                 ON CONFLICT(id) DO UPDATE SET
                   name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE guilds.name END,
                   members=CASE WHEN excluded.members>0 THEN excluded.members ELSE guilds.members END,
                   unity=CASE WHEN excluded.unity>0 THEN excluded.unity ELSE guilds.unity END,
                   rank=CASE WHEN excluded.rank>0 THEN excluded.rank ELSE guilds.rank END,
                   master_id=CASE WHEN excluded.master_id IS NOT NULL AND excluded.master_id<>0 THEN excluded.master_id ELSE guilds.master_id END,
                   updated_at=excluded.updated_at",
                params![
                    id as i64,
                    name,
                    members as i64,
                    unity as i64,
                    rank as i64,
                    if master == 0 { None } else { Some(master as i64) },
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        if !name.is_empty() {
            conn.execute(
                    "INSERT OR IGNORE INTO guild_names(guild_id,name) VALUES(?1,?2)",
                    params![id as i64, name],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn insert_observations(
        conn: &Connection,
        session_id: i64,
        parser: &str,
        entity: &str,
        key: &str,
        header: &[String],
        rows: &[Vec<String>],
        prov: &BTreeMap<usize, ProvRow>,
    ) -> Result<(), String> {
        // Один подготовленный запрос на всю таблицу, а не на каждую ячейку.
        let mut stmt = conn
            .prepare(
                "INSERT INTO observations(session_id,parser,entity,entity_key,field,value,packet_offset,value_offset,value_length)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            )
            .map_err(|e| e.to_string())?;
        for (i, row) in rows.iter().enumerate() {
            let p = prov.get(&i);
            let row_key = if key.is_empty() {
                row.first().cloned().unwrap_or_default()
            } else {
                key.to_string()
            };
            for (j, field) in header.iter().enumerate() {
                let value = row.get(j).cloned().unwrap_or_default();
                if value.is_empty() {
                    continue;
                }
                let (offset, length, packet) = match p.and_then(|p| p.cells.get(field)) {
                    Some(c) => (
                        Some(c.offset),
                        Some(c.length),
                        Some(p.map(|p| p.packet).unwrap_or(0)),
                    ),
                    None => (None, None, p.map(|p| p.packet)),
                };
                stmt.execute(params![
                    session_id,
                    parser,
                    entity,
                    row_key,
                    field,
                    value,
                    packet,
                    offset,
                    length
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    /// Прочитать одну запись и обновить базу. Идемпотентно для этой записи.
    pub fn ingest_session(&mut self, dir: &Path) -> Result<(), String> {
        let tables = dir.join("таблицы");
        if !tables.is_dir() {
            return Ok(());
        }
        let path = dir.display().to_string();
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let modified = dir_modified(dir);
        let started_at = recording_started_at(dir, &name);
        let seen_at = if started_at > 0 {
            started_at.to_string()
        } else {
            String::new()
        };
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO sessions(path,name,modified,parser_version,imported_at,started_at) VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(path) DO UPDATE SET name=excluded.name, modified=excluded.modified,
               parser_version=excluded.parser_version, imported_at=excluded.imported_at,
               started_at=CASE WHEN excluded.started_at>0 THEN excluded.started_at ELSE sessions.started_at END",
            params![
                path,
                name,
                modified,
                ingest_version(),
                now_iso(),
                started_at
            ],
        )
        .map_err(|e| e.to_string())?;
        let sid: i64 = tx
            .query_row("SELECT id FROM sessions WHERE path=?1", params![path], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        for table in [
            "observations",
            "chat_messages",
            "clan_members",
            "guild_membership",
            "guild_events",
            "diplomacy",
            "damage_hits",
            "heal_events",
            "skill_casts",
            "effect_events",
            "deaths",
            "positions",
            "structures",
            "structure_attacks",
            "structure_hp",
            "structure_targets",
            "machine_binds",
            "machine_controls",
            "pets",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE session_id=?1"), params![sid])
                .map_err(|e| e.to_string())?;
        }

        // Гильдии — первыми: их названия и мастера нужны для membership.
        let mut master_to_guild: BTreeMap<u32, u32> = BTreeMap::new();
        if let Some((h, rows)) = read_table(&tables.join("guilds.csv")) {
            let prov = read_provenance(&tables.join("guilds.provenance.jsonl"));
            let (id_i, name_i) = (col(&h, "ID"), col(&h, "Название"));
            for (i, r) in rows.iter().enumerate() {
                let Ok(id) = text(r, id_i).parse::<u32>() else { continue };
                let name = text(r, name_i);
                let master = text(r, col(&h, "Мастер")).parse::<u32>().unwrap_or(0);
                Self::upsert_guild(
                    &tx,
                    id,
                    &name,
                    text(r, col(&h, "Участников")).parse().unwrap_or(0),
                    text(r, col(&h, "Рейтинг единства")).parse().unwrap_or(0),
                    text(r, col(&h, "Ранг")).parse().unwrap_or(0),
                    master,
                )?;
                if master != 0 {
                    master_to_guild.insert(master, id);
                    Self::upsert_character(
                        &tx, master, "", "", id, "", "", "", &seen_at,
                    )?;
                    Self::insert_membership(&tx, master, id, "Мастер", sid, &seen_at)?;
                }
                let key = id.to_string();
                Self::insert_observations(&tx,
                    sid,
                    "tables.guilds",
                    "guild",
                    &key,
                    &h,
                    std::slice::from_ref(r),
                    &BTreeMap::from([(0, prov.get(&i).cloned().unwrap_or_default())]),
                )?;
            }
        }

        if let Some((h, rows)) = read_table(&tables.join("entities.csv")) {
            let prov = read_provenance(&tables.join("entities.provenance.jsonl"));
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                Self::upsert_character(&tx,id, &text(r, col(&h, "Никнейм")), "", 0, "", "", "", &seen_at)?;
            }
            Self::insert_observations(&tx,sid, "tables.entities", "character", "", &h, &rows, &prov)?;
        }

        if let Some((h, rows)) = read_table(&tables.join("clan.csv")) {
            let prov = read_provenance(&tables.join("clan.provenance.jsonl"));
            // 4503 не содержит ID клана: определяем его по мастеру гильдии,
            // который есть в этом же составе и в списке 4815.
            let clan_ids: BTreeSet<u32> = rows
                .iter()
                .filter_map(|r| text(r, col(&h, "id")).parse::<u32>().ok())
                .collect();
            let clan_guild = master_to_guild
                .iter()
                .find(|(master, _)| clan_ids.contains(master))
                .map(|(_, guild)| *guild)
                .unwrap_or(0);
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                Self::upsert_character(&tx,
                    id,
                    &text(r, col(&h, "Никнейм")),
                    &text(r, col(&h, "Класс")),
                    clan_guild,
                    &text(r, col(&h, "Уровень")),
                    &text(r, col(&h, "Должность")),
                    &text(r, col(&h, "Доблесть")),
                    &seen_at,
                )?;
                if clan_guild != 0 {
                    Self::insert_membership(
                        &tx,
                        id,
                        clan_guild,
                        &text(r, col(&h, "Должность")),
                        sid,
                        &seen_at,
                    )?;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO clan_members(session_id,character_id,nickname,title,level,class,post,merit)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![
                        sid,
                        id as i64,
                        text(r, col(&h, "Никнейм")),
                        text(r, col(&h, "Титул")),
                        text(r, col(&h, "Уровень")),
                        Self::canon_class(&text(r, col(&h, "Класс"))),
                        text(r, col(&h, "Должность")),
                        text(r, col(&h, "Доблесть"))
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
            Self::insert_observations(&tx,sid, "tables.clan", "character", "", &h, &rows, &prov)?;
        }

        if let Some((h, rows)) = read_table(&tables.join("classes.csv")) {
            let prov = read_provenance(&tables.join("classes.provenance.jsonl"));
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                Self::upsert_character(&tx,
                    id,
                    &text(r, col(&h, "Никнейм")),
                    &text(r, col(&h, "Класс")),
                    0,
                    "",
                    "",
                    "",
                    &seen_at,
                )?;
            }
            Self::insert_observations(&tx,sid, "tables.classes", "character", "", &h, &rows, &prov)?;
        }

        for (file, parser) in [
            ("role_faction.csv", "tables.role_faction"),
            ("role_clan.csv", "tables.role_clan"),
        ] {
            let Some((h, rows)) = read_table(&tables.join(file)) else { continue };
            let prov = read_provenance(&tables.join(file.replace(".csv", ".provenance.jsonl")));
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                let guild_id = text(r, col(&h, "Клан")).parse::<u32>().unwrap_or(0);
                Self::upsert_character(&tx,
                    id,
                    &text(r, col(&h, "Никнейм")),
                    &text(r, col(&h, "Класс")),
                    guild_id,
                    "",
                    &text(r, col(&h, "Должность")),
                    "",
                    &seen_at,
                )?;
                if guild_id != 0 {
                    Self::insert_membership(
                        &tx,
                        id,
                        guild_id,
                        &text(r, col(&h, "Должность")),
                        sid,
                        &seen_at,
                    )?;
                }
            }
            Self::insert_observations(&tx,sid, parser, "character", "", &h, &rows, &prov)?;
        }

        // Карточки игроков 30504: ID персонажа и ID гильдии (хвост -4).
        if let Some((h, rows)) = read_table(&tables.join("cards.csv")) {
            let prov = read_provenance(&tables.join("cards.provenance.jsonl"));
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                let guild_id = text(r, col(&h, "Гильдия")).parse::<u32>().unwrap_or(0);
                Self::upsert_character(&tx, id, "", "", guild_id, "", "", "", &seen_at)?;
                Self::insert_membership(&tx, id, guild_id, "", sid, &seen_at)?;
            }
            Self::insert_observations(&tx, sid, "tables.cards", "character", "", &h, &rows, &prov)?;
        }

        // Гильдия из записей появления: уточняет ID персонажей, которых
        // не было в карточках 30504 и списке клана.
        if let Some((h, rows)) = read_table(&tables.join("appearance_guilds.csv")) {
            let prov = read_provenance(&tables.join("appearance_guilds.provenance.jsonl"));
            for r in &rows {
                let Ok(id) = text(r, col(&h, "id")).parse::<u32>() else { continue };
                let guild_id = text(r, col(&h, "Гильдия")).parse::<u32>().unwrap_or(0);
                if id == 0 || guild_id == 0 {
                    continue;
                }
                // Точная гильдия из записи появления этой сессии: сохраняем
                // и в общей карточке, и в членстве этой сессии.
                Self::upsert_character(&tx, id, "", "", guild_id, "", "", "", &seen_at)?;
                Self::insert_membership(&tx, id, guild_id, "", sid, &seen_at)?;
            }
            Self::insert_observations(&tx, sid, "tables.appearance_guilds", "character", "", &h, &rows, &prov)?;
        }

        if let Some((h, rows)) = read_table(&tables.join("guild_events.csv")) {
            for r in &rows {
                tx.execute(
                    "INSERT INTO guild_events(session_id,character_id,second_id,guild_id,event,kind,nickname)
                     VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    params![
                        sid,
                        text(r, col(&h, "Персонаж")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Второй")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Гильдия")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Событие")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Тип")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Никнейм"))
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&tables.join("diplomacy.csv")) {
            for r in &rows {
                tx.execute(
                    "INSERT INTO diplomacy(session_id,number,kind,value,guild_name)
                     VALUES(?1,?2,?3,?4,?5)",
                    params![
                        sid,
                        text(r, col(&h, "номер")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "вид")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "значение")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "гильдия"))
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Характеристики из карточек игроков (cmd 273).
        if let Some((h, rows)) = read_table(&tables.join("характеристики_цели.csv")) {
            let val = |r: &Vec<String>, name: &str| {
                text(r, col(&h, name)).parse::<i64>().unwrap_or(0)
            };
            for r in &rows {
                let wid = val(r, "WID");
                if wid == 0 {
                    continue;
                }
                tx.execute(
                    "INSERT INTO character_stats(session_id,character_id,time,level,hp,mp,
                       attack_level,defense_level,crit,atk_min,atk_max,matk_min,matk_max,
                       phys_def,def_metal,def_wood,def_water,def_fire,def_earth,accuracy,
                       dodge,combat_spirit,phys_pen,magic_pen)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24)",
                    params![
                        sid,
                        wid,
                        text(r, col(&h, "время")).parse::<f64>().ok(),
                        val(r, "уровень"),
                        val(r, "HP"),
                        val(r, "MP"),
                        val(r, "пок. атаки"),
                        val(r, "пок. защиты"),
                        val(r, "крит %"),
                        val(r, "физ. атака мин"),
                        val(r, "физ. атака макс"),
                        val(r, "маг. атака мин"),
                        val(r, "маг. атака макс"),
                        val(r, "физ. защита"),
                        val(r, "защ. металл"),
                        val(r, "защ. дерево"),
                        val(r, "защ. вода"),
                        val(r, "защ. огонь"),
                        val(r, "защ. земля"),
                        val(r, "меткость"),
                        val(r, "уклонение"),
                        val(r, "боевой дух"),
                        val(r, "физ. пробивание"),
                        val(r, "маг. пробивание")
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Питомцы и призывы из таблицы `питомцы.csv`: WID → владелец, вид,
        // кличка и навыки. Нужны ГВГ-отчётам для отдельной подписи
        // «Великий Баобао (Нaглocть)» и разведения урона питомца и владельца.
        ingest_pets_table(&tx, sid, &tables)?;

        if crate::settings::Settings::load().store_chat {
            if let Some((h, rows)) = read_table(&dir.join("чат_весь.csv")) {
            let c_ts = col(&h, "время");
            let c_kind = col(&h, "тип");
            let c_ch = col(&h, "канал");
            let c_em = col(&h, "набор");
            let c_id = col(&h, "id");
            let c_author = col(&h, "автор");
            let c_text = col(&h, "текст");
            let c_off = col(&h, "смещение");
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO chat_messages(session_id,ts,kind,channel,emotion,author_id,author,text,packet_offset)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    cell(r, c_ts),
                    cell(r, c_kind),
                    cell(r, c_ch).parse::<i64>().unwrap_or(0),
                    cell(r, c_em).parse::<i64>().unwrap_or(0),
                    cell(r, c_id).parse::<i64>().ok(),
                    cell(r, c_author),
                    cell(r, c_text),
                    cell(r, c_off).parse::<i64>().ok()
                ])
                .map_err(|e| e.to_string())?;
            }
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("damage.csv")) {
            let c_off = col(&h, "смещение");
            let c_time = col(&h, "время");
            let c_att = col(&h, "атакующий");
            let c_target = col(&h, "цель");
            let c_ptarget = col(&h, "цель_пакета");
            let c_skill = col(&h, "навык");
            let c_dmg = col(&h, "урон");
            let c_flag = col(&h, "флаг");
            let c_extra = col(&h, "доп");
            let c_variant = col(&h, "вариант");
            let c_dir = col(&h, "направление");
            let c_packet = col(&h, "пакет");
            let c_stream = col(&h, "поток");
            let c_owner = col(&h, "владелец");
            let mut stmt = tx
                .prepare(
                    "INSERT INTO damage_hits(session_id,offset,time,attacker,target,packet_target,skill,damage,flag,extra,variant,direction,packet,stream,owner)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    cell(r, c_off).parse::<i64>().unwrap_or(0),
                    cell(r, c_time).parse::<f64>().ok(),
                    cell(r, c_att).parse::<i64>().ok(),
                    cell(r, c_target).parse::<i64>().unwrap_or(0),
                    cell(r, c_ptarget).parse::<i64>().unwrap_or(0),
                    cell(r, c_skill).parse::<i64>().unwrap_or(0),
                    cell(r, c_dmg).parse::<i64>().unwrap_or(0),
                    cell(r, c_flag).parse::<i64>().unwrap_or(0),
                    cell(r, c_extra).parse::<i64>().unwrap_or(0),
                    cell(r, c_variant).parse::<i64>().unwrap_or(0),
                    cell(r, c_dir).parse::<i64>().unwrap_or(2),
                    cell(r, c_packet).parse::<i64>().unwrap_or(0),
                    cell(r, c_stream).parse::<i64>().unwrap_or(0),
                    cell(r, c_owner).parse::<i64>().ok()
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("heal_events.csv")) {
            let c_off = col(&h, "смещение");
            let c_time = col(&h, "время");
            let c_src = col(&h, "источник");
            let c_tgt = col(&h, "цель");
            let c_skill = col(&h, "навык");
            let c_amount = col(&h, "лечение");
            let c_sown = col(&h, "источник_владелец");
            let c_town = col(&h, "цель_владелец");
            let c_stream = col(&h, "поток");
            let mut stmt = tx
                .prepare(
                    "INSERT INTO heal_events(session_id,offset,time,source,target,skill,amount,source_owner,target_owner,stream)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    cell(r, c_off).parse::<i64>().unwrap_or(0),
                    cell(r, c_time).parse::<f64>().ok(),
                    cell(r, c_src).parse::<i64>().unwrap_or(0),
                    cell(r, c_tgt).parse::<i64>().unwrap_or(0),
                    cell(r, c_skill).parse::<i64>().unwrap_or(0),
                    cell(r, c_amount).parse::<i64>().unwrap_or(0),
                    cell(r, c_sown).parse::<i64>().ok(),
                    cell(r, c_town).parse::<i64>().ok(),
                    cell(r, c_stream).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("skill_casts.csv")) {
            let c_off = col(&h, "смещение");
            let c_time = col(&h, "время");
            let c_src = col(&h, "источник");
            let c_tgt = col(&h, "цель");
            let c_skill = col(&h, "навык");
            let c_sown = col(&h, "источник_владелец");
            let c_town = col(&h, "цель_владелец");
            let c_stream = col(&h, "поток");
            let mut stmt = tx
                .prepare(
                    "INSERT INTO skill_casts(session_id,offset,time,source,target,skill,source_owner,target_owner,stream)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    cell(r, c_off).parse::<i64>().unwrap_or(0),
                    cell(r, c_time).parse::<f64>().ok(),
                    cell(r, c_src).parse::<i64>().unwrap_or(0),
                    cell(r, c_tgt).parse::<i64>().unwrap_or(0),
                    cell(r, c_skill).parse::<i64>().unwrap_or(0),
                    cell(r, c_sown).parse::<i64>().ok(),
                    cell(r, c_town).parse::<i64>().ok(),
                    cell(r, c_stream).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("effect_events.csv")) {
            let c_off = col(&h, "смещение");
            let c_time = col(&h, "время");
            let c_src = col(&h, "источник");
            let c_tgt = col(&h, "цель");
            let c_skill = col(&h, "навык");
            let c_flags = col(&h, "флаги");
            let c_sown = col(&h, "источник_владелец");
            let c_town = col(&h, "цель_владелец");
            let c_stream = col(&h, "поток");
            let mut stmt = tx
                .prepare(
                    "INSERT INTO effect_events(session_id,offset,time,source,target,skill,flags,source_owner,target_owner,stream)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    cell(r, c_off).parse::<i64>().unwrap_or(0),
                    cell(r, c_time).parse::<f64>().ok(),
                    cell(r, c_src).parse::<i64>().unwrap_or(0),
                    cell(r, c_tgt).parse::<i64>().unwrap_or(0),
                    cell(r, c_skill).parse::<i64>().unwrap_or(0),
                    text(r, c_flags),
                    cell(r, c_sown).parse::<i64>().ok(),
                    cell(r, c_town).parse::<i64>().ok(),
                    cell(r, c_stream).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("deaths.csv")) {
            for r in &rows {
                tx.execute(
                    "INSERT INTO deaths(session_id,offset,time,killer,victim,stream)
                     VALUES(?1,?2,?3,?4,?5,?6)",
                    params![
                        sid,
                        text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "время")).parse::<f64>().ok(),
                        text(r, col(&h, "убийца")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "жертва")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "поток")).parse::<i64>().unwrap_or(0)
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("возрождения.csv")) {
            for r in &rows {
                tx.execute(
                    "INSERT INTO revivals(session_id,offset,time,player,kind,x,y,z,stream)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![
                        sid,
                        text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "время")).parse::<f64>().ok(),
                        text(r, col(&h, "игрок")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "тип")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "X")).parse::<f64>().ok(),
                        text(r, col(&h, "Y")).parse::<f64>().ok(),
                        text(r, col(&h, "Z")).parse::<f64>().ok(),
                        text(r, col(&h, "поток")).parse::<i64>().unwrap_or(0)
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("positions.csv")) {
            let c_id = col(&h, "id");
            let c_x = col(&h, "X");
            let c_y = col(&h, "Y");
            let c_z = col(&h, "Z");
            let c_time = col(&h, "время");
            let c_off = col(&h, "смещение");
            let c_stream = col(&h, "поток");
            let mut stmt = tx
                .prepare(
                    "INSERT INTO positions(session_id,character_id,x,y,z,time,packet_offset,stream)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                )
                .map_err(|e| e.to_string())?;
            // Прореживание: позиция нужна для карты и треков, а не каждая
            // сетевая точка. Храним первую точку, каждую секунду стояния и
            // смещение больше двух игровых единиц. Это в разы уменьшает базу
            // и ускоряет карту, не меняя видимый путь.
            let mut last: HashMap<(i64, i64), (f64, f64, f64)> = HashMap::new();
            for r in &rows {
                let Ok(character_id) = cell(r, c_id).parse::<i64>() else { continue };
                if character_id == 0 {
                    continue;
                }
                let x = cell(r, c_x).parse::<f64>().unwrap_or(0.0);
                let z = cell(r, c_z).parse::<f64>().unwrap_or(0.0);
                let time = cell(r, c_time).parse::<f64>().ok();
                let stream = cell(r, c_stream).parse::<i64>().unwrap_or(0);
                if let Some(t) = time {
                    let key = (character_id, stream);
                    if let Some((px, pz, pt)) = last.get(&key).copied() {
                        let moved = (x - px) * (x - px) + (z - pz) * (z - pz) >= 4.0;
                        let waited = t - pt >= 1.0;
                        // Обратный ход времени (склейка записей) не режем.
                        if !moved && !waited && t >= pt {
                            continue;
                        }
                    }
                    last.insert(key, (x, z, t));
                }
                stmt.execute(params![
                    sid,
                    character_id,
                    x,
                    cell(r, c_y).parse::<f64>().unwrap_or(0.0),
                    z,
                    time,
                    cell(r, c_off).parse::<i64>().unwrap_or(0),
                    stream
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("structures.csv")) {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO structures(session_id,key,value,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                stmt.execute(params![
                    sid,
                    text(r, col(&h, "ключ")).parse::<i64>().unwrap_or(0),
                    text(r, col(&h, "значение")).parse::<i64>().unwrap_or(0),
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("structure_hp.csv")) {
            let parse_hex = |s: &str| {
                s.trim()
                    .strip_prefix("0x")
                    .and_then(|x| i64::from_str_radix(x, 16).ok())
                    .unwrap_or(0)
            };
            let mut stmt = tx
                .prepare(
                    "INSERT INTO structure_hp(session_id,structure,hp,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let structure = parse_hex(&text(r, col(&h, "строение")));
                if structure == 0 {
                    continue;
                }
                stmt.execute(params![
                    sid,
                    structure,
                    text(r, col(&h, "HP")).parse::<i64>().unwrap_or(0),
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("structure_targets.csv")) {
            let parse_hex = |s: &str| {
                s.trim()
                    .strip_prefix("0x")
                    .and_then(|x| i64::from_str_radix(x, 16).ok())
                    .unwrap_or(0)
            };
            let mut stmt = tx
                .prepare(
                    "INSERT INTO structure_targets(session_id,player,target,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let player = parse_hex(&text(r, col(&h, "игрок")));
                let target = parse_hex(&text(r, col(&h, "цель")));
                if player == 0 || target == 0 {
                    continue;
                }
                stmt.execute(params![
                    sid,
                    player,
                    target,
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("machine_binds.csv")) {
            let parse_hex = |s: &str| {
                s.trim()
                    .strip_prefix("0x")
                    .and_then(|x| i64::from_str_radix(x, 16).ok())
                    .unwrap_or(0)
            };
            let mut stmt = tx
                .prepare(
                    "INSERT INTO machine_binds(session_id,machine,player,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let machine = parse_hex(&text(r, col(&h, "машина")));
                let player = parse_hex(&text(r, col(&h, "игрок")));
                if machine == 0 || player == 0 {
                    continue;
                }
                stmt.execute(params![
                    sid,
                    machine,
                    player,
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("machine_controls.csv")) {
            let parse_hex = |s: &str| {
                s.trim()
                    .strip_prefix("0x")
                    .and_then(|x| i64::from_str_radix(x, 16).ok())
                    .unwrap_or(0)
            };
            let mut stmt = tx
                .prepare(
                    "INSERT INTO machine_controls(session_id,player,machine,item,cooldown,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5,?6,?7)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let player = parse_hex(&text(r, col(&h, "игрок")));
                let machine = parse_hex(&text(r, col(&h, "машина")));
                if player == 0 || machine == 0 {
                    continue;
                }
                stmt.execute(params![
                    sid,
                    player,
                    machine,
                    text(r, col(&h, "предмет")).parse::<i64>().unwrap_or(0),
                    text(r, col(&h, "перезарядка")).parse::<i64>().unwrap_or(0),
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&dir.join("structure_attacks.csv")) {
            let parse_hex = |s: &str| {
                s.trim()
                    .strip_prefix("0x")
                    .and_then(|x| i64::from_str_radix(x, 16).ok())
                    .unwrap_or(0)
            };
            let mut stmt = tx
                .prepare(
                    "INSERT INTO structure_attacks(session_id,structure,attacker,time,packet_offset)
                     VALUES(?1,?2,?3,?4,?5)",
                )
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let structure = parse_hex(&text(r, col(&h, "строение")));
                let attacker = parse_hex(&text(r, col(&h, "атакующий")));
                if structure == 0 || attacker == 0 {
                    continue;
                }
                stmt.execute(params![
                    sid,
                    structure,
                    attacker,
                    text(r, col(&h, "время")).parse::<f64>().ok(),
                    text(r, col(&h, "смещение")).parse::<i64>().unwrap_or(0)
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some((h, rows)) = read_table(&tables.join("card_items.csv")) {
            for r in &rows {
                let character_id = text(r, col(&h, "id")).parse::<i64>().unwrap_or(0);
                if character_id == 0 {
                    continue;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO card_items(session_id,character_id,slot,item_id,durability,max_durability,stones)
                     VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    params![
                        sid,
                        character_id,
                        text(r, col(&h, "Слот")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "ID предмета")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Прочность")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Макс. прочность")).parse::<i64>().unwrap_or(0),
                        text(r, col(&h, "Камни"))
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        tx.commit().map_err(|e| e.to_string())
    }

    fn session_is_current(&self, path: &str, modified: i64) -> bool {
        self.conn
            .query_row(
                "SELECT modified, parser_version FROM sessions WHERE path=?1",
                params![path],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .map(|(m, v)| {
                let store = v.rsplit('/').next().unwrap_or(&v).trim().to_string();
                m == modified && store == ingest_version()
            })
            .unwrap_or(false)
    }

    fn stats(&self) -> Result<SyncReport, String> {        let count = |sql: &str| -> Result<usize, String> {
            self.conn
                .query_row(sql, [], |r| r.get::<_, i64>(0))
                .map(|v| v as usize)
                .map_err(|e| e.to_string())
        };
        Ok(SyncReport {
            sessions: count("SELECT count(*) FROM sessions")?,
            characters: count("SELECT count(*) FROM characters")?,
            guilds: count("SELECT count(*) FROM guilds")?,
            chat: count("SELECT count(*) FROM chat_messages")?,
        })
    }

    /// Пути записей, которые уже есть в базе.
    pub fn session_paths(&self) -> Result<BTreeSet<String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT path FROM sessions")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn characters(&self) -> Result<Vec<Character>, String> {        let hidden: BTreeSet<u32> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT entity_id FROM hidden_entities WHERE entity='character'
                     UNION SELECT entity_id FROM deleted_entities WHERE entity='character'",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            it.filter_map(|v| v.ok()).map(|v| v as u32).collect()
        };
        let mut guild_names = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT id,name FROM guilds")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in it.flatten() {
                guild_names.insert(row.0, row.1);
            }
        }
        let mut names: BTreeMap<u32, Vec<(String, String, String)>> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT character_id,nickname,first_seen,last_seen FROM character_names ORDER BY character_id, first_seen, nickname")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, n, first, last) in it.flatten() {
                names.entry(id).or_default().push((n, first, last));
            }
        }
        let mut classes: BTreeMap<u32, Vec<(String, String, String)>> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT character_id,class,first_seen,last_seen FROM character_classes ORDER BY character_id, first_seen, class")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, cls, first, last) in it.flatten() {
                classes.entry(id).or_default().push((cls, first, last));
            }
        }
        let mut memberships: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT character_id,guild_id,seen_at FROM guild_membership ORDER BY character_id, seen_at")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        r.get::<_, i64>(1)? as u32,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, g, seen) in it.flatten() {
                let list = memberships.entry(id).or_default();
                if list.last().map(|(last, _)| *last) != Some(g) {
                    list.push((g, seen));
                }
            }
        }
        // Экипировка из последней карточки 30504 каждого персонажа.
        let stone_names: BTreeMap<u32, String> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id,name FROM catalog_items WHERE section=36")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            it.flatten().collect()
        };
        let mut equipment: BTreeMap<u32, Vec<EquipmentItem>> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT c.character_id,c.slot,c.item_id,c.durability,c.max_durability,c.stones,s.name
                     FROM card_items c JOIN sessions s ON s.id=c.session_id
                     WHERE s.id = (
                       SELECT s2.id FROM card_items c2 JOIN sessions s2 ON s2.id=c2.session_id
                       WHERE c2.character_id=c.character_id
                       ORDER BY s2.started_at DESC, s2.id DESC LIMIT 1)
                     ORDER BY c.character_id,c.slot",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    let stones: Vec<Stone> = r
                        .get::<_, String>(5)?
                        .split(';')
                        .filter_map(|s| s.trim().parse::<u32>().ok())
                        .map(|id| Stone {
                            id,
                            name: stone_names.get(&id).cloned().unwrap_or_default(),
                        })
                        .collect();
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        EquipmentItem {
                            slot: r.get::<_, i64>(1)? as u32,
                            item: r.get::<_, i64>(2)? as u32,
                            durability: r.get::<_, i64>(3)? as u32,
                            max_durability: r.get::<_, i64>(4)? as u32,
                            stones,
                            session: r.get::<_, String>(6)?,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, item) in it.flatten() {
                equipment.entry(id).or_default().push(item);
            }
        }
        let mut overrides: BTreeMap<(u32, String), String> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT entity_id,field,value FROM manual_overrides WHERE entity='character'")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, f, v) in it.flatten() {
                overrides.insert((id, f), v);
            }
        }

        // Последняя карточка характеристик каждого персонажа (cmd 273).
        let mut stats_map: BTreeMap<u32, CharacterStats> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT character_id,time,level,hp,mp,attack_level,defense_level,crit,
                            atk_min,atk_max,matk_min,matk_max,phys_def,def_metal,def_wood,
                            def_water,def_fire,def_earth,accuracy,dodge,combat_spirit,
                            phys_pen,magic_pen,
                            COALESCE((SELECT s.path FROM sessions s WHERE s.id=character_stats.session_id),'')
                     FROM character_stats ORDER BY time",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        CharacterStats {
                            time: r.get::<_, Option<f64>>(1)?.unwrap_or(0.0),
                            level: r.get(2)?,
                            hp: r.get(3)?,
                            mp: r.get(4)?,
                            attack_level: r.get(5)?,
                            defense_level: r.get(6)?,
                            crit: r.get(7)?,
                            atk_min: r.get(8)?,
                            atk_max: r.get(9)?,
                            matk_min: r.get(10)?,
                            matk_max: r.get(11)?,
                            phys_def: r.get(12)?,
                            def_metal: r.get(13)?,
                            def_wood: r.get(14)?,
                            def_water: r.get(15)?,
                            def_fire: r.get(16)?,
                            def_earth: r.get(17)?,
                            accuracy: r.get(18)?,
                            dodge: r.get(19)?,
                            combat_spirit: r.get(20)?,
                            phys_pen: r.get(21)?,
                            magic_pen: r.get(22)?,
                            session: r.get(23)?,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, st) in it.flatten() {
                // ORDER BY time: остаётся самая свежая карточка.
                stats_map.insert(id, st);
            }
        }

        let mut stmt = self
            .conn
            .prepare("SELECT id,nickname,class,guild_id,level,post,merit FROM characters ORDER BY id")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok(Character {
                    id: r.get::<_, i64>(0)? as u32,
                    nick: r.get::<_, String>(1)?,
                    cls: r.get::<_, String>(2)?,
                    guild_id: r.get::<_, Option<i64>>(3)?.unwrap_or(0) as u32,
                    level: r.get::<_, String>(4)?,
                    post: r.get::<_, String>(5)?,
                    merit: r.get::<_, String>(6)?,
                    guild: String::new(),
                    prev_nicks: Vec::new(),
                    class_history: Vec::new(),
                    clan_history: Vec::new(),
                    equipment: Vec::new(),
                    stats: None,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for mut c in it.flatten() {
            if hidden.contains(&c.id) {
                continue;
            }
            if let Some(v) = overrides.get(&(c.id, "nickname".into())) {
                if !v.is_empty() {
                    c.nick = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(c.id, "class".into())) {
                if !v.is_empty() {
                    c.cls = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(c.id, "guild_id".into())) {
                if let Ok(id) = v.parse::<u32>() {
                    c.guild_id = id;
                }
            }
            if let Some(v) = overrides.get(&(c.id, "level".into())) {
                if !v.is_empty() {
                    c.level = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(c.id, "post".into())) {
                if !v.is_empty() {
                    c.post = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(c.id, "merit".into())) {
                if !v.is_empty() {
                    c.merit = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(c.id, "guild".into())) {
                if !v.is_empty() {
                    c.guild = v.clone();
                }
            }
            if c.guild.is_empty() {
                if let Some(n) = guild_names.get(&c.guild_id) {
                    c.guild = n.clone();
                }
            }
            c.prev_nicks = names
                .get(&c.id)
                .map(|list| {
                    list.iter()
                        .filter(|(n, _, _)| *n != c.nick)
                        .map(|(n, first, last)| {
                            hist_value(n, if last.is_empty() { first } else { last })
                        })
                        .collect()
                })
                .unwrap_or_default();
            c.class_history = classes
                .get(&c.id)
                .map(|list| {
                    list.iter()
                        .filter(|(cls, _, _)| *cls != c.cls)
                        .map(|(cls, first, last)| {
                            hist_value(cls, if last.is_empty() { first } else { last })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let mut clan: Vec<(u32, String)> = memberships
                .get(&c.id)
                .cloned()
                .unwrap_or_default();
            if clan.last().map(|(g, _)| *g) == Some(c.guild_id) {
                clan.pop();
            }
            c.clan_history = clan
                .iter()
                .map(|(g, seen)| {
                    let name = if *g == 0 {
                        "без клана".to_string()
                    } else {
                        match guild_names.get(g) {
                            Some(n) if !n.is_empty() => format!("{} ({})", n, g),
                            _ => format!("ID {}", g),
                        }
                    };
                    hist_value(&name, seen)
                })
                .collect();
            c.equipment = equipment.get(&c.id).cloned().unwrap_or_default();
            c.stats = stats_map.remove(&c.id);
            out.push(c);
        }
        Ok(out)
    }

    pub fn character(&self, id: u32) -> Result<Option<Character>, String> {
        Ok(self.characters()?.into_iter().find(|c| c.id == id))
    }

    /// Точки доблести из составов клана: (id, ник, время записи, доблесть).
    pub fn merit_points(&self) -> Result<Vec<(u32, String, i64, i64)>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT m.character_id,m.nickname,s.started_at,m.merit
                 FROM clan_members m JOIN sessions s ON s.id=m.session_id
                 WHERE s.started_at>0 AND m.merit<>''
                   AND NOT EXISTS (SELECT 1 FROM hidden_entities h
                                   WHERE h.entity='merit_character' AND h.entity_id=m.character_id)
                   AND NOT EXISTS (SELECT 1 FROM deleted_entities d
                                   WHERE d.entity='character' AND d.entity_id=m.character_id)
                 ORDER BY s.started_at, m.character_id",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for (id, nick, ts, merit) in it.flatten() {
            if let Ok(value) = merit.trim().parse::<i64>() {
                out.push((id, nick, ts, value));
            }
        }
        Ok(out)
    }

    /// Точки рейтинга единства: (id клана, название, время записи, единство).
    pub fn unity_points(&self) -> Result<Vec<(u32, String, i64, i64)>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT CAST(o.entity_key AS INTEGER), COALESCE(g.name,''), s.started_at, o.value
                 FROM observations o
                 JOIN sessions s ON s.id=o.session_id
                 LEFT JOIN guilds g ON g.id=CAST(o.entity_key AS INTEGER)
                 WHERE o.parser='tables.guilds' AND o.field='Рейтинг единства'
                   AND s.started_at>0
                   AND NOT EXISTS (SELECT 1 FROM hidden_entities h
                                   WHERE h.entity='merit_guild' AND h.entity_id=CAST(o.entity_key AS INTEGER))
                   AND NOT EXISTS (SELECT 1 FROM deleted_entities d
                                   WHERE d.entity='guild' AND d.entity_id=CAST(o.entity_key AS INTEGER))
                 ORDER BY s.started_at",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for (id, name, ts, unity) in it.flatten() {
            if let Ok(value) = unity.trim().parse::<i64>() {
                out.push((id, name, ts, value));
            }
        }
        Ok(out)
    }

    /// Что новая запись добавила к базе по сравнению с более ранними.
    pub fn new_info(&self, session_path: &str) -> Result<Option<NewInfoRows>, String> {
        let row: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT id,started_at FROM sessions WHERE path=?1",
                params![session_path],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((sid, started)) = row else {
            return Ok(None);
        };
        let seen = if started > 0 { started.to_string() } else { String::new() };
        let before = "s.started_at < ?2 OR (s.started_at = ?2 AND s.id < ?1)";
        let mut out = NewInfoRows::default();

        // Новые персонажи.
        let sql = format!(
            "SELECT c.id,c.nickname,c.class,c.level,c.guild_id,COALESCE(g.name,''),c.post,c.merit
             FROM characters c LEFT JOIN guilds g ON g.id=c.guild_id
             WHERE EXISTS (SELECT 1 FROM observations o
                           WHERE o.session_id=?1 AND o.entity='character'
                             AND o.entity_key=CAST(c.id AS TEXT))
               AND NOT EXISTS (SELECT 1 FROM observations o JOIN sessions s ON s.id=o.session_id
                               WHERE o.entity='character' AND o.entity_key=CAST(c.id AS TEXT)
                                 AND ({before}))
             ORDER BY c.id"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid, started], |r| {
                Ok(vec![
                    r.get::<_, i64>(0)?.to_string(),
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<i64>>(4)?.unwrap_or(0).to_string(),
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ])
            })
            .map_err(|e| e.to_string())?;
        out.characters = it.flatten().collect();

        // Новые гильдии.
        let sql = format!(
            "SELECT g.id,g.name,g.members,g.unity,g.rank,g.master_id,COALESCE(c.nickname,'')
             FROM guilds g LEFT JOIN characters c ON c.id=g.master_id
             WHERE EXISTS (SELECT 1 FROM observations o
                           WHERE o.session_id=?1 AND o.entity='guild'
                             AND o.entity_key=CAST(g.id AS TEXT))
               AND NOT EXISTS (SELECT 1 FROM observations o JOIN sessions s ON s.id=o.session_id
                               WHERE o.entity='guild' AND o.entity_key=CAST(g.id AS TEXT)
                                 AND ({before}))
             ORDER BY g.id"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid, started], |r| {
                let master = r.get::<_, Option<i64>>(5)?.unwrap_or(0);
                let master_nick = r.get::<_, String>(6)?;
                Ok(vec![
                    r.get::<_, i64>(0)?.to_string(),
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.to_string(),
                    r.get::<_, i64>(3)?.to_string(),
                    r.get::<_, i64>(4)?.to_string(),
                    if master > 0 {
                        format!("{master_nick} ({master})")
                    } else {
                        String::new()
                    },
                ])
            })
            .map_err(|e| e.to_string())?;
        out.guilds = it.flatten().collect();

        // Новые ники.
        if !seen.is_empty() {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT n.character_id,COALESCE(c.nickname,''),n.nickname
                     FROM character_names n LEFT JOIN characters c ON c.id=n.character_id
                     WHERE n.first_seen=?1 ORDER BY n.character_id",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map(params![seen], |r| {
                    Ok(vec![
                        r.get::<_, i64>(0)?.to_string(),
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ])
                })
                .map_err(|e| e.to_string())?;
            out.names = it.flatten().collect();
        }

        // Новые классы.
        if !seen.is_empty() {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT k.character_id,COALESCE(c.nickname,''),k.class
                     FROM character_classes k LEFT JOIN characters c ON c.id=k.character_id
                     WHERE k.first_seen=?1 ORDER BY k.character_id",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map(params![seen], |r| {
                    Ok(vec![
                        r.get::<_, i64>(0)?.to_string(),
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ])
                })
                .map_err(|e| e.to_string())?;
            out.classes = it.flatten().collect();
        }

        // Новые связи персонаж → клан.
        let sql = format!(
            "SELECT m.character_id,COALESCE(c.nickname,''),m.guild_id,COALESCE(g.name,''),m.post
             FROM guild_membership m
             LEFT JOIN characters c ON c.id=m.character_id
             LEFT JOIN guilds g ON g.id=m.guild_id
             WHERE m.session_id=?1
               AND NOT EXISTS (
                 SELECT 1 FROM guild_membership p JOIN sessions s ON s.id=p.session_id
                 WHERE p.character_id=m.character_id AND p.guild_id=m.guild_id
                   AND p.post=m.post AND ({before})
               )
             ORDER BY m.character_id"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid, started], |r| {
                Ok(vec![
                    r.get::<_, i64>(0)?.to_string(),
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.to_string(),
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ])
            })
            .map_err(|e| e.to_string())?;
        out.clans = it.flatten().collect();

        // Изменения полей существующих объектов.
        let sql = format!(
            "WITH cur AS (
               SELECT entity,entity_key,field,value,MAX(id) AS id
               FROM observations
               WHERE session_id=?1 AND entity IN ('character','guild')
                 AND field IN ('Никнейм','Класс','Уровень','Должность','Доблесть',
                               'Титул','Клан','Название клана','Гильдия',
                               'Название','Участников','Рейтинг единства','Ранг','Мастер')
               GROUP BY entity,entity_key,field
             ), cmp AS (
               SELECT entity,entity_key,field,value,
                 (SELECT p.value FROM observations p JOIN sessions s ON s.id=p.session_id
                  WHERE p.entity=cur.entity AND p.entity_key=cur.entity_key AND p.field=cur.field
                    AND p.session_id<>?1 AND ({before})
                  ORDER BY s.started_at DESC, p.id DESC LIMIT 1) AS old
               FROM cur
             )
             SELECT entity,entity_key,field,value,old FROM cmp
             WHERE old IS NOT NULL AND old<>value
             ORDER BY entity,entity_key,field"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid, started], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (entity, key, field, value, old) in it.flatten() {
            let (label, name) = if entity == "character" {
                let nick: String = self
                    .conn
                    .query_row(
                        "SELECT nickname FROM characters WHERE id=CAST(?1 AS INTEGER)",
                        params![key],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None)
                    .unwrap_or_default();
                ("Персонаж".to_string(), nick)
            } else {
                let name: String = self
                    .conn
                    .query_row(
                        "SELECT name FROM guilds WHERE id=CAST(?1 AS INTEGER)",
                        params![key],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None)
                    .unwrap_or_default();
                ("Гильдия".to_string(), name)
            };
            let old = change_value(&self.conn, &entity, &field, &old);
            let value = change_value(&self.conn, &entity, &field, &value);
            out.changes.push(vec![
                label,
                key,
                name,
                field,
                old,
                value,
                crate::msk_date(started),
            ]);
        }

        Ok(Some(out))
    }

    pub fn guilds(&self) -> Result<Vec<Guild>, String> {
        let hidden: BTreeSet<u32> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT entity_id FROM hidden_entities WHERE entity='guild'
                     UNION SELECT entity_id FROM deleted_entities WHERE entity='guild'",
                )
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            it.filter_map(|v| v.ok()).map(|v| v as u32).collect()
        };
        let mut overrides: BTreeMap<(u32, String), String> = BTreeMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT entity_id,field,value FROM manual_overrides WHERE entity='guild'")
                .map_err(|e| e.to_string())?;
            let it = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u32,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, f, v) in it.flatten() {
                overrides.insert((id, f), v);
            }
        }
        let mut stmt = self
            .conn
            .prepare("SELECT id,name,members,unity,rank,master_id FROM guilds ORDER BY id")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok(Guild {
                    id: r.get::<_, i64>(0)? as u32,
                    name: r.get::<_, String>(1)?,
                    members: r.get::<_, i64>(2)? as u32,
                    unity: r.get::<_, i64>(3)? as u32,
                    rank: r.get::<_, i64>(4)? as u32,
                    master: r.get::<_, Option<i64>>(5)?.unwrap_or(0) as u32,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for mut g in it.flatten() {
            if hidden.contains(&g.id) {
                continue;
            }
            if let Some(v) = overrides.get(&(g.id, "name".into())) {
                if !v.is_empty() {
                    g.name = v.clone();
                }
            }
            if let Some(v) = overrides.get(&(g.id, "members".into())) {
                if let Ok(n) = v.parse::<u32>() {
                    g.members = n;
                }
            }
            if let Some(v) = overrides.get(&(g.id, "master".into())) {
                if let Ok(n) = v.parse::<u32>() {
                    g.master = n;
                }
            }
            out.push(g);
        }
        Ok(out)
    }

    /// Последний состав клана из базы (без CSV-правки «Мой клан»).
    pub fn my_clan(&self) -> Result<Option<TableData>, String> {
        let sid: Option<i64> = self
            .conn
            .query_row(
                "SELECT id FROM sessions
                 WHERE id IN (SELECT session_id FROM clan_members)
                 ORDER BY modified DESC, id DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(sid) = sid else { return Ok(None) };
        let mut stmt = self
            .conn
            .prepare(
                "SELECT character_id,nickname,title,level,class,post,merit
                 FROM clan_members WHERE session_id=?1 ORDER BY merit DESC",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok(vec![
                    r.get::<_, i64>(0)?.to_string(),
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(Some(TableData {
            header: vec![
                "id".into(),
                "Никнейм".into(),
                "Титул".into(),
                "Уровень".into(),
                "Класс".into(),
                "Должность".into(),
                "Доблесть".into(),
            ],
            rows: it.flatten().collect(),
        }))
    }

    pub fn player_lines(&self, nick: &str) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT ts,kind,channel,emotion,author_id,author,text,packet_offset
                 FROM chat_messages WHERE lower(author)=lower(?1) ORDER BY session_id,packet_offset",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![nick], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.to_string(),
                    r.get::<_, i64>(3)?.to_string(),
                    r.get::<_, Option<i64>>(4)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<i64>>(7)?.map(|v| v.to_string()).unwrap_or_default(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "время".into(),
                "тип".into(),
                "канал".into(),
                "набор".into(),
                "id".into(),
                "автор".into(),
                "текст".into(),
                "смещение".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    /// Происхождение значений для персонажа или гильдии.
    pub fn observations(&self, entity: &str, key: &str) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT o.parser,o.field,o.value,o.packet_offset,o.value_offset,o.value_length,s.name
                 FROM observations o LEFT JOIN sessions s ON s.id=o.session_id
                 WHERE o.entity=?1 AND o.entity_key=?2 ORDER BY o.id",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![entity, key], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, Option<i64>>(4)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, Option<i64>>(5)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "парсер".into(),
                "поле".into(),
                "значение".into(),
                "пакет".into(),
                "смещение".into(),
                "длина".into(),
                "запись".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    pub fn catalog(&self, query: &str, limit: usize) -> Result<TableData, String> {
        let q = query.trim();
        let header = vec!["секция".into(), "id".into(), "имя".into()];
        let mut rows = Vec::new();
        if q.is_empty() {
            let mut stmt = self
                .conn
                .prepare("SELECT section,id,name FROM catalog_items ORDER BY section,id LIMIT ?1")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![limit as i64], |r| {
                    Ok(vec![
                        r.get::<_, i64>(0)?.to_string(),
                        r.get::<_, i64>(1)?.to_string(),
                        r.get::<_, String>(2)?,
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in mapped {
                rows.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT section,id,name FROM catalog_items
                     WHERE name LIKE ?1 OR CAST(id AS TEXT)=?2
                     ORDER BY section,id LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![format!("%{q}%"), q, limit as i64], |r| {
                    Ok(vec![
                        r.get::<_, i64>(0)?.to_string(),
                        r.get::<_, i64>(1)?.to_string(),
                        r.get::<_, String>(2)?,
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in mapped {
                rows.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(TableData { header, rows })
    }

    /// Удары из всех записей.
    pub fn damage(&self, limit: usize) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT s.name,d.time,d.attacker,d.target,d.skill,d.damage,d.direction,d.offset
                 FROM damage_hits d JOIN sessions s ON s.id=d.session_id
                 ORDER BY s.modified DESC, d.offset LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![limit as i64], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<f64>>(1)?.map(|v| format!("{v:.3}")).unwrap_or_default(),
                    r.get::<_, Option<i64>>(2)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, i64>(3)?.to_string(),
                    r.get::<_, i64>(4)?.to_string(),
                    r.get::<_, i64>(5)?.to_string(),
                    r.get::<_, i64>(6)?.to_string(),
                    r.get::<_, i64>(7)?.to_string(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "запись".into(),
                "время".into(),
                "атакующий".into(),
                "цель".into(),
                "навык".into(),
                "урон".into(),
                "направление".into(),
                "смещение".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    /// События гильдий из 4505.
    pub fn guild_events(&self) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT s.name,e.character_id,e.nickname,e.guild_id,COALESCE(g.name,''),e.event,e.kind
                 FROM guild_events e
                 JOIN sessions s ON s.id=e.session_id
                 LEFT JOIN guilds g ON g.id=e.guild_id
                 ORDER BY s.modified DESC, e.id",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?.to_string(),
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?.to_string(),
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?.to_string(),
                    r.get::<_, i64>(6)?.to_string(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "запись".into(),
                "персонаж".into(),
                "ник".into(),
                "ID гильдии".into(),
                "гильдия".into(),
                "событие".into(),
                "тип".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    /// Дипломатия гильдий из 851.
    pub fn diplomacy(&self) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT s.name,d.number,d.kind,d.value,d.guild_name
                 FROM diplomacy d JOIN sessions s ON s.id=d.session_id
                 ORDER BY s.modified DESC, d.id",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?.to_string(),
                    r.get::<_, i64>(2)?.to_string(),
                    r.get::<_, i64>(3)?.to_string(),
                    r.get::<_, String>(4)?,
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "запись".into(),
                "номер".into(),
                "вид".into(),
                "значение".into(),
                "гильдия".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    /// Единая лента: чат и удары в порядке смещения внутри записи.
    pub fn events(&self, limit: usize) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT * FROM (
                   SELECT s.modified AS sm, c.packet_offset AS so, 'чат' AS kind,
                          c.ts AS tm, c.author AS who, c.text AS what,
                          s.name AS sess, c.packet_offset AS off
                   FROM chat_messages c JOIN sessions s ON s.id=c.session_id
                   UNION ALL
                   SELECT s.modified, d.offset, 'урон',
                          printf('%.3f', d.time), COALESCE(CAST(d.attacker AS TEXT),''),
                          'урон ' || d.damage || ' по WID ' || d.target,
                          s.name, d.offset
                   FROM damage_hits d JOIN sessions s ON s.id=d.session_id
                 )
                 ORDER BY sm DESC, off ASC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![limit as i64], |r| {
                Ok(vec![
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<i64>>(7)?.map(|v| v.to_string()).unwrap_or_default(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "время".into(),
                "вид".into(),
                "автор / атакующий".into(),
                "текст / урон".into(),
                "запись".into(),
                "смещение".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    /// Скрытые строки базы: персонажи и гильдии.
    pub fn hidden(&self) -> Result<TableData, String> {
        let mut rows: Vec<Vec<String>> = Vec::new();
        if let Ok(mut stmt) = self.conn.prepare(
            "SELECT h.entity,h.entity_id,COALESCE(c.nickname,'')
             FROM hidden_entities h LEFT JOIN characters c ON h.entity IN ('character','merit_character') AND c.id=h.entity_id
             WHERE h.entity IN ('character','merit_character') ORDER BY h.entity_id",
        ) {
            if let Ok(it) = stmt.query_map([], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?.to_string(),
                    r.get::<_, String>(2)?,
                ])
            }) {
                for mut row in it.flatten() {
                    row.push(String::new());
                    rows.push(row);
                }
            }
        }
        if let Ok(mut stmt) = self.conn.prepare(
            "SELECT h.entity,h.entity_id,COALESCE(g.name,'')
             FROM hidden_entities h LEFT JOIN guilds g ON h.entity IN ('guild','merit_guild') AND g.id=h.entity_id
             WHERE h.entity IN ('guild','merit_guild') ORDER BY h.entity_id",
        ) {
            if let Ok(it) = stmt.query_map([], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?.to_string(),
                    String::new(),
                    r.get::<_, String>(2)?,
                ])
            }) {
                rows.extend(it.flatten());
            }
        }
        Ok(TableData {
            header: vec!["вид".into(), "id".into(), "ник".into(), "название".into()],
            rows,
        })
    }

    pub fn restore_entity(&self, entity: &str, id: u32) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM hidden_entities WHERE entity=?1 AND entity_id=?2",
                params![entity, id as i64],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Удалить скрытую строку навсегда: из таблицы сущностей, скрытых и из
    /// будущих пересборок (метка в `deleted_entities`).
    pub fn delete_hidden_entity(&self, entity: &str, id: u32) -> Result<(), String> {
        let is_guild = matches!(entity, "guild" | "merit_guild");
        let is_char = matches!(entity, "character" | "merit_character");
        if !is_guild && !is_char {
            return Err(format!("неизвестный вид строки: {entity}"));
        }
        let canonical = if is_guild { "guild" } else { "character" };
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO deleted_entities(entity,entity_id,deleted_at) VALUES(?1,?2,?3)",
            params![canonical, id as i64, now_iso()],
        )
        .map_err(|e| e.to_string())?;
        if is_guild {
            tx.execute(
                "DELETE FROM hidden_entities WHERE entity_id=?1 AND entity IN ('guild','merit_guild')",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM manual_overrides WHERE entity_id=?1 AND entity IN ('guild','merit_guild')",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE characters SET guild_id=NULL WHERE guild_id=?1",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM guilds WHERE id=?1", params![id as i64])
                .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "DELETE FROM hidden_entities WHERE entity_id=?1 AND entity IN ('character','merit_character')",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM manual_overrides WHERE entity_id=?1 AND entity IN ('character','merit_character')",
                params![id as i64],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM guild_membership WHERE character_id=?1", params![id as i64])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM characters WHERE id=?1", params![id as i64])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    fn catalog_rows(&self, query: &str) -> Result<Vec<Vec<String>>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT section,id,name FROM catalog_items
                 WHERE name LIKE ?1 OR CAST(id AS TEXT)=?2 LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![format!("%{q}%"), q], |r| {
                Ok(vec![
                    "предмет".into(),
                    r.get::<_, i64>(1)?.to_string(),
                    r.get::<_, String>(2)?,
                    String::new(),
                    format!("секция {}", r.get::<_, i64>(0)?),
                    String::new(),
                    String::new(),
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(it.flatten().collect())
    }

    fn search_fts(&self, query: &str) -> Result<Option<TableData>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(None);
        }
        let fts = format!("\"{}\"*", q.replace('"', "\"\""));
        let header = vec![
            "вид".into(),
            "id".into(),
            "ник / автор".into(),
            "текст".into(),
            "класс / гильдия".into(),
            "запись".into(),
            "смещение".into(),
        ];
        let mut rows: Vec<Vec<String>> = Vec::new();
        if let Ok(mut stmt) = self.conn.prepare(
            "SELECT c.id,c.nickname,c.class,c.guild_id
             FROM character_fts f JOIN characters c ON c.id=f.rowid
             WHERE character_fts MATCH ?1 LIMIT 200",
        ) {
            if let Ok(it) = stmt.query_map(params![fts], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            }) {
                for (id, nick, class, guild_id) in it.flatten() {
                    if nick.to_lowercase().contains(&q.to_lowercase()) || id.to_string().contains(q) {
                        rows.push(vec![
                            "персонаж".into(),
                            id.to_string(),
                            nick,
                            String::new(),
                            format!("{} / {}", class, guild_id.unwrap_or(0)),
                            String::new(),
                            String::new(),
                        ]);
                    }
                }
            }
        }
        if let Ok(mut stmt) = self.conn.prepare(
            "SELECT c.author_id,c.author,c.text,s.name,c.packet_offset
             FROM chat_fts f JOIN chat_messages c ON c.id=f.rowid
             JOIN sessions s ON s.id=c.session_id
             WHERE chat_fts MATCH ?1 LIMIT 500",
        ) {
            if let Ok(it) = stmt.query_map(params![fts], |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<i64>>(4)?.map(|v| v.to_string()).unwrap_or_default(),
                ))
            }) {
                for (author_id, author, text, session, offset) in it.flatten() {
                    rows.push(vec![
                        "чат".into(),
                        author_id,
                        author,
                        text,
                        String::new(),
                        session,
                        offset,
                    ]);
                }
            }
        }
        rows.extend(self.catalog_rows(query)?);
        if rows.is_empty() {
            Ok(None)
        } else {
            Ok(Some(TableData { header, rows }))
        }
    }

    /// Поиск по персонажам и чату. Сначала FTS5; если он не дал строк —
    /// запасной проход с `LIKE`/Unicode-фильтром.
    /// Последние сообщения чата по всем записям (для обзора).
    pub fn recent_chat(&self, limit: usize) -> Result<TableData, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT s.name,c.ts,c.channel,c.author,c.text
                 FROM chat_messages c JOIN sessions s ON s.id=c.session_id
                 ORDER BY (CASE WHEN s.started_at>0 THEN s.started_at + CAST(c.ts AS REAL) ELSE s.modified END) DESC,
                          c.packet_offset DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![limit as i64], |r| {
                Ok(vec![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.to_string(),
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ])
            })
            .map_err(|e| e.to_string())?;
        Ok(TableData {
            header: vec![
                "запись".into(),
                "время".into(),
                "канал".into(),
                "автор".into(),
                "текст".into(),
            ],
            rows: it.flatten().collect(),
        })
    }

    pub fn search(&self, query: &str) -> Result<TableData, String> {
        if let Ok(Some(found)) = self.search_fts(query) {
            return Ok(found);
        }
        let needle = query.trim().to_lowercase();
        let header = vec![
            "вид".into(),
            "id".into(),
            "ник / автор".into(),
            "текст".into(),
            "класс / гильдия".into(),
            "запись".into(),
            "смещение".into(),
        ];
        let mut rows: Vec<Vec<String>> = Vec::new();
        if needle.is_empty() {
            return Ok(TableData { header, rows });
        }

        if let Ok(mut stmt) = self
            .conn
            .prepare("SELECT id,nickname,class,guild_id FROM characters ORDER BY id")
        {
            if let Ok(it) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            }) {
                for (id, nick, class, guild_id) in it.flatten() {
                    if nick.to_lowercase().contains(&needle) || id.to_string().contains(&needle) {
                        rows.push(vec![
                            "персонаж".into(),
                            id.to_string(),
                            nick,
                            String::new(),
                            format!(
                                "{} / {}",
                                class,
                                guild_id.map(|g| g.to_string()).unwrap_or_default()
                            ),
                            String::new(),
                            String::new(),
                        ]);
                    }
                }
            }
        }

        if let Ok(mut stmt) = self.conn.prepare(
            "SELECT c.author_id,c.author,c.text,s.name,c.packet_offset
             FROM chat_messages c JOIN sessions s ON s.id=c.session_id
             ORDER BY s.modified DESC, c.packet_offset",
        ) {
            if let Ok(it) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?.map(|v| v.to_string()).unwrap_or_default(),
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<i64>>(4)?.map(|v| v.to_string()).unwrap_or_default(),
                ))
            }) {
                for (author_id, author, text, session, offset) in it.flatten() {
                    if author.to_lowercase().contains(&needle)
                        || text.to_lowercase().contains(&needle)
                    {
                        rows.push(vec![
                            "чат".into(),
                            author_id,
                            author,
                            text,
                            String::new(),
                            session,
                            offset,
                        ]);
                    }
                    if rows.len() >= 500 {
                        break;
                    }
                }
            }
        }
        rows.extend(self.catalog_rows(query)?);
        Ok(TableData { header, rows })
    }

    fn set_override(&self, entity: &str, id: u32, field: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO manual_overrides(entity,entity_id,field,value,updated_at)
                 VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(entity,entity_id,field) DO UPDATE SET
                   value=excluded.value, updated_at=excluded.updated_at",
                params![entity, id as i64, field, value, now_iso()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_character(
        &self,
        id: u32,
        nick: &str,
        class: &str,
        guild: &str,
        guild_id: u32,
        level: &str,
        post: &str,
    ) -> Result<(), String> {
        self.set_override("character", id, "nickname", nick)?;
        self.set_override("character", id, "class", class)?;
        self.set_override("character", id, "guild", guild)?;
        self.set_override("character", id, "guild_id", &guild_id.to_string())?;
        self.set_override("character", id, "level", level)?;
        self.set_override("character", id, "post", post)?;
        Ok(())
    }

    pub fn hide_entity(&self, entity: &str, id: u32) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO hidden_entities(entity,entity_id,excluded_at)
                 VALUES(?1,?2,?3)",
                params![entity, id as i64, now_iso()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_guild(&self, id: u32, name: &str, members: u32, master: u32) -> Result<(), String> {
        self.set_override("guild", id, "name", name)?;
        self.set_override("guild", id, "members", &members.to_string())?;
        self.set_override("guild", id, "master", &master.to_string())?;
        Ok(())
    }

    pub(crate) fn connection(&self) -> &Connection {
        &self.conn
    }

    pub fn backup(&self) -> Result<String, String> {
        self.backup_with_prefix("")
    }

    /// Бэкап перед пересборкой. Старые автоматические бэкапы ротируются,
    /// ручные (`pwwarden-<время>.db`) не трогаются.
    fn backup_auto(&self) -> Result<String, String> {
        let path = self.backup_with_prefix("auto-")?;
        let dir = crate::paths::backups_dir();
        let Ok(rd) = std::fs::read_dir(&dir) else {
            return Ok(path);
        };
        let mut autos: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .map(|n| n.to_string_lossy().starts_with("pwwarden-auto-"))
                    .unwrap_or(false)
            })
            .collect();
        autos.sort_by_key(|p| {
            std::fs::metadata(p)
                .and_then(|m| m.modified())
                .ok()
                .map(|t| (t, p.clone()))
        });
        let excess = autos.len().saturating_sub(KEEP_AUTO_BACKUPS);
        for old in autos.drain(..excess).collect::<Vec<_>>() {
            let _ = std::fs::remove_file(old);
        }
        // Ограничиваем суммарный размер: свежие оставляем, старые убираем.
        let mut sizes: Vec<(PathBuf, u64)> = autos
            .into_iter()
            .filter_map(|p| {
                let sz = std::fs::metadata(&p).map(|m| m.len()).ok()?;
                Some((p, sz))
            })
            .collect();
        let mut total: u64 = sizes.iter().map(|(_, sz)| *sz).sum();
        for (p, sz) in sizes.drain(..) {
            if total <= AUTO_BACKUPS_MAX_BYTES {
                break;
            }
            if std::fs::remove_file(&p).is_ok() {
                total = total.saturating_sub(sz);
            }
        }
        Ok(path)
    }

    /// Оставить `keep` самых свежих бэкапов базы, остальные удалить.
    /// Возвращает (сколько удалено, сколько байт освобождено).
    pub fn prune_backups(&self, keep: usize) -> Result<(usize, u64), String> {
        let dir = crate::paths::backups_dir();
        let Ok(rd) = std::fs::read_dir(&dir) else {
            return Ok((0, 0));
        };
        let mut files: Vec<(std::time::SystemTime, PathBuf, u64)> = rd
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if !p.is_file() || p.extension().map(|x| x != "db").unwrap_or(true) {
                    return None;
                }
                let meta = std::fs::metadata(&p).ok()?;
                Some((meta.modified().ok()?, p, meta.len()))
            })
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0));
        let mut removed = 0usize;
        let mut freed = 0u64;
        for (_, p, sz) in files.into_iter().skip(keep) {
            if std::fs::remove_file(&p).is_ok() {
                removed += 1;
                freed += sz;
            }
        }
        Ok((removed, freed))
    }

    fn backup_with_prefix(&self, prefix: &str) -> Result<String, String> {
        let dir = crate::paths::backups_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let stamp = now_iso();
        let mut path = dir.join(format!("pwwarden-{prefix}{stamp}.db"));
        let mut n = 1;
        while path.exists() {
            path = dir.join(format!("pwwarden-{prefix}{stamp}-{n}.db"));
            n += 1;
        }
        self.conn
            .execute("VACUUM INTO ?1", params![path.display().to_string()])
            .map_err(|e| e.to_string())?;
        Ok(path.display().to_string())
    }

    /// Сравнить две записи по наблюдениям: что появилось в B и что изменилось.
    ///
    /// Отсутствие объекта в A не считается удалением: запись A могла просто не
    /// содержать нужных пакетов. Поэтому показываются только новые объекты и
    /// реально различающиеся значения.
    pub fn compare_new(&self, a: &str, b: &str) -> Result<TableData, String> {
        let sid = |path: &str| -> Result<i64, String> {
            self.conn
                .query_row(
                    "SELECT id FROM sessions WHERE path=?1",
                    params![path],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("запись не импортирована: {path}"))
        };
        let aid = sid(a)?;
        let bid = sid(b)?;
        let started: i64 = self
            .conn
            .query_row(
                "SELECT started_at FROM sessions WHERE id=?1",
                params![bid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0);
        let date = crate::msk_date(started);
        let av = session_values(&self.conn, aid)?;
        let bv = session_values(&self.conn, bid)?;
        let header = vec![
            "Раздел".into(),
            "Тип".into(),
            "ID".into(),
            "Имя".into(),
            "Поле".into(),
            "Было".into(),
            "Стало".into(),
            "Дата".into(),
        ];
        let get = |values: &BTreeMap<(String, String, String), String>,
                   entity: &str,
                   key: &str,
                   field: &str|
         -> String {
            values
                .get(&(entity.to_string(), key.to_string(), field.to_string()))
                .cloned()
                .unwrap_or_default()
        };
        let keys = |values: &BTreeMap<(String, String, String), String>,
                    entity: &str|
         -> BTreeSet<String> {
            values
                .keys()
                .filter(|(e, _, _)| e == entity)
                .map(|(_, k, _)| k.clone())
                .collect()
        };
        let char_nick = |id: &str| -> String {
            id.parse::<i64>()
                .ok()
                .and_then(|id| {
                    self.conn
                        .query_row(
                            "SELECT nickname FROM characters WHERE id=?1",
                            params![id],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                })
                .unwrap_or_default()
        };
        let guild_name = |id: &str| -> String {
            id.parse::<i64>()
                .ok()
                .and_then(|id| {
                    self.conn
                        .query_row(
                            "SELECT name FROM guilds WHERE id=?1",
                            params![id],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                })
                .unwrap_or_default()
        };
        let mut rows: Vec<Vec<String>> = Vec::new();

        // Новые персонажи в B относительно A.
        let b_chars = keys(&bv, "character");
        let a_chars = keys(&av, "character");
        for id in b_chars.difference(&a_chars) {
            let nick = get(&bv, "character", id, "Никнейм");
            let cls = get(&bv, "character", id, "Класс");
            let level = get(&bv, "character", id, "Уровень");
            let mut guild_id = get(&bv, "character", id, "Клан");
            if guild_id.is_empty() {
                guild_id = get(&bv, "character", id, "Гильдия");
            }
            let mut guild = if guild_id.is_empty() {
                String::new()
            } else {
                guild_name(&guild_id)
            };
            if guild.is_empty() {
                guild = get(&bv, "character", id, "Название клана");
            }
            if guild.is_empty() {
                guild = guild_id.clone();
            }
            let post = get(&bv, "character", id, "Должность");
            let merit = get(&bv, "character", id, "Доблесть");
            let details = [
                ("класс", cls),
                ("уровень", level),
                ("клан", guild),
                ("должность", post),
                ("доблесть", merit),
            ]
            .iter()
            .filter(|(_, v)| !v.is_empty())
            .map(|(k, v)| format!("{k}: {v}"))
            .collect::<Vec<_>>()
            .join(" · ");
            rows.push(vec![
                "Персонаж".into(),
                "новый".into(),
                id.clone(),
                nick,
                "появился".into(),
                "—".into(),
                details,
                date.clone(),
            ]);
        }

        // Новые гильдии в B относительно A.
        let b_guilds = keys(&bv, "guild");
        let a_guilds = keys(&av, "guild");
        for id in b_guilds.difference(&a_guilds) {
            let name = get(&bv, "guild", id, "Название");
            let members = get(&bv, "guild", id, "Участников");
            let unity = get(&bv, "guild", id, "Рейтинг единства");
            let rank = get(&bv, "guild", id, "Ранг");
            let master = get(&bv, "guild", id, "Мастер");
            let master_nick = char_nick(&master);
            let details = [
                ("участников", members),
                ("единство", unity),
                ("ранг", rank),
                ("мастер", master_nick),
            ]
            .iter()
            .filter(|(_, v)| !v.is_empty())
            .map(|(k, v)| format!("{k}: {v}"))
            .collect::<Vec<_>>()
            .join(" · ");
            rows.push(vec![
                "Гильдия".into(),
                "новая".into(),
                id.clone(),
                name,
                "появилась".into(),
                "—".into(),
                details,
                date.clone(),
            ]);
        }

        // Изменения полей, которые есть и в A, и в B.
        const FIELDS: &[&str] = &[
            "Никнейм",
            "Класс",
            "Уровень",
            "Должность",
            "Доблесть",
            "Титул",
            "Клан",
            "Название клана",
            "Гильдия",
            "Название",
            "Участников",
            "Рейтинг единства",
            "Ранг",
            "Мастер",
        ];
        for ((entity, key, field), bval) in &bv {
            if entity != "character" && entity != "guild" {
                continue;
            }
            if !FIELDS.contains(&field.as_str()) {
                continue;
            }
            let Some(aval) = av.get(&(entity.clone(), key.clone(), field.clone())) else {
                continue;
            };
            if aval == bval {
                continue;
            }
            let (label, name) = if entity == "character" {
                let nick = char_nick(key);
                let nick = if nick.is_empty() {
                    get(&bv, "character", key, "Никнейм")
                } else {
                    nick
                };
                ("Персонаж", nick)
            } else {
                let name = guild_name(key);
                let name = if name.is_empty() {
                    get(&bv, "guild", key, "Название")
                } else {
                    name
                };
                ("Гильдия", name)
            };
            rows.push(vec![
                label.into(),
                "изменение".into(),
                key.clone(),
                name,
                field.clone(),
                change_value(&self.conn, entity, field, aval),
                change_value(&self.conn, entity, field, bval),
                date.clone(),
            ]);
        }
        rows.sort_by(|x, y| {
            let order = |v: &str| match v {
                "Персонаж" => 0,
                "Гильдия" => 1,
                _ => 2,
            };
            order(&x[0])
                .cmp(&order(&y[0]))
                .then_with(|| x[2].cmp(&y[2]))
                .then_with(|| x[4].cmp(&y[4]))
        });
        Ok(TableData { header, rows })
    }
}

/// Последние значения наблюдений записи: (сущность, ключ, поле) → значение.
fn session_values(
    conn: &Connection,
    session_id: i64,
) -> Result<BTreeMap<(String, String, String), String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT entity,entity_key,field,value FROM observations
             WHERE session_id=?1 AND id IN (
               SELECT MAX(id) FROM observations WHERE session_id=?1
               GROUP BY entity,entity_key,field
             )",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = BTreeMap::new();
    for row in it {
        let (entity, key, field, value) = row.map_err(|e| e.to_string())?;
        out.insert((entity, key, field), value);
    }
    Ok(out)
}

fn read_report(dir: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(dir.join("разбор.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// Записи, где есть потери, gaps или неполное покрытие.
pub fn anomalies_report() -> Result<TableData, String> {
    let header = vec![
        "запись".into(),
        "s2c %".into(),
        "потеряно".into(),
        "неизвестно".into(),
        "gaps".into(),
        "c2s %".into(),
    ];
    let mut rows: Vec<Vec<String>> = Vec::new();
    for dir in crate::recording_folders() {
        let name = crate::recording_label(&dir);
        let Some(v) = read_report(&dir) else {
            if dir.join("запись.pcap").exists() {
                rows.push(vec![
                    name,
                    "—".into(),
                    "—".into(),
                    "—".into(),
                    "—".into(),
                    "нет разбора".into(),
                ]);
            }
            continue;
        };
        let pct = |part: &str| -> f64 {
            let total = v[part]["total"].as_f64().unwrap_or(0.0);
            let covered = v[part]["covered"].as_f64().unwrap_or(0.0);
            if total > 0.0 { covered * 100.0 / total } else { 0.0 }
        };
        let s2c = pct("s2c");
        let c2s = pct("c2s");
        let lost = v["s2c"]["lost"].as_u64().unwrap_or(0);
        let unknown = v["s2c"]["unknown"].as_u64().unwrap_or(0);
        let gaps = v["gaps"].as_u64().unwrap_or(0);
        if lost > 0 || gaps > 0 || s2c < 99.5 {
            rows.push(vec![
                name,
                format!("{s2c:.1}"),
                lost.to_string(),
                unknown.to_string(),
                gaps.to_string(),
                format!("{c2s:.1}"),
            ]);
        }
    }
    rows.sort_by(|a, b| {
        let av: f64 = a.get(1).and_then(|v| v.parse().ok()).unwrap_or(100.0);
        let bv: f64 = b.get(1).and_then(|v| v.parse().ok()).unwrap_or(100.0);
        av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(TableData { header, rows })
}

fn table_counts(dir: &Path) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    let Ok(rd) = std::fs::read_dir(dir.join("таблицы")) else {
        return out;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".csv") {
            continue;
        }
        if let Ok((_, rows)) = crate::read_csv(&entry.path()) {
            out.insert(name, rows.len());
        }
    }
    out
}

/// Сравнение двух записей по числу строк в таблицах.
pub fn compare_sessions(a: &str, b: &str) -> Result<TableData, String> {
    let a_dir = PathBuf::from(a);
    let b_dir = PathBuf::from(b);
    if !a_dir.is_dir() {
        return Err(format!("нет записи {}", a_dir.display()));
    }
    if !b_dir.is_dir() {
        return Err(format!("нет записи {}", b_dir.display()));
    }
    let ca = table_counts(&a_dir);
    let cb = table_counts(&b_dir);
    let mut names: BTreeSet<String> = BTreeSet::new();
    names.extend(ca.keys().cloned());
    names.extend(cb.keys().cloned());
    let header = vec![
        "таблица".into(),
        a_dir.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        b_dir.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        "разница".into(),
    ];
    let rows = names
        .into_iter()
        .map(|name| {
            let av = ca.get(&name).copied().unwrap_or(0);
            let bv = cb.get(&name).copied().unwrap_or(0);
            vec![
                name,
                av.to_string(),
                bv.to_string(),
                format!("{:+}", bv as i64 - av as i64),
            ]
        })
        .collect();
    Ok(TableData { header, rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fts5_available() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE VIRTUAL TABLE t USING fts5(x); INSERT INTO t(x) VALUES('привет мир');")
            .unwrap();
        let n: i64 = c
            .query_row("SELECT count(*) FROM t WHERE t MATCH 'привет'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn recording_name_gives_start_time() {
        let a = parse_rec_name("06-12-2026 20-17").unwrap();
        let b = parse_rec_name("2026-12-06_20-17-10").unwrap();
        assert_eq!((a.0, a.1, a.2, a.3, a.4), (b.0, b.1, b.2, b.3, b.4));
        assert_eq!(a.5, 0);
        assert_eq!(b.5, 10);
        // Имя помощника после времени не мешает разобрать дату.
        let c = parse_rec_name("06-12-2026 20-17 Ник").unwrap();
        assert_eq!((c.0, c.1, c.2, c.3, c.4), (2026, 12, 6, 20, 17));
        // 06.12.2026 20:17:10 МСК = 17:17:10 UTC
        assert_eq!(msk_epoch(b), 1_796_577_430);
        assert_eq!(parse_rec_name("мусор"), None);
    }

    #[test]
    fn parser_bump_does_not_reingest_unchanged_sessions() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-ingest-ver-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.connection()
            .execute(
                "INSERT INTO sessions(id,path,modified,parser_version) VALUES(1,'/rec',123,'pw-warden-parse 9.9 / store 5')",
                [],
            )
            .unwrap();
        assert!(db.session_is_current("/rec", 123));
        assert!(!db.session_is_current("/rec", 124));
        db.connection()
            .execute("UPDATE sessions SET parser_version='pw-warden-parse 9.9 / store 4'", [])
            .unwrap();
        assert!(!db.session_is_current("/rec", 123));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrations_apply_once() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE sessions (id INTEGER PRIMARY KEY, path TEXT);
             CREATE TABLE character_names (character_id INTEGER, nickname TEXT);
             CREATE TABLE guild_membership (character_id INTEGER, guild_id INTEGER);
             CREATE TABLE card_items (session_id INTEGER, character_id INTEGER, slot INTEGER,
                                      item_id INTEGER, durability INTEGER, max_durability INTEGER);
             PRAGMA user_version = 1;",
        )
        .unwrap();
        migrate(&c, 1).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        for (t, col) in [
            ("sessions", "started_at"),
            ("character_names", "first_seen"),
            ("character_names", "last_seen"),
            ("guild_membership", "seen_at"),
        ] {
            let n: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name=?2",
                    params![t, col],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "нет {t}.{col}");
        }
        // Повторный запуск ничего не ломает.
        migrate(&c, v).unwrap();
    }

    fn rebuild_fingerprint(db: &Db) -> Vec<(String, i64)> {
        let mut out = Vec::new();
        for (name, sql) in [
            ("characters", "SELECT count(*) FROM characters"),
            ("character_ids", "SELECT coalesce(sum(id),0) FROM characters"),
            (
                "character_names",
                "SELECT count(*) FROM character_names",
            ),
            ("character_names_len", "SELECT coalesce(sum(length(nickname)),0) FROM character_names"),
            ("guilds", "SELECT count(*) FROM guilds"),
            ("guild_ids", "SELECT coalesce(sum(id),0) FROM guilds"),
            ("chat", "SELECT count(*) FROM chat_messages"),
            ("damage", "SELECT count(*) FROM damage_hits"),
            ("positions", "SELECT count(*) FROM positions"),
            ("structures", "SELECT count(*) FROM structures"),
            ("structure_attacks", "SELECT count(*) FROM structure_attacks"),
            ("structure_hp", "SELECT count(*) FROM structure_hp"),
            ("structure_targets", "SELECT count(*) FROM structure_targets"),
            ("machine_binds", "SELECT count(*) FROM machine_binds"),
            ("machine_controls", "SELECT count(*) FROM machine_controls"),
            ("observations", "SELECT count(*) FROM observations"),
            ("membership", "SELECT count(*) FROM guild_membership"),
            ("membership_seen", "SELECT coalesce(sum(length(seen_at)),0) FROM guild_membership"),
            ("classes", "SELECT count(*) FROM character_classes"),
            ("class_seen", "SELECT coalesce(sum(length(first_seen)),0) FROM character_classes"),
            ("names_first", "SELECT coalesce(sum(length(first_seen)),0) FROM character_names"),
            ("names_last", "SELECT coalesce(sum(length(last_seen)),0) FROM character_names"),
            ("started", "SELECT coalesce(sum(started_at),0) FROM sessions"),
            ("manual", "SELECT count(*) FROM manual_overrides"),
            ("hidden", "SELECT count(*) FROM hidden_entities"),
        ] {
            let n: i64 = db.conn.query_row(sql, [], |r| r.get(0)).unwrap();
            out.push((name.to_string(), n));
        }
        out
    }

    #[test]
    fn rebuild_works_on_real_copy() {
        let Ok(path) = std::env::var("PW_REAL_DB") else {
            return;
        };
        let mut db = Db::open_at(Path::new(&path)).unwrap();
        db.rebuild_without_excluded().unwrap();
        let s = db.stats().unwrap();
        println!(
            "rebuild: sessions={} characters={} guilds={} chat={}",
            s.sessions, s.characters, s.guilds, s.chat
        );
        assert!(s.characters > 0);
        assert!(s.guilds > 0);
        assert!(s.sessions > 0);

        // Повторная пересборка не должна менять содержимое.
        let before = rebuild_fingerprint(&db);
        db.rebuild_without_excluded().unwrap();
        let after = rebuild_fingerprint(&db);
        assert_eq!(before, after, "пересборка не идемпотентна");
    }

    #[test]
    fn remove_sessions_drops_session_data() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-remove-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let mut db = Db::open_at(&dir.join("test.db")).unwrap();
        db.conn
            .execute(
                "INSERT INTO sessions(id,path,name) VALUES (1,'/a','a'),(2,'/b','b')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO chat_messages(session_id,text) VALUES (1,'привет'),(2,'пока')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO guild_membership(character_id,guild_id,session_id) VALUES (1,1,1),(2,2,2)",
                [],
            )
            .unwrap();
        assert_eq!(db.remove_sessions(&["/a".to_string()]).unwrap(), 1);
        let count = |sql: &str| -> i64 { db.conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT count(*) FROM sessions"), 1);
        assert_eq!(count("SELECT count(*) FROM chat_messages"), 1);
        assert_eq!(count("SELECT count(*) FROM guild_membership"), 1);
        assert_eq!(count("SELECT count(*) FROM chat_fts WHERE chat_fts MATCH 'пока'"), 1);
        assert_eq!(count("SELECT count(*) FROM chat_fts WHERE chat_fts MATCH 'привет'"), 0);
    }

    #[test]
    fn card_items_reach_character() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-equip-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.conn
            .execute(
                "INSERT INTO sessions(id,path,name,started_at) VALUES
                 (1,'/a','старая',100),(2,'/b','новая',200)",
                [],
            )
            .unwrap();
        db.conn
            .execute("INSERT INTO characters(id,nickname) VALUES(7,'Тест')", [])
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO catalog_items(section,id,name) VALUES(36,68156,'Камень гор')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO card_items(session_id,character_id,slot,item_id,durability,max_durability,stones) VALUES
                 (1,7,2,111,10,20,''),
                 (2,7,3,222,30,40,''),
                 (2,7,2,333,50,60,'68156')",
                [],
            )
            .unwrap();
        let chars = db.characters().unwrap();
        let c = chars.iter().find(|c| c.id == 7).unwrap();
        assert_eq!(c.equipment.len(), 2, "берётся только последняя запись");
        assert_eq!(c.equipment[0].slot, 2);
        assert_eq!(c.equipment[0].item, 333);
        assert_eq!(c.equipment[1].slot, 3);
        assert_eq!(c.equipment[0].session, "новая");
        assert_eq!(c.equipment[0].stones.len(), 1);
        assert_eq!(c.equipment[0].stones[0].id, 68156);
        assert_eq!(c.equipment[0].stones[0].name, "Камень гор");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn compare_new_finds_objects_and_changes() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-cmp-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.conn
            .execute(
                "INSERT INTO sessions(id,path,started_at) VALUES
                 (1,'/a',100),(2,'/b',1796577430)",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO characters(id,nickname) VALUES(1,'Старый'),(2,'Новый')",
                [],
            )
            .unwrap();
        db.conn
            .execute("INSERT INTO guilds(id,name) VALUES(5,'Клан')", [])
            .unwrap();
        let obs = |sid: i64, entity: &str, key: &str, field: &str, value: &str| {
            db.conn
                .execute(
                    "INSERT INTO observations(session_id,parser,entity,entity_key,field,value)
                     VALUES(?1,'test',?2,?3,?4,?5)",
                    params![sid, entity, key, field, value],
                )
                .unwrap();
        };
        obs(1, "character", "1", "Никнейм", "Старый");
        obs(1, "character", "1", "Доблесть", "10");
        obs(2, "character", "1", "Никнейм", "Старый");
        obs(2, "character", "1", "Доблесть", "20");
        obs(2, "character", "2", "Никнейм", "Новый");
        obs(2, "guild", "5", "Название", "Клан");

        let t = db.compare_new("/a", "/b").unwrap();
        assert_eq!(t.header.len(), 8);
        assert!(
            t.rows.iter().any(|r| r[0] == "Персонаж" && r[2] == "2"),
            "нет нового персонажа: {:?}",
            t.rows
        );
        assert!(
            t.rows.iter().any(|r| r[0] == "Гильдия" && r[2] == "5"),
            "нет новой гильдии: {:?}",
            t.rows
        );
        assert!(
            t.rows
                .iter()
                .any(|r| r[0] == "Персонаж" && r[2] == "1" && r[4] == "Доблесть" && r[5] == "10" && r[6] == "20"),
            "нет изменения доблести: {:?}",
            t.rows
        );
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_imported_keeps_manual_and_hidden() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-clear-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.db");
        let db = Db::open_at(&path).unwrap();
        db.conn
            .execute("INSERT INTO characters(id,nickname) VALUES(1,'Тест')", [])
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO manual_overrides(entity,entity_id,field,value,updated_at)
                 VALUES('character',1,'nickname','Правка','')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO hidden_entities(entity,entity_id,excluded_at)
                 VALUES('character',1,'')",
                [],
            )
            .unwrap();

        db.clear_imported().unwrap();

        let count = |sql: &str| -> i64 { db.conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM characters"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM manual_overrides"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM hidden_entities"), 1);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_hidden_entity_removes_forever() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-delhidden-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.conn
            .execute(
                "INSERT INTO characters(id,nickname) VALUES(1,'Тест'),(2,'Другой')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO guilds(id,name) VALUES(10,'Гильдия')",
                [],
            )
            .unwrap();
        db.hide_entity("character", 1).unwrap();
        db.hide_entity("guild", 10).unwrap();
        db.delete_hidden_entity("merit_character", 1).unwrap();
        db.delete_hidden_entity("guild", 10).unwrap();
        assert!(db.characters().unwrap().iter().all(|c| c.id != 1));
        assert!(db.guilds().unwrap().is_empty());
        assert!(db.hidden().unwrap().rows.is_empty());
        // После пересборки/повторного импорта удалённые не возвращаются.
        db.conn
            .execute("INSERT INTO characters(id,nickname) VALUES(1,'Тест')", [])
            .unwrap();
        db.conn
            .execute("INSERT INTO guilds(id,name) VALUES(10,'Гильдия')", [])
            .unwrap();
        assert!(db.characters().unwrap().iter().all(|c| c.id != 1));
        assert!(db.guilds().unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merit_hides_only_merit_rows() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-merit-{}-{}",
            std::process::id(),
            now_iso()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.conn
            .execute("INSERT INTO sessions(id,path,started_at) VALUES(1,'/a',100)", [])
            .unwrap();
        db.conn
            .execute("INSERT INTO characters(id,nickname) VALUES(1,'A'),(2,'B')", [])
            .unwrap();
        db.conn
            .execute("INSERT INTO guilds(id,name,unity) VALUES(10,'G1',5),(20,'G2',7)", [])
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO clan_members(session_id,character_id,nickname,merit)
                 VALUES(1,1,'A','10'),(1,2,'B','20')",
                [],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO observations(session_id,parser,entity,entity_key,field,value)
                 VALUES(1,'tables.guilds','guild','10','Рейтинг единства','100'),
                       (1,'tables.guilds','guild','20','Рейтинг единства','200')",
                [],
            )
            .unwrap();

        db.hide_entity("merit_character", 1).unwrap();
        db.hide_entity("merit_guild", 10).unwrap();

        let merit_ids: Vec<u32> = db.merit_points().unwrap().into_iter().map(|p| p.0).collect();
        let unity_ids: Vec<u32> = db.unity_points().unwrap().into_iter().map(|p| p.0).collect();
        assert_eq!(merit_ids, vec![2]);
        assert_eq!(unity_ids, vec![20]);
        assert_eq!(db.characters().unwrap().len(), 2);
        assert_eq!(db.guilds().unwrap().len(), 2);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifest_clock_overrides_session_start() {
        let dir = std::env::temp_dir().join(format!("pw-manifest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("session_start.txt"), "1000").unwrap();
        std::fs::write(
            dir.join("манифест.json"),
            r#"{"schema":1,"started_at":1000,"clock":{"system":1000.4,"true":1002.9,"offset":2.5}}"#,
        )
        .unwrap();
        assert_eq!(recording_started_at(&dir, "x"), 1003);
        std::fs::remove_file(dir.join("манифест.json")).unwrap();
        assert_eq!(recording_started_at(&dir, "x"), 1000);
        let _ = std::fs::remove_dir_all(&dir);
    }
}