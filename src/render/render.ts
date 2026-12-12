import type { Skia as SkiaValue, SkImage, SkRuntimeEffect, SkSurface } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import { MAX_PUSH, type AdjustOp, type BackgroundOp, type HealOp, type ProjectDoc, type RemoveOp, type RetouchOp, type Stroke } from '../project/types';
import { getMask } from './maskStore';
import { geometryMatrix, getGeometry, outputSize, type Mat } from '../project/geometry';
import { ADJUST_SKSL, BGCOMP_SKSL, BGONLY_SKSL, HEAL_SKSL, RETOUCH_SKSL, SEG_SKSL, SKIN_SKSL, WARP_SKSL } from './shaders';
import type { Window } from './healSource';

// Numeric enum values from @shopify/react-native-skia (kept literal so this file also runs headless in Node tests).
const CLAMP = 0; // TileMode.Clamp
const LINEAR = 1; // FilterMode.Linear
const MIP_NONE = 0; // MipmapMode.None
const MIP_LINEAR = 2; // MipmapMode.Linear
const STROKE = 1; // PaintStyle.Stroke
const ROUND = 1; // StrokeCap.Round / StrokeJoin.Round
const DST_OUT = 8; // BlendMode.DstOut
const DST_IN = 6; // BlendMode.DstIn
const BLUR_NORMAL = 0; // BlurStyle.Normal
const RGBA_8888 = 4; // ColorType.RGBA_8888
const UNPREMUL = 3; // AlphaType.Unpremul
export const FORMAT_JPEG = 3; // ImageFormat.JPEG
export const FORMAT_PNG = 4; // ImageFormat.PNG

interface Effects {
  heal: SkRuntimeEffect;
  adjust: SkRuntimeEffect;
  retouch: SkRuntimeEffect;
  skin: SkRuntimeEffect;
  seg: SkRuntimeEffect;
  bgonly: SkRuntimeEffect;
  bgcomp: SkRuntimeEffect;
  warp: SkRuntimeEffect;
}
const cache = new WeakMap<object, Effects>();
function effects(Skia: SkiaApi): Effects {
  let e = cache.get(Skia);
  if (!e) {
    const heal = Skia.RuntimeEffect.Make(HEAL_SKSL);
    const adjust = Skia.RuntimeEffect.Make(ADJUST_SKSL);
    const retouch = Skia.RuntimeEffect.Make(RETOUCH_SKSL);
    const skin = Skia.RuntimeEffect.Make(SKIN_SKSL);
    const seg = Skia.RuntimeEffect.Make(SEG_SKSL);
    const bgonly = Skia.RuntimeEffect.Make(BGONLY_SKSL);
    const bgcomp = Skia.RuntimeEffect.Make(BGCOMP_SKSL);
    const warp = Skia.RuntimeEffect.Make(WARP_SKSL);
    if (!heal || !adjust || !retouch || !skin || !seg || !bgonly || !bgcomp || !warp) throw new Error('shader compile failed');
    e = { heal, adjust, retouch, skin, seg, bgonly, bgcomp, warp };
    cache.set(Skia, e);
  }
  return e;
}

export function surface(Skia: SkiaApi, w: number, h: number): SkSurface {
  const s = Skia.Surface.MakeOffscreen(w, h);
  if (!s) throw new Error(`offscreen surface ${w}x${h} failed`);
  return s;
}

export const toSk = (Skia: SkiaApi, m: Mat) => Skia.Matrix([m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1]);

export interface RenderOptions {
  /** output px per orig-px (1 = full resolution export) */
  scale: number;
  /** false = "before": skip heal/adjust but keep geometry (same framing) */
  edits?: boolean;
  /** false = show the whole uncropped original composition */
  geometry?: boolean;
}

/**
 * Stage A: original at `scale` with heal ops applied (orig-px space).
 * Each heal samples the result of the previous ones.
 */
