import React, { useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Text, screenShellStyle } from '@shared/components';
import { APP_STORE_URL, PLAY_STORE_URL } from '@shared/constants/stores';
import { colors, radius, spacing } from '@theme';

interface Props {
  code: string;
  onContinue: () => void;
}

const labels = {
  copy: 'Copiar cupom',
  appStore: 'Baixar na App Store',
  playStore: 'Baixar no Google Play',
  continue: 'Continuar no navegador',
} as const;

const canCopy = () =>
  Platform.OS === 'web' && typeof navigator !== 'undefined' && !!navigator.clipboard;

/** Web, sem sessão e com cupom de um link: cupom, lojas e saída para o cadastro no navegador. */
export function ReferralLandingScreen({ code, onContinue }: Props): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<string | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setNotice('Cupom copiado.');
    } catch {
      setNotice('Selecione o cupom acima para copiá-lo.');
    }
  }

  function openStore(url: string) {
    Linking.openURL(url).catch(() => setNotice('Não foi possível abrir a loja agora.'));
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xxl },
      ]}
    >
      <View style={styles.codeCard}>
        <Text
          variant="heading1"
          selectable
          style={styles.code}
          accessibilityLabel={`Seu cupom ${code.split('').join(' ')}`}
        >
          {`Seu cupom: ${code}`}
        </Text>
      </View>
      <Text>Baixe o CalorIA e digite o cupom no fim do cadastro para ganhar 15 créditos.</Text>
      {canCopy() && (
        <Button variant="secondary" onPress={copy}>
          {labels.copy}
        </Button>
      )}
      {notice && <Text accessibilityRole="alert">{notice}</Text>}
      <Button onPress={() => openStore(APP_STORE_URL)}>{labels.appStore}</Button>
      <Button onPress={() => openStore(PLAY_STORE_URL)}>{labels.playStore}</Button>
      <Button variant="ghost" onPress={onContinue}>
        {labels.continue}
      </Button>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandBackground },
  content: { ...screenShellStyle, padding: spacing.lg, gap: spacing.lg },
  codeCard: {
    alignItems: 'center',
    padding: spacing.xl,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.brandDivider,
  },
  code: { letterSpacing: 2, textAlign: 'center' },
});
