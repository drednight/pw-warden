//! Пути приложения: свои данные, свои записи и старый PWtool только для импорта.
//!
//! Основное правило: PW Warden пишет только в `Данные` (там же `Данные\Записи`).
//! Папка PWtool (`legacy_root`) используется исключительно на чтение —
//! для одноразового импорта старых записей, ключей и базы.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Корень приложения: рядом с ним лежит папка `Данные`.
///
/// `PW_APP` переопределяет всё. В тестах корень остаётся папкой проекта.
/// Иначе берётся папка запущенного exe: вверх по дереву ищется ближайшая
/// существующая `Данные` (так сборка из `target` находит корень проекта),
/// а если её нет — данные создаются рядом с exe: `<папка exe>\Данные`.
pub fn app_root() -> PathBuf {
    if let Some(path) = std::env::var_os("PW_APP") {
        return PathBuf::from(path);
    }
    let project_root = || {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    };
    if cfg!(test) {
        return project_root();
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let mut cur = Some(dir);
            for _ in 0..5 {
                let Some(p) = cur else { break };
                if p.join("Данные").is_dir() {
                    return p.to_path_buf();
                }
                cur = p.parent();
            }
            // Рядом с exe данных нет: если сборка шла из проекта с готовой
            // папкой «Данные», продолжаем работать с ней, а не создаём
            // пустую копию рядом с установленным приложением.
            let project = project_root();
            if project.join("Данные").is_dir() {
                return project;
            }
            return dir.to_path_buf();
        }
    }
    project_root()
}

/// Своя папка данных: база, ключи, настройки, бэкапы.
///
/// `PW_DATA_DIR` переопределяет путь. По умолчанию — `Данные` в корне проекта.
pub fn data_root() -> PathBuf {
    std::env::var_os("PW_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| app_root().join("Данные"))
}

/// Своя папка записей трафика.
///
/// `PW_RECORDINGS` переопределяет путь. По умолчанию — `Данные\Записи\Мои`.
pub fn recordings_root() -> PathBuf {
    std::env::var_os("PW_RECORDINGS")
        .map(PathBuf::from)
        .unwrap_or_else(|| data_root().join("Записи").join("Мои"))
}

/// Папка для записей, присланных другими игроками.
pub fn incoming_root() -> PathBuf {
    data_root().join("Записи").join("Присланные")
}

/// Старая папка PWtool. Ищется по нескольким местам, но только на чтение.
pub fn legacy_root() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PW_LEGACY_DIR") {
        let p = PathBuf::from(path);
        if p.is_dir() {
            return Some(p);
        }
    }
    let root = app_root();
    let mut candidates = vec![
        root.parent()
            .map(|p| p.join("pw-tool").join("PWtool"))
            .unwrap_or_default(),
        root.parent()
            .map(|p| p.join("PW-Tool").join("PWtool"))
            .unwrap_or_default(),
        root.join("PWtool"),
        PathBuf::from(r"C:\Projects\Клан-доблесть\PW-Tool\PWtool"),
    ];
    candidates.dedup();
    candidates.into_iter().find(|p| p.is_dir())
}

/// Старые записи PWtool.
#[allow(dead_code)]
pub fn legacy_recordings_root() -> Option<PathBuf> {
    legacy_root()
        .map(|p| p.join("Записи"))
        .filter(|p| p.is_dir())
}

/// Все корни записей: свои, плюс старые PWtool для чтения таблиц.
#[allow(dead_code)]
pub fn all_recording_roots() -> Vec<PathBuf> {
    let mut roots = vec![recordings_root()];
    if let Some(legacy) = legacy_recordings_root() {
        if legacy != roots[0] {
            roots.push(legacy);
        }
    }
    roots
}

/// Корни для списка записей в интерфейсе: только свои.
///
/// Старые записи PWtool уже перенесены как pcap; их таблицы читаются через
/// `all_recording_roots`, но в списке они не дублируются.
pub fn recording_roots() -> Vec<PathBuf> {
    let mut roots = vec![recordings_root(), incoming_root()];
    for dir in crate::settings::Settings::load().recording_dirs {
        let p = PathBuf::from(dir);
        if p.is_dir() && !roots.contains(&p) {
            roots.push(p);
        }
    }
    roots
}

