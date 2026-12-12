import React, { useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { colors, font } from './theme';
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
  /** smallest change; default one shown unit */
  step?: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Drag gain: the thumb moves at 40% of the finger, so one step is ~3 px of travel and easy to stop on. */
const GAIN = 0.4;

export function snap(v: number, min: number, max: number, step: number) {
  return clamp(Math.round((v - min) / step) * step + min, min, max);
}

export function Slider({ label, value, min = -1, max = 1, zero = 0, step: stepProp, onChange, onCommit, format }: Props) {
  // one step = one shown unit (1 or 1 %; 0.1° for wide ranges)
  const step = stepProp ?? (max - min <= 2 ? 0.01 : 0.1);
  const [width, setWidth] = useState(1);
  const live = useRef(value);
  const start = useRef({ v: 0, x: 0 });
  const tick = useRef(0);
  live.current = value;
  const frac = (v: number) => (v - min) / (max - min);
  const shown = format ? format(value) : t.value(Math.round(value * 100));

  const ref = useRef({ width, min, max, step, onChange, onCommit });
  ref.current = { width, min, max, step, onChange, onCommit };
  const set = (v: number) => {
    const r = ref.current;
    const n = snap(v, r.min, r.max, r.step);
    if (n === live.current) return;
    live.current = n;
    r.onChange(n);
    const now = Date.now();
    if (now - tick.current > 35) (tick.current = now), Haptics.selectionAsync().catch(() => {}); // a click per step
  };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        start.current = { v: live.current, x: e.nativeEvent.locationX };
      },
      onPanResponderMove: (_, g) => {
        // relative, slowed-down drag: the finger never covers the value and does not overshoot
        const r = ref.current;
        set(start.current.v + (g.dx / r.width) * (r.max - r.min) * GAIN);
      },
      onPanResponderRelease: (_, g) => {
        const r = ref.current;
        // a tap beside the thumb nudges exactly one step towards the tap
        if (Math.abs(g.dx) < 4 && Math.abs(g.dy) < 8) {
          const thumbX = ((start.current.v - r.min) / (r.max - r.min)) * r.width;
          if (Math.abs(start.current.x - thumbX) > 14) set(start.current.v + (start.current.x > thumbX ? r.step : -r.step));
        }
        r.onCommit(live.current);
      },
      onPanResponderTerminate: () => ref.current.onCommit(live.current),
    }),
  ).current;

  const fz = frac(zero), fv = frac(value);
  return (
    <View style={s.row}>
      <Text style={s.label} numberOfLines={1} maxFontSizeMultiplier={1.15}>
        {label}
      </Text>
      <View
        style={s.track}
        onLayout={(e) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: shown }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onCommit(snap(value + (e.nativeEvent.actionName === 'increment' ? step : -step), min, max, step))}
        {...responder.panHandlers}
      >
        <View style={s.rail} />
        <View style={[s.fill, { left: `${Math.min(fz, fv) * 100}%`, width: `${Math.abs(fv - fz) * 100}%` }]} />
        <View style={[s.zero, { left: `${fz * 100}%` }]} />
        <View style={[s.thumb, { left: `${fv * 100}%` }]} />
      </View>
      {/* the value doubles as reset: one tap returns to neutral */}
      <Pressable onPress={() => onCommit(zero)} disabled={value === zero} accessibilityRole="button" accessibilityLabel={`${t.reset} ${label}: ${shown}`} hitSlop={8} style={s.reset}>
        <Text maxFontSizeMultiplier={1.15} style={[s.value, value !== zero && { color: colors.accent }]}>{shown}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42 },
  label: { color: colors.text, fontSize: font.small, width: 86 },
  value: { color: colors.textDim, fontSize: font.small, fontVariant: ['tabular-nums'], textAlign: 'right' },
  reset: { width: 48, minHeight: 36, justifyContent: 'center' },
  track: { flex: 1, height: 40, justifyContent: 'center' },
  rail: { height: 3, backgroundColor: colors.line, borderRadius: 1.5 },
  fill: { position: 'absolute', height: 3, borderRadius: 1.5, backgroundColor: colors.accent },
  zero: { position: 'absolute', width: 2, height: 10, marginLeft: -1, backgroundColor: colors.textDim },
  thumb: {
    position: 'absolute', width: 22, height: 22, marginLeft: -11, borderRadius: 11, backgroundColor: '#FFFFFF', borderWidth: 6, borderColor: colors.accent,
    shadowColor: '#24453A', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3,
  },
});
