/** Новый рендер карты ГВГ для «Хроники»: тёмный тактический план с подложкой. */
import type { GvgDeath, GvgMap, GvgMapTrack } from "../types";
import { isGap, machineStatus, pointAt, prepareTrack } from "./map-track";
import type { PreparedTrack } from "./map-track";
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
  /** Приближение карты: 1 — вписать целиком, до 6. */
  zoom?: number;
  panX?: number;
  panY?: number;
}

type MapPoint = [number, number, number];

/** Те же коэффициенты мира→пиксели подложки 600×450, что и в старом разборе. */
const BG_AX = 0.4122958299;
const BG_BX = 300.1453891;
const BG_AY = -0.3958833598;
const BG_BY = -179.4740546;
const BG_X0 = (0 - BG_BX) / BG_AX;
const BG_X1 = (600 - BG_BX) / BG_AX;
const BG_ZTOP0 = (0 - BG_BY) / BG_AY;
const BG_ZBOT0 = (450 - BG_BY) / BG_AY;
const BG_CZ = (BG_ZTOP0 + BG_ZBOT0) / 2;
const BG_ZSTEP = 2048;

/**
 * Обрезка подложки: убираем декоративную рамку и баннер, оставляя само поле
 * боя. Доли считаются от полного изображения, поэтому привязка мира не едет.
 */
const BG_CROP = { fx: 64 / 600, fy: 42 / 450, fw: 472 / 600, fh: 366 / 450 };

const MAP_BG_URL = "gvg-map.jpg";

interface BgImage {
  img: HTMLImageElement;
  ready: boolean;
}

const bgImage: BgImage = { img: new Image(), ready: false };

/** Готова ли подложка (нужно на случай, если картинка загрузилась до монтирования страницы). */
export function mapBackgroundReady(): boolean {
  return bgImage.ready;
}

function loadBackground(): void {
  if (bgImage.ready) return;
  bgImage.img.onload = () => {
    bgImage.ready = true;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("chr-map-bg-ready"));
    }
  };
  bgImage.img.onerror = () => {
    bgImage.ready = false;
  };
  bgImage.img.src = MAP_BG_URL;
}

if (typeof window !== "undefined") {
  loadBackground();
}

/** Прямоугольник мира, который занимает обрезанная подложка (с учётом окна 22:00). */
function backgroundWorldRect(map: GvgMap): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  shift: number;
} {
  const cz = (map.min_z + map.max_z) / 2;
  const shift = Number.isFinite(cz) ? Math.round((cz - BG_CZ) / BG_ZSTEP) * BG_ZSTEP : 0;
  const minX = BG_X0 + BG_CROP.fx * (BG_X1 - BG_X0);
  const maxX = BG_X0 + (BG_CROP.fx + BG_CROP.fw) * (BG_X1 - BG_X0);
  const zAtY = (fy: number) => {
    const py = fy * 450;
    return (py - BG_BY) / BG_AY + shift;
  };
  return {
    minX,
    maxX,
    minZ: zAtY(BG_CROP.fy + BG_CROP.fh),
    maxZ: zAtY(BG_CROP.fy),
    shift,
  };
}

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

interface TrackInfo {
  prep: PreparedTrack;
  first: number;
  last: number;
}

const trackInfoCache = new WeakMap<GvgMapTrack, TrackInfo>();
function trackInfo(track: GvgMapTrack): TrackInfo {
  let info = trackInfoCache.get(track);
  if (!info) {
    const prep = prepareTrack(track.points ?? []);
    info = {
      prep,
      first: prep.points[0]?.[0] ?? Number.NaN,
      last: prep.points[prep.points.length - 1]?.[0] ?? Number.NaN,
    };
    trackInfoCache.set(track, info);
  }
  return info;
}

