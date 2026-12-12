/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc, renderMask } from '../src/render/render';
import type { RetouchEffect, RetouchOp, Stroke } from '../src/project/types';
import { disc, doc, getSkia, makeImage, meanDisc, pixels, rng } from './helpers';

// Large enough that the size-relative blur radii are realistic (sigma ≈ 7 px / 1.4 px).
const W = 1200, H = 800;

/** Skin with fine pore noise + mid-frequency blotches + a hard-edged dark "eye" and a blue background strip. */
function portrait(tone: [number, number, number], seed = 3) {
  const r = rng(seed);
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const fine = (r() - 0.5) * 18;
      const blotch = 10 * Math.sin(x / 7) * Math.sin(y / 9);
      for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, tone[c] + fine + blotch));
      d[i + 3] = 255;
      if (x >= 1100) (d[i] = 60), (d[i + 1] = 90), (d[i + 2] = 160); // non-skin background
    }
  disc(d, W, 800, 400, 40, [30, 25, 25]); // eye/brow: strong edge
  return d;
}

const op = (effect: RetouchEffect, strokes: Stroke[], auto = false, strength = 1, seed = { x: 300, y: 300 }): RetouchOp => ({
  id: 'r1', type: 'retouch', effect, enabled: true, strength, auto, strokes, ...(auto ? { seed } : {}),
});
const blob = (x: number, y: number, r: number, mode: Stroke['mode'] = 'paint'): Stroke => ({ mode, r, pts: [x, y, x + 1, y] });

/** std of a 9×9 box-mean (mid frequencies) and of pixel minus 3×3 mean (fine texture), green channel, over a square. */
function bands(p: Uint8Array, cx: number, cy: number, half: number) {
  const g = (x: number, y: number) => p[(y * W + x) * 4 + 1];
  const box = (x: number, y: number, k: number) => {
    let s = 0;
    for (let j = -k; j <= k; j++) for (let i = -k; i <= k; i++) s += g(x + i, y + j);
    return s / (2 * k + 1) ** 2;
  };
  const mids: number[] = [], fines: number[] = [];
  for (let y = cy - half; y < cy + half; y += 2)
    for (let x = cx - half; x < cx + half; x += 2) {
      mids.push(box(x, y, 4));
      fines.push(g(x, y) - box(x, y, 1));
    }
  const sd = (a: number[]) => {
    const m = a.reduce((s, v) => s + v, 0) / a.length;
    return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
  };
  return { mid: sd(mids), fine: sd(fines) };
}

for (const tone of [[230, 195, 175], [195, 150, 125], [125, 85, 62], [72, 48, 38]] as [number, number, number][]) {
  test(`smooth: blotches reduced, pore texture kept, no halo at eye edge (tone ${tone})`, async () => {
    const Skia = await getSkia();
    const img = makeImage(Skia, portrait(tone), W, H);
    const inp = pixels(img);
    const out = pixels(renderDoc(Skia, img, doc(W, H, [op('smooth', [blob(450, 400, 260)])]), { scale: 1 }));
    const a = bands(inp, 400, 400, 80), b = bands(out, 400, 400, 80);
    assert.ok(b.mid < a.mid * 0.6, `blotches not reduced: ${a.mid.toFixed(1)} -> ${b.mid.toFixed(1)}`);
    assert.ok(b.fine > a.fine * 0.7, `plastic skin: fine texture ${a.fine.toFixed(1)} -> ${b.fine.toFixed(1)}`);
    // ring just outside the eye: smoothing must not drag the dark eye into the skin (halo)
    let worst = 0;
    for (let k = 0; k < 64; k++) {
      const ang = (k / 64) * 2 * Math.PI;
      for (const d of [44, 48]) {
        const x = Math.round(800 + d * Math.cos(ang)), y = Math.round(400 + d * Math.sin(ang));
        const i = (y * W + x) * 4 + 1;
        worst = Math.max(worst, inp[i] - out[i]);
      }
    }
    assert.ok(worst < 18, `halo: skin next to eye darkened by ${worst}`);
    // eye itself untouched
    const me = meanDisc(out, W, 800, 400, 30), mi = meanDisc(inp, W, 800, 400, 30);
    assert.ok(Math.abs(me[1] - mi[1]) < 2);
  });
}

