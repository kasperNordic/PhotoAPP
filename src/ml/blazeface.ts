import type { Skia as SkiaValue, SkImage } from '@shopify/react-native-skia';
type SkiaApi = typeof SkiaValue;

/**
 * MediaPipe BlazeFace short-range (Apache-2.0): input 1×128×128×3 float32 RGB in [-1,1],
 * outputs 896×16 box regressors and 896×1 scores (logits) over a fixed SSD anchor grid.
 */
export const FACE_SIZE = 128;
const MIN_SCORE = 0.65;
const NMS_IOU = 0.3;

/** Anchor centres (0..1): 16×16 cells × 2 anchors at stride 8, then 8×8 cells × 6 anchors at stride 16. */
const ANCHORS: Float32Array = (() => {
  const a: number[] = [];
  for (const [stride, n] of [[8, 2], [16, 6]]) {
    const g = FACE_SIZE / stride;
    for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) for (let k = 0; k < n; k++) a.push((x + 0.5) / g, (y + 0.5) / g);
  }
  return Float32Array.from(a);
})();

export interface FaceInput {
  tensor: Float32Array;
  /** letterbox: model px = image px · scale + offset */
  scale: number;
  ox: number;
  oy: number;
}

export interface FaceBox {
  /** centre and size in image px */
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

/** Letterbox (keep aspect, black padding: what MediaPipe does) into the model's input tensor. */
export function toFaceTensor(Skia: SkiaApi, img: SkImage): FaceInput {
  img = img.makeNonTextureImage() ?? img; // a GPU texture drawn into a CPU surface comes out empty on Android
  const W = img.width(), H = img.height();
  const scale = FACE_SIZE / Math.max(W, H);
  const w = Math.round(W * scale), h = Math.round(H * scale), ox = Math.floor((FACE_SIZE - w) / 2), oy = Math.floor((FACE_SIZE - h) / 2);
  const surf = Skia.Surface.Make(FACE_SIZE, FACE_SIZE);
  if (!surf) throw new Error('face surface failed');
  const c = surf.getCanvas();
  c.clear(Skia.Color('black'));
  c.drawImageRectOptions(img, Skia.XYWHRect(0, 0, W, H), Skia.XYWHRect(ox, oy, w, h), 1 as never, 2 as never, Skia.Paint());
  surf.flush();
  const px = surf.makeImageSnapshot().readPixels(0, 0, { width: FACE_SIZE, height: FACE_SIZE, colorType: 4, alphaType: 3 } as never);
  if (!px || px instanceof Float32Array) throw new Error('face readPixels failed');
  const tensor = new Float32Array(FACE_SIZE * FACE_SIZE * 3);
  for (let i = 0, j = 0; i < FACE_SIZE * FACE_SIZE; i++, j += 3) {
    tensor[j] = px[i * 4] / 127.5 - 1;
    tensor[j + 1] = px[i * 4 + 1] / 127.5 - 1;
    tensor[j + 2] = px[i * 4 + 2] / 127.5 - 1;
  }
  return { tensor, scale, ox, oy };
}

const iou = (a: FaceBox, b: FaceBox) => {
  const iw = Math.max(0, Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2));
  const ih = Math.max(0, Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2));
  return (iw * ih) / (a.w * a.h + b.w * b.h - iw * ih);
};

/** Raw outputs → faces in image px, best first, overlapping detections merged (non-max suppression). */
export function decodeFaces(reg: Float32Array, cls: Float32Array, inp: Pick<FaceInput, 'scale' | 'ox' | 'oy'>): FaceBox[] {
  const all: FaceBox[] = [];
  for (let i = 0; i < ANCHORS.length / 2; i++) {
    const score = 1 / (1 + Math.exp(-Math.max(-100, Math.min(100, cls[i]))));
    if (score < MIN_SCORE) continue;
    const cx = reg[i * 16] + ANCHORS[i * 2] * FACE_SIZE, cy = reg[i * 16 + 1] + ANCHORS[i * 2 + 1] * FACE_SIZE;
    all.push({ x: (cx - inp.ox) / inp.scale, y: (cy - inp.oy) / inp.scale, w: reg[i * 16 + 2] / inp.scale, h: reg[i * 16 + 3] / inp.scale, score });
  }
  all.sort((a, b) => b.score - a.score);
  const out: FaceBox[] = [];
  for (const f of all) if (f.w > 0 && f.h > 0 && out.every((k) => iou(f, k) < NMS_IOU)) out.push(f);
  return out;
}
