import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, StyleSheet, View } from 'react-native';
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { WelcomeScreen } from '@features/auth/screens/WelcomeScreen';
import { RegisterScreen } from '@features/auth/screens/RegisterScreen';
import { LoginScreen } from '@features/auth/screens/LoginScreen';
import { ForgotPasswordScreen } from '@features/auth/screens/ForgotPasswordScreen';
import { ResetPasswordScreen } from '@features/auth/screens/ResetPasswordScreen';
import { ProfileSetupScreen } from '@features/auth/screens/ProfileSetupScreen';
import { ProfileGoalsScreen } from '@features/profile/screens/ProfileGoalsScreen';
import { ProfileCoachPersonalityScreen } from '@features/profile/screens/ProfileCoachPersonalityScreen';
import { ProfileNotificationsScreen } from '@features/profile/screens/ProfileNotificationsScreen';
import { ProfileEditScreen } from '@features/profile/screens/ProfileEditScreen';
import { EvolutionScreen } from '@features/evolution/screens/EvolutionScreen';
import { BrandTabNavigator } from './BrandTabNavigator';
import { GuestScannerNavigator, ScannerNavigator } from './ScannerNavigator';
import { useAuthStore } from '@features/auth/store';
import { useCoachStore } from '@features/coach/store';
import { dietService } from '@shared/services/diet.service';
import { isProfileComplete, profileService } from '@shared/services/profile.service';
import {
  clearInitialNotificationResponse,
  getInitialNotificationData,
  subscribeNotificationResponses,
} from '@shared/services/native-notifications';
import {
  parseNotificationTap,
  pushService,
  type ParsedNotificationTap,
} from '@shared/services/push.service';
import { PushPermissionSheet } from '@shared/components/PushPermissionSheet';
import type { LinkingOptions } from '@react-navigation/native';
import type { AuthStackParamList, RootStackParamList } from './types';

import { CreditsScreen } from '@features/credits/screens/CreditsScreen';
import { BuyCreditsScreen } from '@features/credits/screens/BuyCreditsScreen';
import { HeaderCloseButton } from '@features/credits/components/HeaderCloseButton';
import { AdminScreen } from '@features/admin/screens/AdminScreen';
import { InviteScreen } from '@features/invites/screens/InviteScreen';
import { inviteTokenFromURL, useInviteStore } from '@features/invites/store';
import { referralCodeFromURL, useReferralStore } from '@features/referrals/store';
import { ReferralScreen } from '@features/referrals/screens/ReferralScreen';
import { ReferralLandingScreen } from '@features/referrals/screens/ReferralLandingScreen';
import { loadReferralsEnabled } from '@features/referrals/useReferralsEnabled';
import { usePendingReferralRetry } from '@features/referrals/usePendingReferralRetry';

/**
 * Web com cupom: quanto a tela neutra espera a config antes de decidir entre a
 * landing e o fluxo normal. Depois disso a decisão não muda nesta sessão.
 */
export const REFERRAL_LANDING_WAIT_MS = 3000;

const RootStack = createNativeStackNavigator<RootStackParamList>();
const AuthStack = createNativeStackNavigator<AuthStackParamList>();

// O link do email de recuperação abre /reset-password no stack de auth.
// Nota: o linking do AuthNavigator é resolvido via getStateFromPath default
// (rota registrada no próprio AuthStack quando deslogado).
export const linking: LinkingOptions<RootStackParamList> = {
  /**
   * Só o esquema próprio. O link https://app.caloriaoficial.com.br/convite#token
   * é reivindicado pelo app (entitlement associated-domains no iOS; intent-filter
   * com autoVerify no Android; AASA e assetlinks.json servidos no domínio), mas
   * NÃO passa pelo React Navigation: o token vem no fragmento e é lido por
   * inviteTokenFromURL, no efeito `receive` abaixo, alimentado por
   * Linking.getInitialURL e pelo evento 'url'. Por isso o prefixo https não
   * entra aqui.
   */
  prefixes: ['caloria://'],
  filter: (url) => !url.startsWith('caloria://invite/'),
  config: {
    screens: {
      App: {
        screens: {
          Community: {
            // Link frio para post/desafio: o Feed fica embaixo, e o "voltar" cai nele.
            // Cast: PathConfigMap do React Navigation v6 distribui a união de
            // NavigatorScreenParams no TS 5.8 e estreita initialRouteName para undefined.
            initialRouteName: 'Feed' as never,
            screens: {
              PostComments: 'post/:postId',
              ChallengeLeaderboard: 'challenge/:code',
            },
          },
        },
      },
    },
  },
};

/** Web: garante que /reset-password caia na tela certa mesmo deslogado. */
function isResetPasswordPath(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/$/, '') === '/reset-password';
}

