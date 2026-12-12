import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Skia } from '@shopify/react-native-skia';
import { MAX_MEGAPIXELS, PROJECT_FORMAT_VERSION } from '../config/app';
import type { ProjectDoc } from '../project/types';
import { newId } from '../project/types';
import { loadDoc, saveDoc, type Fs } from './projectStore';
import { renderDoc, FORMAT_JPEG, FORMAT_PNG } from '../render/render';
import { setMask } from '../render/maskStore';
import type { SkImage } from '@shopify/react-native-skia';

/**
 * Layout: <documents>/drafts/<id>/{original.(jpg|png), project.json(.bak), thumb.jpg}
 * Temporary files: <cache>/export-*.{jpg,png} (deleted after share/save and on app start).
 * Drafts never depend on photo-picker URIs: the original is copied in at import.
 */
const root = () => {
  const d = new Directory(Paths.document, 'drafts');
  if (!d.exists) d.create({ intermediates: true });
  return d;
};
export const draftDir = (id: string) => new Directory(root(), id);

export const expoFs: Fs = {
  async readText(p) {
    const f = new File(p);
    return f.exists ? f.text() : null;
  },
  async writeText(p, text) {
    const f = new File(p);
    if (!f.exists) f.create();
    await f.write(text);
  },
  async move(a, b) {
    await new File(a).move(new File(b), { overwrite: true });
  },
  async remove(p) {
    const f = new File(p);
    if (f.exists) f.delete();
  },
  async exists(p) {
    return new File(p).exists;
  },
};

export class ImportError extends Error {
  constructor(public kind: 'unreadable' | 'tooLarge', public mp = 0) {
    super(kind);
  }
}

/** Copy + orientation-normalise a picked photo into a new draft. HEIC becomes JPEG. EXIF (incl. GPS) is dropped. */
export async function createDraftFromPick(uri: string, mime?: string | null): Promise<ProjectDoc> {
  let saved;
  const png = mime === 'image/png';
  try {
    const ref = await ImageManipulator.manipulate(uri).renderAsync();
    saved = await ref.saveAsync({ format: png ? SaveFormat.PNG : SaveFormat.JPEG, compress: 1 });
  } catch {
    throw new ImportError('unreadable');
  }
  const mp = (saved.width * saved.height) / 1e6;
  if (mp > MAX_MEGAPIXELS) throw new ImportError('tooLarge', Math.round(mp));
  const id = newId('d');
  const dir = draftDir(id);
  dir.create({ intermediates: true });
  const name = png ? 'original.png' : 'original.jpg';
  await new File(saved.uri).move(new File(dir, name), { overwrite: true });
  const now = Date.now();
  const doc: ProjectDoc = {
    format: PROJECT_FORMAT_VERSION,
    id,
    createdAt: now,
    updatedAt: now,
    source: { file: name, width: saved.width, height: saved.height, mime: png ? 'image/png' : 'image/jpeg' },
    ops: [],
  };
  await saveDoc(expoFs, dir.uri.replace(/\/$/, ''), doc);
  return doc;
}

export async function loadOriginal(doc: ProjectDoc) {
  const f = new File(draftDir(doc.id), doc.source.file);
  const data = await Skia.Data.fromURI(f.uri);
  const img = Skia.Image.MakeImageFromEncoded(data);
  if (!img) throw new ImportError('unreadable');
  // model masks referenced by the draft (missing file = that op renders as off, draft still opens)
  for (const op of doc.ops) {
    const file = op.type === 'background' ? op.maskFile : op.type === 'remove' ? op.layerFile : null;
    if (!file) continue;
    const mf = new File(draftDir(doc.id), file);
    if (!mf.exists) continue;
    const m = Skia.Image.MakeImageFromEncoded(await Skia.Data.fromURI(mf.uri));
    if (m) setMask(doc.id, file, m);
  }
  return img;
}

/** Store a model mask next to the draft (PNG, lossless) and make it available to the renderer. */
export async function saveMask(doc: ProjectDoc, file: string, img: SkImage) {
  const f = new File(draftDir(doc.id), file);
  if (!f.exists) f.create();
  await f.write(img.encodeToBytes(FORMAT_PNG as never));
  setMask(doc.id, file, img);
}

export async function persist(doc: ProjectDoc) {
  await saveDoc(expoFs, draftDir(doc.id).uri.replace(/\/$/, ''), doc);
}

export function writeThumb(doc: ProjectDoc, original: ReturnType<typeof Skia.Image.MakeImageFromEncoded>) {
  if (!original) return;
  const scale = Math.min(1, 360 / Math.max(doc.source.width, doc.source.height));
  const img = renderDoc(Skia, original, doc, { scale });
  const f = new File(draftDir(doc.id), 'thumb.jpg');
  if (!f.exists) f.create();
  f.writeSync(img.encodeToBytes(FORMAT_JPEG as never, 80));
}

export interface DraftSummary {
  doc: ProjectDoc;
  thumb: string | null;
}

export async function listDrafts(): Promise<DraftSummary[]> {
  const out: DraftSummary[] = [];
  for (const entry of root().list()) {
    if (!(entry instanceof Directory)) continue;
    const doc = await loadDoc(expoFs, entry.uri.replace(/\/$/, ''));
    if (!doc) continue; // unreadable draft: leave files untouched, skip
    const th = new File(entry, 'thumb.jpg');
    out.push({ doc, thumb: th.exists ? `${th.uri}?v=${doc.updatedAt}` : null });
  }
  return out.sort((a, b) => b.doc.updatedAt - a.doc.updatedAt);
}

export function deleteDraft(id: string) {
  const d = draftDir(id);
  if (d.exists) d.delete();
}

/** Remove leftover export files from earlier sessions. */
export function cleanTemp() {
  for (const e of Paths.cache.list()) if (e instanceof File && e.name.startsWith('export-')) e.delete();
}
