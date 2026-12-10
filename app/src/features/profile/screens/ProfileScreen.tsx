import React from 'react';
import { View, ScrollView, StyleSheet, Alert, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { screenShellStyle } from '@shared/components';
import { colors, radius, spacing } from '@theme';
import type { TabScreenProps } from '@navigation/types';
import { useProfile } from '../hooks/useProfile';
import { ProfileHeader } from '../components/ProfileHeader';
import { StreakBadge } from '../components/StreakBadge';
import { WeeklyCalorieChart } from '../components/WeeklyCalorieChart';
import { ProfileMenuItem } from '../components/ProfileMenuItem';
import { useAuthStore } from '@features/auth/store';
import { useReferralsEnabled } from '@features/referrals/useReferralsEnabled';

/**
 * Exigência do Google Play: a política precisa estar linkada na ficha da loja
 * E dentro do app. Só na loja não cumpre.
 */
const PRIVACY_POLICY_URL = 'https://caloriaoficial.com.br/politica-de-privacidade';

const goalLabels = {
  lose_weight: 'Perder peso',
  gain_muscle: 'Ganhar massa',
  maintain: 'Manter peso',
  health: 'Melhorar saúde',
} as const;

const coachPersonalityLabels = {
  motivational: 'Motivador',
  direct: 'Direto',
  empathetic: 'Empático',
  scientific: 'Científico',
} as const;

export function ProfileScreen({ navigation }: TabScreenProps<'Profile'>): React.JSX.Element {
  const { user, weeklyData, streak, loading, isAdmin, handleLogout, handleDeleteAccount } =
    useProfile();
  const referralsEnabled = useReferralsEnabled();
  const profilePreferences = useAuthStore((state) => state.profilePreferences);

  function confirmLogout() {
    Alert.alert('Sair', 'Tem certeza que deseja sair?', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Sair', style: 'destructive', onPress: handleLogout },
    ]);
  }

  async function deleteAccount() {
    try {
      await handleDeleteAccount();
    } catch (error) {
      // AP1: a conta de demonstração da App Review é protegida no servidor
      // (403 DEMO_ACCOUNT_PROTECTED). Sem tratar aqui, o revisor veria
      // "tente novamente em instantes" e tentaria de novo, para sempre.
      const e = error as {
        response?: { status?: number; data?: { error?: string; message?: string } };
      };
      if (e?.response?.status === 403 && e.response.data?.error === 'DEMO_ACCOUNT_PROTECTED') {
        Alert.alert(
          'Conta de demonstração',
          e.response.data.message ?? 'Esta é uma conta de demonstração e não pode ser excluída.',
        );
        return;
      }
      Alert.alert(
        'Não foi possível excluir',
        'Sua conta continua ativa. Tente novamente em instantes.',
      );
    }
  }

  async function openPrivacyPolicy() {
    try {
      await Linking.openURL(PRIVACY_POLICY_URL);
    } catch {
      Alert.alert('Não foi possível abrir', `Acesse pelo navegador: ${PRIVACY_POLICY_URL}`);
    }
  }

  /**
   * Dois passos de propósito: a exclusão é irreversível e fica ao lado do
   * "Sair" no menu. Um toque acidental não pode apagar a conta.
   */
  function confirmDeleteAccount() {
    Alert.alert(
      'Excluir conta',
      'Isso apaga permanentemente seu perfil, refeições, dietas e histórico. Não dá para desfazer.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Continuar',
          style: 'destructive',
          onPress: () =>
            Alert.alert('Tem certeza?', 'Esta é a última confirmação. Seus dados serão apagados.', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Excluir conta', style: 'destructive', onPress: deleteAccount },
            ]),
        },
      ],
    );
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.container}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <ProfileHeader
          name={user?.name ?? ''}
          email={user?.email ?? ''}
          avatarUri={user?.avatarUrl ?? undefined}
        />
        {streak > 0 && <StreakBadge days={streak} />}
        <View style={styles.section}>
          {!loading && weeklyData.length > 0 && <WeeklyCalorieChart data={weeklyData} />}
        </View>
        <View style={styles.menuCard}>
          <ProfileMenuItem
            label="Meus créditos"
            description="Saldo disponível e histórico de uso"
            onPress={() => navigation.navigate('Credits')}
            testID="profile-credits-btn"
          />
          {referralsEnabled && (
            <ProfileMenuItem
              label="Indique e ganhe"
              description="Seu cupom para convidar amigos"
              onPress={() => navigation.navigate('Referral')}
              testID="profile-referral-btn"
            />
          )}
          {isAdmin && (
            <ProfileMenuItem
              label="Administração"
              description="Convites e créditos de boas-vindas"
              onPress={() => navigation.navigate('Admin')}
              testID="profile-admin-btn"
            />
          )}
          <ProfileMenuItem
            label="Editar perfil"
            description="Altere seu nome e foto de perfil"
            onPress={() => navigation.navigate('ProfileEdit')}
            testID="profile-edit-btn"
          />
          <ProfileMenuItem
            label="Metas e objetivos"
            description={
              profilePreferences.goal
                ? goalLabels[profilePreferences.goal]
                : 'Defina o foco principal do seu plano'
            }
            onPress={() => navigation.navigate('ProfileGoals')}
            testID="profile-goals-btn"
          />
          <ProfileMenuItem
            label="Personalidade do Coach"
            description={
              profilePreferences.coachPersonality
                ? coachPersonalityLabels[profilePreferences.coachPersonality]
                : 'Escolha como seu coach deve falar com você'
            }
            onPress={() => navigation.navigate('ProfileCoachPersonality')}
            testID="profile-coach-personality-btn"
          />
          <ProfileMenuItem
            label="Notificações"
            description="Lembretes de refeição e privacidade na tela bloqueada"
            onPress={() => navigation.navigate('ProfileNotifications')}
            testID="profile-notifications-btn"
          />
          <ProfileMenuItem
            label="Evolução"
            description="Acompanhe seu peso e o histórico de calorias"
            onPress={() => navigation.navigate('Evolution')}
            testID="profile-evolution-btn"
          />
          <ProfileMenuItem
            label="Política de privacidade"
            description="Como seus dados são coletados e usados"
            onPress={openPrivacyPolicy}
            testID="privacy-policy-btn"
          />
          <ProfileMenuItem label="Sair" onPress={confirmLogout} destructive testID="logout-btn" />
          <ProfileMenuItem
            label="Excluir conta"
            description="Apaga permanentemente sua conta e todos os seus dados"
            onPress={confirmDeleteAccount}
            destructive
            testID="delete-account-btn"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background, paddingTop: spacing.lg },
  scroll: { flex: 1 },
  content: { ...screenShellStyle, padding: spacing.lg },
  section: { marginTop: spacing.xl, marginBottom: spacing.sm },
  menuCard: {
    marginTop: spacing.lg,
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
});
