import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, typography, spacing, radius } from '@theme';
import { Button, ErrorState, screenShellStyle } from '@shared/components';
import { ScanResultList } from '../components/ScanResultList';
import { useScannerStore } from '../store';
import { useIsGuestScanner } from '../mode';
import { roundScanAmount } from '@shared/utils/scan-portion';
import type { ScannerStackScreenProps } from '@navigation/types';
import type { ScanItem } from '@shared/services/scanner.service';

/** Quanto tempo o "Desfazer" fica na tela depois de remover um item. */
export const UNDO_REMOVE_MS = 5000;

/** Texto curto sobre o que a análise estima e o que a pessoa ajusta. */
export const PORTION_NOTE =
  'A estimativa é de tudo o que aparece na foto: ajuste cada item para o que você vai comer.';

type Props = ScannerStackScreenProps<'ScanResult'>;

export function ScanResultScreen({ navigation }: Props): React.JSX.Element {
  const items = useScannerStore((s) => s.items);
  const invalidWeightIds = useScannerStore((s) => s.invalidWeightIds);
  const error = useScannerStore((s) => s.error);
  const updateItem = useScannerStore((s) => s.updateItem);
  const removeItem = useScannerStore((s) => s.removeItem);
  const restoreItem = useScannerStore((s) => s.restoreItem);
  const chooseAlternative = useScannerStore((s) => s.chooseAlternative);
  const addManualItem = useScannerStore((s) => s.addManualItem);
  const confirm = useScannerStore((s) => s.confirm);
  const [saving, setSaving] = useState(false);
  const guest = useIsGuestScanner();
  const [removed, setRemoved] = useState<{ item: ScanItem; index: number } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  // O ✕ apaga na hora; o "Desfazer" devolve o item ao mesmo lugar.
  const onRemove = (id: string) => {
    const index = items.findIndex((i) => i.id === id);
    if (index === -1) return;
    setRemoved({ item: items[index], index });
    removeItem(id);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setRemoved(null), UNDO_REMOVE_MS);
  };
  const onUndoRemove = () => {
    if (!removed) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    restoreItem(removed.item, removed.index);
    setRemoved(null);
  };
  // O total fica junto do botão: é o número que a pessoa confere antes de salvar.
  const totalKcal = roundScanAmount(items.reduce((acc, i) => acc + (i.calories || 0), 0));

  // Convidado vê o resultado completo; só salvar no diário é recurso de conta.
  const onCreateAccount = () => {
    navigation.getParent()?.navigate('Register');
  };

  const onConfirm = async () => {
    Keyboard.dismiss();
    setSaving(true);
    try {
      await confirm();
      navigation.getParent()?.goBack();
    } catch {
      /* store já exibe alerta */
    } finally {
      setSaving(false);
    }
  };

  if (error && items.length === 0) {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>
        <ErrorState
          title="Não foi possível analisar a foto"
          subtitle={error}
          onRetry={() => navigation.getParent()?.goBack()}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        {items.length > 0 ? (
          <Text style={styles.portionNote}>{PORTION_NOTE}</Text>
        ) : null}
        {items.length === 0 ? (
          <Text style={styles.empty}>Não detectei alimentos. Adicione manualmente.</Text>
        ) : null}
        {/* C5: editar ou tocar num chip durante o salvamento se perdia. */}
        <View
          pointerEvents={saving ? 'none' : 'auto'}
          style={saving && styles.saving}
          accessibilityState={{ disabled: saving }}
        >
          <ScanResultList
            items={items}
            onChange={updateItem}
            onRemove={onRemove}
            onAddManual={addManualItem}
            onChooseAlternative={chooseAlternative}
          />
        </View>
      </ScrollView>
      {removed ? (
        <View style={styles.undoBar} accessibilityLiveRegion="polite">
          <Text style={styles.undoText} numberOfLines={1}>
            {`Removido: ${removed.item.name.trim() || 'item sem nome'}`}
          </Text>
          <Pressable
            onPress={onUndoRemove}
            accessibilityRole="button"
            accessibilityLabel={`Desfazer remoção de ${removed.item.name.trim() || 'item'}`}
            style={styles.undoBtn}
            hitSlop={8}
          >
            <Text style={styles.undoAction}>Desfazer</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.footer}>
        {items.length > 0 ? (
          <View
            style={styles.totalRow}
            accessible
            accessibilityLabel={`Total: ${totalKcal} kcal`}
          >
            <Text style={styles.totalLabel}>Total</Text>
            <Text style={styles.totalValue}>{`${totalKcal} kcal`}</Text>
          </View>
        ) : null}
        {guest ? (
          <>
            <Text style={styles.guestNote}>
              Crie uma conta grátis para salvar esta refeição no seu diário.
            </Text>
            <Button onPress={onCreateAccount}>Criar conta para salvar</Button>
            <Button variant="ghost" onPress={() => navigation.popToTop()}>
              Escanear outro prato
            </Button>
          </>
        ) : (
          <Button
            onPress={onConfirm}
            loading={saving}
            disabled={items.length === 0 || invalidWeightIds.length > 0}
          >
            Confirmar e adicionar ao diário
          </Button>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.brandBackground },
  content: { ...screenShellStyle, padding: spacing.lg },
  portionNote: {
    fontSize: typography.fontSize.sm,
    color: colors.brandTextMuted,
    marginBottom: spacing.md,
  },
  saving: { opacity: 0.6 },
  empty: {
    fontSize: typography.fontSize.base,
    color: colors.brandTextMuted,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  footer: {
    padding: spacing.lg,
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.brandDivider,
  },
  undoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    paddingLeft: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.brandAnchor,
  },
  undoText: {
    flex: 1,
    fontSize: typography.fontSize.sm,
    color: colors.white,
  },
  undoBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  undoAction: {
    fontSize: typography.fontSize.sm,
    fontFamily: typography.fontFamily.bold,
    color: colors.brandSupport,
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  totalLabel: {
    fontSize: typography.fontSize.base,
    fontFamily: typography.fontFamily.semiBold,
    color: colors.brandAnchor,
  },
  totalValue: {
    fontSize: typography.fontSize.xl,
    fontFamily: typography.fontFamily.bold,
    color: colors.brandAnchor,
  },
  guestNote: {
    fontSize: typography.fontSize.sm,
    color: colors.brandTextMuted,
    textAlign: 'center',
  },
});
