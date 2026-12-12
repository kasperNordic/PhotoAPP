import React, { useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, font, touch } from './theme';
import { t } from '../i18n';

interface Props {
  label: string;
  value: number;
  min?: number;
  max?: number;
  /** neutral value shown as a tick; reset returns here */
  zero?: number;
  /** while dragging (no history entry) */
  onChange: (v: number) => void;
  /** on release: one history entry */
  onCommit: (v: number) => void;
  format?: (v: number) => string;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function Slider({ label, value, min = -1, max = 1, zero = 0, onChange, onCommit, format }: Props) {
  const [width, setWidth] = useState(1);
  const live = useRef(value);
  const start = useRef(0);
  live.current = value;
  const frac = (v: number) => (v - min) / (max - min);
  const shown = format ? format(value) : t.value(Math.round(value * 100));

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        start.current = live.current;
      },
      onPanResponderMove: (_, g) => {
        // relative drag: fine control, finger does not cover the value
        const v = clamp(start.current + (g.dx / widthRef.current) * (maxRef.current - minRef.current), minRef.current, maxRef.current);
        live.current = v;
        onChangeRef.current(v);
      },
      onPanResponderRelease: () => onCommitRef.current(live.current),
      onPanResponderTerminate: () => onCommitRef.current(live.current),
    }),
  ).current;
  const widthRef = useRef(width), minRef = useRef(min), maxRef = useRef(max);
  const onChangeRef = useRef(onChange), onCommitRef = useRef(onCommit);
  widthRef.current = width;
  minRef.current = min;
  maxRef.current = max;
  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;

  const step = (max - min) / 20;
  const fz = frac(zero), fv = frac(value);
  return (
    <View style={s.row}>
      <View style={s.head}>
        <Text style={s.label}>{label}</Text>
        <Text style={s.value}>{shown}</Text>
        <Pressable
          onPress={() => onCommit(zero)}
          disabled={value === zero}
          accessibilityRole="button"
          accessibilityLabel={`${t.reset} ${label}`}
          hitSlop={8}
          style={s.reset}
        >
          <Text style={[s.resetText, value === zero && { opacity: 0.35 }]}>{t.reset}</Text>
        </Pressable>
      </View>
      <View
        style={s.track}
        onLayout={(e) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: shown }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onCommit(clamp(value + (e.nativeEvent.actionName === 'increment' ? step : -step), min, max))}
        {...responder.panHandlers}
      >
        <View style={s.rail} />
        <View style={[s.fill, { left: `${Math.min(fz, fv) * 100}%`, width: `${Math.abs(fv - fz) * 100}%` }]} />
        <View style={[s.zero, { left: `${fz * 100}%` }]} />
        <View style={[s.thumb, { left: `${fv * 100}%` }]} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { paddingTop: 4 },
  head: { flexDirection: 'row', alignItems: 'center' },
  label: { color: colors.text, fontSize: font.body, flex: 1 },
  value: { color: colors.textDim, fontSize: font.small, fontVariant: ['tabular-nums'], marginRight: 12 },
  reset: { minHeight: 32, justifyContent: 'center' },
  resetText: { color: colors.accent, fontSize: font.small },
  track: { height: touch - 6, justifyContent: 'center' },
  rail: { height: 3, backgroundColor: colors.line, borderRadius: 1.5 },
  fill: { position: 'absolute', height: 3, borderRadius: 1.5, backgroundColor: colors.accent },
  zero: { position: 'absolute', width: 2, height: 12, marginLeft: -1, backgroundColor: colors.textDim },
  thumb: {
    position: 'absolute', width: 24, height: 24, marginLeft: -12, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 6, borderColor: colors.accent,
    shadowColor: '#24453A', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3,
  },
});
