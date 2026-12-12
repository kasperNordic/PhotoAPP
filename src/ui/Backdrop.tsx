import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { Blur, Canvas, Circle, Group, Image, LinearGradient, Rect, vec, type SkImage } from '@shopify/react-native-skia';

/**
 * Soft light backdrop that the glass panels sit on: porcelain gradient with blurred colour orbs.
 * With `image`, the photo itself is blurred into the ambience, so the editor glows in the photo's colours.
 */
export function Backdrop({ image }: { image?: SkImage | null }) {
  const { width: w, height: h } = useWindowDimensions();
  return (
    <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
      <Rect x={0} y={0} width={w} height={h}>
        <LinearGradient start={vec(0, 0)} end={vec(w, h)} colors={['#F7F8F5', '#E6EEEA', '#EFE9EE']} />
      </Rect>
      <Group>
        <Blur blur={70} />
        <Circle cx={w * 0.12} cy={h * 0.1} r={w * 0.42} color="rgba(126,214,183,0.55)" />
        <Circle cx={w * 0.95} cy={h * 0.32} r={w * 0.38} color="rgba(255,196,170,0.45)" />
        <Circle cx={w * 0.25} cy={h * 0.86} r={w * 0.5} color="rgba(190,180,240,0.40)" />
      </Group>
      {image && (
        <Group opacity={0.5}>
          <Blur blur={60} />
          <Image image={image} x={-w * 0.1} y={-h * 0.1} width={w * 1.2} height={h * 1.2} fit="cover" />
        </Group>
      )}
      <Rect x={0} y={0} width={w} height={h} color="rgba(255,255,255,0.35)" />
    </Canvas>
  );
}