function isAppPreviewEnabled(): boolean {
  // H4 da spec: o bypass de login (?preview=app) é ferramenta de desenvolvimento
  // — em produção qualquer um poderia abrir o shell autenticado do app.
  if (!__DEV__) {
    return false;
  }
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return false;
  }

  return new URLSearchParams(window.location.search).get('preview') === 'app';
}

function AuthNavigator({
  startAtProfileSetup = false,
}: {
  startAtProfileSetup?: boolean;
}): React.JSX.Element {
  // R6: quem já tem sessão e só não terminou o perfil não pode cair no Welcome
  // — seria pedir login a quem acabou de logar. Vai direto ao passo que falta.
  const initialRouteName = startAtProfileSetup
    ? 'ProfileSetup'
    : isResetPasswordPath()
      ? 'ResetPassword'
      : 'Welcome';

  return (
    <AuthStack.Navigator
      initialRouteName={initialRouteName}
      screenOptions={{ headerShown: false, animation: 'slide_from_right' }}
    >
      <AuthStack.Screen name="Welcome" component={WelcomeScreen} />
      <AuthStack.Screen name="Register" component={RegisterScreen} />
      <AuthStack.Screen name="Login" component={LoginScreen} />
      <AuthStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
      <AuthStack.Screen name="ResetPassword" component={ResetPasswordScreen} />
      <AuthStack.Screen name="ProfileSetup" component={ProfileSetupScreen} />
      {/* App Store 5.1.1(v): o scanner não pode exigir cadastro. */}
      <AuthStack.Screen
        name="GuestScanner"
        component={GuestScannerNavigator}
        options={{ presentation: 'modal', headerShown: false }}
      />
    </AuthStack.Navigator>
  );
}

