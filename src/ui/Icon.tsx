import React from 'react';
import { Canvas, Path, Skia } from '@shopify/react-native-skia';
import { colors } from './theme';

// Original line icons on a 24×24 grid.
const paths = {
  back: 'M15 5 L8 12 L15 19',
  undo: 'M9 7 L5 11 L9 15 M5 11 H14 A5 5 0 0 1 14 21 H11',
  redo: 'M15 7 L19 11 L15 15 M19 11 H10 A5 5 0 0 0 10 21 H13',
  compare: 'M12 3 V21 M5 5 H19 V19 H5 Z M12 5 L19 12 M12 10 L19 17',
  light: 'M12 8 A4 4 0 1 1 11.99 8 M12 2 V4.5 M12 19.5 V22 M2 12 H4.5 M19.5 12 H22 M4.9 4.9 L6.6 6.6 M17.4 17.4 L19.1 19.1 M4.9 19.1 L6.6 17.4 M17.4 6.6 L19.1 4.9',
  retouch: 'M12 3 C12 3 6 10 6 14 A6 6 0 0 0 18 14 C18 10 12 3 12 3 Z M9.5 14.5 A2.5 2.5 0 0 0 12 17',
  crop: 'M7 2 V17 H22 M2 7 H17 V22',
  changes: 'M12 3 L21 8 L12 13 L3 8 Z M3 12.5 L12 17.5 L21 12.5 M3 17 L12 22 L21 17',
  rotate: 'M4 12 A8 8 0 1 1 7 18.2 M4 12 L1.5 9 M4 12 L7 9.5',
  close: 'M6 6 L18 18 M18 6 L6 18',
  check: 'M5 12.5 L10 17.5 L19 7',
  trash: 'M4 7 H20 M9 7 V4 H15 V7 M6.5 7 L7.5 20 H16.5 L17.5 7',
  plus: 'M12 5 V19 M5 12 H19',
  share: 'M12 3 V15 M7.5 7.5 L12 3 L16.5 7.5 M5 12 V20 H19 V12',
  eye: 'M2 12 C5 6.5 19 6.5 22 12 C19 17.5 5 17.5 2 12 Z M12 9.5 A2.5 2.5 0 1 1 11.99 9.5',
  eyeOff: 'M2 12 C5 6.5 19 6.5 22 12 C19 17.5 5 17.5 2 12 Z M4 20 L20 4',
  photos: 'M3 5 H21 V19 H3 Z M3 16 L9 11 L13 14.5 L16 12 L21 16',
} as const;

export type IconName = keyof typeof paths;
const cache = new Map<string, ReturnType<typeof Skia.Path.MakeFromSVGString>>();

export function Icon({ name, size = 24, color = colors.text }: { name: IconName; size?: number; color?: string }) {
  let p = cache.get(name);
  if (!p) {
    p = Skia.Path.MakeFromSVGString(paths[name]);
    cache.set(name, p);
  }
  const s = size / 24;
  return (
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      {p && <Path path={p} style="stroke" strokeWidth={1.8} strokeCap="round" strokeJoin="round" color={color} transform={[{ scale: s }]} />}
    </Canvas>
  );
}
