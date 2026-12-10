import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { RootNavigator } from './RootNavigator';
import { useAuthStore } from '@features/auth/store';
import { useInviteStore } from '@features/invites/store';
import api from '@shared/services/api';
import { resetPushRuntimeState } from '@shared/services/push.service';
import { resetReferralsEnabledCache } from '@features/referrals/useReferralsEnabled';

jest.mock('@shared/services/api', () => ({
  __esModule: true,
  default: {
    post: jest.fn().mockResolvedValue({ status: 204, data: undefined }),
    delete: jest.fn().mockResolvedValue({ status: 204, data: undefined }),
    get: jest.fn().mockResolvedValue({ status: 200, data: null }),
  },
}));

jest.mock('@shared/services/diet.service', () => ({
  dietService: { getActiveJob: jest.fn().mockResolvedValue(null) },
}));

jest.mock('@shared/services/profile.service', () => ({
  ...jest.requireActual('@shared/services/profile.service'),
  profileService: { getMe: jest.fn() },
}));

jest.mock('./BrandTabNavigator', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return {
    BrandTabNavigator: ({ route }: { route?: { params?: { screen?: string } } }) =>
      ReactMod.createElement(Text, { testID: 'active-route' }, `App:${route?.params?.screen ?? 'Dashboard'}`),
  };
});

jest.mock('./ScannerNavigator', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return {
    ScannerNavigator: ({ route }: { route?: { params?: { screen?: string } } }) =>
      ReactMod.createElement(Text, { testID: 'active-route' }, `Scanner:${route?.params?.screen ?? 'Capture'}`),
    GuestScannerNavigator: () => ReactMod.createElement(Text, null, 'GuestScanner'),
  };
});

jest.mock('@features/evolution/screens/EvolutionScreen', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return {
    EvolutionScreen: () => ReactMod.createElement(Text, { testID: 'active-route' }, 'Evolution'),
  };
});

jest.mock('@features/referrals/screens/ReferralScreen', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return {
    ReferralScreen: () => ReactMod.createElement(Text, { testID: 'active-route' }, 'Referral'),
  };
});

jest.mock('@features/auth/screens/WelcomeScreen', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  return { WelcomeScreen: () => ReactMod.createElement(Text, null, 'Welcome route') };
});

const fixturesDir = path.resolve(
  __dirname,
  '../../../docs/superpowers/specs/fixtures/push-contract',
);
const payloadsFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'notification-payloads.json'), 'utf8'),
) as {
  android_channel_id: string;
  known: Array<{
    data: { kind: string; send_id: string; step: number; deep_link: string };
    route: { name: string; params?: { screen: string } };
  }>;
  ignored: Array<{ data: Record<string, unknown> }>;
};

const apiMock = api as unknown as { post: jest.Mock; get: jest.Mock };
const notificationsMock = Notifications as unknown as {
  getPermissionsAsync: jest.Mock;
  __emitResponse: (response: unknown) => void;
  __setLastResponse: (response: unknown) => void;
  __reset: () => void;
};
const globalWithExpo = globalThis as unknown as {
  expo?: { modules?: Record<string, unknown> };
};

function expectedRouteMarker(route: { name: string; params?: { screen: string } }): string {
  return route.params?.screen ? `${route.name}:${route.params.screen}` : route.name;
}

function makeResponse(data: Record<string, unknown>) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      request: {
        identifier: String(data.send_id ?? 'notif-1'),
        content: { data },
      },
    },
  };
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  notificationsMock.__reset();
  resetPushRuntimeState();
  globalWithExpo.expo = {
    modules: {
      ExpoNotificationPermissionsModule: {
        getPermissionsAsync: jest.fn().mockResolvedValue({ granted: false, status: 'undetermined' }),
      },
      ExpoPushTokenManager: { getDevicePushTokenAsync: jest.fn() },
    },
  };
  useInviteStore.setState({ token: null, hydrated: true });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  apiMock.post.mockResolvedValue({ status: 204, data: undefined });
  apiMock.get.mockResolvedValue({ status: 200, data: null });
  resetReferralsEnabledCache();
});

