import type { Skia as SkiaValue, SkImage, SkRuntimeEffect, SkSurface } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import type { AdjustOp, HealOp, ProjectDoc } from '../project/types';
import { geometryMatrix, getGeometry, outputSize, type Mat } from '../project/geometry';
import { ADJUST_SKSL, HEAL_SKSL } from './shaders';
import type { Window } from './healSource';

// Numeric enum values from @shopify/react-native-skia (kept literal so this file also runs headless in Node tests).
const CLAMP = 0; // TileMode.Clamp
const LINEAR = 1; // FilterMode.Linear
const MIP_NONE = 0; // MipmapMode.None
const MIP_LINEAR = 2; // MipmapMode.Linear
const RGBA_8888 = 4; // ColorType.RGBA_8888
const UNPREMUL = 3; // AlphaType.Unpremul
export const FORMAT_JPEG = 3; // ImageFormat.JPEG
export const FORMAT_PNG = 4; // ImageFormat.PNG

interface Effects {
  heal: SkRuntimeEffect;
  adjust: SkRuntimeEffect;
}
const cache = new WeakMap<object, Effects>();
function effects(Skia: SkiaApi): Effects {
  let e = cache.get(Skia);
  if (!e) {
    const heal = Skia.RuntimeEffect.Make(HEAL_SKSL);
    const adjust = Skia.RuntimeEffect.Make(ADJUST_SKSL);
    if (!heal || !adjust) throw new Error('shader compile failed');
    e = { heal, adjust };
    cache.set(Skia, e);
  }
  return e;
}

function surface(Skia: SkiaApi, w: number, h: number): SkSurface {
  const s = Skia.Surface.MakeOffscreen(w, h);
  if (!s) throw new Error(`offscreen surface ${w}x${h} failed`);
  return s;
}

const toSk = (Skia: SkiaApi, m: Mat) => Skia.Matrix([m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1]);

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
    const { heal } = effects(Skia);
    const sx = W / doc.source.width, sy = H / doc.source.height;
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
  }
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
  canvas.clear(Skia.Color('black'));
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