test('mask: pixels outside the brush are bit-identical; eraser restores', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, portrait([195, 150, 125]), W, H);
  const inp = pixels(img);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [op('smooth', [blob(300, 300, 60)])]), { scale: 1 }));
  for (const [x, y] of [[300, 450], [600, 300], [5, 5], [1199, 799]]) {
    const i = (y * W + x) * 4;
    assert.deepEqual([out[i], out[i + 1], out[i + 2]], [inp[i], inp[i + 1], inp[i + 2]], `changed at ${x},${y}`);
  }
  assert.notDeepEqual(meanDisc(out, W, 300, 300, 20), meanDisc(inp, W, 300, 300, 20));
  const erased = pixels(renderDoc(Skia, img, doc(W, H, [op('smooth', [blob(300, 300, 60), blob(300, 300, 120, 'erase')])]), { scale: 1 }));
  for (let y = 260; y < 340; y += 7)
    for (let x = 260; x < 340; x += 7) {
      const i = (y * W + x) * 4 + 1;
      assert.ok(Math.abs(erased[i] - inp[i]) <= 1, `erase left change at ${x},${y}`);
    }
});

test('auto skin mask covers skin, skips blue background and dark eye', async () => {
  const Skia = await getSkia();
  for (const tone of [[230, 195, 175], [125, 85, 62], [72, 48, 38]] as [number, number, number][]) {
    const img = makeImage(Skia, portrait(tone), W, H);
    const m = pixels(renderMask(Skia, op('smooth', [], true), img, 1, W, H));
    const a = (x: number, y: number) => m[(y * W + x) * 4 + 3];
    assert.ok(a(300, 300) > 200, `skin not detected for tone ${tone}: ${a(300, 300)}`);
    assert.ok(a(1150, 400) < 10, `background detected as skin for tone ${tone}`);
    assert.ok(a(800, 400) < 30, `eye detected as skin for tone ${tone}`);
  }
});

test('face pick: auto mask stays on the tapped face; other skin and a tap on background do nothing', async () => {
  const Skia = await getSkia();
  const d = portrait([195, 150, 125]);
  // blue band splits the picture into two "faces"
  for (let y = 0; y < H; y++)
    for (let x = 560; x < 620; x++) {
      const i = (y * W + x) * 4;
      (d[i] = 60), (d[i + 1] = 90), (d[i + 2] = 160);
    }
  const img = makeImage(Skia, d, W, H);
  const a = (seed: { x: number; y: number }) => {
    const m = pixels(renderMask(Skia, op('smooth', [], true, 1, seed), img, 1, W, H));
    return (x: number, y: number) => m[(y * W + x) * 4 + 3];
  };
  const left = a({ x: 300, y: 300 });
  assert.ok(left(300, 500) > 200 && left(900, 300) < 5, `left pick: ${left(300, 500)} / ${left(900, 300)}`);
  const right = a({ x: 900, y: 600 });
  assert.ok(right(950, 200) > 200 && right(300, 300) < 5, `right pick: ${right(950, 200)} / ${right(300, 300)}`);
  const none = a({ x: 1150, y: 400 });
  assert.ok(none(300, 300) === 0 && none(900, 300) === 0, 'tap on background must not select skin');
});

test('redness: red patch calmed, normal skin almost unchanged, luminance kept', async () => {
  const Skia = await getSkia();
  const d = portrait([200, 160, 140]);
  disc(d, W, 300, 300, 30, [215, 120, 115]);
  const img = makeImage(Skia, d, W, H);
  const inp = pixels(img);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [op('redness', [], true)]), { scale: 1 }));
  const ri = meanDisc(inp, W, 300, 300, 20), ro = meanDisc(out, W, 300, 300, 20);
  assert.ok(ro[0] - ro[1] < (ri[0] - ri[1]) * 0.75, `redness ${ri[0] - ri[1]} -> ${ro[0] - ro[1]}`);
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  assert.ok(Math.abs(lum(ro) - lum(ri)) < 4);
  const si = meanDisc(inp, W, 500, 600, 20), so = meanDisc(out, W, 500, 600, 20);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(si[c] - so[c]) < 3, `normal skin changed: ${si} -> ${so}`);
});

test('under-eye: dark patch lifted only where painted', async () => {
  const Skia = await getSkia();
  const d = portrait([200, 160, 140]);
  disc(d, W, 300, 300, 30, [140, 100, 105]);
  const img = makeImage(Skia, d, W, H);
  const inp = pixels(img);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [op('undereye', [blob(300, 300, 45)])]), { scale: 1 }));
  assert.ok(meanDisc(out, W, 300, 300, 15)[1] > meanDisc(inp, W, 300, 300, 15)[1] + 10);
  assert.deepEqual(meanDisc(out, W, 600, 600, 10), meanDisc(inp, W, 600, 600, 10));
});

