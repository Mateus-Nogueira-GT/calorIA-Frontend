import React, { useEffect, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Button, Text, screenShellStyle } from '@shared/components';
import { profileService } from '@shared/services/profile.service';
import {
  getNotificationPermissionStatus,
  type NotificationPermissionStatus,
} from '@shared/services/native-notifications';
import { captureSessionOwner, isCurrentOwner } from '@shared/services/session-owner';
import { colors, radius, spacing, typography } from '@theme';
import type { RootStackScreenProps } from '@navigation/types';

const PERMISSION_STATUS_LABELS: Record<NotificationPermissionStatus, string> = {
  unavailable: 'Disponível na próxima versão do app',
  granted: 'Permitidas neste aparelho',
  denied: 'Desativadas nas configurações do aparelho',
  undetermined: 'Ainda não ativadas neste aparelho',
};
const OPEN_SETTINGS_LABEL = 'Abrir configurações';

export function ProfileNotificationsScreen(
  _props: RootStackScreenProps<'ProfileNotifications'>,
): React.JSX.Element {
  const [remindersEnabled, setRemindersEnabled] = useState(true);
  const [showNumbers, setShowNumbers] = useState(false);
  const [permissionStatus, setPermissionStatus] =
    useState<NotificationPermissionStatus>('unavailable');
  const [savingField, setSavingField] = useState<'reminders' | 'numbers' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const owner = captureSessionOwner();

    profileService
      .getMe()
      .then((profile) => {
        if (!active || !profile || !isCurrentOwner(owner)) return;
        setRemindersEnabled(profile.push_reminders_enabled ?? true);
        setShowNumbers(profile.push_show_numbers ?? false);
      })
      .catch(() => {});

    getNotificationPermissionStatus().then((status) => {
      if (active) setPermissionStatus(status);
    });

    return () => {
      active = false;
    };
  }, []);

  async function handleToggleReminders(next: boolean): Promise<void> {
    if (savingField !== null) return;
    const previous = remindersEnabled;
    const owner = captureSessionOwner();
    setRemindersEnabled(next);
    setError(null);
    setSavingField('reminders');
    try {
      const updated = await profileService.patchMe({ push_reminders_enabled: next });
      if (!isCurrentOwner(owner)) return;
      if (typeof updated?.push_reminders_enabled === 'boolean') {
        setRemindersEnabled(updated.push_reminders_enabled);
      }
    } catch {
      if (!isCurrentOwner(owner)) return;
      setRemindersEnabled(previous);
      setError('Não foi possível salvar suas preferências de notificação. Tente novamente.');
    } finally {
      if (isCurrentOwner(owner)) setSavingField(null);
    }
  }

  async function handleToggleShowNumbers(next: boolean): Promise<void> {
    if (savingField !== null) return;
    const previous = showNumbers;
    const owner = captureSessionOwner();
    setShowNumbers(next);
    setError(null);
    setSavingField('numbers');
    try {
      const updated = await profileService.patchMe({ push_show_numbers: next });
      if (!isCurrentOwner(owner)) return;
      if (typeof updated?.push_show_numbers === 'boolean') {
        setShowNumbers(updated.push_show_numbers);
      }
    } catch {
      if (!isCurrentOwner(owner)) return;
      setShowNumbers(previous);
      setError('Não foi possível salvar suas preferências de notificação. Tente novamente.');
    } finally {
      if (isCurrentOwner(owner)) setSavingField(null);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text variant="heading2" style={styles.title}>
          Notificações
        </Text>
        <Text variant="body" style={styles.subtitle}>
          Controle os lembretes de refeição e o que aparece na tela bloqueada.
        </Text>
      </View>

      <View style={styles.card}>
        <Text variant="label" style={styles.sectionLabel}>
          Status no aparelho
        </Text>
        <Text
          variant="body"
          style={styles.statusText}
          testID="notifications-permission-status"
        >
          {PERMISSION_STATUS_LABELS[permissionStatus]}
        </Text>
        {permissionStatus === 'denied' ? (
          <Button
            variant="ghost"
            onPress={() => {
              Linking.openSettings();
            }}
            testID="open-notification-settings-btn"
          >
            {OPEN_SETTINGS_LABEL}
          </Button>
        ) : null}
      </View>

      <View style={styles.card}>
        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text variant="heading3" style={styles.optionTitle}>
              Lembretes
            </Text>
            <Text variant="caption" style={styles.optionDescription}>
              Receba avisos quando ficar alguns dias sem registrar.
            </Text>
          </View>
          <Switch
            testID="push-reminders-switch"
            accessibilityLabel="Lembretes"
            value={remindersEnabled}
            disabled={savingField !== null}
            onValueChange={(next) => {
              handleToggleReminders(next);
            }}
          />
        </View>

        <View style={styles.divider} />

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text variant="heading3" style={styles.optionTitle}>
              Mostrar números nos lembretes
            </Text>
            <Text variant="caption" style={styles.optionDescription}>
              Exibe peso e quilos restantes na notificação da tela bloqueada.
            </Text>
          </View>
          <Switch
            testID="push-show-numbers-switch"
            accessibilityLabel="Mostrar números nos lembretes"
            value={showNumbers}
            disabled={savingField !== null}
            onValueChange={(next) => {
              handleToggleShowNumbers(next);
            }}
          />
        </View>
      </View>

      {error ? (
        <Text variant="caption" style={styles.errorText} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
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
    gap: spacing.lg,
  },
  header: {
    gap: spacing.sm,
  },
  title: {
    color: colors.brandAnchor,
  },
  subtitle: {
    color: colors.brandText,
  },
  card: {
    backgroundColor: colors.white,
    borderColor: colors.brandDivider,
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 18,
    gap: spacing.md,
  },
  sectionLabel: {
    color: colors.brandTextMuted,
  },
  statusText: {
    color: colors.brandAnchor,
    fontFamily: typography.fontFamily.semiBold,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  switchCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  optionTitle: {
    color: colors.brandAnchor,
    fontSize: typography.fontSize.lg,
  },
  optionDescription: {
    color: colors.brandTextMuted,
  },
  divider: {
    height: 1,
    backgroundColor: colors.brandDivider,
  },
  errorText: {
    color: colors.error,
  },
});
