//! Приём записей от Recorder: ZIP по HTTP, сразу в «Присланные».
//!
//! Сервер поднимается по кнопке, слушает `0.0.0.0:<порт>` и принимает
//! `POST /upload` с заголовком `x-token` и телом-архивом. Архив распаковывается
//! тем же путём, что и кнопка «Добавить ZIP…», после чего его подхватывает
//! обычный watcher «Присланных».

use std::sync::Mutex;

use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Router,
};
use tokio::sync::oneshot;

#[derive(Clone)]
struct Ctx {
    token: String,
}

struct Running {
    /// Человеческая подпись: адрес приёма.
    addr: String,
    stop: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct IngestState(Mutex<Option<Running>>);

async fn upload(State(ctx): State<Ctx>, headers: HeaderMap, body: Bytes) -> (StatusCode, String) {
    let token = headers
        .get("x-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if ctx.token.is_empty() || token != ctx.token {
        return (StatusCode::UNAUTHORIZED, "неверный токен приёма".into());
    }
    if body.is_empty() {
        return (StatusCode::BAD_REQUEST, "пустой архив".into());
    }
    let path = std::env::temp_dir().join(format!("pw-ingest-{}.zip", crate::now_uniq()));
    if let Err(e) = std::fs::write(&path, &body) {
        return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    }
    let p = path.display().to_string();
    let res = tokio::task::spawn_blocking(move || crate::import_incoming_zip(p)).await;
    let _ = std::fs::remove_file(&path);
    match res {
        Ok(Ok(folder)) => (StatusCode::OK, folder),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// Локальный IPv4, по которому до сервера дотянется Recorder.
fn local_ip() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| {
            s.connect("8.8.8.8:80")?;
            s.local_addr()
        })
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

/// Запустить приём на порту; возвращает адрес для Recorder.
pub async fn start(state: &IngestState, port: u16, token: String) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("задайте токен: без него сервер не принимает записи".into());
    }
    if let Some(r) = state.0.lock().map_err(|e| e.to_string())?.as_ref() {
        return Ok(r.addr.clone());
    }
    let app = Router::new()
        .route("/upload", post(upload))
        .with_state(Ctx { token });
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(|e| format!("порт {port}: {e}"))?;
    let addr = format!("http://{}:{port}/upload", local_ip());
    let (stop, wait) = oneshot::channel();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = wait.await;
            })
            .await;
    });
    *state.0.lock().map_err(|e| e.to_string())? = Some(Running { addr: addr.clone(), stop });
    Ok(addr)
}

pub fn stop(state: &IngestState) -> bool {
    let Ok(mut cur) = state.0.lock() else {
        return false;
    };
    match cur.take() {
        Some(r) => {
            let _ = r.stop.send(());
            true
        }
        None => false,
    }
}

pub fn status(state: &IngestState) -> Option<String> {
    state
        .0
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|r| r.addr.clone()))
}
