import React from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { Button, Text, screenShellStyle } from '@shared/components';
import { pushService, usePushPromptStore } from '@shared/services/push.service';
import { colors, spacing } from '@theme';

const ACCEPT_LABEL = 'Sim';
const DISMISS_LABEL = 'Agora não';

/**
 * Folha própria de permissão em dois passos (spec §8.3):
 * exibida após o primeiro registro salvo; o diálogo nativo do sistema só
 * aparece quando o usuário toca em "Sim".
 */
export function PushPermissionSheet(): React.JSX.Element | null {
  const visible = usePushPromptStore((state) => state.visible);

  if (!visible) return null;

  return (
    <Modal
      visible
      animationType="slide"
      transparent
      onRequestClose={() => {
        pushService.dismissPermissionPrompt();
      }}
    >
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.content}>
            <Text variant="heading3" style={styles.title}>
              Quer que o CalorIA te lembre na hora das refeições?
            </Text>
            <Text variant="body" style={styles.description}>
              Você pode desligar os lembretes ou escolher o que aparece na tela bloqueada em Perfil
              › Notificações.
            </Text>
            <View style={styles.actions}>
              <Button
                testID="push-prompt-accept-btn"
                onPress={() => {
                  pushService.acceptPermissionPrompt();
                }}
              >
                {ACCEPT_LABEL}
              </Button>
              <Button
                variant="ghost"
                testID="push-prompt-dismiss-btn"
                onPress={() => {
                  pushService.dismissPermissionPrompt();
                }}
              >
                {DISMISS_LABEL}
              </Button>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  sheet: {
    ...screenShellStyle,
    backgroundColor: colors.brandBackground,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  content: {
    padding: spacing.xl,
    paddingBottom: 40,
    gap: spacing.md,
  },
  title: {
    color: colors.brandAnchor,
  },
  description: {
    color: colors.brandText,
  },
  actions: {
    marginTop: spacing.sm,
    gap: spacing.sm,
  },
});
