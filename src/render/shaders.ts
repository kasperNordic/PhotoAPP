// SkSL shared by preview and export: same code, same parameter semantics.

/** Spot heal: copy source disc to target with feathered edge + colour offset. */
export const HEAL_SKSL = `
uniform shader img;
uniform float2 dst;
uniform float2 src;
uniform float r;
uniform float3 off;
uniform float strength;
half4 main(float2 p) {
  float d = distance(p, dst);
  float m = (1.0 - smoothstep(r * 0.5, r, d)) * strength;
  half4 c = img.eval(p + (src - dst));
  c.rgb = clamp(c.rgb + half3(off), 0.0, 1.0);
  return c * m;
}`;

/** Light adjustments. Order: exposure, contrast, highlights/shadows, warmth, saturation. sRGB-encoded values. */
export const ADJUST_SKSL = `
uniform shader img;
uniform float exposure;
uniform float contrast;
uniform float highlights;
uniform float shadows;
uniform float saturation;
uniform float warmth;
half4 main(float2 p) {
  half4 s = img.eval(p);
  float3 c = float3(s.rgb);
  c *= exp2(exposure);
  c = (c - 0.5) * (1.0 + contrast) + 0.5;
  float l = dot(clamp(c, 0.0, 1.0), float3(0.2126, 0.7152, 0.0722));
  float sw = 1.0 - smoothstep(0.0, 0.55, l);
  float hw = smoothstep(0.45, 1.0, l);
  c += shadows * 0.25 * sw + highlights * 0.25 * hw;
  c.r += warmth * 0.06;
  c.b -= warmth * 0.06;
  float l2 = dot(c, float3(0.2126, 0.7152, 0.0722));
  c = mix(float3(l2), c, 1.0 + saturation);
  return half4(half3(clamp(c, 0.0, 1.0)), s.a);
}`;

/** Soft skin-tone likelihood (YCbCr box with feathered edges) as alpha. Fed a blurred image so the mask is smooth. */
export const SKIN_SKSL = `
uniform shader img;
half4 main(float2 p) {
  float3 c = float3(img.eval(p).rgb);
  float y = dot(c, float3(0.299, 0.587, 0.114));
  float cb = 0.5 + (c.b - y) * 0.564;
  float cr = 0.5 + (c.r - y) * 0.713;
  float a = smoothstep(0.27, 0.32, cb) * (1.0 - smoothstep(0.50, 0.53, cb))
          * smoothstep(0.51, 0.535, cr) * (1.0 - smoothstep(0.72, 0.76, cr))
          * smoothstep(0.06, 0.12, y);
  return half4(a);
}`;

/**
 * Masked retouch. effect: 0 smooth, 1 redness, 2 under-eye, 3 teeth.
 * lo = large blur, mid = small blur (smooth) or very wide blur (redness) of the same input, mask.a = where (0..1).
 * smooth: removes the mid-frequency band (blotches) and keeps fine texture (pores);
 * an edge guard stops it near strong edges (eyes, brows, hair) so no halo/plastic look.
 */
