/** Новый рендер карты ГВГ для «Хроники»: тёмный тактический план без старой обвязки. */
import type { GvgDeath, GvgMap, GvgMapTrack } from "../types";
import { isGap, machineStatus, pointAt, prepareTrack } from "./map-track";
import { clanColor, fmtClock, shortNum, timeAtU } from "./gvg-chronicle-core";
import type { ChronicleRange } from "./gvg-chronicle-core";

export interface ChronicleMapLayers {
  heat: boolean;
  tracks: boolean;
  dragons: boolean;
  deaths: boolean;
  machines: boolean;
}

export interface ChronicleMapOptions {
  cutoff: number;
  range: ChronicleRange;
  title?: string;
  selectedPlayer?: number | null;
  layers: ChronicleMapLayers;
}

type MapPoint = [number, number, number];

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function pill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  color = "#f3f6ff",
  bg = "rgba(7,12,24,.78)",
  font = "600 11px 'Segoe UI', sans-serif",
): void {
  ctx.save();
  ctx.font = font;
  const w = ctx.measureText(text).width + 12;
  ctx.fillStyle = bg;
  roundRect(ctx, x, y - 14, w, 20, 6);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.09)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 6, y - 3.5);
  ctx.restore();
}

function trackPoints(track: GvgMapTrack, cutoff: number): MapPoint[] {
  const prep = prepareTrack(track.points);
  const out: MapPoint[] = [];
  for (const p of prep.points) {
    if (p[0] <= cutoff) out.push(p);
    else break;
  }
  const pos = pointAt(prep.points, cutoff);
  if (pos && out.length) {
    const last = out[out.length - 1];
    if (pos.x !== last[1] || pos.z !== last[2]) out.push([cutoff, pos.x, pos.z]);
  }
  return out;
}

function strokePoints(
  ctx: CanvasRenderingContext2D,
  pts: MapPoint[],
  px: (x: number) => number,
  pz: (z: number) => number,
  color: string,
  width: number,
  alpha = 1,
  glow = 0,
): void {
  if (pts.length < 2) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (glow > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur = glow;
  }
  let seg: MapPoint[] = [];
  const flush = () => {
    if (seg.length < 2) {
      seg = [];
      return;
    }
    ctx.beginPath();
    seg.forEach((p, i) => {
      const x = px(p[1]);
      const z = pz(p[2]);
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    });
    ctx.stroke();
    seg = [];
  };
  for (const p of pts) {
    if (seg.length && isGap(seg[seg.length - 1], p)) flush();
    seg.push(p);
  }
  flush();
  ctx.restore();
}

function deathPoint(d: GvgDeath, map: GvgMap): { x: number; z: number } | undefined {
  if (d.x != null && d.z != null) return { x: d.x, z: d.z };
  const tr = map.tracks.find((t) => t.id === d.victim);
  if (!tr) return undefined;
  const prep = prepareTrack(tr.points);
  const pos = pointAt(prep.points, d.time);
  if (pos) return { x: pos.x, z: pos.z };
  let last: MapPoint | undefined;
  for (const p of prep.points) {
    if (p[0] <= d.time) last = p;
    else break;
  }
  return last ? { x: last[1], z: last[2] } : undefined;
}

