import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StartScreen } from './src/screens/StartScreen';
import { EditorScreen } from './src/screens/EditorScreen';
import { cleanTemp } from './src/storage/drafts';
import type { ProjectDoc } from './src/project/types';
import { colors } from './src/ui/theme';

export default function App() {
  const [doc, setDoc] = useState<ProjectDoc | null>(null);
  const [startKey, setStartKey] = useState(0);
  useEffect(() => {
    try {
      cleanTemp();
    } catch {
      // best effort
    }
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        {doc ? (
          <EditorScreen key={doc.id} initial={doc} onClose={() => (setDoc(null), setStartKey((k) => k + 1))} />
        ) : (
          <StartScreen key={startKey} onOpen={setDoc} />
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
