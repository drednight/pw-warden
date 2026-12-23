/*
 * Живая ссылка на карту ГВГ.
 *
 * Этот скрипт встраивается в автономный HTML. Он:
 *  - подключается к WebSocket встроенного сервера;
 *  - синхронизирует время записи и выбранного игрока между устройствами;
 *  - рисует общие зарисовки поверх карты и даёт инструменты (перо, стрелка,
 *    прямоугольник, цвет, отмена, очистка).
 *
 * Ничего не знает о внутренностях приложения: работает через DOM-элементы
 * #map-time, #map-player и #gvg-map.
 */
(() => {
  const token = new URLSearchParams(location.search).get("t");
  if (!token) return;
  const wsProto = location.protocol === "https:" ? "wss" : "ws";
  const wsUrl = `${wsProto}://${location.host}/ws?t=${encodeURIComponent(token)}`;

  let ws = null;
  let retry = 0;
  let viewers = 0;
  let currentTime = 0;
  let annotations = [];
  let showAll = false;
  let applying = false;
  let applyingPlayer = false;
  let drawing = false;
  let tool = "pen";
  let color = "#ffd166";
  let author = "";
  try {
    author = localStorage.getItem("pwlive:author") || "";
  } catch {
    /* без localStorage */
  }
  let draft = null;
  let pendingTime = null;
  let lastSent = 0;

  // ── панель и статус ────────────────────────────────────────────────────
  const panel = document.createElement("div");
  panel.id = "live-panel";
  panel.style.cssText =
    "position:fixed;left:10px;bottom:10px;z-index:9999;display:flex;flex-direction:column;gap:5px;" +
    "background:rgba(12,16,22,.94);border:1px solid #2c3440;border-radius:10px;padding:7px 9px;" +
    "font:12px 'Segoe UI',Arial,sans-serif;color:#d6dbe2;box-shadow:0 4px 18px rgba(0,0,0,.45)";
  panel.innerHTML = `
    <div style="display:flex;align-items:center;gap:7px">
      <span id="live-dot" style="width:8px;height:8px;border-radius:50%;background:#e0a030;display:inline-block"></span>
      <b id="live-status">подключение…</b>
      <span style="flex:1"></span>
      <button id="live-hide" title="Свернуть панель" style="background:none;border:none;color:#9aa4b0;cursor:pointer;font-size:14px">×</button>
    </div>
    <div id="live-tools" style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
      <button data-ltool="pen" title="Перо" style="padding:3px 7px">✏</button>
      <button data-ltool="arrow" title="Стрелка" style="padding:3px 7px">➤</button>
      <button data-ltool="rect" title="Прямоугольник" style="padding:3px 7px">▭</button>
      <input id="live-color" type="color" value="#ffd166" title="Цвет" style="width:26px;height:22px;padding:0;border:1px solid #2c3440;background:#11151b" />
      <button id="live-draw" title="Включить рисование" style="padding:3px 7px">рисовать</button>
      <label style="display:flex;align-items:center;gap:3px;font-size:11px"><input id="live-all" type="checkbox" /> все</label>
      <button id="live-undo" title="Убрать последнюю зарисовку" style="padding:3px 7px">↶</button>
      <button id="live-clear" title="Очистить все зарисовки" style="padding:3px 7px">очистить</button>
      <input id="live-author" placeholder="имя" value="${author.replace(/"/g, "&quot;")}" style="width:80px;background:#11151b;border:1px solid #2c3440;color:#d6dbe2;border-radius:5px;padding:2px 5px" />
    </div>`;
  document.body.append(panel);
  const statusEl = panel.querySelector("#live-status");
  const dotEl = panel.querySelector("#live-dot");
  const drawBtn = panel.querySelector("#live-draw");
  const styleTools = () => {
    panel.querySelectorAll("[data-ltool]").forEach((b) => {
      b.style.background = b.dataset.ltool === tool ? "#6aa0f0" : "#1a2028";
      b.style.color = b.dataset.ltool === tool ? "#0b0f14" : "#d6dbe2";
      b.style.border = "1px solid #2c3440";
      b.style.borderRadius = "5px";
      b.style.cursor = "pointer";
    });
    drawBtn.style.background = drawing ? "#f05a60" : "#1a2028";
    drawBtn.style.color = drawing ? "#0b0f14" : "#d6dbe2";
    drawBtn.style.border = "1px solid #2c3440";
    drawBtn.style.borderRadius = "5px";
    drawBtn.style.cursor = "pointer";
    drawBtn.textContent = drawing ? "рисовать: вкл" : "рисовать";
    const cv = ensureOverlay();
    if (cv) cv.style.pointerEvents = drawing ? "auto" : "none";
  };
  panel.querySelectorAll("button").forEach((b) => {
    b.style.background = "#1a2028";
    b.style.color = "#d6dbe2";
    b.style.border = "1px solid #2c3440";
    b.style.borderRadius = "5px";
    b.style.cursor = "pointer";
  });
  panel.querySelector("#live-hide").onclick = () => {
    panel.querySelector("#live-tools").style.display =
      panel.querySelector("#live-tools").style.display === "none" ? "flex" : "none";
  };
  panel.querySelectorAll("[data-ltool]").forEach((b) => {
    b.onclick = () => {
      tool = b.dataset.ltool;
      drawing = true;
      styleTools();
    };
  });
  panel.querySelector("#live-color").oninput = (e) => {
    color = e.target.value;
  };
  drawBtn.onclick = () => {
    drawing = !drawing;
    styleTools();
  };
  panel.querySelector("#live-all").onchange = (e) => {
    showAll = e.target.checked;
    redraw();
  };
  panel.querySelector("#live-author").onchange = (e) => {
    author = e.target.value.trim();
    try {
      localStorage.setItem("pwlive:author", author);
    } catch {
      /* без localStorage */
    }
  };
  panel.querySelector("#live-undo").onclick = () => {
    const last = annotations[annotations.length - 1];
    if (last) send({ type: "clear", id: last.id });
  };
  panel.querySelector("#live-clear").onclick = () => {
    if (annotations.length && confirm("Очистить все зарисовки у всех?")) send({ type: "clear" });
  };
  styleTools();

  const updateStatus = () => {
    const on = ws && ws.readyState === 1;
    statusEl.textContent = on ? `живая ссылка · смотрят: ${viewers}` : "нет связи";
    dotEl.style.background = on ? "#5cc896" : "#e0a030";
  };
  updateStatus();

  // ── WebSocket ──────────────────────────────────────────────────────────
  function send(msg) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function connect() {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      retry = 0;
      updateStatus();
    };
    ws.onclose = () => {
      updateStatus();
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 400 * retry);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "init") {
        viewers = m.viewers || 0;
        annotations = m.annotations || [];
        if (m.time > 0) applyRemoteTime(m.time);
        else sendTime(readSlider() || 0);
        updateStatus();
        redraw();
        dispatchTargets(m.targets);
      } else if (m.type === "targets") {
        dispatchTargets(m.list);
      } else if (m.type === "time") {
        applyRemoteTime(m.time);
      } else if (m.type === "player") {
        applyRemotePlayer(m.id);
      } else if (m.type === "annotate") {
        annotations.push(m.annotation);
        redraw();
      } else if (m.type === "clear") {
        annotations = m.id == null ? [] : annotations.filter((a) => a.id !== m.id);
        redraw();
      } else if (m.type === "viewers") {
        viewers = m.viewers || 0;
        updateStatus();
      }
    };
  }
  connect();

  // Ключевые таргеты: страница слушает событие и обновляет свой список.
  function dispatchTargets(list) {
    window.dispatchEvent(new CustomEvent("pwmap:targets", { detail: Array.isArray(list) ? list : [] }));
  }

  // ── синхронизация времени ─────────────────────────────────────────────
  function readSlider() {
    const el = document.querySelector("#map-time");
    return el ? Number(el.value) : null;
  }

  function sendTime(t) {
    pendingTime = t;
    if (performance.now() - lastSent > 120) flushTime();
  }

  function flushTime() {
    if (pendingTime == null) return;
    lastSent = performance.now();
    send({ type: "time", time: pendingTime });
    pendingTime = null;
  }
  setInterval(flushTime, 120);

  function applyRemoteTime(t) {
    currentTime = t;
    const el = document.querySelector("#map-time");
    if (el) {
      applying = true;
      el.value = String(Math.floor(t));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      applying = false;
    }
    redraw();
  }

  document.addEventListener(
    "input",
    (e) => {
      if (e.target && e.target.id === "map-time" && !applying) {
        currentTime = Number(e.target.value);
        sendTime(currentTime);
        redraw();
      }
    },
    true,
  );

  // ── синхронизация выбранного игрока ───────────────────────────────────
  function applyRemotePlayer(id) {
    const el = document.querySelector("#map-player");
    if (!el) return;
    applyingPlayer = true;
    el.value = String(id || "");
    el.dispatchEvent(new Event("change", { bubbles: true }));
    applyingPlayer = false;
  }

  document.addEventListener("change", (e) => {
    if (e.target && e.target.id === "map-player" && !applyingPlayer) {
      send({ type: "player", id: Number(e.target.value) || 0 });
    }
  });

  // ── зарисовки поверх карты ────────────────────────────────────────────
  function ensureOverlay() {
    const map = document.querySelector("#gvg-map");
    if (!map || !map.parentElement) return null;
    let cv = document.querySelector("#live-overlay");
    if (cv && cv.parentElement === map.parentElement) {
      if (cv.width !== map.width || cv.height !== map.height) {
        cv.width = map.width;
        cv.height = map.height;
      }
      cv.style.pointerEvents = drawing ? "auto" : "none";
      return cv;
    }
    if (cv) cv.remove();
    cv = document.createElement("canvas");
    cv.id = "live-overlay";
    cv.width = map.width;
    cv.height = map.height;
    cv.style.cssText =
      `position:absolute;inset:0;width:100%;height:100%;z-index:8;touch-action:none;pointer-events:${drawing ? "auto" : "none"}`;
    map.parentElement.append(cv);
    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    cv.addEventListener("pointercancel", onUp);
    return cv;
  }

  // Текущее приближение/сдвиг карты (приложение публикует его в window.__PW_MAP_VIEW__).
  function mapView() {
    const v = window.__PW_MAP_VIEW__;
    return {
      zoom: v && Number(v.zoom) > 0 ? Number(v.zoom) : 1,
      panX: v && Number.isFinite(Number(v.panX)) ? Number(v.panX) : 0,
      panY: v && Number.isFinite(Number(v.panY)) ? Number(v.panY) : 0,
    };
  }

  // Экранные 0..1 -> координаты подложки (zoom=1, pan=0). В них храним зарисовки.
  function viewportToBase(p, cv) {
    const v = mapView();
    const W = cv.width, H = cv.height;
    const cx = W / 2, cy = H / 2;
    return [
      (cx + (p[0] * W - cx - v.panX) / v.zoom) / W,
      (cy + (p[1] * H - cy - v.panY) / v.zoom) / H,
    ];
  }

  // Координаты подложки -> текущие экранные 0..1.
  function baseToViewport(p, cv) {
    const v = mapView();
    const W = cv.width, H = cv.height;
    const cx = W / 2, cy = H / 2;
    return [
      (cx + (p[0] * W - cx) * v.zoom + v.panX) / W,
      (cy + (p[1] * H - cy) * v.zoom + v.panY) / H,
    ];
  }

  function toNorm(e, cv) {
    const r = cv.getBoundingClientRect();
    const view = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    return viewportToBase(view, cv);
  }

  function onDown(e) {
    if (!drawing) return;
    const cv = ensureOverlay();
    if (!cv) return;
    try {
      cv.setPointerCapture(e.pointerId);
    } catch {
      /* синтетическое событие может не иметь захвата */
    }
    draft = { tool, color, points: [toNorm(e, cv)] };
    redraw();
  }

  function onMove(e) {
    if (!draft) return;
    const cv = ensureOverlay();
    if (!cv) return;
    const p = toNorm(e, cv);
    if (draft.tool === "pen") draft.points.push(p);
    else draft.points = [draft.points[0], p];
    redraw();
  }

  function onUp(e) {
    if (!draft) return;
    const cv = ensureOverlay();
    try {
      if (cv && cv.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId);
    } catch {
      /* синтетическое событие */
    }
    if (draft.points.length >= 2) {
      send({
        type: "annotate",
        time: currentTime,
        author,
        color: draft.color,
        tool: draft.tool,
        points: draft.points,
      });
    }
    draft = null;
    redraw();
  }

  function drawAnnotation(ctx, a, cv) {
    if (!a.points || !a.points.length) return;
    const X = (p) => baseToViewport(p, cv)[0] * cv.width;
    const Y = (p) => baseToViewport(p, cv)[1] * cv.height;
    ctx.save();
    ctx.strokeStyle = a.color || "#ffd166";
    ctx.fillStyle = a.color || "#ffd166";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (a.tool === "rect" && a.points.length >= 2) {
      const [p0, p1] = a.points;
      ctx.strokeRect(X(p0), Y(p0), X(p1) - X(p0), Y(p1) - Y(p0));
    } else if (a.tool === "arrow" && a.points.length >= 2) {
      const [p0, p1] = a.points;
      const x0 = X(p0), y0 = Y(p0), x1 = X(p1), y1 = Y(p1);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const head = 12;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - head * Math.cos(ang - 0.4), y1 - head * Math.sin(ang - 0.4));
      ctx.lineTo(x1 - head * Math.cos(ang + 0.4), y1 - head * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      a.points.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(p)) : ctx.moveTo(X(p), Y(p))));
      ctx.stroke();
    }
    ctx.restore();
  }

  function redraw() {
    const cv = ensureOverlay();
    if (!cv) return;
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const a of annotations) {
      if (!showAll && Math.abs((a.time || 0) - currentTime) > 15) continue;
      drawAnnotation(ctx, a, cv);
    }
    if (draft) drawAnnotation(ctx, { ...draft, time: currentTime }, cv);
  }

  window.addEventListener("pwmap:view", () => redraw());
  window.addEventListener("resize", () => redraw());

  // Приложение перерисовывает DOM — следим, чтобы слой и панель не потерялись.
  setInterval(() => {
    ensureOverlay();
    redraw();
  }, 1000);

  // Воспроизведение меняет ползунок без события input: догоняем опросом.
  let lastSeen = null;
  setInterval(() => {
    const v = readSlider();
    if (v == null || v === lastSeen) return;
    lastSeen = v;
    if (Math.abs(v - currentTime) > 1) {
      currentTime = v;
      sendTime(v);
      redraw();
    }
  }, 300);

  // Небольшой срез состояния для проверки в браузере и отладки.
  window.__PWLIVE__ = {
    annotations: () => annotations.map((a) => ({ ...a })),
    time: () => currentTime,
    viewers: () => viewers,
    send: (msg) => send(msg),
  };
})();
