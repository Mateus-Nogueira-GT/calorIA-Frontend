import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, ErrorState, Text } from '@shared/components';
import { adminService, AdminReferralRow } from '@shared/services/admin.service';
import { formatCredits } from '@shared/services/credits.service';
import { colors, spacing } from '@theme';
import { formatInt } from '../format';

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
        {formatInt(row.capped)} acima do limite · {formatCredits(row.earnedCredits)} créditos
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
  const [items, setItems] = useState<AdminReferralRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const version = useRef(0);

  const load = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    setError(false);
    try {
      const rows = await adminService.referrals();
      if (current !== version.current) return;
      setItems(rows);
    } catch {
      if (current === version.current) setError(true);
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, []);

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
