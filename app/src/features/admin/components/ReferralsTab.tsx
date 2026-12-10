import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, ErrorState, Input, Text } from '@shared/components';
import { adminService, AdminReferralRow } from '@shared/services/admin.service';
import { colors, spacing } from '@theme';
import { formatInt } from '../format';

export const REFERRALS_SEARCH_DEBOUNCE_MS = 300;
const SEARCH_LABEL = 'Buscar por cupom, e-mail ou nome';
const MORE_LABEL = 'Carregar mais';
const DISABLE_LABEL = 'Desativar cupom';
const ENABLE_LABEL = 'Reativar cupom';

function ReferralRow({
  row,
  busy,
  failed,
  onToggle,
}: {
  row: AdminReferralRow;
  busy: boolean;
  failed: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Text variant="label">{row.name || 'Sem nome'}</Text>
      <Text variant="caption" selectable>
        {row.email ?? 'sem e-mail'}
      </Text>
      <Text variant="caption">
        Cupom {row.code}
        {row.disabled ? ' · Desativado' : ''}
      </Text>
      <Text variant="caption">
        {formatInt(row.joined)} entraram · {formatInt(row.rewarded)} com crédito ·{' '}
        {formatInt(row.capped)} acima do limite · {formatInt(row.earnedCredits)} créditos
        ganhos
      </Text>
      {failed && (
        <Text variant="caption" accessibilityRole="alert" style={styles.error}>
          Não foi possível atualizar o cupom.
        </Text>
      )}
      <Button variant="secondary" disabled={busy} onPress={onToggle}>
        {row.disabled ? ENABLE_LABEL : DISABLE_LABEL}
      </Button>
    </View>
  );
}

export function ReferralsTab(): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<string | undefined>(undefined);
  const [items, setItems] = useState<AdminReferralRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const version = useRef(0);

  // Busca depois de uma pausa na digitação (ou na hora, pelo "enviar" do teclado).
  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(query.trim() || undefined),
      REFERRALS_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(
    async (offset = 0) => {
      const current = ++version.current;
      setLoading(true);
      setError(false);
      try {
        const page = await adminService.referrals({ q: search, offset });
        if (current !== version.current) return;
        setItems((old) => (offset > 0 ? [...old, ...page.items] : page.items));
        setHasMore(page.hasMore);
      } catch {
        if (current === version.current) setError(true);
      } finally {
        if (current === version.current) setLoading(false);
      }
    },
    [search],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (row: AdminReferralRow) => {
    if (busyId) return;
    setBusyId(row.userId);
    setFailedId(null);
    try {
      const res = await adminService.setReferralDisabled(row.userId, !row.disabled);
      setItems((old) =>
        old.map((r) => (r.userId === row.userId ? { ...r, disabled: res.disabled } : r)),
      );
    } catch {
      setFailedId(row.userId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.container}>
      <Input
        label={SEARCH_LABEL}
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => setSearch(query.trim() || undefined)}
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
      />
      {error && (
        <ErrorState title="Não foi possível carregar as indicações" onRetry={() => void load()} />
      )}
      {!error && items.length === 0 && !loading && <Text>Nenhuma indicação encontrada.</Text>}
      {items.map((row) => (
        <ReferralRow
          key={row.userId}
          row={row}
          busy={busyId !== null}
          failed={failedId === row.userId}
          onToggle={() => void toggle(row)}
        />
      ))}
      {loading && <Text>Carregando…</Text>}
      {hasMore && !loading && !error && (
        <Button variant="secondary" onPress={() => void load(items.length)}>
          {MORE_LABEL}
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.md },
  row: {
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.brandDivider,
    gap: spacing.xs,
  },
  error: { color: colors.errorText },
});
