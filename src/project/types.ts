/**
 * Project document (format v1).
 *
 * Coordinate system: all positions/radii are in ORIGINAL PIXELS of the oriented
 * original ("orig-px"): (0,0) top-left of original.jpg after EXIF orientation is baked in
 * at import. Preview renders scale orig-px by `scale`; export uses scale 1.
 *
 * Render order (identical for preview and export):
 *   1. heal ops, in array order, each sampling the result of the previous ones (orig-px space)
 *   1b. retouch ops, in array order, each masked by its own strokes (orig-px space)
 *   1c. background op (blur or remove behind the subject), orig-px space
 *   1d. warp op (Form), last in orig-px space so it moves the finished pixels
 *   2. adjust op (per-pixel colour), still orig-px space
 *   3. geometry op (quarter turns, straighten, crop) maps orig-px -> output px
 */
export type OpId = string;

export interface HealOp {
  id: OpId;
  type: 'heal';
  enabled: boolean;
  /** target centre (orig-px) */
  x: number;
  y: number;
  /** radius (orig-px) */
  r: number;
  /** source centre (orig-px) */
  sx: number;
  sy: number;
  /** colour offset added to the source patch, 0..1 units per channel */
  offset: [number, number, number];
  /** 0..1 */
  strength: number;
  /** 'auto' = source picked by one tap, 'manual' = user moved source marker */
  sourceMode: 'auto' | 'manual';
}

export interface AdjustParams {
  exposure: number; // -1..1 (EV)
  contrast: number; // -1..1
  highlights: number; // -1..1
  shadows: number; // -1..1
  saturation: number; // -1..1
  warmth: number; // -1..1
}

export interface AdjustOp {
  id: OpId;
  type: 'adjust';
  enabled: boolean;
  params: AdjustParams;
}

export type Aspect = 'free' | 'original' | '1:1' | '4:5' | '9:16' | '16:9';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GeometryOp {
  id: OpId;
  type: 'geometry';
  enabled: boolean;
  /** clockwise quarter turns 0..3 */
  quarterTurns: 0 | 1 | 2 | 3;
  /** fine rotation in degrees, -45..45, clockwise positive */
  straighten: number;
  aspect: Aspect;
  /** crop rect in the rotated frame (px of the turned original, before straighten) */
  crop: Rect;
}

export type RetouchEffect = 'smooth' | 'redness' | 'undereye' | 'teeth' | LookEffect;
/** Look: colour on a painted area, keeping the photo's own light and texture. */
export type LookEffect = 'lips' | 'blush' | 'eyes' | 'hair';
export const LOOK_EFFECTS: LookEffect[] = ['lips', 'blush', 'eyes', 'hair'];

/** One brush stroke of a mask. Points are a flat [x0,y0,x1,y1,…] list in orig-px. */
export interface Stroke {
  mode: 'paint' | 'erase';
  /** brush radius, orig-px */
  r: number;
  pts: number[];
}

/**
 * Masked local retouch. Mask = (auto skin mask if `auto`, else empty), then strokes in order
 * (paint adds, erase removes, both feathered). Stored as vectors so undo, reopen and
 * full-resolution export re-render it exactly; no raster masks on disk.
 */
export interface RetouchOp {
  id: OpId;
  type: 'retouch';
  effect: RetouchEffect;
  enabled: boolean;
  /** 0..1 */
  strength: number;
  /** start from automatic skin-tone mask (smooth/redness), limited to the skin region connected to `seed` */
  auto: boolean;
  /** the face the user tapped (orig-px); picks one face when there are several. No seed = no auto mask. */
  seed?: { x: number; y: number };
  /** Look effects: target colour, sRGB 0..1 */
  color?: [number, number, number];
  strokes: Stroke[];
}

/** Low start strengths: natural first result, user turns it up. */
export const RETOUCH_DEFAULT: Record<RetouchEffect, { strength: number; auto: boolean }> = {
  smooth: { strength: 0.35, auto: true },
  redness: { strength: 0.3, auto: true },
  undereye: { strength: 0.35, auto: false },
  teeth: { strength: 0.3, auto: false },
  lips: { strength: 0.35, auto: false },
  blush: { strength: 0.25, auto: false },
  eyes: { strength: 0.4, auto: false },
  hair: { strength: 0.4, auto: false },
};

/** Curated, natural palettes (sRGB 0..1). First entry is the default. */
export const LOOK_PALETTE: Record<LookEffect, [number, number, number][]> = {
  lips: [[0.69, 0.29, 0.33], [0.78, 0.42, 0.42], [0.55, 0.18, 0.24], [0.85, 0.5, 0.5], [0.6, 0.3, 0.25]],
  blush: [[0.89, 0.53, 0.52], [0.85, 0.45, 0.4], [0.78, 0.5, 0.45], [0.9, 0.6, 0.55]],
  eyes: [[0.35, 0.55, 0.75], [0.4, 0.6, 0.45], [0.55, 0.4, 0.25], [0.55, 0.6, 0.62]],
  hair: [[0.35, 0.22, 0.14], [0.6, 0.42, 0.25], [0.78, 0.65, 0.45], [0.5, 0.2, 0.15], [0.15, 0.12, 0.11]],
};

/**
 * Background: subject mask from the on-device segmentation model (PNG in the draft folder,
 * low-res confidence) refined at render time, plus brush strokes (paint = subject, erase = background).
 */
export interface BackgroundOp {
  id: OpId;
  type: 'background';
  enabled: boolean;
  mode: 'blur' | 'remove';
  /** blur amount 0..1 */
  amount: number;
  /** file name of the segmentation mask in the draft folder */
  maskFile: string;
  strokes: Stroke[];
}

/** One drag of the Form tool: content at (x,y) moves by (dx,dy) inside radius r (orig-px). */
export interface Push {
  x: number;
  y: number;
  dx: number;
  dy: number;
  r: number;
}
/** Form: gentle local reshaping. Displacement is capped (MAX_PUSH·r) and exactly zero outside r. */
export interface WarpOp {
  id: OpId;
  type: 'warp';
  enabled: boolean;
  pushes: Push[];
}
export const MAX_PUSH = 0.3;

/**
 * Remove object: an accepted fill, stored as an RGBA layer (PNG next to the draft) placed over
 * box = [x, y, w, h] in orig px. Strokes and seed are kept so the outline can be shown and "try again" re-run.
 */
export interface RemoveOp {
  id: OpId;
  type: 'remove';
  enabled: boolean;
  box: [number, number, number, number];
  layerFile: string;
  strokes: Stroke[];
  seed: number;
}

export type Op = RemoveOp | HealOp | RetouchOp | BackgroundOp | WarpOp | AdjustOp | GeometryOp;

export interface ProjectDoc {
  format: 1;
  id: string;
  createdAt: number;
  updatedAt: number;
  source: { file: string; width: number; height: number; mime: 'image/jpeg' | 'image/png' };
  ops: Op[];
}

export const ZERO_ADJUST: AdjustParams = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  warmth: 0,
};

let counter = 0;
export function newId(prefix: string): OpId {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}
