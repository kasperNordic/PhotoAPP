/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, promises as fsp, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDoc, saveDoc, type Fs } from '../src/storage/projectStore';
import { doc } from './helpers';

const nodeFs: Fs = {
  readText: (p) => fsp.readFile(p, 'utf8').catch(() => null),
  writeText: (p, t) => fsp.writeFile(p, t),
  move: (a, b) => fsp.rename(a, b),
  remove: (p) => fsp.rm(p, { force: true }),
  exists: (p) => fsp.access(p).then(() => true, () => false),
};

test('save then load roundtrip', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-'));
  const d = doc(10, 10);
  await saveDoc(nodeFs, dir, d);
  assert.deepEqual(await loadDoc(nodeFs, dir), d);
});

test('interrupted write (truncated project.json) recovers previous version from .bak', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-'));
  const v1 = doc(10, 10);
  const v2 = { ...doc(10, 10), updatedAt: 2 };
  await saveDoc(nodeFs, dir, v1);
  await saveDoc(nodeFs, dir, v2);
  writeFileSync(join(dir, 'project.json'), '{"format":1,"id":'); // simulate torn write
  assert.deepEqual(await loadDoc(nodeFs, dir), v1);
});

test('missing project returns null', async () => {
  assert.equal(await loadDoc(nodeFs, mkdtempSync(join(tmpdir(), 'ps-'))), null);
});
