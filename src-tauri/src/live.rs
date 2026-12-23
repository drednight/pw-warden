//! Живая ссылка на карту ГВГ: встроенный HTTP/WebSocket-сервер.
//!
//! Приложение раздаёт уже собранный автономный HTML и синхронизирует между
//! устройствами время записи и зарисовки. Данные никуда не уходят: сервер
//! работает на машине пользователя, клиенты подключаются по локальной сети
//! (или через VPN).

use std::{
    net::{IpAddr, Ipv4Addr, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Json, Query, State,
    },
    http::StatusCode,
    response::{Html, IntoResponse},
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{broadcast, oneshot};

pub type RpcFn = Arc<dyn Fn(&str, Value) -> Result<Value, String> + Send + Sync>;

/// Зарисовка поверх карты: координаты 0..1 от размера холста.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Annotation {
    pub id: u64,
    /// Время записи, к которому относится рисунок.
    pub time: f64,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub color: String,
    /// `pen`, `arrow` или `rect`.
    #[serde(default)]
    pub tool: String,
    pub points: Vec<[f64; 2]>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Shared {
    time: f64,
    annotations: Vec<Annotation>,
    next_id: u64,
    /// Ключевые таргеты, общие для всех зрителей (в файл не пишутся).
    #[serde(default)]
    targets: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Time { time: f64 },
    Player { id: u32 },
    Annotate {
        time: f64,
        #[serde(default)]
        author: String,
        color: String,
        tool: String,
        points: Vec<[f64; 2]>,
    },
    Clear {
        id: Option<u64>,
    },
    Targets {
        list: Vec<String>,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMsg<'a> {
    Init {
        time: f64,
        annotations: &'a [Annotation],
        targets: &'a [String],
        viewers: usize,
    },
    Targets {
        list: &'a [String],
    },
    Time {
        time: f64,
    },
    Player {
        id: u32,
    },
    Annotate {
        annotation: &'a Annotation,
    },
    Clear {
        id: Option<u64>,
    },
    Viewers {
        viewers: usize,
    },
}

struct Ctx {
    html: String,
    token: String,
    shared: Mutex<Shared>,
    tx: broadcast::Sender<String>,
    viewers: AtomicUsize,
    persist: Option<PathBuf>,
    rpc: Option<RpcFn>,
}

#[derive(Deserialize)]
struct RpcReq {
    cmd: String,
    #[serde(default)]
    args: Value,
}

#[derive(Deserialize)]
struct Auth {
    t: Option<String>,
}

/// Запущенный сервер: ссылка и ручка остановки.
pub struct LiveHandle {
    pub url: String,
    shutdown: Option<oneshot::Sender<()>>,
    ctx: Arc<Ctx>,
}

impl LiveHandle {
    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }

    /// Разослать всем зрителям список ключевых таргетов.
    pub fn set_targets(&self, list: Vec<String>) -> Result<(), String> {
        let msg = {
            let mut sh = self.ctx.shared.lock().map_err(|e| e.to_string())?;
            sh.targets = list.clone();
            json(&ServerMsg::Targets { list: &list })
        };
        let _ = self.ctx.tx.send(msg);
        Ok(())
    }
}

const ICON: &[u8] = include_bytes!("../icons/icon.png");

/// Добавить в отдаваемый HTML всё для ярлыка «как приложение» на телефоне.
fn inject_mobile_head(html: String, token: &str) -> String {
    let extra = format!(
        r##"<link rel="manifest" href="/manifest.webmanifest?t={token}"><meta name="theme-color" content="#0b1020"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">"##
    );
    match html.find("</head>") {
        Some(i) => format!("{}{}{}", &html[..i], extra, &html[i..]),
        None => html,
    }
}

fn token() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}{:x}", nanos, std::process::id())
}

/// Локальный IPv4, по которому до машины дотянутся другие устройства.
fn local_ip() -> Option<IpAddr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    // UDP-connect пакетов не отправляет: он только выбирает маршрут.
    sock.connect("8.8.8.8:80").ok()?;
    sock.local_addr().ok().map(|a| a.ip())
}

fn valid(ctx: &Ctx, t: &Option<String>) -> bool {
    t.as_deref() == Some(ctx.token.as_str())
}

fn json<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

fn load_shared(path: Option<&Path>) -> Shared {
    let mut shared = Shared::default();
    let Some(path) = path else { return shared };
    let Ok(text) = std::fs::read_to_string(path) else {
        return shared;
    };
    let Ok(list) = serde_json::from_str::<Vec<Annotation>>(&text) else {
        return shared;
    };
    shared.next_id = list.iter().map(|a| a.id).max().unwrap_or(0);
    shared.annotations = list;
    shared
}

fn save_annotations(path: Option<&Path>, annotations: &[Annotation]) {
    let Some(path) = path else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(annotations) {
        let _ = std::fs::write(path, text);
    }
}

