import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, typography, spacing } from '@theme';
import { ScanItemRow } from './ScanItemRow';
import type { ScanItem } from '@shared/services/scanner.service';

interface Props {
  items: ScanItem[];
  onChange: (id: string, patch: Partial<ScanItem>) => void;
  onRemove: (id: string) => void;
  onAddManual: () => void;
  onChooseAlternative?: (id: string, index: number) => void;
}

export function ScanResultList({
  items,
  onChange,
  onRemove,
  onAddManual,
  onChooseAlternative,
}: Props): React.JSX.Element {
  return (
    <View>
      {items.map((i) => (
        <ScanItemRow
          key={i.id}
          item={i}
          onChange={onChange}
          onRemove={onRemove}
          onChooseAlternative={onChooseAlternative}
        />
      ))}
      <Pressable onPress={onAddManual} style={styles.add} accessibilityRole="button">
        <Text style={styles.addText}>＋ Adicionar item</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  add: { paddingVertical: spacing.md, alignItems: 'center' },
  addText: {
    fontSize: typography.fontSize.base,
    color: colors.brandPrimary,
    fontFamily: typography.fontFamily.semiBold,
  },
});
