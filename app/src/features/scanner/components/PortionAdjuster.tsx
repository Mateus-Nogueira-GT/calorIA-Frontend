import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, typography, spacing, radius } from '@theme';
import { isValidScanWeight, roundScanAmount } from '@shared/utils/scan-portion';

/** Atalhos relativos ao peso da análise (`baseWeightGrams`). */
export const PORTION_FRACTIONS = [0.5, 1, 1.5, 2];

/** Legenda dos atalhos: diz que "1" é a quantidade estimada. */
export const PORTION_CAPTION = 'Quanto você comeu da estimativa?';

const FRACTION_LABELS: Record<number, string> = {
  0.5: '½',
  1: '1',
  1.5: '1½',
  2: '2',
};

interface Props {
  weightGrams: number;
  baseWeightGrams: number | null;
  householdMeasure?: { label: string; grams: number } | null;
  onChangeWeight: (grams: number) => void;
}

const FRACTION_A11Y: Record<number, string> = {
  0.5: 'metade da estimativa',
  1: 'toda a estimativa',
  1.5: 'uma vez e meia a estimativa',
  2: 'o dobro da estimativa',
};

/** Número no formato pt-BR (vírgula decimal), mesmo arredondamento dos toques. */
export function formatNumber(value: number): string {
  return String(roundScanAmount(value)).replace('.', ',');
}

const AO_PLURALS: Record<string, string> = { pão: 'pães', mão: 'mãos' };
const PREPOSITIONS = new Set(['de', 'do', 'da', 'dos', 'das']);

/** Plural simples: colher→colheres, porção→porções, pão→pães, filé→filés. */
function pluralizeWord(word: string): string {
  const lower = word.toLowerCase();
  if (AO_PLURALS[lower]) return AO_PLURALS[lower];
  if (word.endsWith('ão')) return `${word.slice(0, -2)}ões`;
  if (word.endsWith('r') || word.endsWith('z')) return `${word}es`;
  if (word.endsWith('l')) return `${word.slice(0, -1)}is`;
  if (word.endsWith('s')) return word;
  return `${word}s`;
}

/** Pluraliza as palavras antes da preposição: "unidade média" → "unidades médias". */
function pluralizeLabel(label: string): string {
  const words = label.trim().split(/\s+/);
  let inComplement = false;
  return words
    .map((word) => {
      if (PREPOSITIONS.has(word.toLowerCase())) inComplement = true;
      return inComplement ? word : pluralizeWord(word);
    })
    .join(' ');
}

/** Quantidade em meias medidas: 0.5 → "½", 2.5 → "2½". */
function formatQuantity(quantity: number): string {
  const whole = Math.floor(quantity);
  const half = quantity - whole >= 0.5;
  if (!half) return String(whole);
  return whole === 0 ? '½' : `${whole}½`;
}

/** Versão por extenso para leitores de tela: 2.5 → "2 e meia", 0.5 → "meia". */
function spokenQuantity(quantity: number): string {
  const whole = Math.floor(quantity);
  const half = quantity - whole >= 0.5;
  if (!half) return String(whole);
  return whole === 0 ? 'meia' : `${whole} e meia`;
}

function measureText(quantity: number, label: string, spoken = false): string {
  const name = quantity <= 1 ? label : pluralizeLabel(label);
  return `${spoken ? spokenQuantity(quantity) : formatQuantity(quantity)} ${name}`;
}

