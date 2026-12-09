import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from '@shared/components';
import { colors, typography } from '@theme';

interface Props { confidence: number }

/** A partir daqui a estimativa é tida como segura: o selo não aparece no cartão. */
export const HIGH_CONFIDENCE = 0.85;

export function ConfidenceBadge({ confidence }: Props): React.JSX.Element {
  const pct = Math.round(confidence * 100);
  const level = confidence >= HIGH_CONFIDENCE ? 'high' : confidence >= 0.6 ? 'mid' : 'low';
  // Borda no tom de status; texto num tom escuro que passa 4,5:1.
  const border = { high: colors.success, mid: colors.warning, low: colors.error }[level];
  const color = { high: colors.successText, mid: colors.warningText, low: colors.errorText }[level];
  return (
    <View style={[styles.badge, { borderColor: border }]}>
      <Text style={[styles.text, { color }]}>{pct}% de confiança</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignSelf: 'flex-start', backgroundColor: colors.brandMutedSurface, borderWidth: 1, borderRadius: 20, paddingVertical: 3, paddingHorizontal: 10 },
  text: { fontSize: typography.fontSize.xs, fontFamily: typography.fontFamily.semiBold },
});