afterEach(() => {
  delete globalWithExpo.expo;
  notificationsMock.__reset();
  resetPushRuntimeState();
  jest.restoreAllMocks();
});

describe('RootNavigator — toque na notificação (B4)', () => {
  describe('com o app aberto', () => {
    it.each(payloadsFixture.known)(
      'passo $data.step ($data.deep_link): navega para $route.name e chama POST /push/opened',
      async ({ data, route }) => {
        useAuthStore.setState({
          isAuthenticated: true,
          user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
          hasHydrated: true,
          profileComplete: true,
          sessionGeneration: 1,
        });

        const screen = render(<RootNavigator />);
        expect(await screen.findByText('App:Dashboard')).toBeTruthy();

        act(() => {
          notificationsMock.__emitResponse(makeResponse(data));
        });

        expect(await screen.findByText(expectedRouteMarker(route))).toBeTruthy();
        await waitFor(() => {
          expect(apiMock.post).toHaveBeenCalledWith(
            '/push/opened',
            { send_id: data.send_id },
            expect.objectContaining({ caloriaOwner: { userId: 'u1', generation: 1 } }),
          );
        });
      },
    );

    it.each(payloadsFixture.ignored)(
      'ignora payload inválido %o sem navegar nem chamar /push/opened',
      async ({ data }) => {
        useAuthStore.setState({
          isAuthenticated: true,
          user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
          hasHydrated: true,
          profileComplete: true,
          sessionGeneration: 1,
        });

        const screen = render(<RootNavigator />);
        expect(await screen.findByText('App:Dashboard')).toBeTruthy();

        act(() => {
          notificationsMock.__emitResponse(makeResponse(data));
        });

        await act(async () => {
          await Promise.resolve();
        });

        expect(screen.getByText('App:Dashboard')).toBeTruthy();
        expect(apiMock.post).not.toHaveBeenCalledWith('/push/opened', expect.anything(), expect.anything());
      },
    );
  });

  describe('com o app fechado (cold start)', () => {
    it.each(payloadsFixture.known)(
      'passo $data.step ($data.deep_link): espera a navegação montar, navega para $route.name e chama POST /push/opened',
      async ({ data, route }) => {
        notificationsMock.__setLastResponse(makeResponse(data));
        useAuthStore.setState({
          isAuthenticated: false,
          user: null,
          hasHydrated: false,
          profileComplete: null,
          sessionGeneration: 1,
        });

        const screen = render(<RootNavigator />);

        // Enquanto ainda está no splash (não hidratado), não chama /push/opened.
        await act(async () => {
          await Promise.resolve();
        });
        expect(apiMock.post).not.toHaveBeenCalled();

        // Sessão hidrata e monta a navegação autenticada.
        act(() => {
          useAuthStore.setState({
            isAuthenticated: true,
            user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
            hasHydrated: true,
            profileComplete: true,
            sessionGeneration: 2,
          });
        });

        expect(await screen.findByText(expectedRouteMarker(route))).toBeTruthy();
        await waitFor(() => {
          expect(apiMock.post).toHaveBeenCalledWith(
            '/push/opened',
            { send_id: data.send_id },
            expect.objectContaining({ caloriaOwner: { userId: 'u1', generation: 2 } }),
          );
        });
      },
    );

    it.each(payloadsFixture.ignored)(
      'ignora payload desconhecido %o no cold start sem navegar nem chamar /push/opened',
      async ({ data }) => {
        notificationsMock.__setLastResponse(makeResponse(data));
        useAuthStore.setState({
          isAuthenticated: false,
          user: null,
          hasHydrated: false,
          profileComplete: null,
          sessionGeneration: 1,
        });

        const screen = render(<RootNavigator />);

        act(() => {
          useAuthStore.setState({
            isAuthenticated: true,
            user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
            hasHydrated: true,
            profileComplete: true,
            sessionGeneration: 2,
          });
        });

        expect(await screen.findByText('App:Dashboard')).toBeTruthy();
        await act(async () => {
          await Promise.resolve();
        });
        expect(apiMock.post).not.toHaveBeenCalledWith('/push/opened', expect.anything(), expect.anything());
      },
    );
  });

  describe('toque em notificação de indicação (referral_reward)', () => {
    const signIn = () =>
      useAuthStore.setState({
        isAuthenticated: true,
        user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
        hasHydrated: true,
        profileComplete: true,
        sessionGeneration: 1,
      });
    const config = (enabled: boolean | 'offline') =>
      apiMock.get.mockImplementation(async (url: string) => {
        if (url === '/referrals/config') {
          if (enabled === 'offline') throw new Error('Network Error');
          return { status: 200, data: { enabled, rewardCredits: 15 } };
        }
        return { status: 200, data: null };
      });

    it('com Indique e ganhe ligado, abre a tela de indicação', async () => {
      config(true);
      signIn();
      const screen = render(<RootNavigator />);
      expect(await screen.findByText('App:Dashboard')).toBeTruthy();
      act(() => {
        notificationsMock.__emitResponse(makeResponse({ type: 'referral_reward' }));
      });
      expect(await screen.findByText('Referral')).toBeTruthy();
    });

    it.each([
      ['desligado', false as const],
      ['config indisponível', 'offline' as const],
    ])('com Indique e ganhe %s (push antigo), ignora a rota e fica no início', async (_label, enabled) => {
      config(enabled);
      signIn();
      const screen = render(<RootNavigator />);
      expect(await screen.findByText('App:Dashboard')).toBeTruthy();
      act(() => {
        notificationsMock.__emitResponse(makeResponse({ type: 'referral_reward' }));
      });
      await act(async () => {
        await Promise.resolve();
      });
      await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/referrals/config'));
      await act(async () => {});
      expect(screen.queryByText('Referral')).toBeNull();
      expect(screen.getByText('App:Dashboard')).toBeTruthy();
    });
  });

  describe('reativação do aparelho a cada abertura', () => {
    it('chama POST /push/devices a cada abertura quando a permissão já está concedida, sem abrir diálogo do sistema', async () => {
      const requestPermissionsAsync = jest.fn();
      globalWithExpo.expo = {
        modules: {
          ExpoNotificationPermissionsModule: {
            getPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
            requestPermissionsAsync,
          },
          ExpoPushTokenManager: { getDevicePushTokenAsync: jest.fn() },
          ExponentConstants: { nativeAppVersion: '1.0.2' },
        },
      };

      useAuthStore.setState({
        isAuthenticated: true,
        user: { id: 'u1', name: 'Ana', email: 'ana@example.test' },
        hasHydrated: true,
        profileComplete: true,
        sessionGeneration: 1,
      });

      // 1ª abertura
      const firstLaunch = render(<RootNavigator />);
      await waitFor(() => {
        expect(apiMock.post).toHaveBeenCalledWith(
          '/push/devices',
          expect.objectContaining({ token: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' }),
          expect.objectContaining({ caloriaOwner: { userId: 'u1', generation: 1 } }),
        );
      });
      firstLaunch.unmount();

      // 2ª abertura (processo novo, AsyncStorage mantido)
      resetPushRuntimeState();
      apiMock.post.mockClear();

      const secondLaunch = render(<RootNavigator />);
      await waitFor(() => {
        expect(apiMock.post).toHaveBeenCalledWith(
          '/push/devices',
          expect.objectContaining({ token: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' }),
          expect.objectContaining({ caloriaOwner: { userId: 'u1', generation: 1 } }),
        );
      });
      expect(requestPermissionsAsync).not.toHaveBeenCalled();
      secondLaunch.unmount();
    });
  });
});
