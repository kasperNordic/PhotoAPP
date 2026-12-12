import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;

/** MediaPipe selfie segmenter (Apache-2.0): input 1×256×256×3 float32 RGB in [0,1], output 1×256×256×1 person confidence. */
export const SEG_SIZE = 256;

/** Resize (stretch, like MediaPipe's own preprocessing) and convert to the model's input tensor. */
export function toTensor(Skia: SkiaApi, img: SkImage): Float32Array {
  img = img.makeNonTextureImage() ?? img; // a GPU texture drawn into a CPU surface comes out empty on Android
  const surf = Skia.Surface.Make(SEG_SIZE, SEG_SIZE);
  if (!surf) throw new Error('segment surface failed');
  surf.getCanvas().drawImageRectOptions(img, Skia.XYWHRect(0, 0, img.width(), img.height()), Skia.XYWHRect(0, 0, SEG_SIZE, SEG_SIZE), 1 as never, 2 as never, Skia.Paint());
  surf.flush();
  const px = surf.makeImageSnapshot().readPixels(0, 0, { width: SEG_SIZE, height: SEG_SIZE, colorType: 4, alphaType: 3 } as never);
  if (!px || px instanceof Float32Array) throw new Error('segment readPixels failed');
  const out = new Float32Array(SEG_SIZE * SEG_SIZE * 3);
  for (let i = 0, j = 0; i < SEG_SIZE * SEG_SIZE; i++, j += 3) {
    out[j] = px[i * 4] / 255;
    out[j + 1] = px[i * 4 + 1] / 255;
    out[j + 2] = px[i * 4 + 2] / 255;
  }
  return out;
}

/** Confidence (0..1) → mask image with alpha = confidence (stored as PNG in the draft). */
export function fromConfidence(Skia: SkiaApi, conf: Float32Array, w = SEG_SIZE, h = SEG_SIZE): SkImage {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) d.fill(Math.round(Math.max(0, Math.min(1, conf[i])) * 255), i * 4, i * 4 + 4);
  const img = Skia.Image.MakeImage({ width: w, height: h, colorType: 4, alphaType: 1 } as never, Skia.Data.fromBytes(d), w * 4);
  if (!img) throw new Error('mask image failed');
  return img;
}

/** Share of pixels that are confidently "person": used to tell the user when nothing was found. */
export const coverage = (conf: Float32Array) => conf.reduce((n, v) => n + (v > 0.5 ? 1 : 0), 0) / conf.length;
