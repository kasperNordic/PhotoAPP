/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoLight, findFaceSeed, quickFinish } from '../src/editor/quickFinish';
import { commit, initHistory, undo } from '../src/project/history';
import { disc, getSkia, makeImage, skin } from './helpers';

const flat = (w: number, h: number, v: number) => new Uint8Array(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : v));

test('auto light: dark photo brightened, bright photo toned down, well exposed left alone', async () => {
  const Skia = await getSkia();
  assert.ok(autoLight(Skia, makeImage(Skia, flat(64, 64, 40), 64, 64)).exposure > 0.2);
  assert.ok(autoLight(Skia, makeImage(Skia, flat(64, 64, 220), 64, 64)).exposure < -0.2);
  const ok = autoLight(Skia, makeImage(Skia, flat(64, 64, 118), 64, 64));
  assert.equal(ok.exposure, 0);
  for (const v of Object.values(ok)) assert.ok(Math.abs(v) <= 0.45, 'suggestion must stay subtle');
});

test('quick finish: finds the face on a portrait, adds subtle smoothing + redness, one undo removes all', async () => {
  const Skia = await getSkia();
  const W = 400, H = 500;
  const d = new Uint8Array(W * H * 4).map((_, i) => (i % 4 === 0 ? 60 : i % 4 === 1 ? 90 : i % 4 === 2 ? 160 : 255)); // blue backdrop
  const face = skin(W, H, [200, 160, 140]);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (((x - 200) / 90) ** 2 + ((y - 190) / 120) ** 2 <= 1) d.set(face.subarray((y * W + x) * 4, (y * W + x) * 4 + 4), (y * W + x) * 4);
  disc(d, W, 165, 170, 10, [30, 25, 25]);
  disc(d, W, 235, 170, 10, [30, 25, 25]);
  const img = makeImage(Skia, d, W, H);
  const seed = findFaceSeed(Skia, img);
  assert.ok(seed && Math.hypot(seed.x - 200, seed.y - 190) < 130, `seed ${seed?.x},${seed?.y}`);
  const h0 = initHistory([]);
  const ops = quickFinish(Skia, img, 1, h0.present);
  const kinds = ops.map((o) => (o.type === 'retouch' ? o.effect : o.type)).sort();
  assert.deepEqual(kinds, ['adjust', 'redness', 'smooth']);
  for (const o of ops) if (o.type === 'retouch') assert.ok(o.strength <= 0.3 && o.auto && o.seed);
  const h1 = commit(h0, ops);
  assert.deepEqual(undo(h1).present, [], 'one undo must remove the whole suggestion');
});

test('quick finish without a face: light only', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, flat(80, 80, 60), 80, 80);
  const ops = quickFinish(Skia, img, 1, []);
  assert.deepEqual(ops.map((o) => o.type), ['adjust']);
});
