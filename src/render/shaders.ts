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
