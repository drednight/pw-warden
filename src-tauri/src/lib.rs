//! Rust-ядро PW Warden: читает данные записей и базы PWtool.
//!
//! Интерфейс на TypeScript вызывает эти команды через Tauri. Тяжёлый разбор
//! протокола сюда переносится постепенно из проекта PWtool.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::io::BufWriter;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use serde::Serialize;
use tauri::Manager;

/// Где лежат данные PWtool. Путь можно переопределить переменной PW_DATA.
fn data_root() -> PathBuf {
    std::env::var_os("PW_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Projects\Клан-доблесть\PW-Tool\PWtool"))
}

/// Корень проекта PW Warden: рядом лежит папка своих записей «Запись».
fn app_root() -> PathBuf {
    std::env::var_os("PW_APP")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."))
        })
}

/// Папка новых записей в корне проекта.
fn recordings_root() -> PathBuf {
    std::env::var_os("PW_RECORDINGS")
        .map(PathBuf::from)
        .unwrap_or_else(|| app_root().join("Запись"))
}

/// Откуда читаются записи: своя папка проекта и старая папка PWtool.
fn recording_roots() -> Vec<PathBuf> {
    let mut roots = vec![recordings_root()];
    let legacy = data_root().join("Записи");
    if legacy != roots[0] {
        roots.push(legacy);
    }
    roots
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
    size: u64,
    decoded: bool,
    tables: Vec<String>,
    has_chat: bool,
}

#[derive(Serialize)]
pub struct TableData {
    header: Vec<String>,
    rows: Vec<Vec<String>>,
}

#[derive(Serialize, Default)]
pub struct Character {
    id: u32,
    nick: String,
    cls: String,
    guild: String,
    guild_id: u32,
    level: String,
    post: String,
    merit: String,
    /// Другие ники этого же ID, встреченные в записях.
    prev_nicks: Vec<String>,
    /// Гильдии, в которых персонаж встречался (ID и название).
    clan_history: Vec<String>,
}

#[derive(Serialize)]
pub struct Guild {
    id: u32,
    name: String,
    members: u32,
    unity: u32,
    rank: u32,
    master: u32,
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

/// Все записи в папках «Запись» и PWtool\Записи, свежие сверху.
#[tauri::command]
fn recordings() -> Result<Vec<Recording>, String> {
    let mut out = Vec::new();
    for root in recording_roots() {
        let Ok(rd) = std::fs::read_dir(&root) else {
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
            if name.starts_with('_') {
                continue;
            }
            let mut tables: Vec<String> = std::fs::read_dir(path.join("таблицы"))
                .map(|rd| {
                    rd.flatten()
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .filter(|n| n.ends_with(".csv"))
                        .collect()
                })
                .unwrap_or_default();
            tables.sort();
            let decoded = path.join("s2c.bin").exists() || !tables.is_empty();
            let has_chat = path.join("чат_весь.csv").exists();
            out.push(Recording {
                name,
                path: path.display().to_string(),
                size: dir_size(&path),
                decoded,
                tables,
                has_chat,
            });
        }
    }
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out.dedup_by(|a, b| a.path == b.path);
    Ok(out)
}

/// Безопасное имя файла внутри папки: без переходов вверх по пути.
fn safe_name(name: &str) -> Result<(), String> {
    if name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err(format!("недопустимое имя файла: {name}"));
    }
    Ok(())
}

/// Таблица `таблицы\<name>` из записи (session — имя или полный путь).
#[tauri::command]
fn table(session: String, name: String) -> Result<TableData, String> {
    safe_name(&name)?;
    let path = resolve_session(&session)?.join("таблицы").join(name);
    let (header, rows) = read_csv(&path)?;
    Ok(TableData { header, rows })
}

/// Чат записи (`чат_весь.csv`, session — имя или полный путь).
#[tauri::command]
fn chat(session: String) -> Result<TableData, String> {
    let path = resolve_session(&session)?.join("чат_весь.csv");
    let (header, rows) = read_csv(&path)?;
    Ok(TableData { header, rows })
}

/// Перезаписать таблицу записи (ручное редактирование и удаление строк).
#[tauri::command]
fn save_table(session: String, name: String, header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    safe_name(&name)?;
    let dir = resolve_session(&session)?.join("таблицы");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    write_csv(&dir.join(name), &header, &rows)
}

/// Перезаписать чат записи (`чат_весь.csv`).
#[tauri::command]
fn save_chat(session: String, header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    let dir = resolve_session(&session)?;
    write_csv(&dir.join("чат_весь.csv"), &header, &rows)
}

