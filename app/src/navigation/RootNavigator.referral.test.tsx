import React from 'react';
import { Linking, Platform } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { RootNavigator } from './RootNavigator';
import { useAuthStore } from '@features/auth/store';
import { useInviteStore } from '@features/invites/store';
import { useReferralStore } from '@features/referrals/store';
import { resetReferralsEnabledCache } from '@features/referrals/useReferralsEnabled';
import { referralsService } from '@shared/services/referrals.service';

jest.mock('@features/auth/screens/WelcomeScreen', () => {
  const { Text } = jest.requireActual('react-native');
  return { WelcomeScreen: () => <Text>Welcome route</Text> };
});
jest.mock('@features/invites/screens/InviteScreen', () => {
  const { Text } = jest.requireActual('react-native');
  return { InviteScreen: () => <Text>invite screen</Text> };
});
jest.mock('@features/auth/screens/ProfileSetupScreen', () => {
  const { Text } = jest.requireActual('react-native');
  return { ProfileSetupScreen: () => <Text>Profile setup route</Text> };
});
jest.mock('./BrandTabNavigator', () => {
  const { Text } = jest.requireActual('react-native');
  return { BrandTabNavigator: () => <Text>Authenticated home route</Text> };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('@shared/services/diet.service', () => ({
  dietService: { getActiveJob: jest.fn().mockResolvedValue(null) },
}));
jest.mock('@shared/services/profile.service', () => ({
  ...jest.requireActual('@shared/services/profile.service'),
  profileService: { getMe: jest.fn() },
}));
jest.mock('@shared/services/referrals.service', () => ({
  ...jest.requireActual('@shared/services/referrals.service'),
  referralsService: { fetchConfig: jest.fn(), redeem: jest.fn() },
}));

const fetchConfig = referralsService.fetchConfig as jest.Mock;
let original: string;
beforeEach(() => {
  jest.clearAllMocks();
  resetReferralsEnabledCache();
  fetchConfig.mockResolvedValue({ enabled: true });
  original = Platform.OS;
  Platform.OS = 'web';
  useAuthStore.setState({ isAuthenticated: false, user: null, hasHydrated: true, profileComplete: null });
  useInviteStore.setState({ token: null, hydrated: true });
  useReferralStore.setState({ code: 'K7M2QX', hydrated: true });
  Object.defineProperty(global, 'window', {
    value: {
      location: { href: 'https://app.caloriaoficial.com.br/', search: '', pathname: '/', hash: '' },
      history: { replaceState: jest.fn() },
    },
    configurable: true,
  });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
});
afterEach(() => {
  delete (global as { window?: unknown }).window;
  Platform.OS = original as never;
  useReferralStore.setState({ code: null });
  jest.restoreAllMocks();
});

it('no web, sem sessão e com cupom, mostra a landing; continuar mantém o cupom', async () => {
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('Seu cupom: K7M2QX')).toBeTruthy();
  expect(screen.queryByText('Welcome route')).toBeNull();
  fireEvent.press(screen.getByText('Continuar no navegador'));
  expect(await screen.findByText('Welcome route')).toBeTruthy();
  expect(useReferralStore.getState().code).toBe('K7M2QX');
});

it('em plataforma nativa a landing nunca aparece', async () => {
  Platform.OS = 'ios';
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('Welcome route')).toBeTruthy();
  expect(screen.queryByText('Seu cupom: K7M2QX')).toBeNull();
});

it('sem cupom, não aparece', async () => {
  useReferralStore.setState({ code: null });
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('Welcome route')).toBeTruthy();
});

it('com a funcionalidade desligada, não aparece', async () => {
  fetchConfig.mockResolvedValue({ enabled: false });
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('Welcome route')).toBeTruthy();
  expect(screen.queryByText('Seu cupom: K7M2QX')).toBeNull();
});

it('autenticado, não aparece', async () => {
  act(() =>
    useAuthStore.setState({
      isAuthenticated: true,
      profileComplete: false,
      user: { id: 'a', name: 'Ana', email: 'a@e.test' },
    }),
  );
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('Profile setup route')).toBeTruthy();
  expect(screen.queryByText('Seu cupom: K7M2QX')).toBeNull();
});

it('convite de admin pendente vence a landing', async () => {
  useInviteStore.setState({ token: 'a'.repeat(43), hydrated: true });
  const screen = render(<RootNavigator />);
  expect(await screen.findByText('invite screen')).toBeTruthy();
  expect(screen.queryByText('Seu cupom: K7M2QX')).toBeNull();
});

it('só grava o cupom do link depois que o store do cupom reidratou', async () => {
  useReferralStore.setState({ code: null, hydrated: false });
  (global as unknown as { window: { location: { href: string } } }).window.location.href =
    'https://app.caloriaoficial.com.br/convite?c=K7MX3P';
  render(<RootNavigator />);
  await act(async () => {});
  expect(useReferralStore.getState().code).toBeNull();
  await act(async () => useReferralStore.setState({ hydrated: true }));
  expect(useReferralStore.getState().code).toBe('K7MX3P');
});
