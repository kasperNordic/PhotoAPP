/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc } from '../src/render/render';
import { MAX_PUSH, type Push, type WarpOp } from '../src/project/types';
import { doc, getSkia, makeImage, pixels } from './helpers';

const W = 400, H = 300;

/** white page with a 4 px black vertical line at x=200 and a horizontal one at y=60 */
function lines() {
  const d = new Uint8Array(W * H * 4).fill(255);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if ((x >= 198 && x < 202) || (y >= 58 && y < 62)) d.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3);
    }
  return d;
}
const warp = (pushes: Push[]): WarpOp => ({ id: 'w', type: 'warp', enabled: true, pushes });
/** x of the darkest pixel in row y */
const lineX = (p: Uint8Array, y: number) => {
  let best = 0, v = 999;
  for (let x = 0; x < W; x++) if (p[(y * W + x) * 4] < v) (v = p[(y * W + x) * 4]), (best = x);
  return best;
};

test('form: pixels outside the radius are bit-identical, straight lines stay straight there', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, lines(), W, H);
  const base = pixels(renderDoc(Skia, img, doc(W, H, []), { scale: 1 }));
  const out = pixels(renderDoc(Skia, img, doc(W, H, [warp([{ x: 200, y: 180, dx: 20, dy: 0, r: 60 }])]), { scale: 1 }));
  let changedOutside = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (Math.hypot(x + 0.5 - 210, y + 0.5 - 180) <= 61) continue; // circle is centred on c + d/2
      const i = (y * W + x) * 4;
      if (out[i] !== base[i] || out[i + 1] !== base[i + 1] || out[i + 2] !== base[i + 2] || out[i + 3] !== base[i + 3]) changedOutside++;
    }
  assert.equal(changedOutside, 0);
  assert.equal(lineX(out, 60 + 0), lineX(base, 60), 'horizontal line row moved');
  assert.equal(lineX(out, 100), lineX(base, 100), 'vertical line bent above the circle');
  assert.ok(lineX(out, 180) >= 215, `centre not pushed: ${lineX(out, 180)}`);
});

test('form: displacement is capped and the bend is smooth (no folding)', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, lines(), W, H);
  const r = 50;
  const out = pixels(renderDoc(Skia, img, doc(W, H, [warp([{ x: 200, y: 180, dx: 500, dy: 0, r }])]), { scale: 1 }));
  const shift = lineX(out, 180) - 198;
  assert.ok(shift <= MAX_PUSH * r + 2, `shift ${shift} exceeds cap`);
  assert.ok(shift >= MAX_PUSH * r - 4, `shift ${shift} too small`);
  // monotone bend: line x changes by at most a few px per row → continuous, no tearing
  for (let y = 121; y < 240; y++) assert.ok(Math.abs(lineX(out, y) - lineX(out, y - 1)) <= 3, `jump at row ${y}`);
});

test('form: disabled op and preview scale give the same shape as export', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, lines(), W, H);
  const off = { ...warp([{ x: 200, y: 180, dx: 20, dy: 0, r: 60 }]), enabled: false };
  const base = pixels(renderDoc(Skia, img, doc(W, H, []), { scale: 1 }));
  assert.deepEqual(pixels(renderDoc(Skia, img, doc(W, H, [off]), { scale: 1 })), base);
  const half = pixels(renderDoc(Skia, img, doc(W, H, [warp([{ x: 200, y: 180, dx: 20, dy: 0, r: 60 }])]), { scale: 0.5 }));
  const full = pixels(renderDoc(Skia, img, doc(W, H, [warp([{ x: 200, y: 180, dx: 20, dy: 0, r: 60 }])]), { scale: 1 }));
  const hx = (y: number) => { let b = 0, v = 999; for (let x = 0; x < W / 2; x++) if (half[(y * (W / 2) + x) * 4] < v) (v = half[(y * (W / 2) + x) * 4]), (b = x); return b; };
  assert.ok(Math.abs(hx(90) * 2 - lineX(full, 180)) <= 3, 'preview shape differs from export');
});
