//! Сервер приёма записей Warden: настройки, ключ шифрования и импорт
//! зашифрованных записей (pcap + ключи) в базу PW Warden.

use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::settings::Settings;
use crate::DbState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfigView {
    pub url: String,
    pub admin_token: String,
    pub age_key: String,
    pub public_key: String,
}

fn public_from_identity(identity: &str) -> Result<String, String> {
    let trimmed = identity.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    #[allow(deprecated)]
    let parsed: age::x25519::Identity = trimmed
        .parse()
        .map_err(|_| "warden_server_age_key_invalid".to_string())?;
    Ok(parsed.to_public().to_string())
}

fn config_view(settings: &Settings) -> ServerConfigView {
    ServerConfigView {
        url: settings.warden_server_url.clone(),
        admin_token: settings.warden_admin_token.clone(),
        age_key: settings.warden_age_key.clone(),
        public_key: public_from_identity(&settings.warden_age_key).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn warden_server_config_get() -> Result<ServerConfigView, String> {
    Ok(config_view(&Settings::load()))
}

#[tauri::command]
pub fn warden_server_config_set(
    url: String,
    admin_token: String,
    age_key: String,
) -> Result<ServerConfigView, String> {
    let url = url.trim().trim_end_matches('/').to_string();
    if !url.is_empty() && !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("warden_server_url_invalid".to_string());
    }
    let age_key = age_key.trim().to_string();
    if !age_key.is_empty() {
        public_from_identity(&age_key)?;
    }
    let mut settings = Settings::load();
    settings.warden_server_url = url;
    settings.warden_admin_token = admin_token.trim().to_string();
    settings.warden_age_key = age_key;
    settings.save()?;
    Ok(config_view(&settings))
}

/// Создать новую пару ключей age (приватная часть остаётся в настройках).
#[tauri::command]
#[allow(deprecated)]
pub fn warden_server_generate_key() -> Result<ServerConfigView, String> {
    use age::secrecy::ExposeSecret;
    let identity = age::x25519::Identity::generate();
    let secret = identity.to_string();
    let mut settings = Settings::load();
    settings.warden_age_key = secret.expose_secret().trim().to_string();
    settings.save()?;
    Ok(config_view(&settings))
}

fn error_body(text: &str, status: u16) -> String {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message").or(Some(e)))
                .and_then(|e| e.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| {
            format!(
                "HTTP {status}: {}",
                text.chars().take(200).collect::<String>()
            )
        })
}

async fn get_json(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
) -> Result<Value, String> {
    let mut req = client.get(url);
    if let Some(token) = token.filter(|t| !t.is_empty()) {
        req = req.bearer_auth(token);
    }
    let resp = req.send().await.map_err(|e| format!("{url}: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(error_body(&text, status.as_u16()));
    }
    serde_json::from_str(&text).map_err(|e| format!("ответ сервера не JSON: {e}"))
}

async fn download_bytes(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(error_body(&text, status.as_u16()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

fn decrypt_with_identity(identity: &str, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    #[allow(deprecated)]
    let parsed: age::x25519::Identity = identity
        .trim()
        .parse()
        .map_err(|_| "warden_server_age_key_invalid".to_string())?;
    #[allow(deprecated)]
    age::decrypt(&parsed, ciphertext).map_err(|e| format!("расшифровка записи: {e}"))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Забрать новые записи с сервера приёма, расшифровать и добавить в базу.
#[tauri::command]
pub async fn warden_server_import(state: State<'_, DbState>) -> Result<String, String> {
    let settings = Settings::load();
    let base = settings
        .warden_server_url
        .trim()
        .trim_end_matches('/')
        .to_string();
    let token = settings.warden_admin_token.trim().to_string();
    let age_key = settings.warden_age_key.trim().to_string();
    if base.is_empty() {
        return Err("warden_server_url_missing".to_string());
    }
    if token.is_empty() {
        return Err("warden_server_token_missing".to_string());
    }
    if age_key.is_empty() {
        return Err("warden_server_age_key_missing".to_string());
    }
    public_from_identity(&age_key)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(240))
        .build()
        .map_err(|e| e.to_string())?;
    let list = get_json(
        &client,
        &format!("{base}/api/v1/admin/recordings"),
        Some(&token),
    )
    .await?;
    let recordings = list
        .get("recordings")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut todo = Vec::new();
    for meta in recordings {
        let status = meta.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "stored" {
            if let Some(upload_id) = meta.get("uploadId").and_then(|v| v.as_str()) {
                let name = meta
                    .get("recording")
                    .and_then(|r| r.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(upload_id)
                    .to_string();
                todo.push((upload_id.to_string(), meta, name));
            }
        }
    }
    if todo.is_empty() {
        return Ok("новых записей на сервере приёма нет".to_string());
    }
    let mut imported = Vec::new();
    let mut errors = Vec::new();
    for (upload_id, meta, name) in todo {
        let result: Result<String, String> = async {
            let download = get_json(
                &client,
                &format!("{base}/api/v1/admin/recordings/{upload_id}/download"),
                Some(&token),
            )
            .await?;
            let files = download
                .get("files")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let root = crate::paths::incoming_root();
            std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            let day = crate::day_dir(&root, "", Some(now_secs()));
            let folder_name = crate::safe_folder_name(&name.replace(['/', '\\'], "_"));
            let folder: PathBuf = crate::unique_dir(&day, &folder_name);
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            let mut have_pcap = false;
            let mut have_keys = false;
            for file in files {
                let fname = file.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let url = file.get("url").and_then(|v| v.as_str()).unwrap_or("");
                if fname.is_empty() || url.is_empty() || fname == "manifest.json" {
                    continue;
                }
                let url = if url.starts_with("http://") || url.starts_with("https://") {
                    url.to_string()
                } else {
                    format!("{base}/{}", url.trim_start_matches('/'))
                };
                let bytes = download_bytes(&client, &url).await?;
                let data = if fname.ends_with(".age") {
                    decrypt_with_identity(&age_key, &bytes)?
                } else {
                    bytes
                };
                let target = match fname {
                    "recording.pcap.age" => {
                        have_pcap = true;
                        "запись.pcap"
                    }
                    "keys.txt.age" => {
                        have_keys = true;
                        "ключи.txt"
                    }
                    "description.txt.age" => "описание.txt",
                    "session_start.txt.age" => "session_start.txt",
                    _ => continue,
                };
                std::fs::write(folder.join(target), &data)
                    .map_err(|e| format!("не удалось сохранить {target}: {e}"))?;
            }
            if !have_pcap {
                return Err("в записи нет recording.pcap.age".to_string());
            }
            let _ = crate::import_keys(folder.join("ключи.txt").display().to_string());
            let pcap_path = folder.join("запись.pcap");
            let mut decode_error = None;
            if pcap_path.is_file() && have_keys {
                if let Err(e) = crate::decode_to(
                    Some(&state.0),
                    pcap_path.display().to_string(),
                    Some(folder.display().to_string()),
                ) {
                    decode_error = Some(e);
                }
            }
            let _ = client
                .post(format!(
                    "{base}/api/v1/admin/recordings/{upload_id}/imported"
                ))
                .bearer_auth(&token)
                .send()
                .await;
            match decode_error {
                Some(e) => Err(format!("запись сохранена, но разбор не удался: {e}")),
                None => {
                    let label = meta
                        .get("recording")
                        .and_then(|r| r.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&name)
                        .to_string();
                    Ok(format!("{label} → {}", folder.display()))
                }
            }
        }
        .await;
        match result {
            Ok(msg) => imported.push(msg),
            Err(e) => errors.push(format!("{name}: {e}")),
        }
    }
    let mut out = format!("импортировано записей: {}", imported.len());
    if !imported.is_empty() {
        out.push('\n');
        out.push_str(&imported.join("\n"));
    }
    if !errors.is_empty() {
        out.push_str(&format!("\nошибок: {}", errors.len()));
        for e in errors {
            out.push_str(&format!("\n• {e}"));
        }
    }
    Ok(out)
}