/// Запустить сервер с готовым HTML. Возвращает ссылку вида
/// `http://192.168.0.10:51234/?t=<токен>`.
pub async fn start(
    html: String,
    persist: Option<PathBuf>,
    rpc: Option<RpcFn>,
) -> Result<LiveHandle, String> {
    let token = token();
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", 0))
        .await
        .map_err(|e| format!("не удалось открыть порт: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let shared = load_shared(persist.as_deref());
    let (tx, _) = broadcast::channel(1024);
    let ctx = Arc::new(Ctx {
        html: inject_mobile_head(html, &token),
        token: token.clone(),
        shared: Mutex::new(shared),
        tx,
        viewers: AtomicUsize::new(0),
        persist,
        rpc,
    });
    let handle_ctx = ctx.clone();
    let app = Router::new()
        .route("/", get(index))
        .route("/manifest.webmanifest", get(manifest))
        .route("/icon.png", get(icon))
        .route("/ws", get(ws))
        .route("/rpc", post(rpc_endpoint))
        .with_state(ctx);
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
    });
    let ip = local_ip().unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    Ok(LiveHandle {
        url: format!("http://{ip}:{port}/?t={token}"),
        shutdown: Some(shutdown_tx),
        ctx: handle_ctx,
    })
}

async fn index(State(ctx): State<Arc<Ctx>>, Query(q): Query<Auth>) -> impl IntoResponse {
    if !valid(&ctx, &q.t) {
        return (StatusCode::FORBIDDEN, "нет доступа: ссылка неполная").into_response();
    }
    Html(ctx.html.clone()).into_response()
}

/// Манифест для ярлыка на телефоне: имя, цвет, иконка и адрес запуска.
async fn manifest(State(ctx): State<Arc<Ctx>>, Query(q): Query<Auth>) -> impl IntoResponse {
    if !valid(&ctx, &q.t) {
        return (StatusCode::FORBIDDEN, "нет доступа: ссылка неполная").into_response();
    }
    let body = serde_json::json!({
        "name": "PW Warden",
        "short_name": "PW Warden",
        "start_url": format!("/?t={}", ctx.token),
        "scope": "/",
        "display": "standalone",
        "background_color": "#0b1020",
        "theme_color": "#0b1020",
        "icons": [{
            "src": format!("/icon.png?t={}", ctx.token),
            "sizes": "512x512",
            "type": "image/png"
        }]
    });
    (
        [(axum::http::header::CONTENT_TYPE, "application/manifest+json")],
        body.to_string(),
    )
        .into_response()
}

async fn icon() -> impl IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "image/png")],
        ICON,
    )
}

async fn rpc_endpoint(
    State(ctx): State<Arc<Ctx>>,
    Query(q): Query<Auth>,
    Json(req): Json<RpcReq>,
) -> impl IntoResponse {
    if !valid(&ctx, &q.t) {
        return (StatusCode::FORBIDDEN, "нет доступа: ссылка неполная").into_response();
    }
    let Some(dispatch) = ctx.rpc.clone() else {
        return Json(serde_json::json!({"ok": false, "error": "RPC недоступен"})).into_response();
    };
    let result = tokio::task::spawn_blocking(move || dispatch(&req.cmd, req.args)).await;
    match result {
        Ok(Ok(value)) => Json(serde_json::json!({"ok": true, "result": value})).into_response(),
        Ok(Err(error)) => Json(serde_json::json!({"ok": false, "error": error})).into_response(),
        Err(error) => Json(serde_json::json!({"ok": false, "error": error.to_string()})).into_response(),
    }
}

async fn ws(
    upgrade: WebSocketUpgrade,
    State(ctx): State<Arc<Ctx>>,
    Query(q): Query<Auth>,
) -> impl IntoResponse {
    if !valid(&ctx, &q.t) {
        return (StatusCode::FORBIDDEN, "нет доступа: ссылка неполная").into_response();
    }
    upgrade.on_upgrade(move |socket| handle(socket, ctx)).into_response()
}

