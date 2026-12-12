import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import type { AdjustParams, Op, RetouchOp } from '../project/types';
import { newId, RETOUCH_DEFAULT, ZERO_ADJUST } from '../project/types';
import { skinRegion } from '../render/render';

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const SIDE = 96;

function sample(Skia: SkiaApi, img: SkImage) {
  img = img.makeNonTextureImage() ?? img; // a GPU texture drawn into a CPU surface comes out empty on Android
  const k = SIDE / Math.max(img.width(), img.height());
  const w = Math.max(1, Math.round(img.width() * k)), h = Math.max(1, Math.round(img.height() * k));
  const surf = Skia.Surface.Make(w, h);
  if (!surf) return null;
  surf.getCanvas().drawImageRectOptions(img, Skia.XYWHRect(0, 0, img.width(), img.height()), Skia.XYWHRect(0, 0, w, h), 1 as never, 2 as never, Skia.Paint());
  surf.flush();
  const px = surf.makeImageSnapshot().readPixels(0, 0, { width: w, height: h, colorType: 4, alphaType: 3 } as never);
  return px && !(px instanceof Float32Array) ? { px, w, h } : null;
}

/** Gentle automatic light: mid-tones toward a natural level, protect clipped highlights, open deep shadows. */
export function autoLight(Skia: SkiaApi, img: SkImage, face?: SkImage | null): AdjustParams {
  const s = sample(Skia, img);
  if (!s) return ZERO_ADJUST;
  const fm = face ? sample(Skia, face) : null; // face region mask (alpha), same aspect
  const l: number[] = [], fl: number[] = [];
  for (let i = 0; i < s.w * s.h; i++) {
    const v = (0.2126 * s.px[i * 4] + 0.7152 * s.px[i * 4 + 1] + 0.0722 * s.px[i * 4 + 2]) / 255;
    l.push(v);
    if (fm && fm.w === s.w && fm.px[i * 4 + 3] > 128) fl.push(v);
  }
  l.sort((a, b) => a - b);
  fl.sort((a, b) => a - b);
  const q = (f: number) => l[Math.min(l.length - 1, Math.floor(f * l.length))];
  // portraits are metered on the face (a dark suit or bright sky must not drive the exposure)
  const metered = fl.length > 20 ? fl[fl.length >> 1] : q(0.5);
  const target = fl.length > 20 ? 0.52 : 0.45;
  const med = Math.max(0.02, metered);
  const clipped = l.filter((v) => v > 0.97).length / l.length;
  const dark = l.filter((v) => v < 0.08).length / l.length;
  const ev = Math.log2(target / med);
  const exposure = Math.abs(ev) < 0.15 ? 0 : clamp(ev * 0.5, -0.3, 0.3);
  return {
    ...ZERO_ADJUST,
    exposure: Math.round(exposure * 100) / 100,
    contrast: q(0.98) - q(0.02) < 0.6 ? 0.06 : 0,
    highlights: clipped > 0.02 || exposure > 0.1 ? -0.2 : 0,
    shadows: dark > 0.12 ? 0.15 : 0,
    saturation: 0.03,
  };
}

export interface FaceSeed {
  x: number;
  y: number;
  region: SkImage;
  score: number;
}

/**
 * Plausible faces, best first: skin regions grown from a grid of seeds, scored by size and shape.
 * Skin-coloured backgrounds (curtains, wood, walls) come out as tall solid strips or blocks that touch the
 * frame; faces are compact, irregular (eyes, mouth) and roughly as tall as wide, so those score low.
 */