export function renderHealed(Skia: SkiaApi, original: SkImage, doc: ProjectDoc, scale: number, edits = true): SkImage {
  const W = Math.max(1, Math.round(doc.source.width * scale));
  const H = Math.max(1, Math.round(doc.source.height * scale));
  const surf = surface(Skia, W, H);
  const canvas = surf.getCanvas();
  const paint = Skia.Paint();
  canvas.drawImageRectOptions(
    original,
    Skia.XYWHRect(0, 0, original.width(), original.height()),
    Skia.XYWHRect(0, 0, W, H),
    LINEAR,
    scale < 1 ? MIP_LINEAR : MIP_NONE,
    paint,
  );
  if (edits) {
    const { heal, retouch } = effects(Skia);
    const sx = W / doc.source.width, sy = H / doc.source.height;
    drawRemovals(Skia, canvas, doc, doc.ops.length, sx);
    for (const op of doc.ops) {
      if (op.type !== 'heal' || !op.enabled || op.strength <= 0) continue;
      surf.flush();
      const snap = surf.makeImageSnapshot();
      const p = Skia.Paint();
      p.setShader(
        heal.makeShaderWithChildren(
          [op.x * sx, op.y * sy, op.sx * sx, op.sy * sy, op.r * sx, op.offset[0], op.offset[1], op.offset[2], op.strength],
          [snap.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE)],
        ),
      );
      canvas.drawCircle(op.x * sx, op.y * sy, op.r * sx, p);
    }
    for (const op of doc.ops) {
      if (op.type !== 'retouch' || !op.enabled || op.strength <= 0 || (!op.auto && !op.strokes.length)) continue;
      surf.flush();
      const snap = surf.makeImageSnapshot();
      const side = Math.max(doc.source.width, doc.source.height) * sx;
      const lo = blurred(Skia, snap, Math.max(0.5, side * 0.006));
      const mid =
        op.effect === 'smooth' ? blurred(Skia, snap, Math.max(0.5, side * 0.0012)) : op.effect === 'redness' ? blurred(Skia, snap, side * 0.03) : lo;
      const mask = renderMask(Skia, op, lo, sx, W, H);
      const sh = (i: SkImage) => i.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE);
      const p = Skia.Paint();
      const tint = op.color ?? [1, 1, 1];
      p.setShader(retouch.makeShaderWithChildren([EFFECT_INDEX[op.effect], op.strength, tint[0], tint[1], tint[2]], [sh(snap), sh(lo), sh(mid), sh(mask)]));
      canvas.drawRect(Skia.XYWHRect(0, 0, W, H), p);
    }
    const bgop = activeBackground(doc);
    surf.flush();
    const base = bgop ? surf.makeImageSnapshot() : null;
    const fg = bgop && base ? subjectMask(Skia, doc.id, bgop, sx, base) : null;
    if (bgop && fg && base) {
      const snap = base;
      const sh = (i: SkImage) => i.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE);
      // normalised convolution: blur (colour·weight, weight), divide in the composite shader.
      // blur: weight = background → background without subject colours (no halo).
      // remove: weight = solid subject → subject colour estimate for edge decontamination.
      const remove = bgop.mode === 'remove';
      const only = surface(Skia, W, H);
      const q = Skia.Paint();
      q.setShader(effects(Skia).bgonly.makeShaderWithChildren([remove ? 1 : 0], [sh(snap), sh(fg)]));
      only.getCanvas().drawRect(Skia.XYWHRect(0, 0, W, H), q);
      only.flush();
      const side = Math.max(doc.source.width, doc.source.height) * sx;
      const bg = blurred(Skia, only.makeImageSnapshot(), Math.max(0.5, remove ? side * 0.004 : side * 0.03 * bgop.amount));
      const p = Skia.Paint();
      p.setShader(effects(Skia).bgcomp.makeShaderWithChildren([bgop.mode === 'remove' ? 1 : 0], [sh(snap), sh(fg), sh(bg)]));
      p.setBlendMode(1 as never); // Src: replace, so "remove" leaves real transparency
      canvas.drawRect(Skia.XYWHRect(0, 0, W, H), p);
    }
    for (const op of doc.ops) {
      if (op.type !== 'warp' || !op.enabled) continue;
      for (const push of op.pushes) {
        const len = Math.hypot(push.dx, push.dy);
        if (len === 0 || push.r <= 0) continue;
        const k = Math.min(1, (MAX_PUSH * push.r) / len); // cap: no folding, stays a gentle nudge
        const cx = push.x * sx, cy = push.y * sy, dx = push.dx * k * sx, dy = push.dy * k * sy, r = push.r * sx;
        surf.flush();
        const snap = surf.makeImageSnapshot();
        const p = Skia.Paint();
        p.setShader(effects(Skia).warp.makeShaderWithChildren([cx, cy, dx, dy, r], [snap.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE)]));
        p.setBlendMode(1 as never); // Src: keep alpha exact on transparent exports
        canvas.drawRect(Skia.XYWHRect(cx + dx / 2 - r, cy + dy / 2 - r, 2 * r, 2 * r), p);
      }
    }
  }
  surf.flush();
  return surf.makeImageSnapshot();
}