export function drawChronicleMap(
  canvas: HTMLCanvasElement,
  map: GvgMap,
  opts: ChronicleMapOptions,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const { range, cutoff, layers } = opts;

  // Фон: глубокая ночная карта с мягкими световыми пятнами.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#070d1b");
  bg.addColorStop(0.52, "#0b1427");
  bg.addColorStop(1, "#101b32");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow1 = ctx.createRadialGradient(W * 0.18, H * 0.12, 0, W * 0.18, H * 0.12, W * 0.55);
  glow1.addColorStop(0, "rgba(83, 130, 255, .16)");
  glow1.addColorStop(1, "rgba(83, 130, 255, 0)");
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(W * 0.86, H * 0.84, 0, W * 0.86, H * 0.84, W * 0.45);
  glow2.addColorStop(0, "rgba(240, 186, 98, .11)");
  glow2.addColorStop(1, "rgba(240, 186, 98, 0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  // Сетка.
  ctx.save();
  ctx.strokeStyle = "rgba(130, 170, 255, .055)";
  ctx.lineWidth = 1;
  for (let x = 40; x < W; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 36; y < H; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.restore();

  const padX = 54;
  const padTop = 82;
  const padBottom = 58;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;
  const spanX = Math.max(1, map.max_x - map.min_x);
  const spanZ = Math.max(1, map.max_z - map.min_z);
  const sc = Math.min(innerW / spanX, innerH / spanZ);
  const drawW = spanX * sc;
  const drawH = spanZ * sc;
  const ox = padX + (innerW - drawW) / 2;
  const oy = padTop + (innerH - drawH) / 2;
  const px = (x: number) => ox + (x - map.min_x) * sc;
  const pz = (z: number) => oy + (map.max_z - z) * sc;

  // Поле боя.
  ctx.save();
  roundRect(ctx, ox - 12, oy - 12, drawW + 24, drawH + 24, 18);
  ctx.fillStyle = "rgba(10, 19, 38, .58)";
  ctx.fill();
  ctx.strokeStyle = "rgba(106, 160, 240, .22)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.clip();

  // Окна событий: вертикальные световые полосы.
  for (const i of map.intervals ?? []) {
    if (i.end < range.t0 || i.start > cutoff) continue;
    const a = Math.max(range.t0, i.start);
    const b = Math.min(cutoff, i.end);
    const x = padX + ((a - range.t0) / range.duration) * (W - padX * 2);
    const w = Math.max(1, ((b - a) / range.duration) * (W - padX * 2));
    const col = i.side ? clanColor(i.side) : "#f0ba62";
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.045;
    ctx.fillRect(x, oy - 12, w, drawH + 24);
    ctx.globalAlpha = 0.18;
    ctx.fillRect(x, oy - 12, 1.5, drawH + 24);
    ctx.globalAlpha = 1;
  }

  // Тепло: где команды проводили больше всего времени.
  if (layers.heat) {
    const maxN = Math.max(1, ...(map.heat ?? []).map((c) => c.n));
    const gw = 96;
    const gh = 72;
    const cw = spanX / (gw - 1);
    const ch = spanZ / (gh - 1);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const c of map.heat ?? []) {
      const a = 0.025 + 0.22 * Math.sqrt(c.n / maxN);
      const x0 = px(map.min_x + c.x * cw);
      const y0 = pz(map.min_z + (c.z + 1) * ch);
      const x1 = px(map.min_x + (c.x + 1) * cw);
      const y1 = pz(map.min_z + c.z * ch);
      ctx.fillStyle = `rgba(110, 231, 208, ${a.toFixed(3)})`;
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + 0.8, Math.abs(y1 - y0) + 0.8);
    }
    ctx.restore();
  }

  // Следы игроков.
  if (layers.tracks) {
    const selected = opts.selectedPlayer ?? null;
    const ordered = [...(map.tracks ?? [])].sort((a, b) => {
      if (a.id === selected) return 1;
      if (b.id === selected) return -1;
      return b.points.length - a.points.length;
    });
    for (const track of ordered) {
      if (track.id === selected) continue;
      const first = track.points[0]?.[0];
      const last = track.points[track.points.length - 1]?.[0];
      if (first == null || first > cutoff || (last != null && cutoff > last + 24)) continue;
      const pts = trackPoints(track, cutoff);
      if (!pts.length) continue;
      const color = clanColor(track.guild);
      strokePoints(ctx, pts, px, pz, color, selected != null ? 0.9 : 1.25, selected != null ? 0.1 : 0.28);
      const pos = pointAt(prepareTrack(track.points).points, cutoff);
      if (pos) {
        const x = px(pos.x);
        const z = pz(pos.z);
        ctx.save();
        ctx.fillStyle = color;
        ctx.globalAlpha = selected != null ? 0.25 : 0.85;
        ctx.beginPath();
        ctx.arc(x, z, selected != null ? 1.8 : 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (selected != null) {
      const track = map.tracks?.find((t) => t.id === selected);
      if (track) {
        const pts = trackPoints(track, cutoff);
        const color = clanColor(track.guild);
        strokePoints(ctx, pts, px, pz, color, 3.2, 1, 16);
        const pos = pointAt(prepareTrack(track.points).points, cutoff);
        if (pos) {
          const x = px(pos.x);
          const z = pz(pos.z);
          const pulse = 10 + Math.sin(cutoff * 0.37) * 1.5;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.4;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, z, pulse, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = color;
          ctx.shadowColor = color;
          ctx.shadowBlur = 18;
          ctx.beginPath();
          ctx.arc(x, z, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.restore();
          pill(ctx, x + 11, z + 4, track.nick || `#${track.id}`, "#fff", "rgba(7,12,24,.88)");
        }
      }
    }
  }

  // Осадные машины.
  if (layers.machines) {
    for (const machine of map.machines ?? []) {
      const first = machine.points[0]?.[0];
      if (first == null || first > cutoff) continue;
      const status = machineStatus(machine, cutoff);
      if (!status.alive && cutoff > (machine.points[machine.points.length - 1]?.[0] ?? cutoff) + 12) continue;
      const pts = trackPoints(machine, cutoff);
      strokePoints(ctx, pts, px, pz, "#f0ba62", 2, 0.85, 8);
      const pos = pointAt(prepareTrack(machine.points).points, cutoff) ?? {
        x: pts[pts.length - 1]?.[1],
        z: pts[pts.length - 1]?.[2],
      };
      if (pos && pos.x != null && pos.z != null) {
        const x = px(pos.x);
        const z = pz(pos.z);
        ctx.save();
        ctx.translate(x, z);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = "#f7cf73";
        ctx.shadowColor = "#f0ba62";
        ctx.shadowBlur = 14;
        ctx.fillRect(-4.5, -4.5, 9, 9);
        ctx.restore();
        if (status.hp != null) pill(ctx, x + 10, z - 7, `машина · ${shortNum(status.hp)} HP`, "#ffe7a8");
      }
    }
  }

  // Драконы.
  if (layers.dragons) {
    for (const dragon of map.dragons ?? []) {
      const first = dragon.points[0]?.[0];
      if (first == null || first > cutoff) continue;
      const pts = trackPoints(dragon, cutoff);
      ctx.save();
      ctx.setLineDash([7, 5]);
      strokePoints(ctx, pts, px, pz, "#f0ba62", 2.4, 0.95, 12);
      ctx.restore();
      const pos = pointAt(prepareTrack(dragon.points).points, cutoff) ?? {
        x: pts[pts.length - 1]?.[1],
        z: pts[pts.length - 1]?.[2],
      };
      if (pos && pos.x != null && pos.z != null) {
        const x = px(pos.x);
        const z = pz(pos.z);
        const pulse = 11 + Math.sin(cutoff * 0.22 + dragon.id) * 3;
        ctx.save();
        ctx.strokeStyle = "rgba(240, 186, 98, .45)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, z, pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#f0ba62";
        ctx.shadowColor = "#f0ba62";
        ctx.shadowBlur = 20;
        ctx.beginPath();
        ctx.arc(x, z, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        const label = dragon.nick ? `дракон · ${dragon.nick}` : "дракон";
        pill(ctx, x + 13, z - 10, label, "#ffe7a8");
      }
    }
  }

  // Смерти: свежие — с пульсом и подписью, старые — приглушённые крестики.
  if (layers.deaths) {
    for (const d of map.deaths ?? []) {
      if (d.time > cutoff) continue;
      const p = deathPoint(d, map);
      if (!p) continue;
      const x = px(p.x);
      const z = pz(p.z);
      if (x < ox - 20 || x > ox + drawW + 20 || z < oy - 20 || z > oy + drawH + 20) continue;
      const age = cutoff - d.time;
      const fresh = age <= 14;
      ctx.save();
      if (fresh) {
        ctx.strokeStyle = `rgba(255, 110, 120, ${Math.max(0.15, 0.75 - age / 20).toFixed(2)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, z, 6 + age * 1.7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = "#ff7a80";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - 4, z - 4);
        ctx.lineTo(x + 4, z + 4);
        ctx.moveTo(x + 4, z - 4);
        ctx.lineTo(x - 4, z + 4);
        ctx.stroke();
        if (age <= 9) {
          const victim = d.victim_nick || `#${d.victim}`;
          pill(ctx, x + 9, z - 8, `☠ ${victim}`, "#ffd0d3", "rgba(34,10,16,.82)");
        }
      } else {
        ctx.globalAlpha = 0.22;
        ctx.strokeStyle = "#ff9da2";
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x - 2.5, z - 2.5);
        ctx.lineTo(x + 2.5, z + 2.5);
        ctx.moveTo(x + 2.5, z - 2.5);
        ctx.lineTo(x - 2.5, z + 2.5);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  ctx.restore(); // clip поля боя

  // Уголки рамки.
  ctx.save();
  ctx.strokeStyle = "rgba(126, 231, 208, .5)";
  ctx.lineWidth = 2;
  const bx = ox - 12;
  const by = oy - 12;
  const bw = drawW + 24;
  const bh = drawH + 24;
  const c = 18;
  for (const [x, y, dx, dy] of [
    [bx, by, 1, 1],
    [bx + bw, by, -1, 1],
    [bx, by + bh, 1, -1],
    [bx + bw, by + bh, -1, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(x, y + dy * c);
    ctx.lineTo(x, y);
    ctx.lineTo(x + dx * c, y);
    ctx.stroke();
  }
  ctx.restore();

  // HUD: заголовок.
  ctx.save();
  ctx.fillStyle = "rgba(126, 231, 208, .8)";
  ctx.font = "700 10px 'Segoe UI', sans-serif";
  ctx.fillText("TACTICAL REPLAY", 28, 30);
  ctx.fillStyle = "#f3f6ff";
  ctx.font = "700 17px 'Segoe UI', sans-serif";
  ctx.fillText(opts.title || "Карта ГВГ", 28, 52);

  // HUD: текущее время и прогресс.
  const progress = Math.min(1, Math.max(0, (cutoff - range.t0) / range.duration));
  const timeText = `${fmtClock(cutoff - range.t0)} / ${fmtClock(range.duration)}`;
  ctx.font = "700 13px 'Consolas', monospace";
  const tw = ctx.measureText(timeText).width + 24;
  const tx = W - 28 - tw;
  ctx.fillStyle = "rgba(7, 12, 24, .78)";
  roundRect(ctx, tx, 18, tw, 34, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(106, 160, 240, .3)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#f3f6ff";
  ctx.textBaseline = "middle";
  ctx.fillText(timeText, tx + 12, 35);
  ctx.fillStyle = "rgba(106, 160, 240, .22)";
  roundRect(ctx, tx, 58, tw, 4, 2);
  ctx.fill();
  ctx.fillStyle = "#6ee7d0";
  roundRect(ctx, tx, 58, Math.max(2, tw * progress), 4, 2);
  ctx.fill();

  // HUD: легенда снизу.
  const legend: [string, string][] = [
    ["●", "Eternals"],
    ["●", "Aura"],
    ["●", "другие кланы"],
    ["◆", "дракон"],
    ["▰", "машина"],
    ["☠", "смерть"],
  ];
  const legendColors = ["#ff7a70", "#5aa9ff", "#94a3b8", "#f0ba62", "#f7cf73", "#ff7a80"];
  let lx = 28;
  ctx.font = "600 11px 'Segoe UI', sans-serif";
  ctx.textBaseline = "middle";
  legend.forEach(([sym, label], i) => {
    ctx.fillStyle = legendColors[i];
    ctx.fillText(sym, lx, H - 27);
    lx += ctx.measureText(sym).width + 5;
    ctx.fillStyle = "#9aa7bd";
    ctx.fillText(label, lx, H - 27);
    lx += ctx.measureText(label).width + 16;
  });
  const stats = `точек: ${map.points ?? 0} · игроков: ${map.tracks?.length ?? 0} · драконов: ${map.dragons?.length ?? 0}`;
  ctx.font = "600 11px 'Segoe UI', sans-serif";
  ctx.fillStyle = "rgba(154, 167, 189, .9)";
  ctx.textAlign = "right";
  ctx.fillText(stats, W - 28, H - 27);
  ctx.restore();
}

/** Записать мини-видео карты (WebM) на выбранную длительность. */
export async function recordChronicleMapVideo(
  canvas: HTMLCanvasElement,
  map: GvgMap,
  opts: Omit<ChronicleMapOptions, "cutoff">,
  durationSec: number,
  fps: number,
  onProgress?: (ratio: number) => void,
): Promise<Blob> {
  if (typeof MediaRecorder === "undefined" || typeof canvas.captureStream !== "function") {
    throw new Error("Видео не поддерживается этим окном");
  }
  const fpsSafe = Math.min(30, Math.max(12, Math.round(fps)));
  const frames = Math.max(2, Math.round(durationSec * fpsSafe));
  let stream = canvas.captureStream(0);
  let track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  if (!track || typeof track.requestFrame !== "function") {
    stream.getTracks().forEach((t) => t.stop());
    stream = canvas.captureStream(fpsSafe);
    track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  }
  const mimes = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  const mime = mimes.find((m) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 }) : new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size) chunks.push(ev.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  let started = false;
  try {
    recorder.start();
    started = true;
    for (let i = 0; i < frames; i++) {
      const ratio = frames > 1 ? i / (frames - 1) : 1;
      const cutoff = timeAtU(opts.range, ratio);
      drawChronicleMap(canvas, map, { ...opts, cutoff });
      track.requestFrame?.();
      onProgress?.(ratio);
      await delay(Math.round(1000 / fpsSafe));
    }
    await delay(120);
  } finally {
    if (started) {
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
    }
    stream.getTracks().forEach((t) => t.stop());
  }
  onProgress?.(1);
  return new Blob(chunks, { type: mime || "video/webm" });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}
