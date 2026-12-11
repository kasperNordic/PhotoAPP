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
  } else {
    float w = smoothstep(0.22, 0.45, l) * (1.0 - smoothstep(0.12, 0.3, c.r - c.g));
    float3 k = mix(c, float3(l), 0.6) * 1.07;
    o = mix(c, k, w);
  }
  return half4(half3(clamp(mix(c, o, m), 0.0, 1.0)), s.a);
}`;
