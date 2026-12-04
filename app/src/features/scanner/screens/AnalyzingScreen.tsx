import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, typography, spacing } from '@theme';
import { Button } from '@shared/components/Button';
import { AnalyzingAnimation } from '../components/AnalyzingAnimation';
import { useScannerStore } from '../store';
import { useIsGuestScanner } from '../mode';
import type { ScannerStackScreenProps } from '@navigation/types';
import { INSUFFICIENT_CREDITS_MESSAGE } from '@shared/services/credits.service';
import { BuyCreditsButton } from '@features/credits/components/BuyCreditsButton';

const cancelLabel = 'Cancelar análise';
const backLabel = 'Voltar';
const retryLabel = 'Tentar novamente';
const retakeLabel = 'Escolher outra foto';

type Props = ScannerStackScreenProps<'Analyzing'>;

/**
 * R7 — SEM limite de largura, por design.
 * Full-bleed junto com a CaptureScreen — é a continuação visual dela.
 * Exceção registrada em ScreenShell.test.tsx.
 */
export function AnalyzingScreen({ navigation, route }: Props): React.JSX.Element {
  const analyze = useScannerStore((s) => s.analyze);
  const cancelAnalyze = useScannerStore((s) => s.cancelAnalyze);
  const isAnalyzing = useScannerStore((s) => s.isAnalyzing);
  const error = useScannerStore((s) => s.error);
  const errorAction = useScannerStore((s) => s.analysisErrorAction);
  const guest = useIsGuestScanner();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    analyze(route.params.image, { guest }).then(() => {
      const state = useScannerStore.getState();
      if (active && !state.error && !state.isAnalyzing && state.items.length > 0)
        navigation.replace('ScanResult');
    });
    return () => {
      active = false;
      // Fechar o modal por gesto no meio da análise desmonta esta tela sem
      // passar pelo botão Cancelar: sem isto, a trava `isAnalyzing` do store
      // fazia a próxima foto ser ignorada e a tela nova ficava na animação.
      if (useScannerStore.getState().isAnalyzing) cancelAnalyze();
    };
  }, [analyze, attempt, cancelAnalyze, guest, navigation, route.params.image]);

  return (
    <SafeAreaView style={styles.safe}>
      {error && !isAnalyzing ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          {error === INSUFFICIENT_CREDITS_MESSAGE && <BuyCreditsButton />}
          {errorAction === 'retry' && (
            <Button variant="primary" onPress={() => setAttempt((value) => value + 1)}>
              {retryLabel}
            </Button>
          )}
          <Button
            variant={
              error === INSUFFICIENT_CREDITS_MESSAGE || errorAction === 'retry'
                ? 'secondary'
                : 'primary'
            }
            onPress={() => navigation.goBack()}
          >
            {errorAction === 'retake' ? retakeLabel : backLabel}
          </Button>
        </View>
      ) : (
        <View style={styles.analyzing}>
          <AnalyzingAnimation />
          <Button
            variant="secondary"
            onPress={() => {
              cancelAnalyze();
              navigation.goBack();
            }}
          >
            {cancelLabel}
          </Button>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  analyzing: { flex: 1, paddingBottom: spacing.xxl, paddingHorizontal: spacing.lg },
  safe: { flex: 1, backgroundColor: colors.brandBackground, justifyContent: 'center' },
  errorBox: { padding: spacing.xxl, gap: spacing.lg, alignItems: 'center' },
  errorText: { fontSize: typography.fontSize.base, color: colors.brandText, textAlign: 'center' },
});
