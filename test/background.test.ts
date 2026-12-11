/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc, FORMAT_PNG } from '../src/render/render';
import { setMask } from '../src/render/maskStore';
import type { BackgroundOp, Stroke } from '../src/project/types';
import { doc, getSkia, makeImage, pixels, rng } from './helpers';

const W = 600, H = 400, CX = 300, CY = 200, R = 120;

/** red-ish subject disc on a busy blue/green striped background */
function scene() {
  const r = rng(7);
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inside = (x - CX) ** 2 + (y - CY) ** 2 <= R * R;
      const n = (r() - 0.5) * 10;
      if (inside) (d[i] = 220 + n), (d[i + 1] = 60 + n), (d[i + 2] = 50 + n);
      else {
        const stripe = Math.floor(x / 6) % 2 ? 40 : 0;
        (d[i] = 30 + n), (d[i + 1] = 90 + stripe + n), (d[i + 2] = 170 + n);
      }
      d[i + 3] = 255;
    }
  return d;
}

/** low-res (64×43) soft confidence like the model output */
function seg(Skia: Awaited<ReturnType<typeof getSkia>>) {
  const w = 64, h = 43;
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dist = Math.hypot((x + 0.5) * (W / w) - CX, (y + 0.5) * (H / h) - CY);
      const a = Math.max(0, Math.min(1, (R + 8 - dist) / 16));
      d.fill(Math.round(a * 255), (y * w + x) * 4, (y * w + x) * 4 + 4);
    }
  return makeImage(Skia, d, w, h);
}

const bg = (mode: BackgroundOp['mode'], strokes: Stroke[] = [], amount = 0.6): BackgroundOp => ({ id: 'b', type: 'background', enabled: true, mode, amount, maskFile: 'seg-b.png', strokes });

async function setup() {
  const Skia = await getSkia();
  setMask('t', 'seg-b.png', seg(Skia));
  return { Skia, img: makeImage(Skia, scene(), W, H) };
}
const px = (p: Uint8Array, x: number, y: number) => Array.from(p.slice((y * W + x) * 4, (y * W + x) * 4 + 4));

test('remove: transparent background, opaque subject, alpha survives PNG export', async () => {
  const { Skia, img } = await setup();
  const out = renderDoc(Skia, img, doc(W, H, [bg('remove')]), { scale: 1 });
  const png = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(out.encodeToBytes(FORMAT_PNG as never)))!;
  const p = pixels(png);
  assert.equal(px(p, 20, 20)[3], 0, 'corner not transparent');
  assert.equal(px(p, CX + R + 15, CY)[3], 0, 'near edge not transparent');
  assert.equal(px(p, CX, CY)[3], 255);
  assert.ok(px(p, CX, CY)[0] > 200, 'subject colour changed');
  const edge = px(p, CX + R - 1, CY)[3];
  assert.ok(edge > 30 && edge < 255 || edge === 255, 'edge alpha in range');
});

test('blur: background smoothed, subject untouched, no subject colour bleeding (halo)', async () => {
  const { Skia, img } = await setup();
  const inp = pixels(img);
  const out = pixels(renderDoc(Skia, img, doc(W, H, [bg('blur')]), { scale: 1 }));
  // stripes are blurred away
  const g = (p: Uint8Array, x: number) => p[(30 * W + x) * 4 + 1];
  let vin = 0, vout = 0;
  for (let x = 10; x < 100; x++) (vin += Math.abs(g(inp, x) - g(inp, x + 1))), (vout += Math.abs(g(out, x) - g(out, x + 1)));
  assert.ok(vout < vin * 0.3, `background not blurred: ${vin} -> ${vout}`);
  // deep inside subject: identical
  assert.deepEqual(px(out, CX, CY).slice(0, 3), px(inp, CX, CY).slice(0, 3));
  // just outside subject: red must not leak in from the subject
  for (const d of [6, 12, 20]) {
    const o = px(out, CX + R + d, CY);
    assert.ok(o[0] < 60, `halo at +${d}px: red ${o[0]}`);
  }
});

test('brush: erase part of the subject → becomes background; paint adds subject', async () => {
  const { Skia, img } = await setup();
  const erase: Stroke = { mode: 'erase', r: 30, pts: [CX, CY - 60, CX + 1, CY - 60] };
  const paint: Stroke = { mode: 'paint', r: 25, pts: [60, 60, 61, 60] };
  const p = pixels(renderDoc(Skia, img, doc(W, H, [bg('remove', [erase, paint])]), { scale: 1 }));
  assert.equal(px(p, CX, CY - 60)[3], 0, 'erased subject still visible');
  assert.equal(px(p, CX, CY + 40)[3], 255, 'rest of subject lost');
  assert.ok(px(p, 60, 60)[3] > 200, 'painted area not added');
});

test('background: preview (0.5) matches export (1); disabled = identity', async () => {
  const { Skia, img } = await setup();
  const full = pixels(renderDoc(Skia, img, doc(W, H, [bg('blur')]), { scale: 1 }));
  const half = renderDoc(Skia, img, doc(W, H, [bg('blur')]), { scale: 0.5 });
  const hp = pixels(half);
  for (const [x, y] of [[40, 40], [CX, CY], [500, 350]]) {
    const a = px(full, x, y), b = hp.slice(((y / 2) * (W / 2) + x / 2) * 4, ((y / 2) * (W / 2) + x / 2) * 4 + 3);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(a[c] - b[c]) < 14, `(${x},${y}) ch${c}: ${a[c]} vs ${b[c]}`);
  }
  const off = pixels(renderDoc(Skia, img, doc(W, H, [{ ...bg('remove'), enabled: false }]), { scale: 1 }));
  assert.deepEqual(Array.from(off.slice(0, 4000)), Array.from(pixels(img).slice(0, 4000)));
});
