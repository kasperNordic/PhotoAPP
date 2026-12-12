import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import type { ProjectDoc, RemoveOp, Stroke } from '../project/types';
import { drawRemovals, drawStrokes } from '../render/render';
import { inpaint } from './inpaint';

/** Longest side of the working crop. Bigger = sharper fill on large objects, but slower on the phone. */
export const REMOVE_WORK_SIDE = 480; // PatchMatch runs interpreted on the phone: 640 took ~20 s for a big object, 480 ~5 s

const RGBA = { colorType: 4, alphaType: 3 } as const; // RGBA_8888, Unpremul

/** Area the fill may copy from: the stroke bounds plus a generous margin of surrounding photo. */
export function removalBox(strokes: Stroke[], W: number, H: number): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const st of strokes)
    if (st.mode === 'paint')
      for (let i = 0; i + 1 < st.pts.length; i += 2) {
        x0 = Math.min(x0, st.pts[i] - st.r); y0 = Math.min(y0, st.pts[i + 1] - st.r);
        x1 = Math.max(x1, st.pts[i] + st.r); y1 = Math.max(y1, st.pts[i + 1] + st.r);
      }
  if (!isFinite(x0)) return null;
  const m = Math.max(x1 - x0, y1 - y0) * 0.9 + 24;
  const bx = Math.max(0, Math.floor(x0 - m)), by = Math.max(0, Math.floor(y0 - m));
  const bw = Math.min(W, Math.ceil(x1 + m)) - bx, bh = Math.min(H, Math.ceil(y1 + m)) - by;
  return bw > 1 && bh > 1 ? [bx, by, bw, bh] : null;
}

export interface Removal {
  box: [number, number, number, number];
  layer: SkImage;
  ms: number;
}

/**
 * Fills the painted area from its surroundings. Works on the original photo plus earlier removals
 * (before `upto` in doc.ops), so later retouching never bakes into the stored layer.
 * Returns an RGBA layer: opaque inside the painted area, a 1–2 px soft edge, transparent elsewhere.
 */
export function computeRemoval(Skia: SkiaApi, original: SkImage, doc: ProjectDoc, strokes: Stroke[], seed: number, upto = doc.ops.length): Removal | null {
  const t0 = Date.now();
  const W = doc.source.width, H = doc.source.height;
  const box = removalBox(strokes, W, H);
  if (!box) return null;
  const [bx, by, bw, bh] = box;
  const s = Math.min(1, REMOVE_WORK_SIDE / Math.max(bw, bh));
  const w = Math.max(2, Math.round(bw * s)), h = Math.max(2, Math.round(bh * s));

  // source pixels: original (+ earlier removals) cropped to the box, at working scale
  const src = Skia.Surface.Make(w, h);
  const holeSurf = Skia.Surface.Make(w, h);
  if (!src || !holeSurf) return null;
  const c = src.getCanvas();
  c.save();
  c.translate(-bx * s, -by * s);
  const os = original.width() / W;
  c.drawImageRectOptions(original, Skia.XYWHRect(0, 0, original.width(), original.height()), Skia.XYWHRect(0, 0, W * s, H * s), 1 as never, (os * s < 1 ? 2 : 0) as never, Skia.Paint());
  drawRemovals(Skia, c, doc, upto, s);
  c.restore();
  src.flush();
  const px = src.makeImageSnapshot().readPixels(0, 0, { width: w, height: h, ...RGBA } as never);

  // hole: hard strokes, grown by ~2 px so the object's soft edge and contact shadow go too
  const hc = holeSurf.getCanvas();
  hc.save();
  hc.translate(-bx * s, -by * s);
  const grown = strokes.map((st) => (st.mode === 'paint' ? { ...st, r: st.r + 2 / s } : st));
  drawStrokes(Skia, hc, grown, s, true);
  hc.restore();
  holeSurf.flush();
  const hp = holeSurf.makeImageSnapshot().readPixels(0, 0, { width: w, height: h, ...RGBA } as never);
  if (!px || px instanceof Float32Array || !hp || hp instanceof Float32Array) return null;

  const hole = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < w * h; i++) if (hp[i * 4 + 3] > 8) (hole[i] = 1), (any = true);
  if (!any) return null;
  const out = inpaint({ rgba: px, w, h, hole, seed });

  // alpha: hole with a soft 1-px edge (the fill already matches the photo just outside)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let a = hole[i] ? 255 : 0;
      if (!hole[i]) {
        let near = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h && hole[yy * w + xx]) near++;
          }
        a = near ? 96 : 0;
      }
      out[i * 4 + 3] = a;
    }
  const layer = Skia.Image.MakeImage({ width: w, height: h, ...RGBA } as never, Skia.Data.fromBytes(out), w * 4);
  if (!layer) return null;
  return { box, layer, ms: Date.now() - t0 };
}

export const newRemoveOp = (id: string, r: Removal, strokes: Stroke[], seed: number): RemoveOp => ({
  id, type: 'remove', enabled: true, box: r.box, layerFile: `remove-${id}.png`, strokes, seed,
});