/// Колонка CSV по имени заголовка.
fn col(header: &[String], name: &str) -> Option<usize> {
    header.iter().position(|h| h == name)
}

/// Значение ячейки по номеру колонки (пустая строка, если её нет).
fn get(row: &[String], i: Option<usize>) -> String {
    i.and_then(|i| row.get(i)).cloned().unwrap_or_default()
}

/// Слить поля персонажа: свежее перекрывает старое, старые ники и кланы копятся.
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
/// Приоритет полей: role_faction (4817) > clan (4503) > entities (92/108),
/// база PWtool даёт начальные значения. Так устаревшая надпись из состава
/// клана не затирает свежие данные.
#[tauri::command]
fn characters() -> Result<Vec<Character>, String> {
    let root = data_root();
    let mut guild_names: BTreeMap<u32, String> = BTreeMap::new();
    let mut chars: BTreeMap<u32, Character> = BTreeMap::new();
    let mut prev_nicks: BTreeMap<u32, BTreeSet<String>> = BTreeMap::new();
    let mut clan_seen: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();

    if let Ok((header, rows)) = read_csv(&root.join("База").join("персонажи.csv")) {
        for r in rows {
            let Ok(id) = get(&r, col(&header, "id")).parse() else { continue };
            merge(&mut chars, &mut prev_nicks, &mut clan_seen, Character {
                id,
                nick: get(&r, col(&header, "Никнейм")),
                cls: get(&r, col(&header, "Класс")),
                guild: get(&r, col(&header, "Клан")),
                guild_id: get(&r, col(&header, "ID клана")).parse().unwrap_or(0),
                level: get(&r, col(&header, "Уровень")),
                post: get(&r, col(&header, "Должность")),
                merit: get(&r, col(&header, "Доблесть")),
                ..Default::default()
            });
        }
    }
    if let Ok((header, rows)) = read_csv(&root.join("База").join("гильдии.csv")) {
        for r in rows {
            let Ok(id) = get(&r, col(&header, "id")).parse() else { continue };
            guild_names.insert(id, get(&r, col(&header, "Название")));
        }
    }

    let Ok(rd) = std::fs::read_dir(root.join("Записи")) else {
        return Ok(chars.into_values().collect());
    };
    let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort();
    for dir in dirs {
        let tables = dir.join("таблицы");
        if let Ok((header, rows)) = read_csv(&tables.join("guilds.csv")) {
            let (gi, ni) = (col(&header, "ID"), col(&header, "Название"));
            for r in rows {
                if let Ok(id) = get(&r, gi).parse() {
                    guild_names.entry(id).or_insert_with(|| get(&r, ni));
                }
            }
        }
        if let Ok((header, rows)) = read_csv(&tables.join("entities.csv")) {
            let (id, nick) = (col(&header, "id"), col(&header, "Никнейм"));
            for r in rows {
                if let Ok(cid) = get(&r, id).parse() {
                    merge(&mut chars, &mut prev_nicks, &mut clan_seen,
                        Character { id: cid, nick: get(&r, nick), ..Default::default() });
                }
            }
        }
        if let Ok((header, rows)) = read_csv(&tables.join("clan.csv")) {
            for r in rows {
                let Ok(cid) = get(&r, col(&header, "id")).parse() else { continue };
                merge(&mut chars, &mut prev_nicks, &mut clan_seen, Character {
                    id: cid,
                    nick: get(&r, col(&header, "Никнейм")),
                    cls: get(&r, col(&header, "Класс")),
                    level: get(&r, col(&header, "Уровень")),
                    post: get(&r, col(&header, "Должность")),
                    merit: get(&r, col(&header, "Доблесть")),
                    ..Default::default()
                });
            }
        }
        if let Ok((header, rows)) = read_csv(&tables.join("role_faction.csv")) {
            for r in rows {
                let Ok(cid) = get(&r, col(&header, "id")).parse() else { continue };
                merge(&mut chars, &mut prev_nicks, &mut clan_seen, Character {
                    id: cid,
                    nick: get(&r, col(&header, "Никнейм")),
                    cls: get(&r, col(&header, "Класс")),
                    guild_id: get(&r, col(&header, "Клан")).parse().unwrap_or(0),
                    post: get(&r, col(&header, "Должность")),
                    ..Default::default()
                });
            }
        }
    }

    // Ручные правки и удаления из базы применяются поверх всех записей.
    if let Ok((header, rows)) = read_csv(&root.join("База").join("правки.csv")) {
        for r in rows {
            let Ok(id) = get(&r, col(&header, "id")).parse() else { continue };
            merge(&mut chars, &mut prev_nicks, &mut clan_seen, Character {
                id,
                nick: get(&r, col(&header, "Никнейм")),
                cls: get(&r, col(&header, "Класс")),
                guild: get(&r, col(&header, "Клан")),
                guild_id: get(&r, col(&header, "ID клана")).parse().unwrap_or(0),
                level: get(&r, col(&header, "Уровень")),
                post: get(&r, col(&header, "Должность")),
                ..Default::default()
            });
        }
    }
    let mut hidden: BTreeSet<u32> = BTreeSet::new();
    if let Ok((_, rows)) = read_csv(&root.join("База").join("удалённые.csv")) {
        for r in rows {
            if let Some(id) = r.first().and_then(|v| v.parse().ok()) {
                hidden.insert(id);
            }
        }
    }

    for c in chars.values_mut() {
        if c.guild.is_empty() && c.guild_id != 0 {
            if let Some(n) = guild_names.get(&c.guild_id) {
                c.guild = n.clone();
            }
        }
        if c.guild_id != 0 {
            clan_seen.entry(c.id).or_default().insert(c.guild_id);
        }
        c.prev_nicks = prev_nicks
            .get(&c.id)
            .map(|s| s.iter().filter(|n| **n != c.nick).cloned().collect())
            .unwrap_or_default();
        c.clan_history = clan_seen
            .get(&c.id)
            .map(|s| {
                s.iter()
                    .map(|id| match guild_names.get(id) {
                        Some(n) => format!("{} ({})", n, id),
                        None => id.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
    }
    chars.retain(|_, c| !hidden.contains(&c.id));
    Ok(chars.into_values().collect())
}

/// Гильдии из базы и всех записей, слитые по ID.
#[tauri::command]
fn guilds() -> Result<Vec<Guild>, String> {
    let root = data_root();
    let mut map: BTreeMap<u32, Guild> = BTreeMap::new();
    let mut sources: Vec<PathBuf> = vec![root.join("База").join("гильдии.csv")];
    for dir in recording_roots().into_iter().flat_map(|r| {
        std::fs::read_dir(r)
            .map(|rd| rd.flatten().map(|d| d.path()).collect::<Vec<_>>())
            .unwrap_or_default()
    }) {
        let p = dir.join("таблицы").join("guilds.csv");
        if p.exists() {
            sources.push(p);
        }
    }
    for path in sources {
        let Ok((header, rows)) = read_csv(&path) else { continue };
        let col = |n: &str| header.iter().position(|h| h == n);
        let (id, name) = (col("ID").or_else(|| col("id")), col("Название"));
        let (members, unity) = (col("Участников"), col("Рейтинг единства").or_else(|| col("Фонд")));
        let (rank, master) = (col("Ранг"), col("Мастер"));
        for r in rows {
            let Some(id) = id.and_then(|i| r.get(i)).and_then(|v| v.parse().ok()) else { continue };
            let g = |i: Option<usize>| i.and_then(|i| r.get(i)).cloned().unwrap_or_default();
            let e = map.entry(id).or_insert(Guild { id, name: String::new(), members: 0, unity: 0, rank: 0, master: 0 });
            if e.name.is_empty() { e.name = g(name); }
            let m: u32 = g(members).parse().unwrap_or(0);
            if m > 0 { e.members = m; }
            let u: u32 = g(unity).parse().unwrap_or(0);
            if u > 0 { e.unity = u; }
            let rk: u32 = g(rank).parse().unwrap_or(0);
            if rk > 0 { e.rank = rk; }
            let ms: u32 = g(master).parse().unwrap_or(0);
            if ms > 0 { e.master = ms; }
        }
    }
    if let Ok((header, rows)) = read_csv(&root.join("База").join("гильдии_правки.csv")) {
        for r in rows {
            let Ok(id) = get(&r, col(&header, "id")).parse() else { continue };
            let e = map.entry(id).or_insert(Guild { id, name: String::new(), members: 0, unity: 0, rank: 0, master: 0 });
            let name = get(&r, col(&header, "Название"));
            if !name.is_empty() { e.name = name; }
            let m: u32 = get(&r, col(&header, "Участников")).parse().unwrap_or(0);
            if m > 0 { e.members = m; }
            let ms: u32 = get(&r, col(&header, "Мастер")).parse().unwrap_or(0);
            if ms > 0 { e.master = ms; }
        }
    }
    if let Ok((_, rows)) = read_csv(&root.join("База").join("гильдии_удалённые.csv")) {
        for r in rows {
            if let Some(id) = r.first().and_then(|v| v.parse().ok()) {
                map.remove(&id);
            }
        }
    }
    Ok(map.into_values().collect())
}

/// Сохранить ручную правку персонажа (поверх всех записей).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn character_save(
    id: u32,
    nick: String,
    cls: String,
    guild: String,
    guild_id: u32,
    level: String,
    post: String,
) -> Result<(), String> {
    let path = data_root().join("База").join("правки.csv");
    let header = vec![
        "id".to_string(), "Никнейм".into(), "Класс".into(), "Клан".into(),
        "ID клана".into(), "Уровень".into(), "Должность".into(),
    ];
    let mut rows = read_csv(&path).map(|(_, r)| r).unwrap_or_default();
    rows.retain(|r| r.first().map(|v| v != &id.to_string()).unwrap_or(true));
    rows.push(vec![
        id.to_string(), nick, cls, guild, guild_id.to_string(), level, post,
    ]);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    write_csv(&path, &header, &rows)
}

/// Скрыть персонажа из базы (запись остаётся в CSV и восстанавливается вручную).
#[tauri::command]
fn character_delete(id: u32) -> Result<(), String> {
    let path = data_root().join("База").join("удалённые.csv");
    let mut ids: BTreeSet<u32> = read_csv(&path)
        .map(|(_, rows)| rows.iter().filter_map(|r| r.first()?.parse().ok()).collect())
        .unwrap_or_default();
    if !ids.insert(id) {
        return Ok(());
    }
    let rows: Vec<Vec<String>> = ids.iter().map(|i| vec![i.to_string()]).collect();
    write_csv(&path, &["id".to_string()], &rows)
}

/// Сохранить ручную правку гильдии.
#[tauri::command]
fn guild_save(id: u32, name: String, members: u32, master: u32) -> Result<(), String> {
    let path = data_root().join("База").join("гильдии_правки.csv");
    let header = vec!["id".to_string(), "Название".into(), "Участников".into(), "Мастер".into()];
    let mut rows = read_csv(&path).map(|(_, r)| r).unwrap_or_default();
    rows.retain(|r| r.first().map(|v| v != &id.to_string()).unwrap_or(true));
    rows.push(vec![id.to_string(), name, members.to_string(), master.to_string()]);
    write_csv(&path, &header, &rows)
}

/// Скрыть гильдию из базы.
#[tauri::command]
fn guild_delete(id: u32) -> Result<(), String> {
    let path = data_root().join("База").join("гильдии_удалённые.csv");
    let mut ids: BTreeSet<u32> = read_csv(&path)
        .map(|(_, rows)| rows.iter().filter_map(|r| r.first()?.parse().ok()).collect())
        .unwrap_or_default();
    if !ids.insert(id) {
        return Ok(());
    }
    let rows: Vec<Vec<String>> = ids.iter().map(|i| vec![i.to_string()]).collect();
    write_csv(&path, &["id".to_string()], &rows)
}

/// Удалить запись: папка переезжает в `_Удалённые`, откуда её можно вернуть вручную.
#[tauri::command]
fn delete_recording(path: String) -> Result<String, String> {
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
    Ok(dst.display().to_string())
}

/// Стандартная папка записей (в корне проекта).
#[tauri::command]
fn default_capture_dir() -> String {
    recordings_root().display().to_string()
}

/// Путь к clan.csv самой свежей записи, где он есть.
fn latest_clan_path() -> Option<PathBuf> {
    for rec in recordings().ok()? {
        let path = Path::new(&rec.path).join("таблицы").join("clan.csv");
        if path.exists() {
            return Some(path);
        }
    }
    None
}

/// Список клана из последней записи (таблица clan.csv).
#[tauri::command]
fn my_clan() -> Result<TableData, String> {
    let path = latest_clan_path().ok_or_else(|| "в записях нет таблицы clan.csv".to_string())?;
    let (header, rows) = read_csv(&path)?;
    Ok(TableData { header, rows })
}

/// Перезаписать список клана последней записи.
#[tauri::command]
fn my_clan_save(header: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    let path = latest_clan_path().ok_or_else(|| "в записях нет таблицы clan.csv".to_string())?;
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
fn read_csv(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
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
fn write_csv(path: &Path, header: &[String], rows: &[Vec<String>]) -> Result<(), String> {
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
struct CaptureHandle {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    writer: Arc<Mutex<pwcap::pcapio::PcapWriter<BufWriter<std::fs::File>>>>,
}

/// Общее состояние записи: одновременно идёт не более одной.
struct CaptureState(Mutex<Option<CaptureHandle>>);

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

/// Гражданская дата из числа дней с 1970-01-01 (алгоритм Хиннанта).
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
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("запись уже идёт".into());
    }
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Каждый запуск записи — отдельная папка с датой и временем по Москве.
    let dir = dir.join(msk_stamp());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let pcap = dir.join("запись.pcap");
    // linktype RAW (101): raw-сокет отдаёт IP-пакеты без Ethernet-заголовка.
    let writer = pwcap::pcapio::PcapWriter::create(&pcap.display().to_string(), 101)
        .map_err(|e| e.to_string())?;
    let writer = Arc::new(Mutex::new(writer));
    let stop = Arc::new(AtomicBool::new(false));
    let targets: Vec<[u8; 4]> = if ips.is_empty() {
        pwcap::capture::local_ipv4s()
    } else {
        ips.iter().filter_map(|s| parse_ipv4(s)).collect()
    };
    if targets.is_empty() {
        return Err("не найдено ни одного IPv4-адреса".into());
    }
    let mut threads = Vec::new();
    for ip in targets {
        let writer = writer.clone();
        let stop = stop.clone();
        threads.push(std::thread::spawn(move || {
            let Ok(mut cap) = pwcap::capture::RawCapture::open(ip) else {
                return;
            };
            let mut buf = vec![0u8; 65536];
            while !stop.load(Ordering::SeqCst) {
                match cap.recv(&mut buf) {
                    Ok(Some(n)) => {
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
    });
    Ok(pcap.display().to_string())
}

/// Остановить запись и дождаться, пока pcap допишется целиком.
#[tauri::command]
fn stop_capture(state: tauri::State<CaptureState>) -> Result<(), String> {
    let handle = {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.take()
    };
    if let Some(h) = handle {
        h.stop.store(true, Ordering::SeqCst);
        for t in h.threads {
            let _ = t.join();
        }
        if let Ok(mut w) = h.writer.lock() {
            let _ = w.flush();
        }
    }
    Ok(())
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

    fn next(&mut self) -> std::io::Result<Option<(f64, Vec<u8>)>> {
        match self {
            PcapInput::Pcap(r) => r.next_packet(),
            PcapInput::Ng(r) => r.next_packet(),
        }
    }
}

/// Приёмник движка: пишет расшифрованные потоки файлами в папку.
struct StreamSink {
    dir: PathBuf,
    files: BTreeMap<String, std::fs::File>,
    packets: Arc<Mutex<u64>>,
}

impl pwcap::Sink for StreamSink {
    fn on_stream(&mut self, _conn: &pwcap::ConnKey, name: &str, data: &[u8]) {
        use std::io::Write;
        if !self.files.contains_key(name) {
            let _ = std::fs::create_dir_all(&self.dir);
            if let Ok(f) = std::fs::File::create(self.dir.join(format!("{name}.bin"))) {
                self.files.insert(name.to_string(), f);
            }
        }
        if let Some(f) = self.files.get_mut(name) {
            let _ = f.write_all(data);
        }
    }

    fn on_packet(&mut self, _conn: &pwcap::ConnKey, _pkt: &pwcap::Packet) {
        if let Ok(mut n) = self.packets.lock() {
            *n += 1;
        }
    }
}

/// Расшифровать pcap/pcapng собственным движком.
///
/// Результат: `<out>/c2s.bin`, `<out>/s2c.bin` (и открытые части, если были).
#[tauri::command]
fn decode_pcap(path: String, out_dir: Option<String>) -> Result<String, String> {
    let out = out_dir
        .map(PathBuf::from)
        .or_else(|| Path::new(&path).parent().map(|p| p.to_path_buf()))
        .ok_or_else(|| "не удалось определить папку результата".to_string())?;
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let keys = data_root().join("Ключи").join("keys.txt");
    let store = pwcap::KeyStore::new(Some(&keys.display().to_string()));
    let mut engine = pwcap::Engine::new(Some(store), 29000);
    let packets = Arc::new(Mutex::new(0u64));
    engine.add_sink(Box::new(StreamSink {
        dir: out.clone(),
        files: BTreeMap::new(),
        packets: packets.clone(),
    }));
    let mut rd = PcapInput::open(&path)?;
    let linktype = rd.linktype();
    let mut frames = 0u64;
    while let Some((ts, data)) = rd.next().map_err(|e| e.to_string())? {
        frames += 1;
        if let Some(seg) = pwcap::net::parse_frame(&data, linktype, ts) {
            engine.feed_segment(&seg);
            engine.poll();
        }
    }
    engine.close();
    let n = packets.lock().map(|n| *n).unwrap_or(0);
    Ok(format!(
        "расшифровано: {frames} кадров, {n} пакетов; результат в {}",
        out.display()
    ))
}

/// Реплики игрока с указанным ником из чатов всех записей.
#[tauri::command]
fn player_lines(nick: String) -> Result<TableData, String> {
    let mut header: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for rec in recordings()? {
        let dir = PathBuf::from(&rec.path);
        let Ok((h, rs)) = read_csv(&dir.join("чат_весь.csv")) else { continue };
        if header.is_empty() {
            header = h.clone();
        }
        let Some(ai) = h.iter().position(|x| x == "автор") else { continue };
        for r in rs {
            if r.get(ai).map(|a| !nick.is_empty() && a.eq_ignore_ascii_case(&nick)).unwrap_or(false) {
                rows.push(r);
            }
        }
    }
    Ok(TableData { header, rows })
}

/// Импортировать ключи из файла в локальный keys.txt (старые записи не удаляются).
#[tauri::command]
fn import_keys(path: String) -> Result<String, String> {
    let dst = data_root().join("Ключи").join("keys.txt");
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let src = std::fs::read_to_string(&path)
        .map_err(|e| format!("не удалось прочитать {path}: {e}"))?;
    let mut text = std::fs::read_to_string(&dst).unwrap_or_default();
    let mut known: BTreeSet<String> = text
        .lines()
        .filter_map(|l| l.strip_prefix("conn="))
        .map(|r| r.split('|').next().unwrap_or("").to_string())
        .filter(|k| !k.is_empty())
        .collect();
    let mut added = 0usize;
    for line in src.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(rest) = line.strip_prefix("conn=") else { continue };
        let conn = rest.split('|').next().unwrap_or("").to_string();
        if conn.is_empty() || !known.insert(conn) {
            continue;
        }
        if !text.ends_with('\n') && !text.is_empty() {
            text.push('\n');
        }
        text.push_str(line);
        text.push('\n');
        added += 1;
    }
    std::fs::write(&dst, text).map_err(|e| e.to_string())?;
    Ok(format!("добавлено ключей: {added} → {}", dst.display()))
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
    let keys_path = data_root().join("Ключи").join("keys.txt");
    let store = pwcap::KeyStore::new(Some(&keys_path.display().to_string()));
    if store.entries.is_empty() {
        return Err(format!("нет ключей в {}", keys_path.display()));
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
    let plain: Vec<u8> = stream
        .iter()
        .zip(&ks[skip..])
        .map(|(a, b)| a ^ b)
        .collect();
    let out = Path::new(&dir).join("s2c_восстановленный.bin");
    std::fs::write(&out, &plain).map_err(|e| e.to_string())?;
    Ok(format!(
        "поток {conn}: ключ {} ← {}, сдвиг {skip}, цепочка {chain}; сохранено {} байт в {}",
        pwcap::net::ip_str(entry.conn.client_ip),
        pwcap::net::ip_str(entry.conn.server_ip),
        plain.len(),
        out.display()
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CaptureState(Mutex::new(None)))
        .setup(|app| {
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
                    "quit" => app.exit(0),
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
            recordings, table, chat, characters, guilds, pick_folder, pick_files, start_capture, stop_capture, player_lines, devices, decode_pcap, import_keys, recover_key,
            save_table, delete_recording, default_capture_dir, my_clan,
            save_chat, my_clan_save,
            character_save, character_delete, guild_save, guild_delete
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска PW Warden");
}


#[cfg(test)]
mod tests {
    use super::*;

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
        let recs = recordings().unwrap();
        let chars = characters().unwrap();
        let g = guilds().unwrap();
        let clan = my_clan().unwrap();
        println!(
            "записей {}, персонажей {}, гильдий {}, строк клана {}",
            recs.len(), chars.len(), g.len(), clan.rows.len()
        );
        assert!(!recs.is_empty() && !chars.is_empty() && !g.is_empty());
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
