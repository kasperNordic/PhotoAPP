/**
 * One-tap spot removal: pick a source patch near the target whose surrounding
 * ring matches the target's ring and whose interior is smooth (so we don't copy
 * another blemish). Pure TS over a SMALL RGBA window read around the tap,
 * never the full image.
 */
export interface Window {
  /** RGBA bytes, row-major */
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  /** window origin in the coordinate space the caller uses */
  x0: number;
  y0: number;
}

export interface HealSource {
  sx: number;
  sy: number;
  offset: [number, number, number];
}

const px = (w: Window, x: number, y: number, c: number) => {
  const xi = Math.min(w.width - 1, Math.max(0, Math.round(x - w.x0)));
  const yi = Math.min(w.height - 1, Math.max(0, Math.round(y - w.y0)));
  return w.data[(yi * w.width + xi) * 4 + c] / 255;
};

/** Sample points on a ring of radius `rr` around (cx,cy). */
function ring(w: Window, cx: number, cy: number, rr: number, n = 24) {
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    out.push([px(w, x, y, 0), px(w, x, y, 1), px(w, x, y, 2)]);
  }
  return out;
}

const mean = (s: number[][]): [number, number, number] => {
  const m: [number, number, number] = [0, 0, 0];
  for (const v of s) for (let c = 0; c < 3; c++) m[c] += v[c] / s.length;
  return m;
};

/** Mean deviation from the disc's mean: detects blemishes/edges inside a candidate. */
function interiorVariance(w: Window, cx: number, cy: number, r: number) {
  const s: number[][] = [];
  for (const f of [0, 0.35, 0.7]) s.push(...ring(w, cx, cy, r * f || 0.0001, f === 0 ? 1 : 12));
  const m = mean(s);
  let v = 0;
  for (const p of s) v += (p[0] - m[0]) ** 2 + (p[1] - m[1]) ** 2 + (p[2] - m[2]) ** 2;
  return v / s.length;
}

export function inside(w: Window, x: number, y: number, r: number) {
  return x - r >= w.x0 && y - r >= w.y0 && x + r <= w.x0 + w.width - 1 && y + r <= w.y0 + w.height - 1;
}

export function findHealSource(w: Window, x: number, y: number, r: number): HealSource {
  const tRing = [...ring(w, x, y, r * 1.1), ...ring(w, x, y, r * 1.35)];
  const tMean = mean(tRing);
  let best: { cost: number; sx: number; sy: number; m: [number, number, number] } | null = null;
  for (const d of [2.2, 2.8, 3.6]) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const sx = x + Math.cos(a) * r * d, sy = y + Math.sin(a) * r * d;
      if (!inside(w, sx, sy, r * 1.35)) continue;
      const sRing = [...ring(w, sx, sy, r * 1.1), ...ring(w, sx, sy, r * 1.35)];
      const sMean = mean(sRing);
      // shape match after removing the mean shift we will correct anyway
      let shape = 0;
      for (let k = 0; k < tRing.length; k++)
        for (let c = 0; c < 3; c++) shape += (tRing[k][c] - tMean[c] - (sRing[k][c] - sMean[c])) ** 2;
      shape /= tRing.length;
      const shift = (tMean[0] - sMean[0]) ** 2 + (tMean[1] - sMean[1]) ** 2 + (tMean[2] - sMean[2]) ** 2;
      const cost = shape + 2 * interiorVariance(w, sx, sy, r) + 0.5 * shift + 0.0005 * d;
      if (!best || cost < best.cost) best = { cost, sx, sy, m: sMean };
    }
  }
  if (!best) {
    // window too small (tap at image edge): fall back to the opposite side of the tap
    const sx = x + (x - w.x0 > w.width / 2 ? -2.2 * r : 2.2 * r);
    return { sx, sy: y, offset: [0, 0, 0] };
  }
  return { sx: best.sx, sy: best.sy, offset: [tMean[0] - best.m[0], tMean[1] - best.m[1], tMean[2] - best.m[2]] };
}

/** Colour offset for a manually chosen source. */
export function offsetFor(w: Window, x: number, y: number, sx: number, sy: number, r: number): [number, number, number] {
  const t = mean([...ring(w, x, y, r * 1.1), ...ring(w, x, y, r * 1.35)]);
  const s = mean([...ring(w, sx, sy, r * 1.1), ...ring(w, sx, sy, r * 1.35)]);
  return [t[0] - s[0], t[1] - s[1], t[2] - s[2]];
}
