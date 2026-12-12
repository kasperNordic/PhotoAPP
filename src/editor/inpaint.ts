/**
 * Object removal by exemplar-based image completion (multi-scale PatchMatch with
 * weighted patch voting, after Wexler et al. 2007 / Barnes et al. 2009).
 *
 * Pure TypeScript, no model and no network: the hole is filled with patches copied from
 * the surrounding photo, so texture (skin, fabric, grass, walls) continues instead of
 * being smeared. Deterministic for a given seed, so "Try again" gives a different
 * but reproducible result.
 */

export interface InpaintInput {
  /** RGBA pixels, row-major */
  rgba: Uint8Array;
  w: number;
  h: number;
  /** 0 = keep, >0 = fill; same size as the image */
  hole: Uint8Array;
  seed?: number;
}

interface Level {
  w: number;
  h: number;
  img: Float32Array; // RGB 0..1
  hole: Uint8Array;
}

const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

function down(l: Level): Level {
  const w = Math.max(1, l.w >> 1), h = Math.max(1, l.h >> 1);
  const img = new Float32Array(w * h * 3), hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, n = 0, any = 0;
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const sx = Math.min(l.w - 1, 2 * x + dx), sy = Math.min(l.h - 1, 2 * y + dy), i = sy * l.w + sx;
          if (l.hole[i]) {
            any = 1;
            continue;
          }
          r += l.img[i * 3]; g += l.img[i * 3 + 1]; b += l.img[i * 3 + 2]; n++;
        }
      const o = y * w + x;
      hole[o] = any;
      if (n) (img[o * 3] = r / n), (img[o * 3 + 1] = g / n), (img[o * 3 + 2] = b / n);
    }
  return { w, h, img, hole };
}

/** Fill hole pixels by repeated averaging of known neighbours (onion peel): a smooth first guess. */
function peel(l: Level) {
  const known = new Uint8Array(l.w * l.h);
  for (let i = 0; i < known.length; i++) known[i] = l.hole[i] ? 0 : 1;
  let left = 0;
  for (let i = 0; i < known.length; i++) left += 1 - known[i];
  while (left > 0) {
    const next: number[] = [];
    for (let y = 0; y < l.h; y++)
      for (let x = 0; x < l.w; x++) {
        const i = y * l.w + x;
        if (known[i]) continue;
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= l.w || yy >= l.h) continue;
            const j = yy * l.w + xx;
            if (!known[j]) continue;
            r += l.img[j * 3]; g += l.img[j * 3 + 1]; b += l.img[j * 3 + 2]; n++;
          }
        if (n) (l.img[i * 3] = r / n), (l.img[i * 3 + 1] = g / n), (l.img[i * 3 + 2] = b / n), next.push(i);
      }
    if (!next.length) break; // no known pixels at all
    for (const i of next) known[i] = 1;
    left -= next.length;
  }
}

/** Patch centres whose whole patch is inside the image and outside the hole. */
function validCentres(l: Level, half: number): Int32Array {
  const out: number[] = [];
  // integral image of hole for O(1) patch tests
  const W = l.w + 1, S = new Int32Array(W * (l.h + 1));
  for (let y = 0; y < l.h; y++)
    for (let x = 0; x < l.w; x++) S[(y + 1) * W + x + 1] = l.hole[y * l.w + x] + S[y * W + x + 1] + S[(y + 1) * W + x] - S[y * W + x];
  for (let y = half; y < l.h - half; y++)
    for (let x = half; x < l.w - half; x++) {
      const x0 = x - half, y0 = y - half, x1 = x + half + 1, y1 = y + half + 1;
      if (S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0] === 0) out.push(y * l.w + x);
    }
  return Int32Array.from(out);
}

function dist(l: Level, p: number, q: number, half: number, best: number, holeW = 1): number {
  // locals instead of property reads: this is the hot loop, and Hermes interprets it
  const W = l.w, H = l.h, img = l.img, hole = l.hole;
  const px = p % W, py = (p / W) | 0, off = (q - p) * 3;
  const x0 = px - half < 0 ? -px : -half, x1 = px + half >= W ? W - 1 - px : half;
  let d = 0;
  for (let dy = -half; dy <= half; dy++) {
    const ty = py + dy;
    if (ty < 0 || ty >= H) continue;
    const row = ty * W + px;
    for (let dx = x0; dx <= x1; dx++) {
      const t = row + dx, a = t * 3, b = a + off;
      const r = img[a] - img[b], g = img[a + 1] - img[b + 1], bl = img[a + 2] - img[b + 2];
      const e = r * r + g * g + bl * bl;
      d += hole[t] ? e * holeW : e;
    }
    if (d >= best) return d;
  }
  return d;
}

