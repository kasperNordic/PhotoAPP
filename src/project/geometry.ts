import type { GeometryOp, ProjectDoc, Rect, Aspect } from './types';

export type Mat = [number, number, number, number, number, number]; // a b c d e f : x' = a x + c y + e, y' = b x + d y + f
export interface Pt {
  x: number;
  y: number;
}

export const apply = (m: Mat, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
export const mul = (m: Mat, n: Mat): Mat => [
  // m ∘ n (apply n first)
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
export const invert = (m: Mat): Mat => {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
};
const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
const rotate = (rad: number): Mat => [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0];

/** Size of the original after quarter turns. */
export function turnedSize(w: number, h: number, q: number) {
  return q % 2 === 0 ? { w, h } : { w: h, h: w };
}

export function aspectRatio(aspect: Aspect, origW: number, origH: number, q: number): number | null {
  const t = turnedSize(origW, origH, q);
  switch (aspect) {
    case 'free':
      return null;
    case 'original':
      return t.w / t.h;
    case '1:1':
      return 1;
    case '4:5':
      return 4 / 5;
    case '9:16':
      return 9 / 16;
    case '16:9':
      return 16 / 9;
  }
}

/**
 * Largest centred rect with aspect `a` (w/h) that fits inside a W×H frame rotated by `deg`.
 * Corners (±w/2, ±h/2) must satisfy w/2·c + h/2·s ≤ W/2 and w/2·s + h/2·c ≤ H/2.
 */
export function inscribedCrop(W: number, H: number, deg: number, a: number | null): Rect {
  const rad = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const ar = a ?? W / H;
  const h = Math.min(W / (ar * c + s), H / (ar * s + c));
  const w = ar * h;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/** Geometry op with crop maximised for its aspect/straighten. */
export function fitGeometry(g: GeometryOp, origW: number, origH: number): GeometryOp {
  const t = turnedSize(origW, origH, g.quarterTurns);
  const a = aspectRatio(g.aspect, origW, origH, g.quarterTurns);
  return { ...g, crop: inscribedCrop(t.w, t.h, g.straighten, a) };
}

export function defaultGeometry(id: string, origW: number, origH: number): GeometryOp {
  return { id, type: 'geometry', enabled: true, quarterTurns: 0, straighten: 0, aspect: 'original', crop: { x: 0, y: 0, w: origW, h: origH } };
}

/**
 * Matrix mapping orig-px -> output px (scale 1).
 * orig -> centre at origin -> quarter turns -> straighten -> move to turned-frame centre -> minus crop origin.
 */
export function geometryMatrix(g: GeometryOp | undefined, origW: number, origH: number): Mat {
  if (!g || !g.enabled) return translate(0, 0);
  const t = turnedSize(origW, origH, g.quarterTurns);
  let m = translate(-origW / 2, -origH / 2);
  m = mul(rotate((g.quarterTurns * Math.PI) / 2), m);
  m = mul(rotate((g.straighten * Math.PI) / 180), m);
  m = mul(translate(t.w / 2 - g.crop.x, t.h / 2 - g.crop.y), m);
  return m;
}

export function outputSize(g: GeometryOp | undefined, origW: number, origH: number) {
  if (!g || !g.enabled) return { w: origW, h: origH };
  return { w: Math.max(1, Math.round(g.crop.w)), h: Math.max(1, Math.round(g.crop.h)) };
}

export const getGeometry = (doc: ProjectDoc) => doc.ops.find((o): o is GeometryOp => o.type === 'geometry');
