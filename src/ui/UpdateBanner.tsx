import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import * as Updates from 'expo-updates';
import { t } from '../i18n';
import { colors, font, touch } from './theme';

/**
 * In-app updates (OTA): the installed build fetches new JS/assets for runtimeVersion "1".
 * Checked automatically at launch; the user applies a downloaded update with one tap.
 */
export function UpdateBanner() {
  const { isUpdateAvailable, isUpdatePending, isDownloading } = Updates.useUpdates();
  if (!Updates.isEnabled || (!isUpdateAvailable && !isUpdatePending)) return null;
  const onPress = async () => {
    try {
      if (!isUpdatePending) await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch {
      // offline or server error: keep running the current version
    }
  };
  return (
    <Pressable style={s.banner} onPress={onPress} disabled={isDownloading} accessibilityRole="button" accessibilityLabel={t.updateReady}>
      {isDownloading ? <ActivityIndicator color={colors.accent} /> : <Text style={s.text}>{isUpdatePending ? t.updateRestart : t.updateReady}</Text>}
    </Pressable>
  );
}

const s = StyleSheet.create({
  banner: { minHeight: touch, borderRadius: 12, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  text: { color: colors.accent, fontSize: font.body },
});
