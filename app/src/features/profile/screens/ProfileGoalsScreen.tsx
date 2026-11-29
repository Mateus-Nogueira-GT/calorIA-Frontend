import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { useAuthStore, type GoalPreference } from '@features/auth/store';
import { Button, Text, screenShellStyle } from '@shared/components';
import { profileService } from '@shared/services/profile.service';
import { captureSessionOwner, isCurrentOwner } from '@shared/services/session-owner';
import { colors, radius, spacing, typography } from '@theme';
import type { RootStackScreenProps } from '@navigation/types';

export const TARGET_WEIGHT_MIN_KG = 20;
export const TARGET_WEIGHT_MAX_KG = 400;
export const TARGET_WEIGHT_RANGE_MESSAGE = `Informe uma meta entre ${TARGET_WEIGHT_MIN_KG} e ${TARGET_WEIGHT_MAX_KG} kg.`;
const SAVE_TARGET_WEIGHT_LABEL = 'Salvar meta de peso';

const GOAL_OPTIONS: Array<{
  value: GoalPreference;
  title: string;
  description: string;
}> = [
  {
    value: 'lose_weight',
    title: 'Perder peso',
    description: 'Prioriza um plano com foco em déficit calórico e consistência.',
  },
  {
    value: 'gain_muscle',
    title: 'Ganhar massa',
    description: 'Ajusta a rotina para favorecer superávit e recuperação.',
  },
  {
    value: 'maintain',
    title: 'Manter peso',
    description: 'Equilibra calorias e macros para estabilidade no dia a dia.',
  },
  {
    value: 'health',
    title: 'Melhorar saúde',
    description: 'Dá mais peso a hábitos sustentáveis e qualidade alimentar.',
  },
];

export function formatTargetWeightInput(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  return String(value).replace('.', ',');
}

export function parseTargetWeightKg(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+(?:[.,]\d+)?$/.test(trimmed)) {
    return { ok: false, error: TARGET_WEIGHT_RANGE_MESSAGE };
  }
  const parsed = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < TARGET_WEIGHT_MIN_KG || parsed > TARGET_WEIGHT_MAX_KG) {
    return { ok: false, error: TARGET_WEIGHT_RANGE_MESSAGE };
  }
  return { ok: true, value: parsed };
}

