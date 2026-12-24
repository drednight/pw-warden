//! Настройки приложения: пока только «мой ник» и будущие флаги.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Ник игрока: по нему подсвечиваются свои сообщения в чате.
    pub my_nick: String,
    /// Автоматически разбирать запись после остановки.
    pub auto_decode: bool,
    /// Дополнительные папки с записями (например, старый PWtool).
    pub recording_dirs: Vec<String>,
    /// Через сколько секунд стоянки игрок исчезает с карты ГВГ.
    #[serde(default = "default_map_stand_sec")]
    pub map_stand_sec: u32,
    /// Показывать башни и кристаллы на карте ГВГ.
    #[serde(default = "default_true")]
    pub map_towers: bool,
    /// Хранить чат в базе. По умолчанию нет: чат читается из `чат_весь.csv`,
    /// а база остаётся компактной и быстрее.
    #[serde(default)]
    pub store_chat: bool,
    /// Порт приёма записей от Recorder (ZIP по HTTP).
    #[serde(default = "default_ingest_port")]
    pub ingest_port: u16,
    /// Токен приёма: без него сервер не принимает архивы.
    #[serde(default)]
    pub ingest_token: String,
    /// Сервер приёма записей Warden: адрес, админ-токен и приватный age-ключ.
    #[serde(default)]
    pub warden_server_url: String,
    #[serde(default)]
    pub warden_admin_token: String,
    #[serde(default)]
    pub warden_age_key: String,
}

fn default_ingest_port() -> u16 {
    47654
}

fn default_map_stand_sec() -> u32 {
    60
}

fn default_true() -> bool {
    true
}

impl Settings {
    pub fn load() -> Self {
        let path = crate::paths::settings_file();
        let Ok(text) = std::fs::read_to_string(path) else {
            return Settings {
                auto_decode: true,
                map_stand_sec: default_map_stand_sec(),
                map_towers: true,
                ..Default::default()
            };
        };
        serde_json::from_str(&text).unwrap_or_else(|_| Settings {
            auto_decode: true,
            map_stand_sec: default_map_stand_sec(),
            map_towers: true,
            ..Default::default()
        })
    }

    pub fn save(&self) -> Result<(), String> {
        let path = crate::paths::settings_file();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip() {
        let s = Settings {
            my_nick: "Тест".into(),
            auto_decode: true,
            recording_dirs: vec![r"C:\Записи".into()],
            map_stand_sec: 60,
            map_towers: true,
            store_chat: false,
            ingest_port: 47654,
            ingest_token: "секрет".into(),
            warden_server_url: "http://127.0.0.1:8790".into(),
            warden_admin_token: "admin".into(),
            warden_age_key: String::new(),
        };
        let text = serde_json::to_string(&s).unwrap();
        let back: Settings = serde_json::from_str(&text).unwrap();
        assert_eq!(back.my_nick, "Тест");
        assert!(back.auto_decode);
        assert_eq!(back.map_stand_sec, 60);
        assert!(back.map_towers);
    }

    #[test]
    fn old_settings_get_map_stand_default() {
        let back: Settings = serde_json::from_str(r#"{"my_nick":"","auto_decode":true}"#).unwrap();
        assert_eq!(back.map_stand_sec, 60);
        assert!(back.map_towers);
    }
}
