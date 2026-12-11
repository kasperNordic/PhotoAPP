/// <reference types="node" />
import { LoadSkiaWeb } from '@shopify/react-native-skia/lib/commonjs/web/LoadSkiaWeb';
import { getSkiaExports } from '@shopify/react-native-skia/lib/commonjs/headless';
import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;
import type { ProjectDoc } from '../src/project/types';

let skia: SkiaApi | null = null;
export async function getSkia(): Promise<SkiaApi> {
  if (!skia) {
    await LoadSkiaWeb();
    skia = getSkiaExports().Skia as unknown as SkiaApi;
  }
  return skia;
}

/** Deterministic PRNG */
export function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Skin-like textured image: base tone + fine noise + gentle gradient. */
export function skin(w: number, h: number, tone: [number, number, number], seed = 1) {
  const r = rng(seed);
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const n = (r() - 0.5) * 16, g = (x / w) * 10;
      const i = (y * w + x) * 4;
      d[i] = tone[0] + n + g;
      d[i + 1] = tone[1] + n + g;
      d[i + 2] = tone[2] + n + g;
      d[i + 3] = 255;
    }
  return d;
}

export function disc(d: Uint8Array, w: number, cx: number, cy: number, r: number, c: [number, number, number]) {
  const h = d.length / 4 / w;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
        const i = (y * w + x) * 4;
        d[i] = c[0];
        d[i + 1] = c[1];
        d[i + 2] = c[2];
      }
}

export function makeImage(Skia: SkiaApi, d: Uint8Array, w: number, h: number): SkImage {
  const img = Skia.Image.MakeImage(
    { width: w, height: h, colorType: 4, alphaType: 1 } as never,
    Skia.Data.fromBytes(d),
    w * 4,
  );
  if (!img) throw new Error('MakeImage failed');
  return img;
}

export function pixels(img: SkImage) {
  const p = img.readPixels(0, 0, { width: img.width(), height: img.height(), colorType: 4, alphaType: 3 } as never);
  if (!p || p instanceof Float32Array) throw new Error('readPixels failed');
  return p;
}

/** mean RGB over a disc */
export function meanDisc(p: Uint8Array, w: number, cx: number, cy: number, r: number) {
  const h = p.length / 4 / w;
  const m = [0, 0, 0];
  let n = 0;
  for (let y = Math.floor(cy - r); y <= cy + r; y++)
    for (let x = Math.floor(cx - r); x <= cx + r; x++)
      if (x >= 0 && y >= 0 && x < w && y < h && (x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
        const i = (y * w + x) * 4;
        m[0] += p[i];
        m[1] += p[i + 1];
        m[2] += p[i + 2];
        n++;
      }
  return m.map((v) => v / n);
}

export function stdDisc(p: Uint8Array, w: number, cx: number, cy: number, r: number) {
  const m = meanDisc(p, w, cx, cy, r);
  let s = 0, n = 0;
  for (let y = Math.floor(cy - r); y <= cy + r; y++)
    for (let x = Math.floor(cx - r); x <= cx + r; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
        s += (p[(y * w + x) * 4 + 1] - m[1]) ** 2;
        n++;
      }
  return Math.sqrt(s / n);
}

export function doc(w: number, h: number, ops: ProjectDoc['ops'] = []): ProjectDoc {
  return { format: 1, id: 't', createdAt: 0, updatedAt: 0, source: { file: 'original.png', width: w, height: h, mime: 'image/png' }, ops };
}