export const RETOUCH_SKSL = `
uniform shader img;
uniform shader lo;
uniform shader mid;
uniform shader mask;
uniform float effect;
uniform float strength;
uniform float3 tint;
half4 main(float2 p) {
  half4 s = img.eval(p);
  float m = float(mask.eval(p).a) * strength;
  if (m <= 0.0) return s;
  float3 c = float3(s.rgb);
  float l = dot(c, float3(0.2126, 0.7152, 0.0722));
  float3 o = c;
  if (effect < 0.5) {
    float3 L = float3(lo.eval(p).rgb);
    float3 S = float3(mid.eval(p).rgb);
    float3 sm = L + (c - S);
    float w = 1.0 - smoothstep(0.05, 0.14, length(c - L));
    o = mix(c, sm, w);
  } else if (effect < 1.5) {
    // redness relative to the surrounding skin (mid = very wide blur), so overall skin tone is kept
    float3 R = float3(mid.eval(p).rgb);
    float ri = (c.r - c.g) / max(c.r, 0.02) - (R.r - R.g) / max(R.r, 0.02);
    float ex = smoothstep(0.02, 0.12, ri);
    float3 k = c;
    k.g += (c.r - c.g) * 0.3 * ex;
    k.b += (c.r - c.b) * 0.12 * ex;
    k += l - dot(k, float3(0.2126, 0.7152, 0.0722));
    o = k;
  } else if (effect < 2.5) {
    float3 k = pow(max(c, 0.0), float3(0.78));
    float lk = dot(k, float3(0.2126, 0.7152, 0.0722));
    k = mix(float3(lk), k, 0.85);
    o = k;
  } else if (effect < 3.5) {
    float w = smoothstep(0.22, 0.45, l) * (1.0 - smoothstep(0.12, 0.3, c.r - c.g));
    float3 k = mix(c, float3(l), 0.6) * 1.07;
    o = mix(c, k, w);
  } else if (effect < 4.5) {
    // colour (lips, eyes, hair): take the target's chroma, keep this pixel's luma → light and texture stay real.
    // speculars and deep shadows (pupil, hair shadow) are protected.
    float lt = dot(tint, float3(0.2126, 0.7152, 0.0722));
    float3 k = clamp(tint - lt + l, 0.0, 1.0);
    float w = smoothstep(0.03, 0.12, l) * (1.0 - smoothstep(0.82, 0.97, l));
    o = mix(c, k, w);
  } else {
    // blush: soft multiply with the tint, normalised so it warms rather than darkens
    float lt = max(dot(tint, float3(0.2126, 0.7152, 0.0722)), 0.05);
    o = c * mix(float3(1.0), tint / lt, 0.35);
  }
  return half4(half3(clamp(mix(c, o, m), 0.0, 1.0)), s.a);
}`;

/**
 * Subject mask from the low-res (256²) model confidence, upsampled edge-aware: neighbours count
 * only if their colour matches this pixel, so the edge snaps to the real outline (hair, shoulders)
 * instead of a blurry 256-px boundary. `cell` = output px per model cell.
 */
export const SEG_SKSL = `
uniform shader seg;
uniform shader img;
uniform float cell;
half4 main(float2 p) {
  float3 c0 = float3(img.eval(p).rgb);
  float sw = 0.0;
  float sa = 0.0;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      float2 q = p + float2(float(i), float(j)) * cell * 0.75;
      float3 d = float3(img.eval(q).rgb) - c0;
      float w = exp(-dot(d, d) * 60.0 - float(i * i + j * j) * 0.2);
      sa += w * float(seg.eval(q).a);
      sw += w;
    }
  }
  return half4(smoothstep(0.25, 0.75, sa / sw));
}`;

/** Background-only colour: rgb·(1−fg), alpha (1−fg). Blurring this and dividing by alpha keeps the subject's colours out of the blurred background (no halo). */
export const BGONLY_SKSL = `
uniform shader img;
uniform shader fg;
uniform float subject;
half4 main(float2 p) {
  float f = float(fg.eval(p).a);
  float b = subject > 0.5 ? f * f : 1.0 - f;
  return half4(img.eval(p).rgb * b, b);
}`;

/** mode 0 = blur (subject over normalised blurred background), 1 = remove (subject with alpha). */
export const BGCOMP_SKSL = `
uniform shader img;
uniform shader fg;
uniform shader bg;
uniform float mode;
half4 main(float2 p) {
  half4 c = img.eval(p);
  float f = float(fg.eval(p).a);
  half4 b = bg.eval(p);
  if (mode > 0.5) {
    // edge decontamination: in semi-transparent pixels use the nearby subject colour, not the old background
    float3 fc = b.a > 0.001 ? float3(b.rgb) / float(b.a) : float3(c.rgb);
    float3 col = mix(fc, float3(c.rgb), f * f);
    return half4(half3(col * f), f);
  }
  float3 bc = b.a > 0.001 ? float3(b.rgb) / float(b.a) : float3(c.rgb);
  return half4(half3(mix(bc, float3(c.rgb), f)), 1.0);
}`;

/**
 * Form push: samples the snapshot backwards along the drag, with a smooth (1-t²)² falloff
 * that is exactly zero at radius r, so everything outside the circle is untouched.
 */
export const WARP_SKSL = `
uniform shader img;
uniform float2 c;
uniform float2 d;
uniform float r;
half4 main(float2 p) {
  float t = clamp(distance(p, c + d * 0.5) / r, 0.0, 1.0);
  float f = 1.0 - t * t;
  f = f * f;
  return img.eval(p - d * f);
}`;
