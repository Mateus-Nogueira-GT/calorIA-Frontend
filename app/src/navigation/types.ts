import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';

// Auth Stack
export type AuthStackParamList = {
  Welcome: undefined;
  Register: undefined;
  Login: undefined;
  ForgotPassword: undefined;
  /** Aberta pelo link do email de recuperação (web). */
  ResetPassword: undefined;
  ProfileSetup: undefined;
  /** Scanner sem conta (App Store 5.1.1(v)); salvar no diário leva ao Register. */
  GuestScanner: NavigatorScreenParams<ScannerStackParamList> | undefined;
};

// Community Stack
export type CommunityStackParamList = {
  Feed: undefined;
  CreatePost: undefined;
  PostComments: { postId: string };
  Challenges: undefined;
  CreateChallenge: undefined;
  ChallengeLeaderboard: { challengeId?: string; code?: string };
  Notifications: undefined;
  Friends: { initialTab?: 'friends' | 'requests' | 'search' } | undefined;
};

// Tab Navigator
export type TabParamList = {
  Dashboard: undefined;
  FoodLog: undefined;
  CameraAction: undefined;
  Coach: undefined;
  Community: NavigatorScreenParams<CommunityStackParamList>;
  Profile: undefined;
};

// Scanner Stack
export type ScannerStackParamList = {
  Capture: undefined;
  Analyzing: { image: string };
  ScanResult: undefined;
};

// Root Stack
export type RootStackParamList = {
  Auth: undefined;
  Credits: undefined;
  /** Recarga de créditos pelo Asaas (spec 2026-11-12). */
  BuyCredits: undefined;
  Admin: undefined;
  /** Cupom de indicação (só existe com a função ligada no servidor). */
  Referral: undefined;
  App: NavigatorScreenParams<TabParamList> | undefined;
  ProfileGoals: undefined;
  ProfileCoachPersonality: undefined;
  ProfileNotifications: undefined;
  ProfileEdit: undefined;
  /** Saiu da tab bar (7 abas truncavam em telas pequenas) — acessada pelo Perfil. */
  Evolution: undefined;
  // `| undefined`: navigate('Scanner') sem params é válido (abre a rota inicial).
  Scanner: NavigatorScreenParams<ScannerStackParamList> | undefined;
};

// Screen props helpers
export type AuthStackScreenProps<T extends keyof AuthStackParamList> = NativeStackScreenProps<
  AuthStackParamList,
  T
>;

export type TabScreenProps<T extends keyof TabParamList> = CompositeScreenProps<
  BottomTabScreenProps<TabParamList, T>,
  NativeStackScreenProps<RootStackParamList>
>;

export type RootStackScreenProps<T extends keyof RootStackParamList> = NativeStackScreenProps<
  RootStackParamList,
  T
>;

export type ScannerStackScreenProps<T extends keyof ScannerStackParamList> = NativeStackScreenProps<
  ScannerStackParamList,
  T
>;

export type CommunityStackScreenProps<T extends keyof CommunityStackParamList> =
  CompositeScreenProps<
    NativeStackScreenProps<CommunityStackParamList, T>,
    TabScreenProps<'Community'>
  >;