export function PortionAdjuster({
  weightGrams,
  baseWeightGrams,
  householdMeasure,
  onChangeWeight,
}: Props): React.JSX.Element | null {
  if (householdMeasure && householdMeasure.grams > 0) {
    const { label, grams } = householdMeasure;
    // Peso fora do múltiplo: parte da meia medida mais próxima.
    const nearestHalf = Math.round((weightGrams / grams) * 2) / 2;
    // Abaixo de ¼ da medida o texto mostra "≈ ½": o "+" parte do que está na tela.
    const shown = Math.max(nearestHalf, 0.5);
    const current = measureText(shown, label);
    const offGrid = Math.abs(weightGrams - shown * grams) > 0.05;
    const upQty = shown + 0.5;
    const downQty = Math.max(nearestHalf - 0.5, 0.5);
    const upGrams = roundScanAmount(upQty * grams);
    const downGrams = roundScanAmount(downQty * grams);
    const upDisabled = !isValidScanWeight(upGrams);
    const downDisabled = nearestHalf <= 0.5 || !isValidScanWeight(downGrams);
    return (
      <View style={styles.measureRow}>
        <Pressable
          onPress={() => onChangeWeight(downGrams)}
          disabled={downDisabled}
          accessibilityRole="button"
          accessibilityLabel={`Diminuir para ${measureText(downQty, label, true)}, ${formatNumber(downGrams)} gramas`}
          accessibilityState={{ disabled: downDisabled }}
          style={[styles.stepBtn, downDisabled && styles.disabled]}
          hitSlop={4}
        >
          <Text style={styles.stepText}>−</Text>
        </Pressable>
        <Text
          style={styles.measureText}
        >{`${offGrid ? '≈ ' : ''}${current} · ${formatNumber(weightGrams)} g`}</Text>
        <Pressable
          onPress={() => onChangeWeight(upGrams)}
          disabled={upDisabled}
          accessibilityRole="button"
          accessibilityLabel={`Aumentar para ${measureText(upQty, label, true)}, ${formatNumber(upGrams)} gramas`}
          accessibilityState={{ disabled: upDisabled }}
          style={[styles.stepBtn, upDisabled && styles.disabled]}
          hitSlop={4}
        >
          <Text style={styles.stepText}>+</Text>
        </Pressable>
      </View>
    );
  }

  // Atalhos são relativos ao peso da análise; sem ele (item manual) não há base.
  if (baseWeightGrams == null || !(baseWeightGrams > 0)) return null;
  const base = baseWeightGrams;
  const current = roundScanAmount(weightGrams);
  return (
    <View style={styles.chipsGroup}>
      <Text style={styles.caption} accessibilityRole="text">
        {PORTION_CAPTION}
      </Text>
      <View style={styles.chips}>
        {PORTION_FRACTIONS.map((fraction) => {
          const target = roundScanAmount(base * fraction);
          const disabled = !isValidScanWeight(target);
          const selected = Math.abs(target - current) < 0.05;
          const text = FRACTION_LABELS[fraction] ?? String(fraction);
          return (
            <Pressable
              key={fraction}
              onPress={() => onChangeWeight(target)}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`${FRACTION_A11Y[fraction] ?? `${text} da estimativa`}, ${formatNumber(target)} gramas`}
              accessibilityState={{ selected, disabled }}
              style={[styles.chip, selected && styles.chipSelected, disabled && styles.disabled]}
              hitSlop={4}
            >
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{text}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  measureRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stepBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.brandMutedSurface,
  },
  stepText: {
    fontSize: typography.fontSize.md,
    fontFamily: typography.fontFamily.bold,
    color: colors.brandAnchor,
  },
  measureText: {
    flex: 1,
    textAlign: 'center',
    fontSize: typography.fontSize.sm,
    fontFamily: typography.fontFamily.semiBold,
    color: colors.brandAnchor,
  },
  chipsGroup: { gap: spacing.xs },
  caption: {
    fontSize: typography.fontSize.sm,
    fontFamily: typography.fontFamily.semiBold,
    color: colors.brandAnchor,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minWidth: 44,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.brandDividerStrong,
    backgroundColor: colors.brandSurface,
  },
  chipSelected: { backgroundColor: colors.brandAnchor, borderColor: colors.brandAnchor },
  chipText: {
    fontSize: typography.fontSize.sm,
    fontFamily: typography.fontFamily.semiBold,
    color: colors.brandAnchor,
  },
  chipTextSelected: { color: colors.white },
  disabled: { opacity: 0.4 },
});