test('teeth: yellow teeth whiter, gums and lips untouched', async () => {
  const Skia = await getSkia();
  const d = portrait([200, 160, 140]);
  disc(d, W, 300, 300, 25, [225, 205, 150]); // teeth
  disc(d, W, 370, 300, 20, [160, 70, 80]); // gum/lip
  const img = makeImage(Skia, d, W, H);
  const inp = pixels(img);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [op('teeth', [blob(300, 300, 40), blob(370, 300, 30)])]), { scale: 1 }));
  const ti = meanDisc(inp, W, 300, 300, 15), to = meanDisc(out, W, 300, 300, 15);
  assert.ok(to[0] - to[2] < (ti[0] - ti[2]) * 0.6, `yellow ${ti[0] - ti[2]} -> ${to[0] - to[2]}`);
  assert.ok(to[1] >= ti[1] - 2, 'teeth got darker');
  const gi = meanDisc(inp, W, 370, 300, 8), go = meanDisc(out, W, 370, 300, 8);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(gi[c] - go[c]) < 6, `gum changed ${gi} -> ${go}`);
});

test('retouch: strength 0 / disabled = identity; preview (0.5) matches export (1)', async () => {
  const Skia = await getSkia();
  const img = makeImage(Skia, portrait([195, 150, 125]), W, H);
  const inp = pixels(img);
  const none = pixels(renderDoc(Skia, img, doc(W, H, [{ ...op('smooth', [blob(300, 300, 80)]), enabled: false }]), { scale: 1 }));
  assert.deepEqual(Array.from(none.slice(0, 40000)), Array.from(inp.slice(0, 40000)));
  const d = doc(W, H, [op('undereye', [blob(300, 300, 80)])]);
  const full = pixels(renderDoc(Skia, img, d, { scale: 1 }));
  const half = pixels(renderDoc(Skia, img, d, { scale: 0.5 }));
  const mf = meanDisc(full, W, 300, 300, 30), mh = meanDisc(half, W / 2, 150, 150, 15);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(mf[c] - mh[c]) < 4, `preview/export differ: ${mf} vs ${mh}`);
});

test('look colour: lips take the colour but keep their own light (luma) and texture; outside untouched', async () => {
  const Skia = await getSkia();
  const d = portrait([200, 160, 140]);
  disc(d, W, 300, 300, 30, [170, 100, 100]);
  const img = makeImage(Skia, d, W, H);
  const inp = pixels(img);
  const o = { ...op('lips', [blob(300, 300, 30)]), color: [0.55, 0.18, 0.24] as [number, number, number] };
  const out = pixels(renderDoc(Skia, img, doc(W, H, [o]), { scale: 1 }));
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const ci = meanDisc(inp, W, 300, 300, 12), co = meanDisc(out, W, 300, 300, 12);
  assert.ok(Math.abs(lum(ci) - lum(co)) < 5, `luma changed ${lum(ci)} -> ${lum(co)}`);
  assert.ok(co[0] - co[1] > (ci[0] - ci[1]) + 15, 'colour not applied');
  assert.deepEqual(meanDisc(out, W, 600, 600, 10), meanDisc(inp, W, 600, 600, 10));
});

test('look eye colour: pupil (very dark) and catchlight (very bright) are protected', async () => {
  const Skia = await getSkia();
  const d = portrait([200, 160, 140]);
  disc(d, W, 300, 300, 30, [110, 80, 60]); // brown iris
  disc(d, W, 300, 300, 10, [8, 8, 8]); // pupil
  disc(d, W, 312, 290, 3, [252, 252, 252]); // catchlight
  const img = makeImage(Skia, d, W, H);
  const inp = pixels(img);
  const o = { ...op('eyes', [blob(300, 300, 32)]), color: [0.35, 0.55, 0.75] as [number, number, number] };
  const out = pixels(renderDoc(Skia, img, doc(W, H, [o]), { scale: 1 }));
  const pi = meanDisc(inp, W, 300, 300, 5), po = meanDisc(out, W, 300, 300, 5);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(pi[c] - po[c]) < 4, 'pupil changed');
  const ii = meanDisc(inp, W, 300, 322, 4), io = meanDisc(out, W, 300, 322, 4);
  assert.ok(io[2] > ii[2] + 15, `iris not recoloured: ${ii} -> ${io}`);
  const hi = meanDisc(out, W, 312, 290, 1);
  assert.ok(hi[0] > 235 && hi[1] > 235, 'catchlight lost');
});
