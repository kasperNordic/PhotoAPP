import React, { useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { Canvas, FractalNoise, LinearGradient, RoundedRect, vec } from '@shopify/react-native-skia';

/**
 * Matte frosted glass: milky gradient, a fine grain (the "matte" in matte glass), a bright top edge
 * and a soft drop shadow. Children sit on top. Give it a borderRadius in `style`.
 */
export function Glass({ style, children, strong, ...rest }: ViewProps & { style?: StyleProp<ViewStyle>; strong?: boolean }) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const r = (StyleSheet.flatten(style)?.borderRadius as number | undefined) ?? 20;
  const { w, h } = size;
  return (
    <View
      {...rest}
      style={[s.shadow, style]}
      onLayout={(e) => {
        setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
        rest.onLayout?.(e);
      }}
    >
      {w > 0 && (
        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
          <RoundedRect x={0} y={0} width={w} height={h} r={r}>
            <LinearGradient start={vec(0, 0)} end={vec(0, h)} colors={strong ? ['rgba(255,255,255,0.93)', 'rgba(250,252,251,0.82)'] : ['rgba(255,255,255,0.80)', 'rgba(246,249,248,0.60)']} />
          </RoundedRect>
          <RoundedRect x={0} y={0} width={w} height={h} r={r} opacity={0.05}>
            <FractalNoise freqX={0.9} freqY={0.9} octaves={2} />
          </RoundedRect>
          <RoundedRect x={0.5} y={0.5} width={w - 1} height={h - 1} r={r - 0.5} style="stroke" strokeWidth={1}>
            <LinearGradient start={vec(0, 0)} end={vec(0, h)} colors={['rgba(255,255,255,1)', 'rgba(255,255,255,0.35)']} />
          </RoundedRect>
        </Canvas>
      )}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  // no Android elevation: it draws dark halos behind translucent views
  shadow: { shadowColor: '#1F3D33', shadowOpacity: 0.12, shadowRadius: 26, shadowOffset: { width: 0, height: 10 } },
});
