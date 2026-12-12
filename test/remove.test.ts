/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc } from '../src/render/render';
import { setMask } from '../src/render/maskStore';
import { computeRemoval, newRemoveOp } from '../src/editor/removeObject';
import { inpaint } from '../src/editor/inpaint';
import type { Stroke } from '../src/project/types';
import { doc, getSkia, makeImage, pixels, rng } from './helpers';

const W = 480, H = 320;

/** diagonal two-tone stripes with grain, plus a solid red "object" disc at (240,160) r=30 */
function scene(withObject = true) {
  const r = rng(3);
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, n = (r() - 0.5) * 12;
      const band = Math.floor((x + y) / 12) % 2;
      d[i] = (band ? 200 : 120) + n; d[i + 1] = (band ? 190 : 110) + n; d[i + 2] = (band ? 170 : 95) + n; d[i + 3] = 255;
      if (withObject && (x - 240) ** 2 + (y - 160) ** 2 <= 30 * 30) (d[i] = 230), (d[i + 1] = 20), (d[i + 2] = 30);
    }
  return d;
}
const stroke: Stroke = { mode: 'paint', r: 34, pts: [240, 160, 241, 160] };

test('inpaint: fills a hole in stripes close to ground truth, keeps everything else', () => {
  const truth = scene(false), src = scene(true);
  const hole = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - 240) ** 2 + (y - 160) ** 2 <= 33 * 33) hole[y * W + x] = 1;
  const out = inpaint({ rgba: src, w: W, h: H, hole, seed: 1 });
  let err = 0, n = 0, red = 0;
  for (let i = 0; i < W * H; i++) {
    if (!hole[i]) {
      assert.equal(out[i * 4], src[i * 4]);
      continue;
    }
    err += Math.abs(out[i * 4] - truth[i * 4]); n++;
    if (out[i * 4] > 200 && out[i * 4 + 1] < 80) red++;
  }
  assert.equal(red, 0, 'object colour left in the fill');
  // flat fill (mean colour) would score ~40; patches that continue the stripes score far lower
  assert.ok(err / n < 25, `mean abs error ${(err / n).toFixed(1)}`);
});

test('remove op: object gone in export, pixels outside the box untouched, layer reloads after restart', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, scene(true), W, H);
  const d0 = doc(W, H, []);
  const r = computeRemoval(Skia, img, d0, [stroke], 1)!;
  assert.ok(r, 'no removal');
  const op = newRemoveOp('r1', r, [stroke], 1);
  // simulate restart: layer comes back from the draft folder into the store by file name
  setMask(d0.id, op.layerFile, Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(r.layer.encodeToBytes(4 as never)))!);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [op]), { scale: 1 }));
  const base = pixels(renderDoc(Skia, img, d0, { scale: 1 }));
  let red = 0, outside = 0;
  const [bx, by, bw, bh] = op.box;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (out[i] > 200 && out[i + 1] < 80) red++;
      if ((x < bx || y < by || x >= bx + bw || y >= by + bh) && out[i] !== base[i]) outside++;
    }
  assert.equal(red, 0, `${red} object pixels left`);
  assert.equal(outside, 0);
  // off = original
  const off = pixels(renderDoc(Skia, img, doc(W, H, [{ ...op, enabled: false }]), { scale: 1 }));
  assert.deepEqual(off, base);
});

test('try again: another seed gives a different but deterministic fill', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, scene(true), W, H);
  const a = pixels(computeRemoval(Skia, img, doc(W, H, []), [stroke], 1)!.layer);
  const a2 = pixels(computeRemoval(Skia, img, doc(W, H, []), [stroke], 1)!.layer);
  const b = pixels(computeRemoval(Skia, img, doc(W, H, []), [stroke], 2)!.layer);
  assert.deepEqual(a, a2);
  assert.notDeepEqual(a, b);
});