export const activeBackground = (doc: ProjectDoc) =>
  doc.ops.find((o): o is BackgroundOp => o.type === 'background' && o.enabled && !!getMask(doc.id, o.maskFile)) ?? null;

/** Subject coverage (alpha) at the given scale: refined segmentation, then strokes (paint = subject, erase = background). */
export function subjectMask(Skia: SkiaApi, draftId: string, op: BackgroundOp, scale: number, img: SkImage): SkImage | null {
  const seg = getMask(draftId, op.maskFile);
  if (!seg) return null;
  const W = img.width(), H = img.height();
  const surf = surface(Skia, W, H);
  const canvas = surf.getCanvas();
  canvas.clear(Skia.Color('transparent'));
  const p = Skia.Paint();
  const m = Skia.Matrix().scale(W / seg.width(), H / seg.height());
  p.setShader(
    effects(Skia).seg.makeShaderWithChildren(
      [Math.max(W / seg.width(), H / seg.height())],
      [seg.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE, m), img.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE)],
    ),
  );
  canvas.drawRect(Skia.XYWHRect(0, 0, W, H), p);
  drawStrokes(Skia, canvas, op.strokes, scale);
  surf.flush();
  return surf.makeImageSnapshot();
}

const EFFECT_INDEX: Record<RetouchOp['effect'], number> = { smooth: 0, redness: 1, undereye: 2, teeth: 3, lips: 4, eyes: 4, hair: 4, blush: 5 };

function blurred(Skia: SkiaApi, img: SkImage, sigma: number): SkImage {
  const surf = surface(Skia, img.width(), img.height());
  const p = Skia.Paint();
  p.setImageFilter(Skia.ImageFilter.MakeBlur(sigma, sigma, CLAMP as never, null));
  surf.getCanvas().drawImage(img, 0, 0, p);
  surf.flush();
  return surf.makeImageSnapshot();
}

/**
 * Mask for one retouch op at the given scale (px per orig-px). Alpha = coverage.
 * Auto: skin likelihood of the blurred image. Then strokes in order: paint adds, erase removes; edges feathered.
 */
export function renderMask(Skia: SkiaApi, op: RetouchOp, lo: SkImage | null, scale: number, W: number, H: number): SkImage {
  const surf = surface(Skia, W, H);
  const canvas = surf.getCanvas();
  canvas.clear(Skia.Color('transparent'));
  const region = op.auto && op.seed && lo ? skinRegion(Skia, lo, op.seed.x * scale, op.seed.y * scale) : null;
  if (region && lo) {
    const p = Skia.Paint();
    p.setShader(effects(Skia).skin.makeShaderWithChildren([], [lo.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE)]));
    canvas.drawRect(Skia.XYWHRect(0, 0, W, H), p);
    const k = W / region.width();
    const q = Skia.Paint();
    q.setBlendMode(DST_IN as never);
    q.setImageFilter(Skia.ImageFilter.MakeBlur(k * 1.2, k * 1.2, CLAMP as never, null));
    canvas.drawImageRectOptions(region, Skia.XYWHRect(0, 0, region.width(), region.height()), Skia.XYWHRect(0, 0, W, H), LINEAR, MIP_NONE, q);
  }
  drawStrokes(Skia, canvas, op.strokes, scale);
  surf.flush();
  return surf.makeImageSnapshot();
}

