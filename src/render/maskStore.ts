import type { SkImage } from '@shopify/react-native-skia';

/**
 * Raster masks produced by on-device models (e.g. person segmentation), keyed by draft id + file name.
 * The project file stores only the file name; the image is loaded once per draft and shared by
 * preview, thumbnail and export so all three use the exact same mask.
 */
const store = new Map<string, SkImage>();
export const maskKey = (draftId: string, file: string) => `${draftId}/${file}`;
export const getMask = (draftId: string, file: string) => store.get(maskKey(draftId, file)) ?? null;
export const setMask = (draftId: string, file: string, img: SkImage) => void store.set(maskKey(draftId, file), img);
