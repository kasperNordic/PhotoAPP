import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { BlendColor, Canvas, Circle, DashPathEffect, Fill, Group, Image as SkImageView, ImageShader, Line, Path, Rect, RoundedRect, Skia, type SkImage } from '@shopify/react-native-skia';
import { GestureDetector, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import { useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { t } from '../i18n';
import { colors, font, glass, touch } from '../ui/theme';
import { Backdrop } from '../ui/Backdrop';
import { Glass } from '../ui/Glass';
import { Icon, type IconName } from '../ui/Icon';
import { Slider } from '../ui/Slider';
import { PREVIEW_MAX_SIDE } from '../config/app';
import type { AdjustOp, AdjustParams, Aspect, BackgroundOp, GeometryOp, HealOp, Op, ProjectDoc, Push, RemoveOp, RetouchEffect, RetouchOp, Stroke, WarpOp } from '../project/types';
import { LOOK_EFFECTS, LOOK_PALETTE, newId, RETOUCH_DEFAULT, ZERO_ADJUST, type LookEffect } from '../project/types';
import { commit, initHistory, preview, redo, removeOp, replaceOp, undo, visible, cancelDraft, type History } from '../project/history';
import { apply, defaultGeometry, fitGeometry, geometryMatrix, getGeometry, invert } from '../project/geometry';
import { strokePath, drawStrokes, maskPreview, readWindow, renderFinal, renderHealed, skinRegion, subjectMask, toSk } from '../render/render';
import { detectFaces, segmentPerson } from '../ml/segment';
import type { FaceBox } from '../ml/blazeface';
import { findHealSource, offsetFor } from '../render/healSource';
import { loadOriginal, persist, saveMask, writeThumb } from '../storage/drafts';
import { ExportSheet } from './ExportSheet';
import { quickFinish, seedsFromBoxes } from '../editor/quickFinish';
import { computeRemoval, newRemoveOp } from '../editor/removeObject';
import { setMask } from '../render/maskStore';

type Tool = 'light' | 'retouch' | 'look' | 'background' | 'crop' | 'changes';
const TOOLS: { id: Tool; icon: IconName }[] = [
  { id: 'light', icon: 'light' },
  { id: 'retouch', icon: 'retouch' },
  { id: 'look', icon: 'look' },
  { id: 'background', icon: 'background' },
  { id: 'crop', icon: 'crop' },
  { id: 'changes', icon: 'changes' },
];

type RTool = 'spot' | 'remove' | 'reshape' | RetouchEffect;
const LOOK_TOOLS: RTool[] = [...LOOK_EFFECTS, 'reshape'];
const RTOOLS: RTool[] = ['spot', 'remove', 'smooth', 'redness', 'undereye', 'teeth'];
const isLook = (r: RTool): r is LookEffect => (LOOK_EFFECTS as string[]).includes(r);

const tick = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

export function EditorScreen({ initial, onClose }: { initial: ProjectDoc; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [original, setOriginal] = useState<SkImage | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [hist, setHist] = useState<History>(() => initHistory(initial.ops));
  const [tool, setTool] = useState<Tool | null>('retouch');
  const [before, setBefore] = useState(false);
  const [beforeLocked, setBeforeLocked] = useState(false);
  const [wholeOriginal, setWholeOriginal] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [brush, setBrush] = useState(22); // screen px radius
  const [sizing, setSizing] = useState(false);
  const [rtool, setRtool] = useState<RTool>('spot');
  const [brushMode, setBrushMode] = useState<Stroke['mode']>('paint');
  const [showMask, setShowMask] = useState(false);
  const [finger, setFinger] = useState<{ x: number; y: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [layout, setLayout] = useState({ w: 1, h: 1 });

  const ops = visible(hist);
  const doc = useMemo<ProjectDoc>(() => ({ ...initial, ops }), [initial, ops]);
  const W = initial.source.width, H = initial.source.height;
  const ps = Math.min(1, PREVIEW_MAX_SIDE / Math.max(W, H));
  const showBefore = before || beforeLocked;

  // ---------- load ----------
  useEffect(() => {
    loadOriginal(initial).then((img) => (setOriginal(img), setMaskRev((r) => r + 1)), () => setLoadError(true));
  }, [initial]);

  // Preview base: original downscaled once to preview size.
  const base = useMemo(() => (original ? renderHealed(Skia, original, { ...initial, ops: [] }, ps, false) : null), [original, initial, ps]);
  const [maskRev, setMaskRev] = useState(0); // bumps when a model mask is (re)loaded
  const healKey = JSON.stringify(ops.filter((o) => o.type === 'remove' || o.type === 'heal' || o.type === 'retouch' || o.type === 'background' || o.type === 'warp')) + maskRev;
  const healed = useMemo(() => (base ? renderHealed(Skia, base, doc, ps) : null), [base, healKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const display = useMemo(() => {
    if (!base || !healed) return null;
    // offscreen renders are GPU textures of the JS thread's context; the Canvas draws on the UI thread
    // in another context, where they show as nothing on Android. Copy to CPU memory before handing over.
    return renderFinal(Skia, showBefore ? base : healed, doc, { scale: ps, edits: !showBefore, geometry: !wholeOriginal }).makeNonTextureImage();
  }, [base, healed, doc, ps, showBefore, wholeOriginal]);

  // the untouched photo, blurred into the background glow (CPU copy: drawn by the UI-thread Canvas)
  const ambient = useMemo(() => base?.makeNonTextureImage() ?? null, [base]);

  // ---------- persistence (debounced, atomic) ----------
  const latest = useRef(doc);
  latest.current = { ...initial, ops: hist.present, updatedAt: Date.now() };
  const dirty = useRef(false);
  const flush = useCallback(() => {
    if (!dirty.current) return;
    dirty.current = false;
    const d = latest.current;
    persist(d).catch(() => (dirty.current = true));
    if (original) {
      try {
        writeThumb(d, original);
      } catch {
        // thumbnail is cosmetic; draft is already saved
      }
    }
  }, [original]);
  useEffect(() => {
    if (hist.present === initial.ops) return;
    dirty.current = true;
    const id = setTimeout(flush, 600);
    return () => clearTimeout(id);
  }, [hist.present, flush, initial.ops]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s !== 'active' && flush());
    return () => (sub.remove(), flush());
  }, [flush]);

  const commitOps = (next: Op[]) => setHist((h) => commit(h, next));
  const previewOps = (next: Op[]) => setHist((h) => preview(h, next));

  // ---------- view transform ----------
  const pw = display?.width() ?? 1, ph = display?.height() ?? 1;
  const fit = Math.min(layout.w / pw, layout.h / ph) * 0.96;
  const zoom = useSharedValue(1), tx = useSharedValue(0), ty = useSharedValue(0);
  const cw = useSharedValue(1), ch = useSharedValue(1);
  const fitSV = useSharedValue(1), pwSV = useSharedValue(1), phSV = useSharedValue(1);
  useEffect(() => {
    cw.value = layout.w;
    ch.value = layout.h;
    fitSV.value = fit;
    pwSV.value = pw;
    phSV.value = ph;
  }, [layout, fit, pw, ph, cw, ch, fitSV, pwSV, phSV]);
  const transform = useDerivedValue(() => [
    { translateX: cw.value / 2 + tx.value },
    { translateY: ch.value / 2 + ty.value },
    { scale: fitSV.value * zoom.value },
    { translateX: -pwSV.value / 2 },
    { translateY: -phSV.value / 2 },
  ]);
  const invZoom = useDerivedValue(() => 1 / (fitSV.value * zoom.value));

  // geometry currently shown (identity when showing whole original)
  const shownGeo = wholeOriginal ? undefined : getGeometry(doc);
  const m = useMemo(() => geometryMatrix(shownGeo, W, H), [shownGeo, W, H]);
  const mInv = useMemo(() => invert(m), [m]);
  const k = () => fit * zoom.value; // screen px per preview px
  const screenToOrig = (x: number, y: number) => {
    const px = (x - layout.w / 2 - tx.value) / k() + pw / 2;
    const py = (y - layout.h / 2 - ty.value) / k() + ph / 2;
    return apply(mInv, { x: px / ps, y: py / ps });
  };
  const origToPreview = (x: number, y: number) => {
    const p = apply(m, { x, y });
    return { x: p.x * ps, y: p.y * ps };
  };

  // ---------- retouch ----------
  const heals = ops.filter((o): o is HealOp => o.type === 'heal');
  const sel = heals.find((h) => h.id === selected) ?? null;

  const addHeal = (x: number, y: number) => {
    if (!healed) return;
    const o = screenToOrig(x, y);
    if (o.x < 0 || o.y < 0 || o.x >= W || o.y >= H) return;
    // hit existing patch → select instead of adding
    const hit = [...heals].reverse().find((h) => Math.hypot(h.x - o.x, h.y - o.y) < h.r || Math.hypot(h.sx - o.x, h.sy - o.y) < h.r);
    if (hit) return setSelected(hit.id);
    const r = brush / (k() * ps);
    const win = readWindow(healed, o.x * ps, o.y * ps, r * ps * 6);
    if (!win) return;
    const src = findHealSource(win, o.x * ps, o.y * ps, r * ps);
    const op: HealOp = { id: newId('heal'), type: 'heal', enabled: true, x: o.x, y: o.y, r, sx: src.sx / ps, sy: src.sy / ps, offset: src.offset, strength: 1, sourceMode: 'auto' };
    commitOps([...hist.present, op]);
    setSelected(op.id);
    tick();
  };

  const drag = useRef<{ op: HealOp; dx: number; dy: number } | null>(null);
  const dragBegin = (x: number, y: number) => {
    if (!sel) return;
    const o = screenToOrig(x, y);
    if (Math.hypot(sel.sx - o.x, sel.sy - o.y) <= Math.max(sel.r, 24 / (k() * ps))) drag.current = { op: sel, dx: sel.sx - o.x, dy: sel.sy - o.y };
  };
  const dragMove = (x: number, y: number) => {
    if (!drag.current) return;
    const o = screenToOrig(x, y);
    const op = { ...drag.current.op, sx: o.x + drag.current.dx, sy: o.y + drag.current.dy, sourceMode: 'manual' as const };
    previewOps(replaceOp(hist.present, op));
  };
  const dragEnd = (x: number, y: number) => {
    if (!drag.current || !base) return (drag.current = null);
    const o = screenToOrig(x, y);
    const op = { ...drag.current.op, sx: o.x + drag.current.dx, sy: o.y + drag.current.dy, sourceMode: 'manual' as const };
    drag.current = null;
    const span = Math.hypot(op.sx - op.x, op.sy - op.y) + op.r * 2;
    const win = readWindow(base, ((op.x + op.sx) / 2) * ps, ((op.y + op.sy) / 2) * ps, span * ps);
    if (win) op.offset = offsetFor(win, op.x * ps, op.y * ps, op.sx * ps, op.sy * ps, op.r * ps);
    commitOps(replaceOp(hist.present, op));
    tick();
  };

  // ---------- masked retouch (smooth / redness / under-eye / teeth) ----------
  const bgop = ops.find((o): o is BackgroundOp => o.type === 'background') ?? null;
  const bgPaint = tool === 'background' && !!bgop;
  const effectMode = (tool === 'retouch' && rtool !== 'spot' && !isLook(rtool)) || (tool === 'look' && isLook(rtool)) || bgPaint;
  const rop = rtool === 'spot' || rtool === 'reshape' || rtool === 'remove' ? null : (ops.find((o): o is RetouchOp => o.type === 'retouch' && o.effect === rtool) ?? null);
  const newRetouch = (effect: RetouchEffect): RetouchOp => ({
    id: newId('rt'), type: 'retouch', effect, enabled: true, strokes: [], ...RETOUCH_DEFAULT[effect], ...(isLook(effect) ? { color: LOOK_PALETTE[effect][0] } : {}),
  });
  // what the panel shows before the first stroke: the defaults the first stroke will use
  const ropShown = rop ?? (effectMode && !bgPaint && rtool !== 'spot' && rtool !== 'reshape' && rtool !== 'remove' ? newRetouch(rtool) : null);
  const pickRtool = (r: RTool) => {
    setRtool(r);
    setSelected(null);
  };
  // auto effects: a tap on a face picks it (one undo step); with several faces, tap the one you want
  const [noSkin, setNoSkin] = useState(false);
  // faces found by the on-device detector (orig px): drawn as frames, tap one to work on it
  const [faces, setFaces] = useState<FaceBox[]>([]);
  useEffect(() => {
    if (!base) return;
    let live = true;
    detectFaces(base)
      .then((f) => live && setFaces(f.map((b) => ({ ...b, x: b.x / ps, y: b.y / ps, w: b.w / ps, h: b.h / ps }))))
      .catch(() => {}); // no frames; tapping the face still works
    return () => void (live = false);
  }, [base, ps]);
  const faceAt = (p: { x: number; y: number } | undefined | null) => (p ? faces.findIndex((f) => Math.abs(p.x - f.x) <= f.w / 2 && Math.abs(p.y - f.y) <= f.h / 2) : -1);
  const pickFace = (x: number, y: number) => {
    if (!healed) return;
    let o = screenToOrig(x, y);
    if (o.x < 0 || o.y < 0 || o.x >= W || o.y >= H) return;
    // a tap inside a face frame picks that face; the seed goes where its skin surely is (not on an eye or beard)
    const fi = faceAt(o);
    if (fi >= 0) {
      const f = faces[fi];
      const sd = seedsFromBoxes(Skia, healed, [{ x: f.x * ps, y: f.y * ps, w: f.w * ps, h: f.h * ps }])[0];
      if (sd) o = { x: sd.x / ps, y: sd.y / ps };
    }
    const next = withRop({ auto: true, seed: { x: o.x, y: o.y } });
    const probe = next.find((q): q is RetouchOp => q.type === 'retouch' && q.effect === rtool)!;
    const found = hasSkinAt(probe);
    setNoSkin(!found);
    if (found) (commitOps(next), tick());
  };
  const hasSkinAt = (op: RetouchOp) => !!healed && !!op.seed && skinRegion(Skia, healed, op.seed.x * ps, op.seed.y * ps) !== null;
  const withRop = (patch: Partial<RetouchOp>): Op[] => {
    const cur = rop ?? newRetouch(rtool as RetouchEffect);
    return replaceOp(hist.present, { ...cur, ...patch });
  };
  const withStrokes = (st: Stroke): Op[] =>
    bgPaint && bgop ? replaceOp(hist.present, { ...bgop, strokes: [...bgop.strokes, st] }) : withRop({ strokes: [...(rop?.strokes ?? []), st] });
  const stroke = useRef<{ st: Stroke; last: number; sx: number; sy: number } | null>(null);
  const [liveStroke, setLiveStroke] = useState<Stroke | null>(null);
  const paintBegin = (x: number, y: number) => {
    const o = screenToOrig(x, y);
    stroke.current = { st: { mode: brushMode, r: brush / (k() * ps), pts: [o.x, o.y] }, last: 0, sx: x, sy: y };
    setFinger({ x, y });
    setLiveStroke(stroke.current.st);
  };
  const paintMove = (x: number, y: number) => {
    const cur = stroke.current;
    if (!cur) return;
    setFinger({ x, y });
    // stabiliser: the line trails the finger slightly, so a shaky finger still draws a calm, precise edge
    cur.sx += (x - cur.sx) * 0.5;
    cur.sy += (y - cur.sy) * 0.5;
    const o = screenToOrig(cur.sx, cur.sy);
    const n = cur.st.pts.length;
    if (Math.hypot(o.x - cur.st.pts[n - 2], o.y - cur.st.pts[n - 1]) < Math.max(cur.st.r * 0.12, 0.5 / (k() * ps))) return;
    cur.st.pts.push(o.x, o.y);
    setLiveStroke({ ...cur.st, pts: [...cur.st.pts] }); // instant outline on the photo at full frame rate
    const now = Date.now();
    if (now - cur.last < 90) return; // throttle the full re-render of the effect while painting
    cur.last = now;
    if (removing) return setRm((r) => ({ ...r, live: { ...cur.st, pts: [...cur.st.pts] } }));
    previewOps(withStrokes({ ...cur.st, pts: [...cur.st.pts] }));
  };
  const paintEnd = () => {
    const cur = stroke.current;
    stroke.current = null;
    setFinger(null);
    setLiveStroke(null);
    if (!cur) return;
    if (removing) return setRm((r) => ({ strokes: [...r.strokes, cur.st], live: null, result: null, seed: r.seed }));
    commitOps(withStrokes(cur.st));
    tick();
  };
  // ---------- form (warp) ----------
  const reshape = tool === 'look' && rtool === 'reshape';
  const wop = ops.find((o): o is WarpOp => o.type === 'warp') ?? null;
  const withPush = (p: Push): Op[] => {
    const cur = hist.present.find((o): o is WarpOp => o.type === 'warp');
    return replaceOp(hist.present, cur ? { ...cur, pushes: [...cur.pushes, p] } : { id: newId('wp'), type: 'warp', enabled: true, pushes: [p] });
  };
  const push = useRef<{ p: Push; last: number } | null>(null);
  const pushBegin = (x: number, y: number) => {
    const o = screenToOrig(x, y);
    push.current = { p: { x: o.x, y: o.y, dx: 0, dy: 0, r: (brush * 2.2) / (k() * ps) }, last: 0 };
    setFinger({ x, y });
  };
  const pushMove = (x: number, y: number) => {
    const cur = push.current;
    if (!cur) return;
    setFinger({ x, y });
    const o = screenToOrig(x, y);
    cur.p = { ...cur.p, dx: o.x - cur.p.x, dy: o.y - cur.p.y };
    const now = Date.now();
    if (now - cur.last < 60) return;
    cur.last = now;
    previewOps(withPush(cur.p));
  };
  const pushEnd = () => {
    const cur = push.current;
    push.current = null;
    setFinger(null);
    if (!cur || Math.hypot(cur.p.dx, cur.p.dy) < 0.5) return setHist(cancelDraft);
    commitOps(withPush(cur.p));
    tick();
  };
  // ---------- remove object ----------
  // painted outline stays local (editable with brush/eraser) until "Remove"; the fill is shown as a
  // preview and only enters history on "Apply" (one undo step), stored as a layer next to the draft.
  const removing = tool === 'retouch' && rtool === 'remove';
  const [rm, setRm] = useState<{ strokes: Stroke[]; live: Stroke | null; result: { op: RemoveOp; layer: SkImage } | null; seed: number }>({ strokes: [], live: null, result: null, seed: 1 });
  const [rmBusy, setRmBusy] = useState(false);
  const rmStrokes = rm.live ? [...rm.strokes, rm.live] : rm.strokes;
  const rmOutline = useMemo(() => {
    if (!removing || rm.result || !rmStrokes.length || !display) return null;
    const surf = Skia.Surface.Make(Math.round(W * ps), Math.round(H * ps));
    if (!surf) return null;
    drawStrokes(Skia, surf.getCanvas(), rmStrokes, ps, true);
    surf.flush();
    return surf.makeImageSnapshot();
  }, [removing, rm, ps, W, H, !!display]); // eslint-disable-line react-hooks/exhaustive-deps
  const runRemove = (seed: number) => {
    if (!original || rmBusy || !rm.strokes.length) return;
    setRmBusy(true);
    setTimeout(() => {
      // yield one frame so the spinner shows; the fill itself runs on the JS thread (~0.3–2 s)
      try {
        const id = rm.result?.op.id ?? newId('rm');
        const r = computeRemoval(Skia, original, latest.current, rm.strokes, seed);
        if (!alive.current || !r) return;
        const op = newRemoveOp(id, r, rm.strokes, seed);
        setMask(initial.id, op.layerFile, r.layer);
        setRm((cur) => ({ ...cur, seed, result: { op, layer: r.layer } }));
        previewOps(replaceOp(hist.present, op));
      } finally {
        if (alive.current) setRmBusy(false);
      }
    }, 30);
  };
  const applyRemove = async () => {
    const res = rm.result;
    if (!res) return;
    await saveMask(initial, res.op.layerFile, res.layer);
    commitOps(replaceOp(hist.present, res.op));
    setRm({ strokes: [], live: null, result: null, seed: 1 });
    tick();
  };
  const cancelRemove = () => {
    if (rm.result) setHist(cancelDraft);
    setRm({ strokes: [], live: null, result: null, seed: 1 });
  };
  // leaving the tool with an unapplied fill = cancel (never leaves a half-done preview behind)
  useEffect(() => {
    if (!removing && (rm.result || rm.strokes.length)) cancelRemove();
  }, [removing]); // eslint-disable-line react-hooks/exhaustive-deps
  const maskImg = useMemo(
    () => {
      if (rmOutline) return rmOutline;
      if (!showMask || !healed) return null;
      if (bgPaint && bgop) return subjectMask(Skia, initial.id, bgop, ps, base ?? healed)?.makeNonTextureImage() ?? null;
      return effectMode && rop ? maskPreview(Skia, rop, healed, ps, W, H).makeNonTextureImage() : null;
    },
    [rmOutline, showMask, effectMode, bgPaint, bgop, rop, healed, ps, W, H, initial.id, maskRev], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const maskMatrix = useMemo(() => toSk(Skia, [m[0], m[1], m[2], m[3], m[4] * ps, m[5] * ps]), [m, ps]);

  // ---------- background ----------
  const [seg, setSeg] = useState<'idle' | 'busy' | 'none' | 'error'>('idle');
  const [segMsg, setSegMsg] = useState('');
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const findSubject = async () => {
    if (!original || seg === 'busy') return;
    setSeg('busy');
    try {
      const res = await segmentPerson(base ?? original);
      if (res.coverage < 0.01) return setSeg('none');
      const id = newId('bg');
      const file = `seg-${id}.png`;
      await saveMask(initial, file, res.mask);
      if (!alive.current) return; // editor closed / other photo opened meanwhile: never land in another draft
      setMaskRev((r) => r + 1);
      const op: BackgroundOp = { id, type: 'background', enabled: true, mode: 'blur', amount: 0.5, maskFile: file, strokes: [] };
      setHist((h) => commit(h, [...h.present.filter((o) => o.type !== 'background'), op]));
      setSeg('idle');
      tick();
    } catch (e) {
      setSegMsg(String((e as Error)?.message ?? e).slice(0, 80));
      setSeg('error');
    }
  };
  const withBg = (patch: Partial<BackgroundOp>): Op[] => (bgop ? replaceOp(hist.present, { ...bgop, ...patch }) : hist.present);
  const checker = useMemo(() => {
    const surf = Skia.Surface.Make(16, 16)!;
    const c = surf.getCanvas();
    c.clear(Skia.Color('#f1f3f2'));
    const p = Skia.Paint();
    p.setColor(Skia.Color('#dde2df'));
    c.drawRect(Skia.XYWHRect(0, 0, 8, 8), p);
    c.drawRect(Skia.XYWHRect(8, 8, 8, 8), p);
    surf.flush();
    return surf.makeImageSnapshot();
  }, []);
  const transparentBg = !showBefore && bgop?.enabled && bgop.mode === 'remove';

  // ---------- quick finish ----------
  const [finishNote, setFinishNote] = useState(false);
  const [finishBusy, setFinishBusy] = useState(false);
  const runQuickFinish = async () => {
    if (!healed || finishBusy) return;
    setFinishBusy(true);
    let boxes: FaceBox[] | undefined = faces.length ? faces.map((f) => ({ ...f, x: f.x * ps, y: f.y * ps, w: f.w * ps, h: f.h * ps })) : undefined;
    try {
      boxes ??= await detectFaces(healed);
    } catch {
      // no detector (should not happen): the skin heuristic in quickFinish takes over
    }
    setFinishBusy(false);
    commitOps(quickFinish(Skia, healed, ps, hist.present, boxes)); // one undo step for the whole suggestion
    tick();
    setFinishNote(true);
    setTimeout(() => setFinishNote(false), 3500);
  };

  // ---------- gestures ----------
  // deep zoom: up to ~8 screen px per preview pixel (at least 12×), so single pores and hairs can be edited
  const maxZoomSV = useSharedValue(12);
  useEffect(() => {
    maxZoomSV.value = Math.max(12, 8 / Math.max(fit, 1e-3));
  }, [fit, maxZoomSV]);
  // keep the photo on screen: it may not be dragged further than its own edge
  const clampPan = () => {
    'worklet';
    const mx = Math.max(0, (pwSV.value * fitSV.value * zoom.value - cw.value) / 2 + cw.value * 0.25);
    const my = Math.max(0, (phSV.value * fitSV.value * zoom.value - ch.value) / 2 + ch.value * 0.25);
    tx.value = Math.min(mx, Math.max(-mx, tx.value));
    ty.value = Math.min(my, Math.max(-my, ty.value));
  };
  const pinch = usePinchGesture({
    onUpdate: (e) => {
      'worklet';
      const nz = Math.min(maxZoomSV.value, Math.max(1, zoom.value * e.scaleChange));
      const f = nz / zoom.value;
      // keep focal point fixed
      tx.value = (e.focalX - cw.value / 2) * (1 - f) + tx.value * f;
      ty.value = (e.focalY - ch.value / 2) * (1 - f) + ty.value * f;
      zoom.value = nz;
      clampPan();
    },
    onDeactivate: () => {
      'worklet';
      if (zoom.value < 1.04) {
        zoom.value = withTiming(1, { duration: 180 });
        tx.value = withTiming(0, { duration: 180 });
        ty.value = withTiming(0, { duration: 180 });
      }
    },
  });
  // double tap: zoom 3× into the tapped spot, or back to the whole photo
  const zoomTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: (e) => {
      'worklet';
      if (zoom.value > 1.5) {
        zoom.value = withTiming(1, { duration: 220 });
        tx.value = withTiming(0, { duration: 220 });
        ty.value = withTiming(0, { duration: 220 });
        return;
      }
      const f = 3 / zoom.value;
      const nx = (e.x - cw.value / 2) * (1 - f) + tx.value * f, ny = (e.y - ch.value / 2) * (1 - f) + ty.value * f;
      zoom.value = withTiming(3, { duration: 220 });
      tx.value = withTiming(nx, { duration: 220 });
      ty.value = withTiming(ny, { duration: 220 });
    },
  });
  const nav = usePanGesture({
    // one finger edits in brush tools, so panning needs two there
    minPointers: tool === 'retouch' || tool === 'look' || bgPaint ? 2 : 1,
    onUpdate: (e) => {
      'worklet';
      tx.value += e.changeX;
      ty.value += e.changeY;
      clampPan();
    },
  });
  const tap = useTapGesture({
    runOnJS: true,
    enabled: tool === 'retouch' && (rtool === 'spot' || (rtool !== 'reshape' && rtool !== 'remove' && RETOUCH_DEFAULT[rtool].auto)) && !showBefore,
    onActivate: (e) => (rtool === 'spot' ? addHeal(e.x, e.y) : pickFace(e.x, e.y)),
  });
  const marker = usePanGesture({
    runOnJS: true,
    maxPointers: 1,
    enabled: tool === 'retouch' && rtool === 'spot' && !!sel && !showBefore,
    onBegin: (e) => (dragBegin(e.x, e.y), drag.current && setFinger({ x: e.x, y: e.y })),
    onUpdate: (e) => (dragMove(e.x, e.y), drag.current && setFinger({ x: e.x, y: e.y })),
    onDeactivate: (e) => (dragEnd(e.x, e.y), setFinger(null)),
    onFinalize: () => {
      setFinger(null);
      if (drag.current) (drag.current = null), setHist(cancelDraft);
    },
  });
  const paint = usePanGesture({
    runOnJS: true,
    maxPointers: 1,
    enabled: effectMode && !showBefore,
    onActivate: (e) => paintBegin(e.x, e.y),
    onUpdate: (e) => paintMove(e.x, e.y),
    onDeactivate: () => paintEnd(),
    onFinalize: () => {
      if (stroke.current) (stroke.current = null), setFinger(null), setLiveStroke(null), setHist(cancelDraft);
    },
  });
  const pusher = usePanGesture({
    runOnJS: true,
    maxPointers: 1,
    enabled: reshape && !showBefore,
    onActivate: (e) => pushBegin(e.x, e.y),
    onUpdate: (e) => pushMove(e.x, e.y),
    onDeactivate: () => pushEnd(),
    onFinalize: () => {
      if (push.current) (push.current = null), setFinger(null), setHist(cancelDraft);
    },
  });
  const taps = useExclusiveGestures(zoomTap, tap); // a single tap waits for a possible second one
  const gestures = useSimultaneousGestures(pinch, nav, taps, marker, paint, pusher);

  // ---------- transient hint over the photo (keeps the panel small) ----------
  const hint = (() => {
    if (tool === 'background') return seg === 'none' ? t.bgNone : seg === 'error' ? `${t.bgError}${segMsg ? ` (${segMsg})` : ''}` : bgop ? (bgop.mode === 'remove' ? t.removeHint : null) : t.bgHint;
    if (tool !== 'retouch' && tool !== 'look') return null;
    if (rtool === 'spot') return t.spotHint;
    if (rtool === 'reshape' || rtool === 'remove') return t.rtoolHint[rtool];
    if (noSkin) return t.noSkin;
    return RETOUCH_DEFAULT[rtool].auto && !rop?.seed ? t.tapFace : t.rtoolHint[rtool];
  })();
  const [hintShown, setHintShown] = useState(false);
  useEffect(() => {
    if (!hint) return setHintShown(false);
    setHintShown(true);
    const id = setTimeout(() => setHintShown(false), seg === 'error' || seg === 'none' || noSkin ? 9000 : 4000);
    return () => clearTimeout(id);
  }, [hint]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- light ----------
  const adjust = ops.find((o): o is AdjustOp => o.type === 'adjust');
  const params = adjust?.params ?? ZERO_ADJUST;
  const withParams = (p: AdjustParams): Op[] => replaceOp(hist.present, { id: adjust?.id ?? 'adjust', type: 'adjust', enabled: true, params: p });

  // ---------- crop ----------
  const geo = getGeometry(doc) ?? defaultGeometry('geometry', W, H);
  const withGeo = (g: Partial<GeometryOp>): Op[] => replaceOp(hist.present, fitGeometry({ ...geo, ...g, enabled: true }, W, H));

  // ---------- render ----------
  if (loadError)
    return (
      <View style={[s.root, s.center]}>
        <Text style={s.msg}>{t.importFailed}</Text>
        <Btn icon="back" label={t.back} onPress={onClose} />
      </View>
    );

  const markers = tool === 'retouch' && rtool === 'spot' && !showBefore && !wholeOriginal;
  const faceFrames = faces.length > 0 && tool === 'retouch' && rtool !== 'spot' && rtool !== 'remove' && rtool !== 'reshape' && !isLook(rtool) && RETOUCH_DEFAULT[rtool].auto && !showBefore && !finger;
  // offset loupe: 2× of what is under the finger, shown above it (below when near the top)
  const LOUPE = 64;
  const loupe = finger && display ? (() => {
    const c = { x: Math.min(Math.max(finger.x, LOUPE + 8), layout.w - LOUPE - 8), y: finger.y > LOUPE * 2 + 40 ? finger.y - LOUPE - 56 : finger.y + LOUPE + 56 };
    const pp = { x: (finger.x - layout.w / 2 - tx.value) / k() + pw / 2, y: (finger.y - layout.h / 2 - ty.value) / k() + ph / 2 };
    return { c, pp, K: Math.min(k() * 2, Math.max(8, k() * 1.5)) };
  })() : null;
  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <Backdrop image={ambient} />
      <View style={s.top}>
        <Btn icon="back" label={t.back} onPress={() => (flush(), onClose())} />
        <View style={{ flex: 1 }} />
        <Pressable
          style={({ pressed }) => [s.btn, s.autoBtn, (!display || finishBusy) && { opacity: 0.35 }, pressed && { opacity: 0.8 }]}
          onPress={runQuickFinish}
          disabled={!display || finishBusy}
          accessibilityRole="button"
          accessibilityLabel={t.quickFinish}
          hitSlop={4}
        >
          {finishBusy ? <ActivityIndicator color={colors.accent} /> : <Icon name="sparkle" size={20} color={colors.accent} />}
          <Text style={s.autoText} maxFontSizeMultiplier={1.15}>{t.autoShort}</Text>
        </Pressable>
        <Pressable
        style={[s.btn, showBefore && { backgroundColor: colors.accent }]}
        onPressIn={() => setBefore(true)}
        onPressOut={() => setBefore(false)}
        onLongPress={() => {}}
        delayLongPress={10000}
        onPress={() => {
          const now = Date.now();
          if (now - lastTap.current < 350) setBeforeLocked((v) => !v);
          lastTap.current = now;
        }}
        accessibilityRole="switch"
        accessibilityLabel={t.compare}
        accessibilityHint={t.compareHint}
        accessibilityState={{ checked: beforeLocked }}
        onAccessibilityTap={() => setBeforeLocked((v) => !v)}
        >
        <Icon name="compare" color={showBefore ? colors.accentInk : colors.text} />
        </Pressable>
        <Btn icon="undo" label={t.undo} disabled={!hist.past.length} onPress={() => (setHist(undo), tick())} />
        <Btn icon="redo" label={t.redo} disabled={!hist.future.length} onPress={() => (setHist(redo), tick())} />
        <Pressable style={s.save} onPress={() => (flush(), setExporting(true))} accessibilityRole="button" accessibilityLabel={t.save} disabled={!original}>
          <Text style={s.saveText} maxFontSizeMultiplier={1.15}>{t.save}</Text>
        </Pressable>
      </View>

      <View style={{ flex: 1 }} onLayout={(e) => setLayout({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
        {!display ? (
          <View style={s.center}>
            <ActivityIndicator color={colors.textDim} />
          </View>
        ) : (
          <GestureDetector gesture={gestures}>
            <Canvas style={{ flex: 1 }} accessible accessibilityLabel={showBefore ? `${t.compare}: før` : t.appName}>
              <Group transform={transform}>
                {transparentBg && (
                  <Rect x={0} y={0} width={pw} height={ph}>
                    <ImageShader image={checker} tx="repeat" ty="repeat" />
                  </Rect>
                )}
                <SkImageView image={display} x={0} y={0} width={pw} height={ph} />
                {maskImg && (
                  <Group matrix={maskMatrix} opacity={0.45}>
                    <SkImageView image={maskImg} x={0} y={0} width={maskImg.width()} height={maskImg.height()}>
                      <BlendColor color={colors.accent} mode="srcIn" />
                    </SkImageView>
                  </Group>
                )}
                {liveStroke && liveStroke.pts.length >= 2 && (
                  // the stroke being painted, drawn at full frame rate (the effect itself follows a moment later)
                  <Group matrix={maskMatrix}>
                    <Path
                      path={strokePath(Skia, liveStroke.pts, ps)}
                      style="stroke"
                      strokeWidth={liveStroke.r * ps * 2}
                      strokeCap="round"
                      strokeJoin="round"
                      color={liveStroke.mode === 'erase' ? 'rgba(255,255,255,0.45)' : 'rgba(30,156,120,0.32)'}
                    />
                  </Group>
                )}
                {faceFrames && (
                  // detected faces; the one the current tool works on is highlighted
                  <Group matrix={maskMatrix}>
                    {faces.map((f, i) => {
                      const on = i === faceAt(rop?.seed);
                      return (
                        <RoundedRect key={i} x={(f.x - f.w * 0.6) * ps} y={(f.y - f.h * 0.75) * ps} width={f.w * 1.2 * ps} height={f.h * 1.4 * ps} r={f.w * 0.3 * ps} style="stroke" strokeWidth={on ? 2.5 : 1.5} color={on ? colors.accent : 'rgba(255,255,255,0.85)'}>
                          {!on && <DashPathEffect intervals={[6, 5]} />}
                        </RoundedRect>
                      );
                    })}
                  </Group>
                )}
                {markers &&
                  heals.map((h) => {
                    const p = origToPreview(h.x, h.y), q = origToPreview(h.sx, h.sy);
                    const r = h.r * ps;
                    const on = h.id === selected;
                    return (
                      <Group key={h.id} opacity={h.enabled ? 1 : 0.4}>
                        {on && <Line p1={p} p2={q} color={colors.accent} strokeWidth={invZoom} />}
                        {on && (
                          <Circle cx={q.x} cy={q.y} r={r} color={colors.text} style="stroke" strokeWidth={invZoom}>
                            <DashPathEffect intervals={[4, 3]} />
                          </Circle>
                        )}
                        <Circle cx={p.x} cy={p.y} r={r} color={on ? colors.accent : colors.text} style="stroke" strokeWidth={invZoom} />
                      </Group>
                    );
                  })}
              </Group>
              {finger && (effectMode || reshape || removing) && (
                // brush ring under the finger: exactly the area that will be edited
                <Group>
                  <Circle cx={finger.x} cy={finger.y} r={reshape ? brush * 2.2 : brush} color="rgba(0,0,0,0.35)" style="stroke" strokeWidth={2.5} />
                  <Circle cx={finger.x} cy={finger.y} r={reshape ? brush * 2.2 : brush} color="#FFFFFF" style="stroke" strokeWidth={1.2} />
                </Group>
              )}
              {sizing && (
                <Group>
                  <Circle cx={layout.w / 2} cy={layout.h / 2} r={brush} color="rgba(255,255,255,0.25)" />
                  <Circle cx={layout.w / 2} cy={layout.h / 2} r={brush} color="rgba(0,0,0,0.35)" style="stroke" strokeWidth={2.5} />
                  <Circle cx={layout.w / 2} cy={layout.h / 2} r={brush} color="#FFFFFF" style="stroke" strokeWidth={1.2} />
                </Group>
              )}
              {loupe && (
                <Group>
                  <Group clip={Skia.RRectXY(Skia.XYWHRect(loupe.c.x - LOUPE, loupe.c.y - LOUPE, LOUPE * 2, LOUPE * 2), LOUPE, LOUPE)}>
                    <Fill color={colors.bg} />
                    <Group transform={[{ translateX: loupe.c.x }, { translateY: loupe.c.y }, { scale: loupe.K }, { translateX: -loupe.pp.x }, { translateY: -loupe.pp.y }]}>
                      <SkImageView image={display} x={0} y={0} width={pw} height={ph} />
                    </Group>
                    <Circle cx={loupe.c.x} cy={loupe.c.y} r={effectMode ? Math.min(LOUPE - 6, brush * (loupe.K / k())) : 3} color={colors.text} style="stroke" strokeWidth={1.5} />
                  </Group>
                  <Circle cx={loupe.c.x} cy={loupe.c.y} r={LOUPE} color={colors.text} style="stroke" strokeWidth={2} />
                </Group>
              )}
            </Canvas>
          </GestureDetector>
        )}
        {(hintShown || finishNote) && (
          <View style={s.hintWrap} pointerEvents="none">
            <Text style={s.hintPill} accessibilityLiveRegion="polite" numberOfLines={3}>
              {finishNote ? t.quickFinishDone : hint}
            </Text>
          </View>
        )}
      </View>

      {tool && (
        <Glass style={s.panel}>
          {tool === 'light' && (
            <ScrollView style={{ maxHeight: 176 }}>
              {(Object.keys(t.light) as (keyof AdjustParams)[]).map((key) => (
                <Slider
                  key={key}
                  label={t.light[key]}
                  value={params[key]}
                  onChange={(v) => previewOps(withParams({ ...params, [key]: v }))}
                  onCommit={(v) => commitOps(withParams({ ...params, [key]: v }))}
                />
              ))}
            </ScrollView>
          )}
          {(tool === 'retouch' || tool === 'look') && (
            <View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, height: 44 }} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
                {(tool === 'look' ? LOOK_TOOLS : RTOOLS).map((r) => (
                  <Chip key={r} label={t.rtool[r]} icon={r} active={rtool === r} onPress={() => pickRtool(r)} />
                ))}
              </ScrollView>
              {isLook(rtool) && ropShown ? (
                <View style={[s.rowBtns, { minHeight: 36 }]} accessibilityRole="radiogroup" accessibilityLabel={t.color}>
                  {LOOK_PALETTE[rtool].map((c, i) => {
                    const on = !!ropShown.color && c.every((v, j) => Math.abs(v - ropShown.color![j]) < 1e-3);
                    return (
                      <Pressable
                        key={i}
                        onPress={() => commitOps(withRop({ color: c }))}
                        style={[s.swatch, on && s.swatchOn]}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on }}
                        accessibilityLabel={`${t.color} ${i + 1}`}
                      >
                        <View style={[s.swatchDot, { backgroundColor: `rgb(${c.map((v) => Math.round(v * 255)).join(',')})` }]} />
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {rtool === 'remove' ? (
                <>
                  {rm.result ? (
                    <View style={s.rowBtns}>
                      <Chip label={t.apply} icon="check" active onPress={applyRemove} />
                      <Chip label={t.tryAgain} icon="sparkle" onPress={() => runRemove(rm.seed + 1)} />
                      <Chip label={t.cancel} icon="close" onPress={cancelRemove} />
                      {rmBusy && <ActivityIndicator color={colors.accent} />}
                    </View>
                  ) : (
                    // one row, same height as the result row: the photo must not jump while painting
                    <View style={s.rowBtns}>
                      <Segmented value={brushMode} options={[{ id: 'paint', label: t.brush }, { id: 'erase', label: t.eraser }]} onChange={(v) => setBrushMode(v as Stroke['mode'])} />
                      <BrushSize value={brush} onChange={setBrush} onSizing={setSizing} compact />
                      <View style={{ flex: 1 }} />
                      <Pressable
                        style={({ pressed }) => [s.cta, s.ctaCompact, (!rm.strokes.length || rmBusy) && { opacity: 0.4 }, pressed && { opacity: 0.85 }]}
                        onPress={() => runRemove(rm.seed)}
                        disabled={!rm.strokes.length || rmBusy}
                        accessibilityRole="button"
                        accessibilityLabel={t.removeObject}
                        accessibilityState={{ disabled: !rm.strokes.length || rmBusy, busy: rmBusy }}
                      >
                        {rmBusy ? <ActivityIndicator color={colors.accentInk} /> : <Icon name="remove" color={colors.accentInk} size={18} />}
                        <Text style={s.ctaText}>{t.removeObject}</Text>
                      </Pressable>
                    </View>
                  )}
                </>
              ) : rtool === 'reshape' ? (
                <View style={s.rowBtns}>
                  <Text style={s.label}>{t.brushSize}</Text>
                  <BrushSize value={brush} onChange={setBrush} onSizing={setSizing} />
                  {wop && <IconChip label={t.reset} icon="trash" onPress={() => commitOps(removeOp(hist.present, wop.id))} />}
                </View>
              ) : rtool !== 'spot' ? (
                // fixed layout (no rows appear or wrap while painting): the photo must not move under the finger
                <>
                  <View style={s.rowBtns}>
                    <View style={{ flex: 1 }}>
                      <Slider
                        label={t.strength}
                        value={ropShown!.strength}
                        min={0}
                        max={1}
                        zero={RETOUCH_DEFAULT[rtool].strength}
                        format={(v) => `${Math.round(v * 100)} %`}
                        onChange={(v) => previewOps(withRop({ strength: v }))}
                        onCommit={(v) => commitOps(withRop({ strength: v }))}
                      />
                    </View>
                    <IconChip label={t.showMask} icon={showMask ? 'eye' : 'eyeOff'} active={showMask} onPress={() => setShowMask((v) => !v)} />
                    <IconChip label={t.reset} icon="trash" disabled={!rop} onPress={() => rop && commitOps(removeOp(hist.present, rop.id))} />
                  </View>
                  <View style={s.rowBtns}>
                    <Segmented
                      value={brushMode}
                      options={[{ id: 'paint', label: t.brush }, { id: 'erase', label: t.eraser }]}
                      onChange={(v) => setBrushMode(v as Stroke['mode'])}
                    />
                    <BrushSize value={brush} onChange={setBrush} onSizing={setSizing} />
                    {RETOUCH_DEFAULT[rtool].auto && rop?.seed && <IconChip label={t.autoSkin} icon="smooth" active={rop.auto} onPress={() => commitOps(withRop({ auto: !rop.auto }))} />}
                  </View>
                </>
              ) : sel ? (
                <>
                  <Slider
                    label={t.strength}
                    value={sel.strength}
                    min={0}
                    max={1}
                    zero={1}
                    format={(v) => `${Math.round(v * 100)} %`}
                    onChange={(v) => previewOps(replaceOp(hist.present, { ...sel, strength: v }))}
                    onCommit={(v) => commitOps(replaceOp(hist.present, { ...sel, strength: v }))}
                  />
                  <View style={s.rowBtns}>
                    <IconChip label={sel.enabled ? t.on : t.off} icon={sel.enabled ? 'eye' : 'eyeOff'} onPress={() => commitOps(replaceOp(hist.present, { ...sel, enabled: !sel.enabled }))} />
                    <IconChip label={t.removeSpot} icon="trash" onPress={() => (commitOps(removeOp(hist.present, sel.id)), setSelected(null))} />
                    <View style={{ flex: 1 }} />
                    <IconChip label={t.close} icon="check" active onPress={() => setSelected(null)} />
                  </View>
                </>
              ) : (
                <View style={s.rowBtns}>
                  <Text style={s.label}>{t.brushSize}</Text>
                  <BrushSize value={brush} onChange={setBrush} onSizing={setSizing} />
                </View>
              )}
            </View>
          )}
          {tool === 'crop' && (
            <View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {(Object.keys(t.aspect) as Aspect[]).map((a) => (
                  <Chip key={a} label={t.aspect[a]} active={geo.aspect === a && !!getGeometry(doc)} onPress={() => commitOps(withGeo({ aspect: a }))} />
                ))}
              </ScrollView>
              <Slider
                label={t.straighten}
                value={geo.straighten}
                min={-45}
                max={45}
                format={(v) => `${v.toFixed(1)}°`}
                onChange={(v) => previewOps(withGeo({ straighten: v }))}
                onCommit={(v) => commitOps(withGeo({ straighten: v }))}
              />
              <View style={s.rowBtns}>
                <Chip label={t.rotate} icon="rotate" onPress={() => commitOps(withGeo({ quarterTurns: (((geo.quarterTurns + 1) % 4) as GeometryOp['quarterTurns']) }))} />
                <Chip label={t.showOriginal} icon={wholeOriginal ? 'eye' : 'eyeOff'} active={wholeOriginal} onPress={() => setWholeOriginal((v) => !v)} />
              </View>
            </View>
          )}
          {tool === 'background' && (
            <View>
              {!bgop ? (
                <>
                  <Pressable style={({ pressed }) => [s.cta, { marginTop: 0 }, pressed && { opacity: 0.85 }]} onPress={findSubject} disabled={seg === 'busy'} accessibilityRole="button" accessibilityLabel={t.findSubject}>
                    {seg === 'busy' ? <ActivityIndicator color={colors.accentInk} /> : <Icon name="background" color={colors.accentInk} />}
                    <Text style={s.ctaText}>{seg === 'busy' ? t.finding : t.findSubject}</Text>
                  </Pressable>
                  <Text style={[s.hint, { marginTop: 8, minHeight: 0, textAlign: 'center' }]}>{t.onDevice}</Text>
                </>
              ) : (
                <>
                  <View style={s.rowBtns}>
                    <Segmented value={bgop.mode} options={[{ id: 'blur', label: t.bgBlur }, { id: 'remove', label: t.bgRemove }]} onChange={(v) => commitOps(withBg({ mode: v as BackgroundOp['mode'] }))} />
                    <View style={{ flex: 1 }} />
                    <IconChip label={t.showMask} icon={showMask ? 'eye' : 'eyeOff'} active={showMask} onPress={() => setShowMask((v) => !v)} />
                    <IconChip label={t.reset} icon="trash" onPress={() => commitOps(removeOp(hist.present, bgop.id))} />
                  </View>
                  {bgop.mode === 'blur' && (
                    <Slider
                      label={t.blurAmount}
                      value={bgop.amount}
                      min={0}
                      max={1}
                      zero={0.5}
                      format={(v) => `${Math.round(v * 100)} %`}
                      onChange={(v) => previewOps(withBg({ amount: v }))}
                      onCommit={(v) => commitOps(withBg({ amount: v }))}
                    />
                  )}
                  <View style={s.rowBtns}>
                    <Segmented value={brushMode} options={[{ id: 'paint', label: t.addSubject }, { id: 'erase', label: t.removeSubject }]} onChange={(v) => setBrushMode(v as Stroke['mode'])} />
                    <BrushSize value={brush} onChange={setBrush} onSizing={setSizing} compact />
                  </View>
                </>
              )}
            </View>
          )}
          {tool === 'changes' && <ChangesList ops={hist.present} onChange={commitOps} />}
        </Glass>
      )}

      <Glass style={[s.tools, { marginBottom: insets.bottom + 8 }]} strong>
        {TOOLS.map((tl) => (
          <Pressable
            key={tl.id}
            style={s.tool}
            onPress={() => {
              setTool((cur) => (cur === tl.id ? null : tl.id));
              if (tl.id === 'look' && !isLook(rtool)) setRtool('lips');
              if (tl.id === 'retouch' && (isLook(rtool) || rtool === 'reshape')) setRtool('spot');
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: tool === tl.id }}
            accessibilityLabel={t.tools[tl.id]}
          >
            <View style={[s.toolPill, tool === tl.id && s.toolPillOn]}>
              <Icon name={tl.icon} size={22} color={tool === tl.id ? colors.inkText : colors.text} />
              <Text style={[s.toolText, tool === tl.id && { color: colors.inkText, fontWeight: '600' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.1}>{t.tools[tl.id]}</Text>
            </View>
          </Pressable>
        ))}
      </Glass>

      {exporting && original && <ExportSheet doc={latest.current} original={original} onClose={() => setExporting(false)} />}
    </View>
  );
}

const lastTap = { current: 0 };
// fixed so the photo never jumps when switching tools or effects

function ChangesList({ ops, onChange }: { ops: Op[]; onChange: (ops: Op[]) => void }) {
  if (!ops.length) return <Text style={s.hint}>{t.changesEmpty}</Text>;
  let n = 0;
  return (
    <ScrollView style={{ maxHeight: 220 }}>
      {ops.map((o) => {
        const label = o.type === 'heal' ? t.spotChange(++n) : o.type === 'retouch' ? t.rtool[o.effect] : o.type === 'background' ? t.tools.background : o.type === 'warp' ? t.rtool.reshape : o.type === 'remove' ? t.rtool.remove : o.type === 'adjust' ? t.lightChange : t.cropChange;
        return (
          <View key={o.id} style={s.changeRow}>
            <Text style={[s.changeText, !o.enabled && { color: colors.textDim }]}>{label}</Text>
            <Btn icon={o.enabled ? 'eye' : 'eyeOff'} label={`${label}: ${o.enabled ? t.on : t.off}`} onPress={() => onChange(replaceOp(ops, { ...o, enabled: !o.enabled } as Op))} />
            <Btn icon="trash" label={`${t.reset} ${label}`} onPress={() => onChange(removeOp(ops, o.id))} />
          </View>
        );
      })}
    </ScrollView>
  );
}

function Btn({ icon, label, onPress, disabled, accent }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean; accent?: boolean }) {
  return (
    <Pressable style={[s.btn, disabled && { opacity: 0.35 }]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} hitSlop={4}>
      <Icon name={icon} size={22} color={accent ? colors.accent : colors.text} />
    </Pressable>
  );
}

const BRUSH_MIN = 3, BRUSH_MAX = 80; // screen px radius; zooming in makes the same size finer on the photo
const toFrac = (v: number) => Math.log(v / BRUSH_MIN) / Math.log(BRUSH_MAX / BRUSH_MIN);
const fromFrac = (f: number) => BRUSH_MIN * (BRUSH_MAX / BRUSH_MIN) ** Math.min(1, Math.max(0, f));
/** Brush size: drag along the pill (log scale, so the small end is fine-grained). The ring shows on the photo while dragging. */
function BrushSize({ value, onChange, onSizing, compact }: { value: number; onChange: (v: number) => void; onSizing?: (on: boolean) => void; compact?: boolean }) {
  const [w, setW] = useState(1);
  const ref = useRef({ start: 0, w: 1, value, onChange, onSizing });
  ref.current.w = w;
  ref.current.value = value;
  ref.current.onChange = onChange;
  ref.current.onSizing = onSizing;
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const r = ref.current;
        r.start = toFrac(r.value);
        r.onSizing?.(true);
        // a tap jumps to the tapped spot, a drag adjusts relative to it
        const f = e.nativeEvent.locationX / r.w;
        r.start = f;
        r.onChange(Math.round(fromFrac(f) * 2) / 2);
      },
      onPanResponderMove: (_, g) => ref.current.onChange(Math.round(fromFrac(ref.current.start + g.dx / ref.current.w) * 2) / 2),
      onPanResponderRelease: () => ref.current.onSizing?.(false),
      onPanResponderTerminate: () => ref.current.onSizing?.(false),
    }),
  ).current;
  const f = toFrac(value);
  return (
    <View
      style={[s.sizePill, compact ? { width: 112 } : { flex: 1 }]}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      {...responder.panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel={t.brushSize}
      accessibilityValue={{ min: BRUSH_MIN, max: BRUSH_MAX, now: Math.round(value) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onChange(fromFrac(f + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1)))}
    >
      {/* wedge: thin on the left, thick on the right = small → large */}
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Path path={`M 14 19 L ${Math.max(15, w - 14)} 13 L ${Math.max(15, w - 14)} 25 Z`} color="rgba(18,23,22,0.13)" />
      </Canvas>
      <View style={[s.sizeKnob, { left: Math.max(0, Math.min(w - 26, f * w - 13)) }]} pointerEvents="none">
        <View style={{ width: 4 + f * 12, height: 4 + f * 12, borderRadius: 10, backgroundColor: colors.accent }} />
      </View>
    </View>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: { id: string; label: string }[]; onChange: (id: string) => void }) {
  return (
    <View style={s.seg} accessibilityRole="radiogroup">
      {options.map((o) => (
        <Pressable key={o.id} style={[s.segItem, value === o.id && s.segOn]} onPress={() => onChange(o.id)} accessibilityRole="radio" accessibilityState={{ checked: value === o.id }} accessibilityLabel={o.label}>
          <Text maxFontSizeMultiplier={1.15} style={[s.chipText, value === o.id && { color: colors.accentInk, fontWeight: '600' }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function IconChip({ label, icon, onPress, active, disabled }: { label: string; icon: IconName; onPress: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Pressable style={({ pressed }) => [s.iconChip, active && s.chipOn, disabled && { opacity: 0.35 }, pressed && { opacity: 0.7 }]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!active, disabled }} hitSlop={4}>
      <Icon name={icon} size={18} color={active ? colors.inkText : colors.text} />
    </Pressable>
  );
}

function Chip({ label, icon, onPress, active, small }: { label: string; icon?: IconName; onPress: () => void; active?: boolean; small?: boolean }) {
  return (
    <Pressable
      style={({ pressed }) => [s.chip, small && s.chipSmall, active && s.chipOn, pressed && { opacity: 0.7 }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      hitSlop={small ? 4 : 0}
    >
      {icon && <Icon name={icon} size={18} color={active ? colors.inkText : colors.text} />}
      <Text maxFontSizeMultiplier={1.15} style={[s.chipText, active && { color: colors.inkText, fontWeight: '600' }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  msg: { color: colors.text, fontSize: font.body, textAlign: 'center', paddingHorizontal: 32 },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 52, gap: 5 },
  autoBtn: { width: 'auto', paddingHorizontal: 10, flexDirection: 'row', gap: 4 },
  autoText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  btn: { ...glass, width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', shadowOpacity: 0.06 },
  save: { minHeight: 42, paddingHorizontal: 16, borderRadius: 21, backgroundColor: colors.ink, justifyContent: 'center', flexShrink: 0 },
  saveText: { color: colors.inkText, fontSize: font.body, fontWeight: '600' },
  compare: { ...glass, position: 'absolute', right: 14, bottom: 14, width: touch, height: touch, borderRadius: touch / 2, alignItems: 'center', justifyContent: 'center' },
  panel: { marginHorizontal: 8, marginTop: 6, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, borderRadius: 24 },
  hintWrap: { position: 'absolute', top: 8, left: 16, right: 16, alignItems: 'center' },
  hintPill: { color: colors.text, fontSize: font.small, lineHeight: 18, backgroundColor: colors.surfaceHi, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 8, overflow: 'hidden', textAlign: 'center' },
  iconChip: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.surfaceHi, borderWidth: 1, borderColor: colors.glassEdge, alignItems: 'center', justifyContent: 'center' },
  hint: { color: colors.textDim, fontSize: font.small, lineHeight: 18, marginBottom: 2, minHeight: 36 },
  label: { color: colors.text, fontSize: font.body },
  rowBtns: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginVertical: 3 },
  chip: { minHeight: 38, paddingHorizontal: 13, borderRadius: 19, backgroundColor: colors.surfaceHi, borderWidth: 1, borderColor: colors.glassEdge, flexDirection: 'row', alignItems: 'center', gap: 6 },
  chipSmall: { minHeight: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.4)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  chipOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  seg: { flexDirection: 'row', backgroundColor: 'rgba(16,24,22,0.06)', borderRadius: 18, padding: 3 },
  segItem: { minHeight: 32, paddingHorizontal: 14, borderRadius: 15, justifyContent: 'center' },
  segOn: { backgroundColor: colors.ink },
  finish: { ...glass, alignSelf: 'flex-start', minHeight: touch, paddingHorizontal: 18, borderRadius: touch / 2, backgroundColor: colors.surfaceHi, flexDirection: 'row', alignItems: 'center', gap: 8 },
  finishText: { color: colors.text, fontSize: font.body, fontWeight: '600' },
  finishNote: { color: colors.text, fontSize: font.small, backgroundColor: colors.surfaceHi, alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, overflow: 'hidden' },
  cta: { minHeight: 54, borderRadius: 20, backgroundColor: colors.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 },
  ctaText: { color: colors.inkText, fontSize: 16, fontWeight: '600' },
  ctaCompact: { minHeight: 40, marginTop: 0, paddingHorizontal: 16, gap: 6 },
  swatch: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  swatchOn: { borderColor: colors.text },
  swatchDot: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.7)' },
  sizePill: { height: 38, borderRadius: 19, backgroundColor: colors.surfaceHi, borderWidth: 1, borderColor: colors.glassEdge, justifyContent: 'center', overflow: 'hidden' },
  sizeKnob: { position: 'absolute', top: 6, width: 26, height: 26, borderRadius: 13, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', shadowColor: '#24453A', shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  chipText: { color: colors.text, fontSize: font.small },
  tools: { flexDirection: 'row', marginHorizontal: 8, marginTop: 6, borderRadius: 28, paddingHorizontal: 4, paddingVertical: 5, overflow: 'hidden' },
  tool: { flex: 1, minHeight: 50, alignItems: 'stretch', justifyContent: 'center' },
  toolPill: { alignItems: 'center', justifyContent: 'center', gap: 2, marginHorizontal: 2, paddingHorizontal: 2, paddingVertical: 5, borderRadius: 20, overflow: 'hidden' },
  toolPillOn: { backgroundColor: colors.ink },
  toolText: { color: colors.text, fontSize: 10, fontWeight: '500' },
  changeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  changeText: { color: colors.text, fontSize: font.body, flex: 1 },
});