/** Stage B: adjust + geometry on top of a stage-A image. */
export function renderFinal(Skia: SkiaApi, healed: SkImage, doc: ProjectDoc, opts: RenderOptions): SkImage {
  const s = opts.scale;
  const geo = opts.geometry === false ? undefined : getGeometry(doc);
  const out = outputSize(geo, doc.source.width, doc.source.height);
  const W = Math.max(1, Math.round(out.w * s)), H = Math.max(1, Math.round(out.h * s));
  const surf = surface(Skia, W, H);
  const canvas = surf.getCanvas();
  canvas.clear(Skia.Color(opts.edits !== false && activeBackground(doc)?.mode === 'remove' ? 'transparent' : 'black'));
  const m = geometryMatrix(geo, doc.source.width, doc.source.height);
  // conjugate with the scale: scaled output = S · M · S⁻¹ applied to stage-A px
  canvas.concat(toSk(Skia, [m[0], m[1], m[2], m[3], m[4] * s, m[5] * s]));
  const src = healed.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE);
  const adjust = doc.ops.find((o): o is AdjustOp => o.type === 'adjust');
  const paint = Skia.Paint();
  if (opts.edits !== false && adjust?.enabled) {
    const a = adjust.params;
    paint.setShader(
      effects(Skia).adjust.makeShaderWithChildren(
        [a.exposure, a.contrast, a.highlights, a.shadows, a.saturation, a.warmth],
        [src],
      ),
    );
  } else paint.setShader(src);
  canvas.drawRect(Skia.XYWHRect(0, 0, healed.width(), healed.height()), paint);
  surf.flush();
  return surf.makeImageSnapshot();
}

export function renderDoc(Skia: SkiaApi, original: SkImage, doc: ProjectDoc, opts: RenderOptions): SkImage {
  return renderFinal(Skia, renderHealed(Skia, original, doc, opts.scale, opts.edits !== false), doc, opts);
}

/** Read a small RGBA window (for heal source search) from a stage-A image; coords in that image's px. */
export function readWindow(img: SkImage, cx: number, cy: number, half: number): Window | null {
  const x0 = Math.max(0, Math.floor(cx - half)), y0 = Math.max(0, Math.floor(cy - half));
  const x1 = Math.min(img.width(), Math.ceil(cx + half)), y1 = Math.min(img.height(), Math.ceil(cy + half));
  const width = x1 - x0, height = y1 - y0;
  if (width < 2 || height < 2) return null;
  const data = img.readPixels(x0, y0, { width, height, colorType: RGBA_8888, alphaType: UNPREMUL } as never);
  if (!data || data instanceof Float32Array) return null;
  return { data, width, height, x0, y0 };
}

export type { HealOp };

/** Accepted object removals (ops before index `upto`), drawn as their stored layers. Missing layer = skipped. */
export function drawRemovals(Skia: SkiaApi, canvas: ReturnType<SkSurface['getCanvas']>, doc: ProjectDoc, upto: number, scale: number) {
  for (const op of doc.ops.slice(0, upto)) {
    if (op.type !== 'remove' || !op.enabled) continue;
    const layer = getMask(doc.id, op.layerFile);
    if (!layer) continue;
    const [x, y, w, h] = op.box;
    canvas.drawImageRectOptions(layer, Skia.XYWHRect(0, 0, layer.width(), layer.height()), Skia.XYWHRect(x * scale, y * scale, w * scale, h * scale), LINEAR, MIP_NONE, Skia.Paint());
  }
}
export type { RemoveOp };

