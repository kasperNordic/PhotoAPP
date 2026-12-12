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
  assert.ok(seed, 'no face');
  // the seed may be any point that grows into the face: check the region covers the face centre
  const rp = seed.region.readPixels(0, 0, { width: seed.region.width(), height: seed.region.height(), colorType: 4, alphaType: 3 } as never) as Uint8Array;
  const k = seed.region.width() / W;
  assert.ok(rp[(Math.round(190 * k) * seed.region.width() + Math.round(200 * k)) * 4 + 3] > 128, `seed ${seed.x},${seed.y} misses the face`);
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

test('face detector output: anchor decoding + letterbox map back to image px, overlaps merged', async () => {
  const { decodeFaces } = await import('../src/ml/blazeface');
  const reg = new Float32Array(896 * 16), cls = new Float32Array(896).fill(-10);
  // anchor 0 sits at cell (0,0) of the 16×16 grid: centre (4,4) in model px; two strong hits on it, one weak elsewhere
  cls[0] = 5; reg.set([10, 20, 40, 48], 0);
  cls[1] = 3; reg.set([11, 21, 40, 48], 16);
  cls[600] = -1;
  // letterbox of a 400×200 image: scale 0.32, padded 32 px top
  const faces = decodeFaces(reg, cls, { scale: 0.32, ox: 0, oy: 32 });
  assert.equal(faces.length, 1);
  assert.ok(Math.abs(faces[0].x - 14 / 0.32) < 1e-3 && Math.abs(faces[0].y - (24 - 32) / 0.32) < 1e-3);
  assert.ok(Math.abs(faces[0].w - 125) < 1e-3 && faces[0].score > 0.99);
});

test('quick finish with detector boxes: one smoothing + redness layer per face, none when no face was found', async () => {
  const Skia = await getSkia();
  const W = 600, H = 300;
  const d = new Uint8Array(W * H * 4).map((_, i) => (i % 4 === 0 ? 60 : i % 4 === 1 ? 90 : i % 4 === 2 ? 160 : 255));
  const face = skin(W, H, [200, 160, 140]);
  for (const cx of [150, 450])
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (((x - cx) / 70) ** 2 + ((y - 150) / 95) ** 2 <= 1) d.set(face.subarray((y * W + x) * 4, (y * W + x) * 4 + 4), (y * W + x) * 4);
  const img = makeImage(Skia, d, W, H);
  const two = quickFinish(Skia, img, 1, [], [{ x: 150, y: 150, w: 140, h: 140 }, { x: 450, y: 150, w: 140, h: 140 }]);
  assert.equal(two.filter((o) => o.type === 'retouch' && o.effect === 'smooth').length, 2);
  assert.equal(two.filter((o) => o.type === 'retouch' && o.effect === 'redness').length, 2);
  const none = quickFinish(Skia, img, 1, [], []);
  assert.deepEqual(none.map((o) => o.type), ['adjust']);
});
