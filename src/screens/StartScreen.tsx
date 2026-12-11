import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { t } from '../i18n';
import { colors, font, touch } from '../ui/theme';
import { Icon } from '../ui/Icon';
import { UpdateBanner } from '../ui/UpdateBanner';
import { createDraftFromPick, deleteDraft, ImportError, listDrafts, type DraftSummary } from '../storage/drafts';
import type { ProjectDoc } from '../project/types';
import { MAX_MEGAPIXELS } from '../config/app';

export function StartScreen({ onOpen }: { onOpen: (doc: ProjectDoc) => void }) {
  const insets = useSafeAreaInsets();
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    listDrafts().then(setDrafts, () => setDrafts([]));
  }, []);
  useEffect(refresh, [refresh]);

  const pick = async () => {
    setError(null);
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false, allowsEditing: false });
    if (res.canceled || !res.assets?.[0]) return; // user cancelled: nothing to do
    setBusy(true);
    try {
      const a = res.assets[0];
      onOpen(await createDraftFromPick(a.uri, a.mimeType));
    } catch (e) {
      setError(e instanceof ImportError && e.kind === 'tooLarge' ? t.tooLarge(e.mp, MAX_MEGAPIXELS) : t.importFailed);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = (id: string) =>
    Alert.alert(t.deleteDraft, t.deleteDraftBody, [
      { text: t.cancel, style: 'cancel' },
      { text: t.delete, style: 'destructive', onPress: () => (deleteDraft(id), refresh()) },
    ]);

  return (
    <View style={[s.root, { paddingTop: insets.top + 16 }]}>
      <Text style={s.title} accessibilityRole="header">
        {t.appName}
      </Text>
      <UpdateBanner />
      <Pressable style={({ pressed }) => [s.primary, pressed && { opacity: 0.8 }]} onPress={pick} disabled={busy} accessibilityRole="button" accessibilityLabel={t.openPhoto}>
        {busy ? <ActivityIndicator color={colors.accentInk} /> : <Icon name="photos" color={colors.accentInk} />}
        <Text style={s.primaryText}>{busy ? t.loading : t.openPhoto}</Text>
      </Pressable>
      {error && (
        <Text style={s.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      <Text style={s.section} accessibilityRole="header">
        {t.drafts}
      </Text>
      {drafts === null ? (
        <ActivityIndicator color={colors.textDim} style={{ marginTop: 24 }} />
      ) : drafts.length === 0 ? (
        <Text style={s.empty}>{t.noDrafts}</Text>
      ) : (
        <FlatList
          data={drafts}
          numColumns={2}
          keyExtractor={(d) => d.doc.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          columnWrapperStyle={{ gap: 12 }}
          ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
          renderItem={({ item }) => (
            <Pressable
              style={s.card}
              onPress={() => onOpen(item.doc)}
              onLongPress={() => confirmDelete(item.doc.id)}
              accessibilityRole="button"
              accessibilityLabel={`${t.drafts}: ${new Date(item.doc.updatedAt).toLocaleString()}`}
              accessibilityActions={[{ name: 'delete', label: t.delete }]}
              onAccessibilityAction={() => confirmDelete(item.doc.id)}
            >
              {item.thumb ? <Image source={{ uri: item.thumb }} style={s.thumb} resizeMode="cover" /> : <View style={s.thumb} />}
              <Text style={s.cardText} numberOfLines={1}>
                {new Date(item.doc.updatedAt).toLocaleDateString()}
              </Text>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 20 },
  title: { color: colors.text, fontSize: font.title, fontWeight: '600', marginBottom: 24 },
  primary: { minHeight: 56, borderRadius: 14, backgroundColor: colors.accent, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  primaryText: { color: colors.accentInk, fontSize: 17, fontWeight: '600' },
  error: { color: colors.danger, fontSize: font.body, marginTop: 12 },
  section: { color: colors.textDim, fontSize: font.small, marginTop: 32, marginBottom: 12, textTransform: 'uppercase', letterSpacing: 1 },
  empty: { color: colors.textDim, fontSize: font.body },
  card: { flex: 1, maxWidth: '50%', minHeight: touch },
  thumb: { aspectRatio: 1, borderRadius: 10, backgroundColor: colors.surface },
  cardText: { color: colors.textDim, fontSize: font.small, marginTop: 6 },
});