function prefixEnd(points: MapPoint[], cutoff: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][0] <= cutoff) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Нарисовать префикс трека до cutoff, не копируя массив точек на каждом кадре. */
function strokeTrackPrefix(
  ctx: CanvasRenderingContext2D,
  info: TrackInfo,
  cutoff: number,
  px: (x: number) => number,
  pz: (z: number) => number,
  color: string,
  width: number,
  alpha = 1,
  glow = 0,
): void {
  const pts = info.prep.points;
  if (pts.length < 2) return;
  const count = prefixEnd(pts, cutoff);
  if (count <= 0) return;
  const endPos = pointAt(pts, cutoff);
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
  ctx.beginPath();
  let inSeg = false;
  let prev: MapPoint | undefined;
  for (let i = 0; i < count; i++) {
    const p = pts[i];
    if (prev && isGap(prev, p)) {
      inSeg = false;
    }
    const x = px(p[1]);
    const y = pz(p[2]);
    if (!inSeg) {
      ctx.moveTo(x, y);
      inSeg = true;
    } else {
      ctx.lineTo(x, y);
    }
    prev = p;
  }
  if (endPos && prev) {
    const last = pts[count - 1];
    if (endPos.x !== last[1] || endPos.z !== last[2]) {
      if (isGap(prev, [cutoff, endPos.x, endPos.z])) {
        ctx.moveTo(px(endPos.x), pz(endPos.z));
      } else {
        ctx.lineTo(px(endPos.x), pz(endPos.z));
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

interface DeathMark {
  d: GvgDeath;
  x: number;
  z: number;
}

interface MapViewCache {
  tracksByWeight: GvgMapTrack[];
  trackById: Map<number, GvgMapTrack>;
  deaths: DeathMark[];
  maxHeat: number;
}

const mapCache = new WeakMap<GvgMap, MapViewCache>();
function mapViewCache(map: GvgMap): MapViewCache {
  let cache = mapCache.get(map);
  if (!cache) {
    const trackById = new Map<number, GvgMapTrack>();
    for (const t of map.tracks ?? []) trackById.set(t.id, t);
    const marks: DeathMark[] = [];
    for (const d of map.deaths ?? []) {
      let x = d.x;
      let z = d.z;
      if (x == null || z == null) {
        const tr = trackById.get(d.victim);
        if (!tr) continue;
        const pos = pointAt(trackInfo(tr).prep.points, d.time);
        if (!pos) continue;
        x = pos.x;
        z = pos.z;
      }
      marks.push({ d, x, z });
    }
    cache = {
      tracksByWeight: [...(map.tracks ?? [])].sort((a, b) => b.points.length - a.points.length),
      trackById,
      deaths: marks,
      maxHeat: Math.max(1, ...(map.heat ?? []).map((c) => c.n)),
    };
    mapCache.set(map, cache);
  }
  return cache;
}

interface BackdropCache {
  key: string;
  canvas: HTMLCanvasElement;
}

let backdropCache: BackdropCache | null = null;

/** Статичная часть фона (градиент, сетка, подложка) кэшируется между кадрами. */
function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  frame: { x: number; y: number; w: number; h: number },
  clip?: { x: number; y: number; w: number; h: number },
): void {
  const ck = clip ? `${clip.x.toFixed(1)},${clip.y.toFixed(1)},${clip.w.toFixed(1)},${clip.h.toFixed(1)}` : "-";
  const key = `${W}x${H}|${frame.x.toFixed(1)},${frame.y.toFixed(1)},${frame.w.toFixed(1)},${frame.h.toFixed(1)}|${ck}|${bgImage.ready ? 1 : 0}`;
  if (!backdropCache || backdropCache.key !== key) {
    const off = document.createElement("canvas");
    off.width = W;
    off.height = H;
    const octx = off.getContext("2d");
    if (!octx) return;
    paintBackdrop(octx, W, H, frame, clip);
    backdropCache = { key, canvas: off };
  }
  ctx.drawImage(backdropCache.canvas, 0, 0);
}

function paintBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  frame: { x: number; y: number; w: number; h: number },
  clip?: { x: number; y: number; w: number; h: number },
): void {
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

  // Сетка на фоне.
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

  ctx.save();
  if (clip) {
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
  }
  if (bgImage.ready) {
    const img = bgImage.img;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      img,
      BG_CROP.fx * img.naturalWidth,
      BG_CROP.fy * img.naturalHeight,
      BG_CROP.fw * img.naturalWidth,
      BG_CROP.fh * img.naturalHeight,
      frame.x,
      frame.y,
      frame.w,
      frame.h,
    );
    // Тёмная тонировка под ночную палитру хроники.
    ctx.fillStyle = "rgba(7, 14, 30, .4)";
    ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
    const shade = ctx.createLinearGradient(frame.x, frame.y, frame.x + frame.w, frame.y + frame.h);
    shade.addColorStop(0, "rgba(7, 13, 27, .2)");
    shade.addColorStop(0.5, "rgba(7, 13, 27, 0)");
    shade.addColorStop(1, "rgba(5, 10, 22, .42)");
    ctx.fillStyle = shade;
    ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
    ctx.restore();
  } else {
    // Схематичная подложка, пока картинка не загрузилась.
    ctx.save();
    ctx.fillStyle = "#101a2b";
    ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
    ctx.strokeStyle = "rgba(106, 160, 240, .2)";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
    ctx.restore();
  }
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

  const padX = 42;
  const padTop = 76;
  const padBottom = 58;
  const innerW = Math.max(1, W - padX * 2);
  const innerH = Math.max(1, H - padTop - padBottom);
  const view = backgroundWorldRect(map);
  const spanX = Math.max(1, view.maxX - view.minX);
  const spanZ = Math.max(1, view.maxZ - view.minZ);
  const sc = Math.min(innerW / spanX, innerH / spanZ);
  const drawW = spanX * sc;
  const drawH = spanZ * sc;
  const ox = padX + (innerW - drawW) / 2;
  const oy = padTop + (innerH - drawH) / 2;

  // Приближение: масштабируем проекцию вокруг центра поля.
  const zoom = Math.max(1, Math.min(6, opts.zoom ?? 1));
  const zW = drawW * zoom;
  const zH = drawH * zoom;
  const zX = ox - (zW - drawW) / 2 + (opts.panX ?? 0);
  const zY = oy - (zH - drawH) / 2 + (opts.panY ?? 0);
  const scZ = sc * zoom;
  const px = (x: number) => zX + (x - view.minX) * scZ;
  const pz = (z: number) => zY + (view.maxZ - z) * scZ;

  const frame = { x: ox, y: oy, w: drawW, h: drawH };
  drawBackdrop(ctx, W, H, { x: zX, y: zY, w: zW, h: zH }, frame);

  // Поле боя: лёгкая рамка и клип.
  ctx.save();
  roundRect(ctx, ox - 12, oy - 12, drawW + 24, drawH + 24, 18);
  ctx.fillStyle = "rgba(10, 19, 38, .28)";
  ctx.fill();
  ctx.strokeStyle = "rgba(106, 160, 240, .24)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.clip();

  // Окна событий: вертикальные световые полосы по времени.
  for (const i of map.intervals ?? []) {
    if (i.end < range.t0 || i.start > cutoff) continue;
    const a = Math.max(range.t0, i.start);
    const b = Math.min(cutoff, i.end);
    const x = ox + ((a - range.t0) / range.duration) * drawW;
    const w = Math.max(1, ((b - a) / range.duration) * drawW);
    const col = i.side ? clanColor(i.side) : "#f0ba62";
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.045;
    ctx.fillRect(x, oy - 12, w, drawH + 24);
    ctx.globalAlpha = 0.18;
    ctx.fillRect(x, oy - 12, 1.5, drawH + 24);
    ctx.globalAlpha = 1;
  }

  const cache = mapViewCache(map);

  // Тепло: где команды проводили больше всего времени.
  if (layers.heat) {
    const maxN = cache.maxHeat;
    const gw = 96;
    const gh = 72;
    const mapSpanX = Math.max(1, map.max_x - map.min_x);
    const mapSpanZ = Math.max(1, map.max_z - map.min_z);
    const cw = mapSpanX / (gw - 1);
    const ch = mapSpanZ / (gh - 1);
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
    for (const track of cache.tracksByWeight) {
      if (track.id === selected) continue;
      const info = trackInfo(track);
      if (!Number.isFinite(info.first) || info.first > cutoff) continue;
      if (Number.isFinite(info.last) && cutoff > info.last + 24) continue;
      const color = clanColor(track.guild);
      strokeTrackPrefix(
        ctx,
        info,
        cutoff,
        px,
        pz,
        color,
        selected != null ? 0.9 : 1.25,
        selected != null ? 0.1 : 0.3,
      );
      const pos = pointAt(info.prep.points, cutoff);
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
      const track = cache.trackById.get(selected);
      if (track) {
        const info = trackInfo(track);
        const color = clanColor(track.guild);
        strokeTrackPrefix(ctx, info, cutoff, px, pz, color, 3.2, 1, 16);
        const pos = pointAt(info.prep.points, cutoff);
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
      const info = trackInfo(machine);
      if (!Number.isFinite(info.first) || info.first > cutoff) continue;
      const status = machineStatus(machine, cutoff);
      if (!status.alive && cutoff > (info.last || cutoff) + 12) continue;
      strokeTrackPrefix(ctx, info, cutoff, px, pz, "#f0ba62", 2, 0.85, 8);
      const pos = pointAt(info.prep.points, cutoff) ?? {
        x: info.prep.points[info.prep.points.length - 1]?.[1],
        z: info.prep.points[info.prep.points.length - 1]?.[2],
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
        // Время, а не только миллионы HP: сколько машина уже в бою.
        const alive = Math.max(0, cutoff - info.first);
        const mm = Math.floor(alive / 60);
        const ss = Math.floor(alive % 60);
        const hp = status.hp != null ? ` · ${shortNum(status.hp)} HP` : "";
        pill(ctx, x + 10, z - 7, `машина · ${mm}:${String(ss).padStart(2, "0")}${hp}`, "#ffe7a8");
      }
    }
  }

  // Драконы.
  if (layers.dragons) {
    for (const dragon of map.dragons ?? []) {
      const info = trackInfo(dragon);
      if (!Number.isFinite(info.first) || info.first > cutoff) continue;
      ctx.save();
      ctx.setLineDash([7, 5]);
      strokeTrackPrefix(ctx, info, cutoff, px, pz, "#f0ba62", 2.4, 0.95, 12);
      ctx.restore();
      const pos = pointAt(info.prep.points, cutoff) ?? {
        x: info.prep.points[info.prep.points.length - 1]?.[1],
        z: info.prep.points[info.prep.points.length - 1]?.[2],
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
    for (const mark of cache.deaths) {
      const d = mark.d;
      if (d.time > cutoff) continue;
      const x = px(mark.x);
      const z = pz(mark.z);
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