async fn handle(mut socket: WebSocket, ctx: Arc<Ctx>) {
    let mut rx = ctx.tx.subscribe();
    let viewers = ctx.viewers.fetch_add(1, Ordering::SeqCst) + 1;
    let init = {
        let sh = ctx.shared.lock().unwrap();
        json(&ServerMsg::Init {
            time: sh.time,
            annotations: &sh.annotations,
            targets: &sh.targets,
            viewers,
        })
    };
    if socket.send(Message::Text(init)).await.is_err() {
        ctx.viewers.fetch_sub(1, Ordering::SeqCst);
        return;
    }
    let _ = ctx.tx.send(json(&ServerMsg::Viewers { viewers }));
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<ClientMsg>(&text) {
                            if let Some(out) = apply(&ctx, msg) {
                                let _ = ctx.tx.send(out);
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(text) => {
                        if socket.send(Message::Text(text)).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Отстали: догоняем текущим временем.
                        let time = ctx.shared.lock().unwrap().time;
                        if socket.send(Message::Text(json(&ServerMsg::Time { time }))).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
    }
    let viewers = ctx.viewers.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
    let _ = ctx.tx.send(json(&ServerMsg::Viewers { viewers }));
}

fn apply(ctx: &Ctx, msg: ClientMsg) -> Option<String> {
    match msg {
        ClientMsg::Time { time } => {
            ctx.shared.lock().unwrap().time = time;
            Some(json(&ServerMsg::Time { time }))
        }
        ClientMsg::Player { id } => Some(json(&ServerMsg::Player { id })),
        ClientMsg::Annotate {
            time,
            author,
            color,
            tool,
            points,
        } => {
            let annotation = {
                let mut sh = ctx.shared.lock().unwrap();
                sh.next_id += 1;
                let a = Annotation {
                    id: sh.next_id,
                    time,
                    author,
                    color,
                    tool,
                    points,
                };
                sh.annotations.push(a.clone());
                save_annotations(ctx.persist.as_deref(), &sh.annotations);
                a
            };
            Some(json(&ServerMsg::Annotate {
                annotation: &annotation,
            }))
        }
        ClientMsg::Targets { list } => {
            ctx.shared.lock().unwrap().targets = list.clone();
            Some(json(&ServerMsg::Targets { list: &list }))
        }
        ClientMsg::Clear { id } => {
            {
                let mut sh = ctx.shared.lock().unwrap();
                match id {
                    Some(id) => sh.annotations.retain(|a| a.id != id),
                    None => sh.annotations.clear(),
                }
                save_annotations(ctx.persist.as_deref(), &sh.annotations);
            }
            Some(json(&ServerMsg::Clear { id }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> Arc<Ctx> {
        let (tx, _) = broadcast::channel(8);
        Arc::new(Ctx {
            html: "<html></html>".into(),
            token: "токен".into(),
            shared: Mutex::new(Shared::default()),
            tx,
            viewers: AtomicUsize::new(0),
            persist: None,
            rpc: None,
        })
    }

    #[test]
    fn targets_are_shared_with_viewers() {
        let ctx = ctx();
        let out = apply(
            &ctx,
            ClientMsg::Targets {
                list: vec!["Тимка".into(), "Враг".into()],
            },
        )
        .unwrap();
        assert!(out.contains(r#""type":"targets""#), "{out}");
        assert!(out.contains("Тимка"), "{out}");
        assert_eq!(
            ctx.shared.lock().unwrap().targets,
            vec!["Тимка".to_string(), "Враг".to_string()]
        );
    }

    #[test]
    fn mobile_head_adds_manifest() {
        let html = inject_mobile_head(
            "<html><head><title>x</title></head><body></body></html>".into(),
            "abc",
        );
        assert!(html.contains("/manifest.webmanifest?t=abc"), "{html}");
        assert!(html.contains("theme-color"));
        assert!(html.contains("apple-mobile-web-app-capable"));
        // Без <head> ничего не ломается.
        assert_eq!(inject_mobile_head("просто текст".into(), "t"), "просто текст");
    }

    #[test]
    fn token_required() {
        let c = ctx();
        assert!(valid(&c, &Some("токен".into())));
        assert!(!valid(&c, &Some("другой".into())));
        assert!(!valid(&c, &None));
    }

    #[test]
    fn time_and_annotation_are_shared() {
        let c = ctx();
        assert!(apply(&c, ClientMsg::Time { time: 42.0 }).is_some());
        assert_eq!(c.shared.lock().unwrap().time, 42.0);
        let out = apply(
            &c,
            ClientMsg::Annotate {
                time: 42.0,
                author: "тест".into(),
                color: "#fff".into(),
                tool: "pen".into(),
                points: vec![[0.1, 0.2], [0.3, 0.4]],
            },
        );
        let msg = out.unwrap();
        assert!(msg.contains("\"type\":\"annotate\""));
        let sh = c.shared.lock().unwrap();
        assert_eq!(sh.annotations.len(), 1);
        assert_eq!(sh.annotations[0].id, 1);
        assert_eq!(sh.next_id, 1);
    }

    #[test]
    fn clear_removes_one_or_all() {
        let c = ctx();
        for _ in 0..2 {
            apply(
                &c,
                ClientMsg::Annotate {
                    time: 1.0,
                    author: String::new(),
                    color: String::new(),
                    tool: "pen".into(),
                    points: vec![[0.0, 0.0]],
                },
            );
        }
        apply(&c, ClientMsg::Clear { id: Some(1) });
        assert_eq!(c.shared.lock().unwrap().annotations.len(), 1);
        apply(&c, ClientMsg::Clear { id: None });
        assert!(c.shared.lock().unwrap().annotations.is_empty());
    }
}
