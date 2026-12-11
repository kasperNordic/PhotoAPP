/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, fitGeometry, defaultGeometry, geometryMatrix, inscribedCrop, invert, outputSize } from '../src/project/geometry';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('inscribed crop: no rotation keeps full frame for its own aspect', () => {
  const r = inscribedCrop(400, 300, 0, 400 / 300);
  close(r.w, 400); close(r.h, 300); close(r.x, 0); close(r.y, 0);
});

test('inscribed crop corners stay inside rotated frame', () => {
  for (const deg of [-30, -7, 3, 15, 44]) {
    const W = 400, H = 300;
    const r = inscribedCrop(W, H, deg, 1);
    const rad = (deg * Math.PI) / 180;
    for (const [cx, cy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
      // rotate corner back into the un-straightened frame
      const dx = cx - W / 2, dy = cy - H / 2;
      const ux = Math.cos(-rad) * dx - Math.sin(-rad) * dy, uy = Math.sin(-rad) * dx + Math.cos(-rad) * dy;
      assert.ok(Math.abs(ux) <= W / 2 + 1e-6 && Math.abs(uy) <= H / 2 + 1e-6, `corner outside at ${deg}°`);
    }
  }
});

test('quarter turn maps orig corners correctly and output size swaps', () => {
  const g = fitGeometry({ ...defaultGeometry('g', 400, 300), quarterTurns: 1 }, 400, 300);
  assert.deepEqual(outputSize(g, 400, 300), { w: 300, h: 400 });
  const m = geometryMatrix(g, 400, 300);
  const tl = apply(m, { x: 0, y: 0 }); // clockwise turn: orig top-left -> output top-right
  close(tl.x, 300); close(tl.y, 0);
  const p = apply(invert(m), apply(m, { x: 123, y: 45 }));
  close(p.x, 123); close(p.y, 45);
});

test('crop translates output origin', () => {
  const g = { ...defaultGeometry('g', 400, 300), aspect: 'free' as const, crop: { x: 100, y: 50, w: 200, h: 100 } };
  const m = geometryMatrix(g, 400, 300);
  const p = apply(m, { x: 150, y: 80 });
  close(p.x, 50); close(p.y, 30);
});