/** hard = full-width, unfeathered (object-removal holes); default = soft retouch mask. */
export function drawStrokes(Skia: SkiaApi, canvas: ReturnType<SkSurface['getCanvas']>, strokes: Stroke[], scale: number, hard = false) {
  for (const st of strokes) {
    if (st.pts.length < 2) continue;
    const r = st.r * scale;
    const p = Skia.Paint();
    p.setAntiAlias(true);
    p.setColor(Skia.Color('white'));
    p.setStyle(STROKE as never);
    p.setStrokeCap(ROUND as never);
    p.setStrokeJoin(ROUND as never);
    p.setStrokeWidth(r * 2 * (hard ? 1 : 0.75));
    if (!hard) p.setMaskFilter(Skia.MaskFilter.MakeBlur(BLUR_NORMAL as never, Math.max(0.3, r * 0.25), false));
    if (st.mode === 'erase') p.setBlendMode(DST_OUT as never);
    canvas.drawPath(strokePath(Skia, st.pts, scale), p);
  }
}

/** Smooth curve through the sampled points (quadratic segments between midpoints): no corners from finger jitter. */
export function strokePath(Skia: SkiaApi, pts: number[], scale: number) {
  const path = Skia.PathBuilder.Make();
  const n = pts.length / 2;
  path.moveTo(pts[0] * scale, pts[1] * scale);
  if (n === 1) path.lineTo(pts[0] * scale + 0.01, pts[1] * scale);
  else if (n === 2) path.lineTo(pts[2] * scale, pts[3] * scale);
  else {
    for (let i = 1; i < n - 1; i++) {
      const x = pts[i * 2] * scale, y = pts[i * 2 + 1] * scale;
      path.quadTo(x, y, (x + pts[i * 2 + 2] * scale) / 2, (y + pts[i * 2 + 3] * scale) / 2);
    }
    path.lineTo(pts[n * 2 - 2] * scale, pts[n * 2 - 1] * scale);
  }
  return path.detach();
}

const REGION_SIDE = 160;

/**
 * Skin region connected to the tapped point, on a small fixed-size grid (same result for preview and export).
 * Keeps one face (and its neck/ears) and drops skin-coloured background and other faces. Null = no skin at the tap.
 */
