import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import { Skia, type SkImage } from '@shopify/react-native-skia';
import type { ProjectDoc } from '../project/types';
import { getGeometry, outputSize } from '../project/geometry';
import { activeBackground, renderDoc, FORMAT_JPEG, FORMAT_PNG } from '../render/render';

export type ExportFormat = 'jpeg' | 'png';
export type ExportStage = 'rendering' | 'writing' | 'verifying' | 'saving';

export const exportSize = (doc: ProjectDoc) => outputSize(getGeometry(doc), doc.source.width, doc.source.height);

/**
 * Full-resolution export from the original. Same render code as the preview.
 * No EXIF is written (Skia encoder), so GPS is never exported. Colour policy: sRGB in, sRGB out.
 * The written file is decoded again and its size checked before we report success.
 */
export async function exportImage(
  doc: ProjectDoc,
  original: SkImage,
  format: ExportFormat,
  onStage: (s: ExportStage) => void,
): Promise<{ file: File; width: number; height: number }> {
  onStage('rendering');
  await new Promise((r) => setTimeout(r, 16)); // let the status paint
  let img = renderDoc(Skia, original, doc, { scale: 1 });
  if (format === 'jpeg' && hasTransparency(doc)) img = flatten(img); // JPEG has no alpha: white behind a removed background
  const bytes = img.encodeToBytes((format === 'png' ? FORMAT_PNG : FORMAT_JPEG) as never, 95);
  if (!bytes || bytes.length === 0) throw new Error('encode failed');
  onStage('writing');
  const file = new File(Paths.cache, `export-${Date.now()}.${format === 'png' ? 'png' : 'jpg'}`);
  file.create();
  await file.write(bytes);
  onStage('verifying');
  const back = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(await file.bytes()));
  const want = exportSize(doc);
  if (!back || back.width() !== want.w || back.height() !== want.h) {
    file.delete();
    throw new Error(`verify failed: ${back?.width()}x${back?.height()} != ${want.w}x${want.h}`);
  }
  return { file, width: want.w, height: want.h };
}

export const hasTransparency = (doc: ProjectDoc) => activeBackground(doc)?.mode === 'remove';

function flatten(img: SkImage): SkImage {
  const surf = Skia.Surface.MakeOffscreen(img.width(), img.height());
  if (!surf) throw new Error('flatten surface failed');
  surf.getCanvas().clear(Skia.Color('white'));
  surf.getCanvas().drawImage(img, 0, 0);
  surf.flush();
  return surf.makeImageSnapshot();
}

export async function saveToPhotos(file: File): Promise<'ok' | 'denied'> {
  const perm = await MediaLibrary.requestPermissionsAsync(true);
  if (!perm.granted) return 'denied';
  await MediaLibrary.Asset.create(file.uri);
  return 'ok';
}

export async function shareFile(file: File, format: ExportFormat) {
  await Sharing.shareAsync(file.uri, { mimeType: format === 'png' ? 'image/png' : 'image/jpeg' });
}
