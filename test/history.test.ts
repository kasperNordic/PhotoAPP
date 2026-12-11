/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commit, initHistory, preview, redo, undo, visible } from '../src/project/history';
import type { Op } from '../src/project/types';

const op = (id: string): Op => ({ id, type: 'adjust', enabled: true, params: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0 } });

test('slider drag = previews + one commit = one undo step', () => {
  let h = initHistory([]);
  h = preview(h, [op('a')]);
  h = preview(h, [op('b')]);
  assert.equal(h.past.length, 0);
  assert.equal(visible(h)[0].id, 'b');
  h = commit(h, [op('b')]);
  assert.equal(h.past.length, 1);
  h = undo(h);
  assert.deepEqual(visible(h), []);
  h = redo(h);
  assert.equal(visible(h)[0].id, 'b');
});

test('new commit clears redo stack', () => {
  let h = commit(initHistory([]), [op('a')]);
  h = undo(h);
  h = commit(h, [op('c')]);
  assert.equal(h.future.length, 0);
  assert.equal(redo(h).present[0].id, 'c');
});
