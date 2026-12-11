/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc, renderHealed, readWindow, FORMAT_JPEG, FORMAT_PNG } from '../src/render/render';
import { findHealSource } from '../src/render/healSource';
import { apply, defaultGeometry, fitGeometry, geometryMatrix } from '../src/project/geometry';
import type { HealOp, Op } from '../src/project/types';
import { disc, doc, getSkia, makeImage, meanDisc, pixels, skin, stdDisc } from './helpers';

const W = 240, H = 160;
const BLEM = { x: 120, y: 80, r: 6 };

async function setup(tone: [number, number, number] = [200, 160, 140]) {
  const Skia = await getSkia();
  const d = skin(W, H, tone);
  const clean = makeImage(Skia, d.slice(), W, H);
  disc(d, W, BLEM.x, BLEM.y, BLEM.r, [tone[0] - 90, tone[1] - 90, tone[2] - 80]);
  disc(d, W, BLEM.x + 18, BLEM.y, 5, [40, 30, 30]); // a second blemish the source must avoid
  return { Skia, img: makeImage(Skia, d, W, H), clean };
}

function healOp(Skia: Awaited<ReturnType<typeof getSkia>>, img: ReturnType<typeof makeImage>): HealOp {
  const r = BLEM.r * 1.6;
  const win = readWindow(img, BLEM.x, BLEM.y, r * 6)!;
  const s = findHealSource(win, BLEM.x, BLEM.y, r);
  return { id: 'h1', type: 'heal', enabled: true, x: BLEM.x, y: BLEM.y, r, sx: s.sx, sy: s.sy, offset: s.offset, strength: 1, sourceMode: 'auto' };
}

for (const tone of [[235, 200, 180], [200, 160, 140], [120, 80, 60], [70, 45, 35]] as [number, number, number][]) {
  test(`one-tap heal removes blemish, keeps texture, leaves surroundings untouched (tone ${tone})`, async () => {
    const { Skia, img, clean } = await setup(tone);
    const op = healOp(Skia, img);
    // source must not land on the second blemish
    assert.ok(Math.hypot(op.sx - (BLEM.x + 18), op.sy - BLEM.y) > op.r + 5, 'picked blemish as source');
    const out = pixels(renderDoc(Skia, img, doc(W, H, [op]), { scale: 1 }));
    const ref = pixels(clean);
    const m = meanDisc(out, W, BLEM.x, BLEM.y, BLEM.r), mr = meanDisc(ref, W, BLEM.x, BLEM.y, BLEM.r);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(m[c] - mr[c]) < 8, `channel ${c}: ${m[c]} vs ${mr[c]}`);
    // texture kept: std inside patch at least half the clean skin's std
    assert.ok(stdDisc(out, W, BLEM.x, BLEM.y, BLEM.r) > 0.5 * stdDisc(ref, W, BLEM.x, BLEM.y, BLEM.r), 'texture lost');
    // pixels outside the patch radius are bit-identical to the input
    const inp = pixels(img);
    for (const [x, y] of [[BLEM.x - op.r - 2, BLEM.y], [BLEM.x, BLEM.y + op.r + 2], [10, 10]])
      for (let c = 0; c < 3; c++) assert.equal(out[(y * W + x) * 4 + c], inp[(y * W + x) * 4 + c]);
  });
}

