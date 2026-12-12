export const colors = {
  bg: '#EEF2F0', // misty porcelain
  surface: 'rgba(255,255,255,0.58)', // matte glass
  surfaceHi: 'rgba(255,255,255,0.86)',
  solid: '#FAFBFA',
  glassEdge: 'rgba(255,255,255,0.92)',
  line: 'rgba(16,24,22,0.10)',
  text: '#121716', // ink
  textDim: '#69736F',
  ink: '#121716',
  inkText: '#FFFFFF',
  accent: '#1E9C78', // deep mint: readable on light glass
  accentInk: '#FFFFFF',
  accentSoft: 'rgba(30,156,120,0.13)',
  danger: '#C24E3C',
};
export const touch = 48; // ≥44pt iOS, ≥48dp Android
export const font = { body: 15, small: 13, title: 22 };
/** Frosted card: translucent white over the soft backdrop, bright hairline edge, airy shadow (no Android elevation: it draws dark halos behind translucent views). */
export const glass = {
  backgroundColor: colors.surface,
  borderWidth: 1,
  borderColor: colors.glassEdge,
  shadowColor: '#24453A',
  shadowOpacity: 0.1,
  shadowRadius: 24,
  shadowOffset: { width: 0, height: 8 },
} as const;