/** Inpaints in place. Returns RGBA with the hole filled (alpha untouched). */
export function inpaint({ rgba, w, h, hole, seed = 1 }: InpaintInput): Uint8Array {
  const rand = rng(seed * 2654435761 + 7);
  const base: Level = { w, h, img: new Float32Array(w * h * 3), hole: new Uint8Array(w * h) };
  for (let i = 0; i < w * h; i++) {
    base.img[i * 3] = rgba[i * 4] / 255;
    base.img[i * 3 + 1] = rgba[i * 4 + 1] / 255;
    base.img[i * 3 + 2] = rgba[i * 4 + 2] / 255;
    base.hole[i] = hole[i] ? 1 : 0;
  }
  const pyr: Level[] = [base];
  while (Math.max(pyr[pyr.length - 1].w, pyr[pyr.length - 1].h) > 48) pyr.push(down(pyr[pyr.length - 1]));

  let nnf: Int32Array | null = null;
  let prev: Level | null = null;
  for (let li = pyr.length - 1; li >= 0; li--) {
    const l = pyr[li];
    const half = Math.max(l.w, l.h) > 160 ? 2 : 3;
    const n = l.w * l.h;
    if (!prev) peel(l);
    else {
      // upsample the coarser fill as the starting guess for hole pixels
      for (let y = 0; y < l.h; y++)
        for (let x = 0; x < l.w; x++) {
          const i = y * l.w + x;
          if (!l.hole[i]) continue;
          const fx = Math.min(prev.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(prev.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
          const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(prev.w - 1, x0 + 1), y1 = Math.min(prev.h - 1, y0 + 1);
          const ax = fx - x0, ay = fy - y0;
          for (let c = 0; c < 3; c++) {
            const v00 = prev.img[(y0 * prev.w + x0) * 3 + c], v10 = prev.img[(y0 * prev.w + x1) * 3 + c];
            const v01 = prev.img[(y1 * prev.w + x0) * 3 + c], v11 = prev.img[(y1 * prev.w + x1) * 3 + c];
            l.img[i * 3 + c] = (v00 * (1 - ax) + v10 * ax) * (1 - ay) + (v01 * (1 - ax) + v11 * ax) * ay;
          }
        }
    }
    const valid = validCentres(l, half);
    if (!valid.length) {
      peel(l);
      prev = l;
      nnf = null;
      continue;
    }
    const isValid = new Uint8Array(n);
    for (const v of valid) isValid[v] = 1;
    // targets: every pixel whose patch touches the hole
    const tgt = new Uint8Array(n);
    for (let y = 0; y < l.h; y++)
      for (let x = 0; x < l.w; x++) {
        if (!l.hole[y * l.w + x]) continue;
        for (let dy = -half; dy <= half; dy++)
          for (let dx = -half; dx <= half; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < l.w && yy < l.h) tgt[yy * l.w + xx] = 1;
          }
      }
    const targets: number[] = [];
    for (let i = 0; i < n; i++) if (tgt[i]) targets.push(i);
    const map = new Int32Array(n).fill(-1);
    const cost = new Float32Array(n);
    const randomValid = () => valid[(rand() * valid.length) | 0];
    for (const p of targets) {
      let q = -1;
      if (nnf && prev) {
        const x = p % l.w, y = (p / l.w) | 0, cp = Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1);
        const cq = nnf[cp];
        if (cq >= 0) {
          const qx = 2 * (cq % prev.w) + (x & 1), qy = 2 * ((cq / prev.w) | 0) + (y & 1);
          if (qx < l.w && qy < l.h && isValid[qy * l.w + qx]) q = qy * l.w + qx;
        }
      }
      if (q < 0) q = randomValid();
      map[p] = q;
      cost[p] = dist(l, p, q, half, Infinity);
    }

    const iters = li === 0 ? 2 : 4;
    for (let it = 0; it < iters; it++) {
      // the coarsest guess is a smooth average: trusting it attracts flat patches ("blobs"),
      // so match on the known border only at first, then trust the fill more as it improves
      const hw = !prev ? Math.min(1, it / 3) : 1;
      for (const p of targets) cost[p] = dist(l, p, map[p], half, Infinity, hw);
      // PatchMatch: propagation + random search, alternating scan direction
      for (let pass = 0; pass < 2; pass++) {
        const fwd = (it + pass) % 2 === 0, step = fwd ? 1 : -1;
        for (let k = 0; k < targets.length; k++) {
          const p = targets[fwd ? k : targets.length - 1 - k];
          const x = p % l.w, y = (p / l.w) | 0;
          let best = cost[p], bq = map[p];
          const tryQ = (q: number) => {
            if (q < 0 || q >= n || !isValid[q] || q === bq) return;
            const d = dist(l, p, q, half, best, hw);
            if (d < best) (best = d), (bq = q);
          };
          const nx = x - step, ny = y - step;
          if (nx >= 0 && nx < l.w && map[y * l.w + nx] >= 0) {
            const q = map[y * l.w + nx], qx = (q % l.w) + step;
            if (qx >= 0 && qx < l.w) tryQ(q + step);
          }
          if (ny >= 0 && ny < l.h && map[ny * l.w + x] >= 0) tryQ(map[ny * l.w + x] + step * l.w);
          // random search once per iteration: the second scan only propagates (halves the cost on the phone)
          if (pass === 0) for (let r = Math.max(l.w, l.h); r >= 1; r >>= 1) {
            const qx = (bq % l.w) + Math.round((rand() * 2 - 1) * r), qy = ((bq / l.w) | 0) + Math.round((rand() * 2 - 1) * r);
            if (qx >= 0 && qy >= 0 && qx < l.w && qy < l.h) tryQ(qy * l.w + qx);
          }
          map[p] = bq;
          cost[p] = best;
        }
      }
      // vote: every hole pixel becomes the similarity-weighted mean of the patches covering it
      const acc = new Float32Array(n * 4);
      const area = (2 * half + 1) ** 2;
      for (const p of targets) {
        const q = map[p];
        const wgt = 1 / (cost[p] / area + 2e-3);
        const px = p % l.w, py = (p / l.w) | 0, qx = q % l.w, qy = (q / l.w) | 0;
        for (let dy = -half; dy <= half; dy++) {
          const ty = py + dy;
          if (ty < 0 || ty >= l.h) continue;
          for (let dx = -half; dx <= half; dx++) {
            const tx = px + dx;
            if (tx < 0 || tx >= l.w) continue;
            const t = ty * l.w + tx;
            if (!l.hole[t]) continue;
            const s = ((qy + dy) * l.w + qx + dx) * 3;
            acc[t * 4] += l.img[s] * wgt;
            acc[t * 4 + 1] += l.img[s + 1] * wgt;
            acc[t * 4 + 2] += l.img[s + 2] * wgt;
            acc[t * 4 + 3] += wgt;
          }
        }
      }
      for (let i = 0; i < n; i++)
        if (l.hole[i] && acc[i * 4 + 3] > 0) {
          l.img[i * 3] = acc[i * 4] / acc[i * 4 + 3];
          l.img[i * 3 + 1] = acc[i * 4 + 1] / acc[i * 4 + 3];
          l.img[i * 3 + 2] = acc[i * 4 + 2] / acc[i * 4 + 3];
        }
    }
    nnf = map;
    prev = l;
  }

  const out = new Uint8Array(rgba);
  for (let i = 0; i < w * h; i++) {
    if (!base.hole[i]) continue;
    out[i * 4] = Math.round(Math.min(1, Math.max(0, base.img[i * 3])) * 255);
    out[i * 4 + 1] = Math.round(Math.min(1, Math.max(0, base.img[i * 3 + 1])) * 255);
    out[i * 4 + 2] = Math.round(Math.min(1, Math.max(0, base.img[i * 3 + 2])) * 255);
  }
  return out;
}