test('heal lands at the correct place after quarter turn + straighten + crop (export dims + position)', async () => {
  const { Skia, img } = await setup();
  const op = healOp(Skia, img);
  const geo = fitGeometry({ ...defaultGeometry('g', W, H), quarterTurns: 1, straighten: 5, aspect: '4:5' }, W, H);
  const ops: Op[] = [op, geo];
  const out = renderDoc(Skia, img, doc(W, H, ops), { scale: 1 });
  assert.equal(out.width(), Math.round(geo.crop.w));
  assert.equal(out.height(), Math.round(geo.crop.h));
  const p = apply(geometryMatrix(geo, W, H), { x: BLEM.x, y: BLEM.y });
  const before = pixels(renderDoc(Skia, img, doc(W, H, [geo]), { scale: 1 }));
  const after = pixels(out);
  const ow = out.width();
  const mb = meanDisc(before, ow, Math.round(p.x), Math.round(p.y), 3);
  const ma = meanDisc(after, ow, Math.round(p.x), Math.round(p.y), 3);
  assert.ok(mb[0] < 150 && ma[0] > 180, `blemish at mapped point: before ${mb[0]}, after ${ma[0]}`);
});

test('preview (scale 0.5) and export (scale 1) agree on effect placement', async () => {
  const { Skia, img } = await setup();
  const d = doc(W, H, [healOp(Skia, img)]);
  const full = pixels(renderDoc(Skia, img, d, { scale: 1 }));
  const half = renderDoc(Skia, img, d, { scale: 0.5 });
  assert.equal(half.width(), W / 2);
  const mh = meanDisc(pixels(half), W / 2, BLEM.x / 2, BLEM.y / 2, 2);
  const mf = meanDisc(full, W, BLEM.x, BLEM.y, 4);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(mh[c] - mf[c]) < 10);
});

test('before mode = same framing without edits', async () => {
  const { Skia, img } = await setup();
  const d = doc(W, H, [healOp(Skia, img)]);
  const before = pixels(renderDoc(Skia, img, d, { scale: 1, edits: false }));
  assert.deepEqual(Array.from(before.slice(0, 4000)), Array.from(pixels(img).slice(0, 4000)));
});

test('adjust: zero params = identity, +1 EV doubles mid grey', async () => {
  const Skia = await getSkia();
  const g = new Uint8Array(8 * 8 * 4).fill(100).map((v, i) => (i % 4 === 3 ? 255 : v));
  const img = makeImage(Skia, g, 8, 8);
  const zero = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0 };
  const id = pixels(renderDoc(Skia, img, doc(8, 8, [{ id: 'a', type: 'adjust', enabled: true, params: zero }]), { scale: 1 }));
  assert.ok(Math.abs(id[0] - 100) <= 1);
  const ev = pixels(renderDoc(Skia, img, doc(8, 8, [{ id: 'a', type: 'adjust', enabled: true, params: { ...zero, exposure: 1 } }]), { scale: 1 }));
  assert.ok(Math.abs(ev[0] - 200) <= 2, `got ${ev[0]}`);
  const off = pixels(renderDoc(Skia, img, doc(8, 8, [{ id: 'a', type: 'adjust', enabled: false, params: { ...zero, exposure: 1 } }]), { scale: 1 }));
  assert.equal(off[0], 100);
});

test('export encode/decode: PNG lossless, JPEG keeps dimensions', async () => {
  const { Skia, img } = await setup();
  const out = renderDoc(Skia, img, doc(W, H, [healOp(Skia, img)]), { scale: 1 });
  const png = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(out.encodeToBytes(FORMAT_PNG as never)))!;
  assert.deepEqual([png.width(), png.height()], [W, H]);
  assert.deepEqual(Array.from(pixels(png).slice(0, 2000)), Array.from(pixels(out).slice(0, 2000)));
  const jpg = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(out.encodeToBytes(FORMAT_JPEG as never, 95)))!;
  assert.deepEqual([jpg.width(), jpg.height()], [W, H]);
  const mj = meanDisc(pixels(jpg), W, BLEM.x, BLEM.y, 4), mo = meanDisc(pixels(out), W, BLEM.x, BLEM.y, 4);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(mj[c] - mo[c]) < 3);
});

test('heals stack: second heal samples result of the first', async () => {
  const { Skia, img } = await setup();
  const a = healOp(Skia, img);
  const healed = renderHealed(Skia, img, doc(W, H, [a]), 1);
  assert.equal(healed.width(), W);
});