export function RootNavigator(): React.JSX.Element {
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const [navReady, setNavReady] = useState(false);
  const [pendingPushTap, setPendingPushTap] = useState<ParsedNotificationTap | null>(null);
  const pendingInvite = useInviteStore((s) => s.token);
  const inviteHydrated = useInviteStore((s) => s.hydrated);
  const [inviteAuthRequested, setInviteAuthRequested] = useState(false);

  usePendingReferralRetry();
  const pendingReferralCode = useReferralStore((s) => s.code);
  const referralHydrated = useReferralStore((s) => s.hydrated);
  const [landingDismissed, setLandingDismissed] = useState(false);
  // Web: o cupom da primeira visita só existe na URL até o efeito `receive`
  // rodar. Até lá, splash — senão o Welcome monta um quadro antes da landing.
  const [webLinkRead, setWebLinkRead] = useState(
    Platform.OS !== 'web' || typeof window === 'undefined',
  );
  // Decidida UMA vez: a landing nunca substitui o Welcome/cadastro já aberto.
  const [landingDecision, setLandingDecision] = useState<'show' | 'skip' | null>(null);

  // Push (B4): captura toque em notificação com o app fechado (cold start) ou
  // aberto e guarda até a navegação autenticada montar.
  useEffect(() => {
    let active = true;
    const handleData = (data: Record<string, unknown>, fromColdStart: boolean) => {
      const parsed = parseNotificationTap(data);
      if (!parsed) return;
      if (fromColdStart) clearInitialNotificationResponse();
      if (active) setPendingPushTap(parsed);
    };

    getInitialNotificationData()
      .then((data) => {
        if (data) handleData(data, true);
      })
      .catch(() => {});

    const unsubscribe = subscribeNotificationResponses((data) => {
      handleData(data, false);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    // Os dois stores precisam ter reidratado: senão a reidratação tardia
    // sobrescreve o token/cupom que acabou de chegar pelo link.
    if (!inviteHydrated || !referralHydrated) return;
    // Total: link malformado nunca vira exceção sem tratamento (no nativo o
    // parser de URL do React Native lança). No pior caso o link é ignorado.
    const receive = (url: string) => {
      try {
        const token = inviteTokenFromURL(url);
        if (token) {
          useInviteStore.getState().setToken(token);
          setInviteAuthRequested(false);
          if (Platform.OS === 'web' && typeof window !== 'undefined') {
            window.history.replaceState({}, '', '/convite');
          }
          return;
        }
        const code = referralCodeFromURL(url);
        if (code) {
          useReferralStore.getState().setCode(code);
          if (Platform.OS === 'web' && typeof window !== 'undefined') {
            // Só limpa a barra de endereço; se falhar, o cupom já foi guardado.
            try {
              const clean = new URL(window.location.href);
              clean.searchParams.delete('c');
              window.history.replaceState({}, '', clean.pathname + clean.search + clean.hash);
            } catch {
              // barra de endereço fica como está
            }
          }
        }
      } catch {
        // link ignorado
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      receive(window.location.href);
      setWebLinkRead(true);
    } else {
      void Linking.getInitialURL().then((url) => {
        if (url) receive(url);
      });
    }
    const listener = Linking.addEventListener('url', ({ url }) => receive(url));
    return () => listener.remove();
  }, [inviteHydrated, referralHydrated]);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const hasHydrated = useAuthStore((state) => state.hasHydrated);
  const profileComplete = useAuthStore((state) => state.profileComplete);
  const setProfileComplete = useAuthStore((state) => state.setProfileComplete);

  // R6: estar autenticado não basta. Quem abandonou o ProfileSetup no meio e
  // depois fez login caía no dashboard sem altura, peso nem objetivo — e sem
  // eles o backend não gera dieta nenhuma, então o painel ficava para sempre
  // sem metas (e o R5 preenchia o buraco com números inventados).
  const showAuthenticatedApp =
    (isAuthenticated && profileComplete === true) || isAppPreviewEnabled();

  useEffect(() => {
    if (showAuthenticatedApp) setInviteAuthRequested(false);
  }, [showAuthenticatedApp]);

  // `profileComplete` é persistido: quem já foi verificado não paga splash de
  // novo. Só fica indeterminado na primeira abertura depois desta versão.
  const checkingProfile = isAuthenticated && profileComplete === null;

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || profileComplete !== null) return;
    let active = true;
    void profileService
      .getMe()
      .then((profile) => {
        if (active) setProfileComplete(isProfileComplete(profile));
      })
      .catch(() => {
        // Offline ou servidor fora NÃO é motivo para mandar alguém refazer o
        // onboarding — nem para deixar o app preso num splash eterno.
        if (active) setProfileComplete(true);
      });
    return () => {
      active = false;
    };
  }, [hasHydrated, isAuthenticated, profileComplete, setProfileComplete]);

  // Retomada pós-boot: se uma geração de dieta ficou no meio (app fechado),
  // religa o polling — sem isso a dieta ficava parcial para sempre.
  useEffect(() => {
    if (!hasHydrated || !isAuthenticated) return;
    void (async () => {
      // pending/running → religa o polling; failed (último job recuperável)
      // → só mostra a falha com "Tentar novamente", sem polling.
      const job = await dietService.getActiveJob();
      if (job) void useCoachStore.getState().resumeDietJob(job);
    })();
  }, [hasHydrated, isAuthenticated]);

  // Push (B3): sincroniza token se o usuário JÁ concedeu permissão (nunca pede
  // permissão na abertura) e envia /push/devices/seen ao voltar para primeiro plano.
  useEffect(() => {
    if (!showAuthenticatedApp || !currentUserId) {
      pushService.dismissPermissionPrompt();
      return;
    }
    pushService.registerCurrentDevice().catch(() => {});
    let lastState = AppState.currentState;
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasBackground = lastState === 'background' || lastState === 'inactive';
      lastState = nextState;
      if (wasBackground && nextState === 'active') {
        pushService.reportForegroundSeen().catch(() => {});
      }
    });
    return () => {
      subscription.remove();
    };
  }, [showAuthenticatedApp, currentUserId]);

  const showingInvite = Boolean(pendingInvite && !inviteAuthRequested && hasHydrated);

  // Web sem sessão com cupom de um link: a landing vem antes do cadastro; o
  // convite de admin tem prioridade e "Continuar no navegador" mantém o cupom.
  const landingCandidate = Boolean(
    Platform.OS === 'web' &&
      !isAuthenticated &&
      hasHydrated &&
      referralHydrated &&
      pendingReferralCode &&
      !showingInvite,
  );

  // A config decide a landing, mas sem trocar a tela debaixo de quem já começou
  // o cadastro: enquanto ela não chega, uma tela neutra (não o Welcome) por no
  // máximo REFERRAL_LANDING_WAIT_MS. Ligada a tempo → landing; desligada, falha
  // ou demora → fluxo normal, e a landing não aparece mais nesta sessão.
  useEffect(() => {
    if (!landingCandidate || landingDecision !== null) return;
    let active = true;
    const timer = setTimeout(() => {
      if (active) setLandingDecision('skip');
    }, REFERRAL_LANDING_WAIT_MS);
    void loadReferralsEnabled().then((enabled) => {
      if (!active) return;
      clearTimeout(timer);
      setLandingDecision(enabled ? 'show' : 'skip');
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [landingCandidate, landingDecision]);

  const waitingLandingDecision = landingCandidate && landingDecision === null;
  const showingReferralLanding =
    landingCandidate && landingDecision === 'show' && !landingDismissed;

  // Push (B4): navega para o destino da notificação somente depois de a
  // navegação autenticada estar pronta e registra POST /push/opened.
  useEffect(() => {
    if (
      !pendingPushTap ||
      !showAuthenticatedApp ||
      showingInvite ||
      !navReady ||
      !navigationRef.isReady()
    ) {
      return;
    }
    const tap = pendingPushTap;
    setPendingPushTap(null);
    const { route, sendId } = tap;
    if (route.name === 'Referral') {
      // Push antigo com a funcionalidade já desligada abriria uma tela de erro:
      // confere a chave (cache da sessão) e, desligada ou sem resposta, ignora a
      // rota — o app fica onde abriu.
      void loadReferralsEnabled().then((enabled) => {
        // A sessão pode ter acabado durante a checagem: só navega no app logado.
        const auth = useAuthStore.getState();
        const stillInApp = auth.isAuthenticated && auth.profileComplete === true;
        if (enabled && stillInApp && navigationRef.isReady()) navigationRef.navigate('Referral');
      });
    } else if (route.name === 'Evolution') {
      navigationRef.navigate('Evolution');
    } else if (route.name === 'Scanner') {
      navigationRef.navigate('Scanner', route.params);
    } else {
      navigationRef.navigate('App', route.params);
    }
    if (sendId) {
      pushService.reportNotificationOpened(sendId).catch(() => {});
    }
  }, [pendingPushTap, showAuthenticatedApp, showingInvite, navReady, navigationRef]);

  // Espera o persist reidratar a sessão antes de decidir a navegação —
  // senão o usuário logado vê a tela de login piscar a cada abertura.
  if ((!hasHydrated || checkingProfile || !webLinkRead) && !isAppPreviewEnabled()) {
    return (
      <View style={splashStyles.container}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  if (waitingLandingDecision) {
    return (
      <View style={splashStyles.container}>
        <ActivityIndicator size="large" accessibilityLabel="Carregando" />
      </View>
    );
  }

  if (showingInvite && pendingInvite) {
    return (
      <InviteScreen
        token={pendingInvite}
        onAuthenticate={() => setInviteAuthRequested(true)}
        onDone={() => {
          useInviteStore.getState().setToken(null);
          if (Platform.OS === 'web' && typeof window !== 'undefined')
            window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  if (showingReferralLanding && pendingReferralCode) {
    return (
      <ReferralLandingScreen
        code={pendingReferralCode}
        onContinue={() => setLandingDismissed(true)}
      />
    );
  }

  return (
    <NavigationContainer
      ref={navigationRef}
      onReady={() => setNavReady(true)}
      linking={linking}
    >
      {showAuthenticatedApp ? (
        <RootStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
          <RootStack.Screen name="App" component={BrandTabNavigator} />
          <RootStack.Screen
            name="Credits"
            component={CreditsScreen}
            options={{ headerShown: true, title: 'Meus créditos' }}
          />
          <RootStack.Screen
            name="BuyCredits"
            component={BuyCreditsScreen}
            // Modal: o scanner também é modal; como tela comum, a compra abria
            // escondida atrás dele ("Comprar créditos não faz nada").
            options={({ navigation }) => ({
              headerShown: true,
              title: 'Comprar créditos',
              presentation: 'modal',
              headerLeft: () => null,
              headerRight: () => <HeaderCloseButton onPress={() => navigation.goBack()} />,
            })}
          />
          <RootStack.Screen
            name="Admin"
            component={AdminScreen}
            options={{ headerShown: true, title: 'Administração' }}
          />
          <RootStack.Screen
            name="Referral"
            component={ReferralScreen}
            options={{ headerShown: true, title: 'Indique e ganhe' }}
          />
          <RootStack.Screen
            name="ProfileGoals"
            component={ProfileGoalsScreen}
            options={{ headerShown: true, title: 'Metas e objetivos' }}
          />
          <RootStack.Screen
            name="ProfileCoachPersonality"
            component={ProfileCoachPersonalityScreen}
            options={{ headerShown: true, title: 'Personalidade do Coach' }}
          />
          <RootStack.Screen
            name="ProfileNotifications"
            component={ProfileNotificationsScreen}
            options={{ headerShown: true, title: 'Notificações' }}
          />
          <RootStack.Screen
            name="ProfileEdit"
            component={ProfileEditScreen}
            options={{ headerShown: true, title: 'Editar perfil' }}
          />
          <RootStack.Screen
            name="Evolution"
            component={EvolutionScreen}
            options={{ headerShown: true, title: 'Evolução' }}
          />
          <RootStack.Screen
            name="Scanner"
            component={ScannerNavigator}
            options={{ presentation: 'modal', headerShown: false }}
          />
        </RootStack.Navigator>
      ) : (
        <AuthNavigator startAtProfileSetup={isAuthenticated && profileComplete === false} />
      )}
      {showAuthenticatedApp ? <PushPermissionSheet /> : null}
    </NavigationContainer>
  );
}

const splashStyles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