/// Свой файл базы SQLite.
pub fn db_path() -> PathBuf {
    data_root().join("pwwarden.db")
}

/// Свой файл ключей.
pub fn keys_path() -> PathBuf {
    data_root().join("ключи").join("keys.txt")
}

/// Старый файл ключей PWtool (только чтение при импорте).
pub fn legacy_keys_path() -> Option<PathBuf> {
    legacy_root()
        .map(|p| p.join("Ключи").join("keys.txt"))
        .filter(|p| p.is_file())
}

/// Своя папка базы и ручных правок (до перехода на SQLite).
pub fn base_dir() -> PathBuf {
    data_root().join("База")
}

/// Свои ручные правки, отдельно от данных записей.
pub fn overrides_dir() -> PathBuf {
    data_root().join("правки")
}

/// Папка настроек.
pub fn settings_dir() -> PathBuf {
    data_root().join("настройки")
}

/// Файл настроек.
pub fn settings_file() -> PathBuf {
    settings_dir().join("settings.json")
}

/// Справочники: ID → имя из elements.data и будущие каталоги.
pub fn references_dir() -> PathBuf {
    data_root().join("справочники")
}

/// Папка бэкапов.
pub fn backups_dir() -> PathBuf {
    data_root().join("бэкапы")
}

/// Папка журналов.
pub fn logs_dir() -> PathBuf {
    data_root().join("журналы")
}

/// Папка миграции/импорта.
pub fn migration_dir() -> PathBuf {
    data_root().join("миграция")
}

/// Записи, исключённые из базы (но оставленные на диске).
pub fn excluded_file() -> PathBuf {
    settings_dir().join("исключённые_записи.txt")
}

pub fn excluded_recordings() -> BTreeSet<String> {
    std::fs::read_to_string(excluded_file())
        .map(|text| {
            text.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Исключить запись из базы или вернуть её обратно.
pub fn set_recording_excluded(path: &str, excluded: bool) -> Result<(), String> {
    let mut paths = excluded_recordings();
    if excluded {
        paths.insert(path.to_string());
    } else {
        paths.remove(path);
    }
    let file = excluded_file();
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = paths.into_iter().collect::<Vec<_>>().join("\r\n");
    std::fs::write(file, format!("{text}\r\n")).map_err(|e| e.to_string())
}

/// Создать основные папки приложения.
pub fn ensure_dirs() -> std::io::Result<()> {
    for dir in [
        data_root(),
        recordings_root(),
        incoming_root(),
        base_dir(),
        overrides_dir(),
        settings_dir(),
        backups_dir(),
        logs_dir(),
        migration_dir(),
        references_dir(),
        keys_path().parent().map(Path::to_path_buf).unwrap_or_default(),
    ] {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(&dir)?;
        }
    }
    Ok(())
}

/// Один раз перенести старые ключи и CSV-базу PWtool в свои папки.
///
/// Ничего не перезаписывает: если свой файл уже есть, он остаётся.
/// Возвращает список скопированных файлов для журнала.
pub fn migrate_legacy_once() -> Vec<String> {
    let mut copied = Vec::new();
    let _ = ensure_dirs();
    let Some(_legacy) = legacy_root() else {
        return copied;
    };

    let key_dst = keys_path();
    if !key_dst.exists() {
        if let Some(src) = legacy_keys_path() {
            if let Some(parent) = key_dst.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if std::fs::copy(&src, &key_dst).is_ok() {
                copied.push(format!("{} -> {}", src.display(), key_dst.display()));
            }
        }
    }

    if !copied.is_empty() {
        let path = migration_dir().join(format!("импорт-{}.txt", timestamp_secs()));
        let text = format!(
            "Одноразовый перенос данных PWtool\n\n{}\n",
            copied.join("\n")
        );
        let _ = std::fs::write(path, text);
    }
    copied
}

fn timestamp_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_root_has_src_tauri() {
        assert!(app_root().join("src-tauri").is_dir(), "{}", app_root().display());
    }

    #[test]
    fn default_recordings_inside_data() {
        assert_eq!(recordings_root(), data_root().join("Записи").join("Мои"));
        assert!(data_root().ends_with("Данные"));
    }
}
