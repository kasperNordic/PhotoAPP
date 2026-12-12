import type { ProjectDoc } from '../project/types';

/** Minimal FS so the atomic-save logic is testable in Node and runs on expo-file-system in the app. */
export interface Fs {
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  move(from: string, to: string): Promise<void>; // overwrites `to`
  remove(path: string): Promise<void>; // no-op if missing
  exists(path: string): Promise<boolean>;
}

export function validateDoc(x: unknown): x is ProjectDoc {
  const d = x as ProjectDoc;
  return (
    !!d &&
    d.format === 1 &&
    typeof d.id === 'string' &&
    !!d.source &&
    d.source.width > 0 &&
    d.source.height > 0 &&
    Array.isArray(d.ops) &&
    d.ops.every((o) => o && typeof o.id === 'string' && ['remove', 'heal', 'retouch', 'background', 'warp', 'adjust', 'geometry'].includes(o.type))
  );
}

/**
 * Atomic save: write project.json.tmp, keep previous as project.json.bak, then rename tmp -> project.json.
 * A crash at any point leaves either project.json or project.json.bak valid.
 */
export async function saveDoc(fs: Fs, dir: string, doc: ProjectDoc) {
  const main = `${dir}/project.json`, tmp = `${main}.tmp`, bak = `${main}.bak`;
  await fs.writeText(tmp, JSON.stringify(doc));
  const check = await fs.readText(tmp);
  if (!check || !validateDoc(JSON.parse(check))) throw new Error('save verification failed');
  if (await fs.exists(main)) await fs.move(main, bak);
  await fs.move(tmp, main);
}

/** Load latest valid project: project.json, else .bak, else .tmp (if complete). */
export async function loadDoc(fs: Fs, dir: string): Promise<ProjectDoc | null> {
  for (const name of ['project.json', 'project.json.bak', 'project.json.tmp']) {
    const text = await fs.readText(`${dir}/${name}`);
    if (!text) continue;
    try {
      const doc = JSON.parse(text);
      if (validateDoc(doc)) return doc;
    } catch {
      // corrupt/partial write: try the next candidate
    }
  }
  return null;
}
