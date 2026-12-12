import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import type { AdjustParams, Op, RetouchOp } from '../project/types';
import { newId, RETOUCH_DEFAULT, ZERO_ADJUST } from '../project/types';
import { skinRegion } from '../render/render';

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const SIDE = 96;

function sample(Skia: SkiaApi, img: SkImage) {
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

/** Largest plausible face/skin region: seeds on a grid in the upper part of the picture. */
export function findFaceSeed(Skia: SkiaApi, img: SkImage): { x: number; y: number; region: SkImage } | null {
  let best: { x: number; y: number; area: number; region: SkImage } | null = null;
  const total = img.width() * img.height();
  for (let gy = 1; gy <= 5; gy++)
    for (let gx = 1; gx <= 5; gx++) {
      const x = (gx / 6) * img.width(), y = (gy / 7.5) * img.height();
      const r = skinRegion(Skia, img, x, y);
      if (!r) continue;
      const px = r.readPixels(0, 0, { width: r.width(), height: r.height(), colorType: 4, alphaType: 3 } as never);
      if (!px || px instanceof Float32Array) continue;
      let n = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i] > 128) n++;
      const area = (n / (r.width() * r.height())) * total;
      if (area / total < 0.005 || area / total > 0.45) continue;
      if (!best || area > best.area) best = { x, y, area, region: r };
    }
  return best && { x: best.x, y: best.y, region: best.region };
}

/**
 * Hurtig finish: a subdued local suggestion. Returns the full op list with light + (if a face is found)
 * skin smoothing and redness at low strengths. Applied as ONE history step; each part stays editable.
 * `img` is any downscaled copy of the stage-A image; `scale` = its px per orig-px.
 */
export function quickFinish(Skia: SkiaApi, img: SkImage, scale: number, ops: Op[]): Op[] {
  const seed = findFaceSeed(Skia, img);
  const params = autoLight(Skia, img, seed?.region);
  const out: Op[] = ops.filter((o) => o.type !== 'adjust');
  const adjust = ops.find((o) => o.type === 'adjust');
  out.push({ id: adjust?.id ?? 'adjust', type: 'adjust', enabled: true, params });
  if (seed) {
    for (const effect of ['smooth', 'redness'] as const) {
      if (out.some((o) => o.type === 'retouch' && o.effect === effect)) continue;
      const op: RetouchOp = { id: newId('rt'), type: 'retouch', effect, enabled: true, strokes: [], ...RETOUCH_DEFAULT[effect], strength: RETOUCH_DEFAULT[effect].strength * 0.8, seed: { x: seed.x / scale, y: seed.y / scale } };
      out.push(op);
    }
  }
  return out;
}