export function skinRegion(Skia: SkiaApi, lo: SkImage, sx: number, sy: number): SkImage | null {
  const k = REGION_SIDE / Math.max(lo.width(), lo.height());
  const w = Math.max(1, Math.round(lo.width() * k)), h = Math.max(1, Math.round(lo.height() * k));
  const surf = surface(Skia, w, h);
  const p = Skia.Paint();
  p.setShader(lo.makeShaderOptions(CLAMP, CLAMP, LINEAR, MIP_NONE, Skia.Matrix().scale(k, k)));
  surf.getCanvas().drawRect(Skia.XYWHRect(0, 0, w, h), p);
  surf.flush();
  const px = surf.makeImageSnapshot().readPixels(0, 0, { width: w, height: h, colorType: RGBA_8888, alphaType: UNPREMUL } as never);
  if (!px || px instanceof Float32Array) return null;
  // chroma (Cb, Cr) and luma per cell, 0..1
  const cb = new Float32Array(w * h), cr = new Float32Array(w * h), ly = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4] / 255, g = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    ly[i] = y;
    cb[i] = 0.5 + (b - y) * 0.564;
    cr[i] = 0.5 + (r - y) * 0.713;
  }
  const skin = (i: number) => ly[i] > 0.06 && cb[i] > 0.27 && cb[i] < 0.53 && cr[i] > 0.51 && cr[i] < 0.76;
  // start at the nearest skin cell within a few cells of the tap
  const cx = Math.round(sx * k), cy = Math.round(sy * k);
  let start = -1;
  for (let r = 0; r <= 4 && start < 0; r++)
    for (let y = cy - r; y <= cy + r && start < 0; y++)
      for (let x = cx - r; x <= cx + r; x++)
        if (x >= 0 && y >= 0 && x < w && y < h && skin(y * w + x)) {
          start = y * w + x;
          break;
        }
  if (start < 0) return null;
  // reference chroma = median of the skin cells around the tap; grow only through similar chroma,
  // so skin-coloured walls/curtains and other people (different chroma) stay out
  const near: number[] = [];
  const sx0 = start % w, sy0 = (start - sx0) / w;
  for (let y = sy0 - 3; y <= sy0 + 3; y++)
    for (let x = sx0 - 3; x <= sx0 + 3; x++) if (x >= 0 && y >= 0 && x < w && y < h && skin(y * w + x)) near.push(y * w + x);
  const med = (a: number[]) => a.sort((u, v) => u - v)[a.length >> 1];
  const rb = med(near.map((i) => cb[i])), rr = med(near.map((i) => cr[i]));
  const sim = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) sim[i] = skin(i) && Math.hypot(cb[i] - rb, cr[i] - rr) < 0.05 ? 1 : 0;
  // grow through "core" cells only (cell and its 4 neighbours similar): one-cell-wide bridges,
  // e.g. an ear touching a curtain, do not leak the region into the background
  const core = (i: number) => {
    const x = i % w;
    return sim[i] && x > 0 && x < w - 1 && i >= w && i < w * (h - 1) && sim[i - 1] && sim[i + 1] && sim[i - w] && sim[i + w];
  };
  let seed = -1;
  for (let r = 0; r <= 4 && seed < 0; r++)
    for (let y = sy0 - r; y <= sy0 + r && seed < 0; y++)
      for (let x = sx0 - r; x <= sx0 + r; x++)
        if (x >= 0 && y >= 0 && x < w && y < h && core(y * w + x)) {
          seed = y * w + x;
          break;
        }
  if (seed < 0) return null;
  let reg = new Uint8Array(w * h);
  const stack = [seed];
  reg[seed] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
      // luma/chroma step between neighbours = an object boundary (ear against curtain, jaw against wall)
      if (j >= 0 && !reg[j] && core(j) && Math.abs(ly[j] - ly[i]) < 0.05 && Math.hypot(cb[j] - cb[i], cr[j] - cr[i]) < 0.015)
        (reg[j] = 1), stack.push(j);
  }
  // dilate twice (undo the erosion + small margin)
  for (let pass = 0; pass < 2; pass++) {
    const d = reg.slice();
    for (let i = 0; i < w * h; i++) {
      if (reg[i]) continue;
      const x = i % w;
      if ((x > 0 && reg[i - 1]) || (x < w - 1 && reg[i + 1]) || (i >= w && reg[i - w]) || (i < w * (h - 1) && reg[i + w])) d[i] = 1;
    }
    reg = d;
  }
  // fill holes (eyes, brows, mouth): the full-res skin mask and the edge guard keep those untouched
  const outside = new Uint8Array(w * h);
  const q: number[] = [];
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w;
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !reg[i]) (outside[i] = 1), q.push(i);
  }
  while (q.length) {
    const i = q.pop()!;
    const x = i % w, y = (i - x) / w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
      if (j >= 0 && !outside[j] && !reg[j]) (outside[j] = 1), q.push(j);
  }
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) if (!outside[i]) out.fill(255, i * 4, i * 4 + 4);
  return Skia.Image.MakeImage({ width: w, height: h, colorType: RGBA_8888, alphaType: 1 } as never, Skia.Data.fromBytes(out), w * 4);
}

/** Mask of one retouch op over a stage-A image (for the on-screen mask overlay). */
export function maskPreview(Skia: SkiaApi, op: RetouchOp, img: SkImage, scale: number, srcW: number, srcH: number): SkImage {
  const lo = op.auto ? blurred(Skia, img, Math.max(0.5, Math.max(srcW, srcH) * scale * 0.006)) : null;
  return renderMask(Skia, op, lo, scale, img.width(), img.height());
}
