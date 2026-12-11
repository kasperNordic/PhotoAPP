import React from 'react';
import { Canvas, Path, Skia } from '@shopify/react-native-skia';
import { colors } from './theme';

import { paths, type IconName } from './iconPaths';
export type { IconName };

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
