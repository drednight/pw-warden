//! Приём записей от Recorder: ZIP по HTTP, сразу в «Присланные».
//!
//! Сервер поднимается по кнопке, слушает `0.0.0.0:<порт>` и принимает
//! `POST /upload` с заголовком `x-token` и телом-архивом. Архив распаковывается
//! тем же путём, что и кнопка «Добавить ZIP…», после чего его подхватывает
//! обычный watcher «Присланных».

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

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
    /// Последний принятый seq по источнику `ник|запуск`.
    seq: Arc<Mutex<HashMap<String, u64>>>,
    /// Куда складывать принятые дельты (JSONL по источнику).
    live_dir: PathBuf,
    /// База: принятые дельты сразу становятся живой сессией.
    db: Option<Arc<Mutex<crate::store::Db>>>,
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

fn token_ok(ctx: &Ctx, headers: &HeaderMap) -> bool {
    let token = headers
        .get("x-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    !ctx.token.is_empty() && token == ctx.token
}

/// `POST /live`: дельта от Recorder (позиции, смерти).
///
/// Ответ всегда JSON: `{"ack":N}` — можно слать следующую; `duplicate` —
/// дельта уже принята; `gap` (409) — пропущены номера, дослать с `ack+1`.
async fn live(State(ctx): State<Ctx>, headers: HeaderMap, body: Bytes) -> (StatusCode, String) {
    if !token_ok(&ctx, &headers) {
        return (StatusCode::UNAUTHORIZED, "неверный токен приёма".into());
    }
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return (StatusCode::BAD_REQUEST, "ожидается JSON-дельта".into());
    };
    let source = v
        .get("source")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if source.is_empty() {
        return (StatusCode::BAD_REQUEST, "не задан source".into());
    }
    let run = v
        .get("run")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let Some(seq) = v.get("seq").and_then(|x| x.as_u64()) else {
        return (StatusCode::BAD_REQUEST, "не задан seq".into());
    };
    let key = format!("{source}|{run}");
    let last = ctx
        .seq
        .lock()
        .map(|m| m.get(&key).copied().unwrap_or(0))
        .unwrap_or(0);
    if seq <= last {
        return (
            StatusCode::OK,
            format!(r#"{{"ack":{last},"duplicate":true}}"#),
        );
    }
    if seq > last + 1 {
        return (
            StatusCode::CONFLICT,
            format!(r#"{{"ack":{last},"gap":true}}"#),
        );
    }
    let dir = ctx.live_dir.join(crate::safe_folder_name(&source));
    let name = if run.is_empty() {
        "live".to_string()
    } else {
        crate::safe_folder_name(&run)
    };
    let res = (|| -> std::io::Result<()> {
        use std::io::Write;
        std::fs::create_dir_all(&dir)?;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join(format!("{name}.jsonl")))?;
        writeln!(f, "{v}")
    })();
    match res {
        Ok(()) => {
            if let Some(db) = ctx.db.clone() {
                let (source, run, delta) = (source.clone(), run.clone(), v.clone());
                // Ошибка импорта не отменяет уже принятую дельту: она лежит в JSONL.
                let _ = tokio::task::spawn_blocking(move || {
                    let Ok(mut db) = db.lock() else { return };
                    if let Err(e) = import_delta(&mut db, &source, &run, &delta) {
                        eprintln!("[live] импорт в базу: {e}");
                    }
                })
                .await;
            }
            if let Ok(mut m) = ctx.seq.lock() {
                m.insert(key, seq);
            }
            (StatusCode::OK, format!(r#"{{"ack":{seq}}}"#))
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// Записать дельту в базу как «живую» сессию `live/<ник>/<запуск>`.
///
/// Повторы (сервер перезапустили, Recorder дослал заново) отсеиваются по
/// времени: позиция с тем же ID и временем в пределах 0.5 с и смерть в
/// пределах 1 с уже есть.
fn import_delta(
    db: &mut crate::store::Db,
    source: &str,
    run: &str,
    v: &serde_json::Value,
) -> Result<(), String> {
    use rusqlite::{params, OptionalExtension};
    let path = format!("live/{}/{}", source.trim(), run.trim());
    let name = format!("live · {} {}", source.trim(), run.trim());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let started = v
        .get("clock")
        .and_then(|c| c.get("true"))
        .and_then(|x| x.as_f64())
        .map(|x| x as i64)
        .unwrap_or(now as i64);
    let conn = db.connection();
    let sid: i64 = match conn
        .query_row("SELECT id FROM sessions WHERE path=?1", params![path], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
    {
        Some(id) => {
            conn.execute("UPDATE sessions SET modified=?1 WHERE id=?2", params![now, id])
                .map_err(|e| e.to_string())?;
            id
        }
        None => {
            conn.execute(
                "INSERT INTO sessions(path,name,modified,parser_version,coverage,imported_at,started_at)
                 VALUES(?1,?2,?3,'live',0,'',?4)",
                params![path, name, now, started],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        }
    };
    if let Some(list) = v.get("positions").and_then(|x| x.as_array()) {
        for p in list {
            let wid = p.get("wid").and_then(|x| x.as_u64()).unwrap_or(0) as i64;
            let t = p.get("t").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let x = p.get("x").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let z = p.get("z").and_then(|x| x.as_f64()).unwrap_or(0.0);
            if wid == 0 {
                continue;
            }
            conn.execute(
                "INSERT INTO positions(session_id,character_id,x,y,z,time,packet_offset,stream)
                 SELECT ?1,?2,?3,0,?4,?5,0,0
                 WHERE NOT EXISTS (
                   SELECT 1 FROM positions WHERE session_id=?1 AND character_id=?2 AND abs(time-?5)<0.5)",
                params![sid, wid, x, z, t],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    if let Some(list) = v.get("deaths").and_then(|x| x.as_array()) {
        for d in list {
            let t = d.get("t").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let victim = d.get("victim").and_then(|x| x.as_u64()).unwrap_or(0) as i64;
            let killer = d.get("killer").and_then(|x| x.as_u64()).unwrap_or(0) as i64;
            if victim == 0 {
                continue;
            }
            conn.execute(
                "INSERT INTO deaths(session_id,\"offset\",time,killer,victim,stream)
                 SELECT ?1,0,?2,?3,?4,0
                 WHERE NOT EXISTS (
                   SELECT 1 FROM deaths WHERE session_id=?1 AND victim=?4 AND abs(time-?2)<1.0)",
                params![sid, t, killer, victim],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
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

/// Куда по умолчанию складываются принятые дельты.
pub fn default_live_dir() -> PathBuf {
    crate::paths::data_root().join("Записи").join("live")
}

/// Запустить приём на порту; возвращает адрес для Recorder.
pub async fn start(state: &IngestState, port: u16, token: String) -> Result<String, String> {
    start_in(state, port, token, default_live_dir(), None).await
}

/// То же с явной папкой дельт и базой (для тестов и живого импорта).
pub async fn start_in(
    state: &IngestState,
    port: u16,
    token: String,
    live_dir: PathBuf,
    db: Option<Arc<Mutex<crate::store::Db>>>,
) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("задайте токен: без него сервер не принимает записи".into());
    }
    if let Some(r) = state.0.lock().map_err(|e| e.to_string())?.as_ref() {
        return Ok(r.addr.clone());
    }
    let app = Router::new()
        .route("/upload", post(upload))
        .route("/live", post(live))
        .with_state(Ctx {
            token,
            seq: Default::default(),
            live_dir,
            db,
        });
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