export function findFaces(Skia: SkiaApi, img: SkImage, max = 3): FaceSeed[] {
  const found: (FaceSeed & { key: string; box: number[] })[] = [];
  for (let gy = 1; gy <= 6; gy++)
    for (let gx = 1; gx <= 6; gx++) {
      const x = (gx / 7) * img.width(), y = (gy / 8) * img.height();
      const r = skinRegion(Skia, img, x, y);
      if (!r) continue;
      const w = r.width(), h = r.height();
      const px = r.readPixels(0, 0, { width: w, height: h, colorType: 4, alphaType: 3 } as never);
      if (!px || px instanceof Float32Array) continue;
      let n = 0, x0 = w, x1 = -1, y0 = h, y1 = -1;
      for (let i = 0; i < w * h; i++)
        if (px[i * 4 + 3] > 128) {
          n++;
          const cx = i % w, cy = (i - cx) / w;
          if (cx < x0) x0 = cx;
          if (cx > x1) x1 = cx;
          if (cy < y0) y0 = cy;
          if (cy > y1) y1 = cy;
        }
      const share = n / (w * h);
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (share < 0.0015 || share > 0.45 || bw < 6 || bh < 6) continue;
      const key = `${x0},${y0},${x1},${y1}`;
      if (found.some((f) => f.key === key)) continue;
      const aspect = bh / bw, fill = n / (bw * bh);
      let score = share;
      if (aspect < 0.7 || aspect > 2) score *= 0.15; // strips: curtain folds, arms, a table edge
      if (fill > 0.85) score *= 0.2; // solid block: wall or fabric, a face has eyes and a mouth
      if (x0 === 0 || y0 === 0 || x1 === w - 1) score *= 0.5; // runs into the frame
      score *= 1.25 - (y0 + y1) / (2 * h) / 2; // faces sit high rather than low
      found.push({ x, y, region: r, score, key, box: [x0, y0, x1, y1] });
    }
  found.sort((a, b) => b.score - a.score);
  if (!found.length) return [];
  // other faces must be clearly face-like too, and separate from the ones already chosen
  const out: FaceSeed[] = [];
  const chosen: number[][] = [];
  for (const f of found) {
    if (out.length >= max || f.score < found[0].score * 0.3) break;
    const [a0, b0, a1, b1] = f.box;
    if (chosen.some(([c0, d0, c1, d1]) => a0 <= c1 && c0 <= a1 && b0 <= d1 && d0 <= b1)) continue;
    chosen.push(f.box);
    out.push({ x: f.x, y: f.y, region: f.region, score: f.score });
  }
  return out;
}

/** The most plausible face, or null. */
export const findFaceSeed = (Skia: SkiaApi, img: SkImage): FaceSeed | null => findFaces(Skia, img, 1)[0] ?? null;

/**
 * Hurtig finish: a subdued local suggestion. Returns the full op list with light + (if a face is found)
 * skin smoothing and redness at low strengths. Applied as ONE history step; each part stays editable.
 * `img` is any downscaled copy of the stage-A image; `scale` = its px per orig-px.
 */
/**
 * Face boxes from the detector → seeds for the skin region. The box centre can land on the nose or a beard,
 * so the cheeks are tried too; a box without skin (a false detection on a shirt) is dropped.
 */
export function seedsFromBoxes(Skia: SkiaApi, img: SkImage, boxes: { x: number; y: number; w: number; h: number }[], max = 4): FaceSeed[] {
  const out: FaceSeed[] = [];
  for (const b of boxes.slice(0, max))
    for (const [dx, dy] of [[0, 0], [-0.22, 0.12], [0.22, 0.12], [0, -0.2]]) {
      const x = b.x + dx * b.w, y = b.y + dy * b.h;
      const region = skinRegion(Skia, img, x, y);
      if (region) {
        out.push({ x, y, region, score: 1 });
        break;
      }
    }
  return out;
}

/**
 * `boxes`: faces from the on-device detector, in `img` px. Without them (detector unavailable) the
 * skin-region heuristic picks the faces.
 */
export function quickFinish(Skia: SkiaApi, img: SkImage, scale: number, ops: Op[], boxes?: { x: number; y: number; w: number; h: number }[]): Op[] {
  // the detector's "no face" is trusted: smoothing a curtain or a hand is worse than no smoothing
  const faces = boxes ? seedsFromBoxes(Skia, img, boxes) : findFaces(Skia, img);
  const params = autoLight(Skia, img, faces[0]?.region);
  const out: Op[] = ops.filter((o) => o.type !== 'adjust');
  const adjust = ops.find((o) => o.type === 'adjust');
  out.push({ id: adjust?.id ?? 'adjust', type: 'adjust', enabled: true, params });
  // every face in a group photo gets its own subtle layer (each stays editable)
  for (const effect of ['smooth', 'redness'] as const) {
    if (out.some((o) => o.type === 'retouch' && o.effect === effect)) continue;
    for (const seed of faces) {
      const op: RetouchOp = { id: newId('rt'), type: 'retouch', effect, enabled: true, strokes: [], ...RETOUCH_DEFAULT[effect], strength: RETOUCH_DEFAULT[effect].strength * 0.8, seed: { x: seed.x / scale, y: seed.y / scale } };
      out.push(op);
    }
  }
  return out;
}