export function ProfileGoalsScreen({ navigation }: RootStackScreenProps<'ProfileGoals'>): React.JSX.Element {
  const selectedGoal = useAuthStore((state) => state.profilePreferences.goal);
  const setProfilePreferences = useAuthStore((state) => state.setProfilePreferences);

  const [targetWeightInput, setTargetWeightInput] = useState('');
  const [targetWeightError, setTargetWeightError] = useState<string | null>(null);
  const [targetWeightSaved, setTargetWeightSaved] = useState(false);
  const [savingTargetWeight, setSavingTargetWeight] = useState(false);

  useEffect(() => {
    let active = true;
    const owner = captureSessionOwner();
    profileService
      .getMe()
      .then((profile) => {
        if (!active || !profile || !isCurrentOwner(owner)) return;
        setTargetWeightInput(formatTargetWeightInput(profile.target_weight_kg));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function handleSelect(goal: GoalPreference) {
    setProfilePreferences({ goal });
    navigation.goBack();
  }

  async function handleSaveTargetWeight(): Promise<void> {
    if (savingTargetWeight) return;
    const parsed = parseTargetWeightKg(targetWeightInput);
    if (!parsed.ok) {
      setTargetWeightError(parsed.error);
      setTargetWeightSaved(false);
      return;
    }

    const owner = captureSessionOwner();
    setTargetWeightError(null);
    setTargetWeightSaved(false);
    setSavingTargetWeight(true);
    try {
      const updated = await profileService.patchMe({ target_weight_kg: parsed.value });
      if (!isCurrentOwner(owner)) return;
      const persisted = updated?.target_weight_kg !== undefined ? updated.target_weight_kg : parsed.value;
      setTargetWeightInput(formatTargetWeightInput(persisted));
      setTargetWeightSaved(true);
    } catch {
      if (!isCurrentOwner(owner)) return;
      setTargetWeightError('Não foi possível salvar a meta de peso. Tente novamente.');
    } finally {
      if (isCurrentOwner(owner)) setSavingTargetWeight(false);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text variant="heading2" style={styles.title}>Metas e objetivos</Text>
        <Text variant="body" style={styles.subtitle}>
          Escolha o foco principal para orientar o acompanhamento dentro do app.
        </Text>
      </View>

      <View style={styles.targetWeightCard}>
        <Text variant="heading3" style={styles.optionTitle}>Meta de peso</Text>
        <Text variant="caption" style={styles.targetWeightHint}>
          Opcional (entre 20 e 400 kg). Deixe em branco para remover.
        </Text>
        <TextInput
          testID="target-weight-input"
          accessibilityLabel="Meta de peso"
          style={styles.input}
          value={targetWeightInput}
          onChangeText={(text) => {
            setTargetWeightInput(text);
            setTargetWeightError(null);
            setTargetWeightSaved(false);
          }}
          keyboardType="decimal-pad"
          placeholder="Ex: 68,5"
          placeholderTextColor={colors.brandTextMuted}
        />
        {targetWeightError ? (
          <Text variant="caption" style={styles.errorText} accessibilityRole="alert">
            {targetWeightError}
          </Text>
        ) : null}
        {targetWeightSaved ? (
          <Text variant="caption" style={styles.savedText}>
            Meta de peso salva.
          </Text>
        ) : null}
        <Button
          testID="save-target-weight-btn"
          onPress={() => {
            handleSaveTargetWeight();
          }}
          loading={savingTargetWeight}
          disabled={savingTargetWeight}
        >
          {SAVE_TARGET_WEIGHT_LABEL}
        </Button>
      </View>

      <View style={styles.list}>
        {GOAL_OPTIONS.map((option) => {
          const selected = option.value === selectedGoal;

          return (
            <TouchableOpacity
              key={option.value}
              activeOpacity={0.85}
              onPress={() => handleSelect(option.value)}
              style={[styles.optionCard, selected && styles.optionCardSelected]}
            >
              <Text variant="heading3" style={styles.optionTitle}>{option.title}</Text>
              <Text variant="body" style={styles.optionDescription}>{option.description}</Text>
              <Text variant="caption" style={[styles.optionAction, selected && styles.optionActionSelected]}>
                {selected ? 'Selecionado' : 'Selecionar'}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.brandBackground,
  },
  content: {
    ...screenShellStyle,
    padding: spacing.xl,
    paddingTop: 28,
  },
  header: {
    marginBottom: spacing.xl,
    gap: spacing.sm,
  },
  title: {
    color: colors.brandAnchor,
  },
  subtitle: {
    color: colors.brandText,
  },
  targetWeightCard: {
    backgroundColor: colors.white,
    borderColor: colors.brandDivider,
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 18,
    gap: spacing.sm,
    marginBottom: spacing.xl,
  },
  targetWeightHint: {
    color: colors.brandTextMuted,
  },
  input: {
    backgroundColor: colors.brandMutedSurface,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: spacing.md,
    fontSize: typography.fontSize.md,
    color: colors.brandText,
  },
  errorText: {
    color: colors.error,
  },
  savedText: {
    color: colors.brandPrimary,
    fontFamily: typography.fontFamily.semiBold,
  },
  list: {
    gap: spacing.md,
  },
  optionCard: {
    backgroundColor: colors.white,
    borderColor: colors.brandDivider,
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 18,
    gap: spacing.sm,
  },
  optionCardSelected: {
    borderColor: colors.brandPrimary,
    backgroundColor: colors.brandPrimarySoft,
  },
  optionTitle: {
    color: colors.brandAnchor,
    fontSize: typography.fontSize.lg,
  },
  optionDescription: {
    color: colors.brandText,
  },
  optionAction: {
    color: colors.brandPrimary,
    fontFamily: typography.fontFamily.semiBold,
    marginTop: spacing.xs,
  },
  optionActionSelected: {
    color: colors.brandAnchor,
  },
});
