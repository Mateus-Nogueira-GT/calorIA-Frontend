import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, ErrorState, Text, screenShellStyle } from '@shared/components';
import { referralsService, type ReferralSummary } from '@shared/services/referrals.service';
import { colors, radius, spacing } from '@theme';

const REWARD_CREDITS = 15;
const labels = { share: 'Compartilhar', copy: 'Copiar cupom', copyLink: 'Copiar link' } as const;

// Sem dependência nativa de área de transferência (nenhum módulo instalado, e
// um novo não chegaria por OTA): copiar só existe na web; no celular, o cupom é
// selecionável e há "Compartilhar".
const canCopy = () =>
  Platform.OS === 'web' && typeof navigator !== 'undefined' && !!navigator.clipboard;
/** Web sem Web Share (desktop): Share.share do react-native-web falharia. */
const webShareMissing = () =>
  Platform.OS === 'web' &&
  (typeof navigator === 'undefined' || typeof navigator.share !== 'function');

export function ReferralScreen(): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [failed, setFailed] = useState<false | 'network' | 'unavailable'>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const version = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const current = ++version.current;
    setFailed(false);
    try {
      const data = await referralsService.me();
      if (mounted.current && current === version.current) setSummary(data);
    } catch (error) {
      // 404: a chave foi desligada (ex.: push antigo) — não é falha de conexão.
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (mounted.current && current === version.current)
        setFailed(status === 404 ? 'unavailable' : 'network');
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
    if (webShareMissing()) {
      // Desktop: copia a mensagem pronta (cupom + link) em vez de dar erro.
      await copyText(summary.shareText, 'Mensagem copiada.');
      return;
    }
    try {
      await Share.share({ message: summary.shareText });
    } catch {
      setNotice('Não foi possível compartilhar agora.');
    }
  }
  async function copyText(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(done);
    } catch {
      setNotice('Selecione o cupom acima para copiá-lo.');
    }
  }
  const copy = () => (summary ? copyText(summary.code, 'Cupom copiado.') : undefined);
  const copyLink = () => (summary ? copyText(summary.url, 'Link copiado.') : undefined);

  if (failed === 'unavailable') {
    return (
      <View style={styles.screen}>
        <Text style={styles.padded}>Indique e ganhe não está disponível agora.</Text>
      </View>
    );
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
            <>
              <Button variant="secondary" onPress={copy}>
                {labels.copy}
              </Button>
              <Button variant="secondary" onPress={copyLink}>
                {labels.copyLink}
              </Button>
            </>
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
