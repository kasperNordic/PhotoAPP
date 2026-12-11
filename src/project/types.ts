/**
 * Project document (format v1).
 *
 * Coordinate system: all positions/radii are in ORIGINAL PIXELS of the oriented
 * original ("orig-px"): (0,0) top-left of original.jpg after EXIF orientation is baked in
 * at import. Preview renders scale orig-px by `scale`; export uses scale 1.
 *
 * Render order (identical for preview and export):
 *   1. heal ops, in array order, each sampling the result of the previous ones (orig-px space)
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

export type Op = HealOp | AdjustOp | GeometryOp;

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
