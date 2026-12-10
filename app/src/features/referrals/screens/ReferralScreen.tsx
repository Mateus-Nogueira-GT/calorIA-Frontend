import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, ErrorState, Text, screenShellStyle } from '@shared/components';
import { referralsService, type ReferralSummary } from '@shared/services/referrals.service';
import { colors, radius, spacing } from '@theme';

const REWARD_CREDITS = 15;
const labels = { share: 'Compartilhar', copy: 'Copiar cupom' } as const;

// Sem dependência nativa de área de transferência: copiar só existe na web;
// no celular, o cupom é selecionável e há "Compartilhar".
const canCopy = () =>
  Platform.OS === 'web' && typeof navigator !== 'undefined' && !!navigator.clipboard;

export function ReferralScreen(): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const version = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const current = ++version.current;
    setFailed(false);
    try {
      const data = await referralsService.me();
      if (mounted.current && current === version.current) setSummary(data);
    } catch {
      if (mounted.current && current === version.current) setFailed(true);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  async function share() {
    if (!summary) return;
    try {
      await Share.share({ message: summary.shareText });
    } catch {
      setNotice('Não foi possível compartilhar agora.');
    }
  }
  async function copy() {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary.code);
      setNotice('Cupom copiado.');
    } catch {
      setNotice('Selecione o cupom acima para copiá-lo.');
    }
  }

  if (failed) {
    return (
      <View style={styles.screen}>
        <ErrorState
          title="Não foi possível carregar"
          subtitle="Verifique sua conexão e tente novamente."
          onRetry={load}
        />
      </View>
    );
  }
  if (!summary) {
    return (
      <View style={styles.screen}>
        <Text style={styles.padded}>Carregando…</Text>
      </View>
    );
  }
  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
    >
      <View style={styles.codeCard}>
        <Text variant="caption">Seu cupom</Text>
        <Text
          variant="heading1"
          selectable
          style={styles.code}
          accessibilityLabel={`Cupom ${summary.code.split('').join(' ')}`}
        >
          {summary.code}
        </Text>
      </View>
      {summary.disabled ? (
        <Text>Seu cupom está desativado. Fale com o suporte se achar que é um engano.</Text>
      ) : (
        <>
          <Button onPress={share}>{labels.share}</Button>
          {canCopy() && (
            <Button variant="secondary" onPress={copy}>
              {labels.copy}
            </Button>
          )}
        </>
      )}
      {notice && <Text accessibilityRole="alert">{notice}</Text>}
      <View style={styles.numbers}>
        <Text>Entraram: {summary.totals.joined}</Text>
        <Text>Com crédito: {summary.totals.rewarded}</Text>
        <Text>Você ganhou: {summary.totals.earnedCredits} créditos</Text>
        <Text>
          Este mês: {summary.rewardedThisMonth} de {summary.monthlyCap} indicações com crédito
        </Text>
      </View>
      {summary.referrals.length === 0 ? (
        <Text>
          Ninguém entrou pelo seu cupom ainda. Compartilhe para ganhar {REWARD_CREDITS} créditos por
          pessoa.
        </Text>
      ) : (
        summary.referrals.map((item, index) => (
          <View key={`${item.createdAt}-${index}`} style={styles.row}>
            <Text>{item.firstName ?? 'Conta excluída'}</Text>
            <Text>{item.rewarded ? `+${REWARD_CREDITS} créditos` : 'Sem crédito (teto do mês)'}</Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandBackground },
  padded: { padding: spacing.lg },
  content: { ...screenShellStyle, padding: spacing.lg, gap: spacing.lg },
  codeCard: {
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.xl,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.brandDivider,
  },
  code: { letterSpacing: 4 },
  numbers: { gap: spacing.xs },
  row: {
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.brandDivider,
    gap: spacing.xs,
  },
});
