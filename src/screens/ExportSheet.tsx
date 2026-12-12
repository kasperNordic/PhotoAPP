import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import type { File } from 'expo-file-system';
import type { SkImage } from '@shopify/react-native-skia';
import { t } from '../i18n';
import { colors, font, touch } from '../ui/theme';
import type { ProjectDoc } from '../project/types';
import { exportImage, exportSize, hasTransparency, saveToPhotos, shareFile, type ExportFormat, type ExportStage } from '../editor/exporter';

type Status = { kind: 'idle' } | { kind: 'busy'; stage: ExportStage | 'saving' } | { kind: 'done'; w: number; h: number } | { kind: 'error'; msg: string };

const stageText = { rendering: t.exportRendering, writing: t.exportWriting, verifying: t.exportVerifying, saving: t.exportSaving };

export function ExportSheet({ doc, original, onClose }: { doc: ProjectDoc; original: SkImage; onClose: () => void }) {
  const transparent = hasTransparency(doc);
  const [format, setFormat] = useState<ExportFormat>(doc.source.mime === 'image/png' || transparent ? 'png' : 'jpeg');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const files = useRef<File[]>([]);
  const size = exportSize(doc);

  // temp export files are removed when the sheet closes (and leftovers on next app start)
  useEffect(() => () => files.current.forEach((f) => f.exists && f.delete()), []);

  const run = async (target: 'photos' | 'share') => {
    try {
      const res = await exportImage(doc, original, format, (stage) => setStatus({ kind: 'busy', stage }));
      files.current.push(res.file);
      if (target === 'photos') {
        setStatus({ kind: 'busy', stage: 'saving' });
        if ((await saveToPhotos(res.file)) === 'denied') return setStatus({ kind: 'error', msg: t.permissionDenied });
      } else await shareFile(res.file, format);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setStatus({ kind: 'done', w: res.width, h: res.height });
    } catch {
      setStatus({ kind: 'error', msg: t.exportFailed });
    }
  };
  const busy = status.kind === 'busy';

  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <View style={s.sheet} accessibilityViewIsModal>
          <Text style={s.title} accessibilityRole="header">
            {t.exportTitle}
          </Text>
          <Text style={s.label}>{t.format}</Text>
          <View style={s.row}>
            {(['jpeg', 'png'] as ExportFormat[]).map((f) => (
              <Pressable key={f} disabled={busy} onPress={() => setFormat(f)} style={[s.chip, format === f && s.chipOn]} accessibilityRole="radio" accessibilityState={{ checked: format === f }}>
                <Text style={[s.chipText, format === f && { color: colors.accent }]}>{f.toUpperCase()}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={s.meta}>
            {t.size(size.w, size.h)} · sRGB · {t.gpsNote}
          </Text>
          {transparent && <Text style={s.meta}>{format === 'png' ? t.pngAlpha : t.jpegWhite}</Text>}
          <View style={s.status} accessibilityLiveRegion="polite">
            {status.kind === 'busy' && (
              <>
                <ActivityIndicator color={colors.accent} />
                <Text style={s.meta}>{stageText[status.stage]}</Text>
              </>
            )}
            {status.kind === 'done' && <Text style={[s.meta, { color: colors.accent }]}>{t.exportDone(status.w, status.h)}</Text>}
            {status.kind === 'error' && <Text style={[s.meta, { color: colors.danger }]}>{status.msg}</Text>}
          </View>
          <View style={s.row}>
            <Pressable style={[s.primary, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => run('photos')} accessibilityRole="button">
              <Text style={s.primaryText}>{status.kind === 'error' ? t.retry : t.saveToPhotos}</Text>
            </Pressable>
            <Pressable style={[s.secondary, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => run('share')} accessibilityRole="button">
              <Text style={s.chipText}>{t.share}</Text>
            </Pressable>
          </View>
          <Pressable style={s.close} onPress={onClose} disabled={busy} accessibilityRole="button">
            <Text style={s.chipText}>{t.close}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(18,23,22,0.28)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.solid, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: 1, borderColor: colors.glassEdge, padding: 20, paddingBottom: 36, gap: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '600' },
  label: { color: colors.textDim, fontSize: font.small },
  row: { flexDirection: 'row', gap: 10 },
  chip: { minHeight: touch, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: colors.line, justifyContent: 'center' },
  chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { color: colors.text, fontSize: font.body },
  meta: { color: colors.textDim, fontSize: font.small },
  status: { minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: 8 },
  primary: { flex: 1, minHeight: touch, borderRadius: 16, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.inkText, fontSize: font.body, fontWeight: '600' },
  secondary: { minHeight: touch, paddingHorizontal: 20, borderRadius: 12, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  close: { minHeight: touch, alignItems: 'center', justifyContent: 'center' },
});
