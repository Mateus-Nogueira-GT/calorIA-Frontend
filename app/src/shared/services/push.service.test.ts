import fs from 'node:fs';
import path from 'node:path';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { useAuthStore } from '@features/auth/store';
import api from './api';
import {
  PUSH_PROMPT_POLICY,
  parseNotificationTap,
  pushService,
  resetPushRuntimeState,
  usePushPromptStore,
} from './push.service';

jest.mock('./api', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    delete: jest.fn(),
  },
}));

const fixturesDir = path.resolve(
  __dirname,
  '../../../../docs/superpowers/specs/fixtures/push-contract',
);
const registerFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'device-register.request.json'), 'utf8'),
) as { token: string; platform: 'ios' | 'android'; timezone: string; app_version: string };
const invalidTokenFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'device-register.invalid-token.json'), 'utf8'),
) as {
  request: { token: string; platform: 'ios' | 'android'; timezone: string; app_version: string };
  status: number;
  response: { error: string; message: string };
};
const seenFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'device-seen.request.json'), 'utf8'),
) as { token: string; timezone: string };
const deleteFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'device-delete.json'), 'utf8'),
) as { method: string; path: string; status: number };
const openedFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'opened.request.json'), 'utf8'),
) as { send_id: string };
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

const apiMock = api as unknown as { post: jest.Mock; delete: jest.Mock };
const notificationsMock = Notifications as unknown as {
  getPermissionsAsync: jest.Mock;
  requestPermissionsAsync: jest.Mock;
  getExpoPushTokenAsync: jest.Mock;
  setNotificationChannelAsync: jest.Mock;
};
const globalWithExpo = globalThis as unknown as {
  expo?: { modules?: Record<string, unknown> };
};

const originalPlatformOS = Platform.OS;
const originalDateTimeFormat = Intl.DateTimeFormat;

function setPlatform(os: 'ios' | 'android') {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
}

function setTimezone(tz: string) {
  (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = jest.fn(() => ({
    resolvedOptions: () => ({ timeZone: tz }),
  }));
}

function installNativeNotifications(appVersion = registerFixture.app_version) {
  globalWithExpo.expo = {
    modules: {
      ExpoNotificationPermissionsModule: {
        getPermissionsAsync: notificationsMock.getPermissionsAsync,
        requestPermissionsAsync: notificationsMock.requestPermissionsAsync,
      },
      ExpoPushTokenManager: {
        getDevicePushTokenAsync: jest.fn(),
      },
      ExponentConstants: {
        nativeAppVersion: appVersion,
      },
    },
  };
}

function loginAs(id: string, generation = 1) {
  useAuthStore.setState({
    token: `jwt-${id}`,
    user: { id, name: `User ${id}`, email: `${id}@example.test` },
    isAuthenticated: true,
    sessionGeneration: generation,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  jest.clearAllMocks();
  apiMock.post.mockReset();
  apiMock.delete.mockReset();
  await AsyncStorage.clear();
  resetPushRuntimeState();
  setPlatform(registerFixture.platform);
  setTimezone(registerFixture.timezone);
  installNativeNotifications(registerFixture.app_version);
  loginAs('user-1', 1);

  notificationsMock.getPermissionsAsync.mockResolvedValue({
    granted: false,
    status: 'undetermined',
    canAskAgain: true,
  });
  notificationsMock.requestPermissionsAsync.mockResolvedValue({
    granted: true,
    status: 'granted',
    canAskAgain: true,
  });
  notificationsMock.getExpoPushTokenAsync.mockResolvedValue({
    type: 'expo',
    data: registerFixture.token,
  });
  apiMock.post.mockResolvedValue({ status: 204, data: undefined });
  apiMock.delete.mockResolvedValue({ status: 204, data: undefined });
});

afterEach(() => {
  delete globalWithExpo.expo;
  Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
  (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = originalDateTimeFormat;
  resetPushRuntimeState();
});

describe('pushService — folha própria de permissão e anti-flood (B3)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);

  it('abre a folha própria depois do primeiro registro salvo SEM abrir o diálogo do sistema', async () => {
    const opened = await pushService.onRecordSaved(T0);

    expect(opened).toBe(true);
    expect(usePushPromptStore.getState().visible).toBe(true);
    expect(notificationsMock.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('respeita o intervalo de 14 dias e o limite máximo de +2 reapresentações (3 exibições no total)', async () => {
    // 1ª apresentação
    expect(await pushService.onRecordSaved(T0)).toBe(true);
    pushService.dismissPermissionPrompt();
    expect(usePushPromptStore.getState().visible).toBe(false);

    // Antes de 14 dias: não reapresenta
    expect(await pushService.onRecordSaved(T0 + 13 * DAY_MS)).toBe(false);
    expect(usePushPromptStore.getState().visible).toBe(false);

    // Exatamente 14 dias depois: 1ª reapresentação (+1)
    const T1 = T0 + PUSH_PROMPT_POLICY.repromptIntervalMs;
    expect(await pushService.onRecordSaved(T1)).toBe(true);
    pushService.dismissPermissionPrompt();

    // Antes de mais 14 dias: não reapresenta
    expect(await pushService.onRecordSaved(T1 + 7 * DAY_MS)).toBe(false);

    // 14 dias após a 1ª reapresentação: 2ª reapresentação (+2, última)
    const T2 = T1 + PUSH_PROMPT_POLICY.repromptIntervalMs;
    expect(await pushService.onRecordSaved(T2)).toBe(true);
    pushService.dismissPermissionPrompt();

    // Além do limite: nunca mais reapresenta, mesmo meses depois
    expect(await pushService.onRecordSaved(T2 + PUSH_PROMPT_POLICY.repromptIntervalMs)).toBe(false);
    expect(await pushService.onRecordSaved(T2 + 90 * DAY_MS)).toBe(false);
    expect(usePushPromptStore.getState().visible).toBe(false);
    expect(notificationsMock.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('"Sim" abre a permissão do sistema e, com permissão concedida, faz POST /push/devices com o fuso IANA', async () => {
    await pushService.onRecordSaved(T0);
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });

    const registered = await pushService.acceptPermissionPrompt();

    expect(registered).toBe(true);
    expect(usePushPromptStore.getState().visible).toBe(false);
    expect(notificationsMock.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(notificationsMock.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
    expect(apiMock.post).toHaveBeenCalledWith(
      '/push/devices',
      registerFixture,
      expect.objectContaining({ caloriaOwner: { userId: 'user-1', generation: 1 } }),
    );
  });

  it('no Android, cria o canal lembretes antes de pedir permissão do sistema', async () => {
    setPlatform('android');
    await pushService.onRecordSaved(T0);
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });

    await pushService.acceptPermissionPrompt();

    expect(notificationsMock.setNotificationChannelAsync).toHaveBeenCalledWith(
      'lembretes',
      expect.objectContaining({ name: 'Lembretes' }),
    );
  });

  it('não abre a folha nem pede permissão quando o módulo nativo não está no binário', async () => {
    delete globalWithExpo.expo;

    expect(await pushService.onRecordSaved(T0)).toBe(false);
    expect(usePushPromptStore.getState().visible).toBe(false);
    expect(notificationsMock.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('pushService — deduplicação, seen, logout e isolamento de sessão (B3)', () => {
  it('não registra o token mais de uma vez quando nada mudou, e registra novamente se mudar', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });

    expect(await pushService.registerCurrentDevice()).toBe(true);
    expect(await pushService.registerCurrentDevice()).toBe(false);
    expect(apiMock.post).toHaveBeenCalledTimes(1);

    // Mudou o fuso -> registra novamente
    setTimezone(seenFixture.timezone);
    expect(await pushService.registerCurrentDevice()).toBe(true);
    expect(apiMock.post).toHaveBeenCalledTimes(2);
    expect(apiMock.post).toHaveBeenLastCalledWith(
      '/push/devices',
      { ...registerFixture, timezone: seenFixture.timezone },
      expect.any(Object),
    );
  });

  it('a cada nova abertura do app com permissão concedida, chama POST /push/devices mesmo com os mesmos dados persistidos (reativa aparelho desativado pelo Expo)', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });

    // 1ª abertura: registra e persiste no AsyncStorage
    expect(await pushService.registerCurrentDevice()).toBe(true);
    expect(apiMock.post).toHaveBeenCalledTimes(1);

    // Simula fechar e abrir o app novamente: memória zerada, AsyncStorage preservado
    resetPushRuntimeState();
    apiMock.post.mockClear();

    // 2ª abertura: mesmos token/fuso/versão/conta -> DEVE chamar POST /push/devices de novo
    expect(await pushService.registerCurrentDevice()).toBe(true);
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    expect(apiMock.post).toHaveBeenCalledWith(
      '/push/devices',
      registerFixture,
      expect.objectContaining({ caloriaOwner: { userId: 'user-1', generation: 1 } }),
    );

    // Dentro da mesma 2ª abertura sem mudança: não repete
    expect(await pushService.registerCurrentDevice()).toBe(false);
    expect(apiMock.post).toHaveBeenCalledTimes(1);
  });

  it('se a abertura falhou offline, voltar ao primeiro plano registra o aparelho e o logout ainda remove o token persistido', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });

    // Abertura anterior salvou o token no AsyncStorage
    await pushService.registerCurrentDevice();
    resetPushRuntimeState();
    apiMock.post.mockClear();

    // Nova abertura offline: POST /push/devices falha
    apiMock.post.mockRejectedValueOnce(new Error('offline'));
    expect(await pushService.registerCurrentDevice()).toBe(false);

    // Voltar para primeiro plano com rede: reenvia POST /push/devices para reativar
    apiMock.post.mockResolvedValueOnce({ status: 204, data: undefined });
    expect(await pushService.reportForegroundSeen()).toBe(true);
    expect(apiMock.post).toHaveBeenLastCalledWith(
      '/push/devices',
      registerFixture,
      expect.objectContaining({ caloriaOwner: { userId: 'user-1', generation: 1 } }),
    );

    // Mesmo se a abertura seguinte falhar offline, logout ainda conhece o token persistido
    resetPushRuntimeState();
    expect(await pushService.unregisterOnLogout()).toBe(true);
    expect(apiMock.delete).toHaveBeenCalledWith(deleteFixture.path);
  });

  it('lida com 422 INVALID_PUSH_TOKEN sem lançar erro nem gravar o token rejeitado', async () => {
    setPlatform(invalidTokenFixture.request.platform);
    setTimezone(invalidTokenFixture.request.timezone);
    installNativeNotifications(invalidTokenFixture.request.app_version);
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    notificationsMock.getExpoPushTokenAsync.mockResolvedValue({
      type: 'expo',
      data: invalidTokenFixture.request.token,
    });
    apiMock.post.mockRejectedValueOnce({
      response: { status: invalidTokenFixture.status, data: invalidTokenFixture.response },
    });

    await expect(pushService.registerCurrentDevice()).resolves.toBe(false);
    expect(apiMock.post).toHaveBeenCalledWith(
      '/push/devices',
      invalidTokenFixture.request,
      expect.any(Object),
    );
  });

  it('ao voltar para o primeiro plano, chama POST /push/devices/seen com token e fuso IANA', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    await pushService.registerCurrentDevice();
    apiMock.post.mockClear();

    setTimezone(seenFixture.timezone);
    const sent = await pushService.reportForegroundSeen();

    expect(sent).toBe(true);
    expect(apiMock.post).toHaveBeenCalledWith(
      '/push/devices/seen',
      seenFixture,
      expect.objectContaining({ caloriaOwner: { userId: 'user-1', generation: 1 } }),
    );
  });

  it('no logout, chama DELETE /push/devices/:token com o token codificado na URL', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    await pushService.registerCurrentDevice();

    const deleted = await pushService.unregisterOnLogout();

    expect(deleted).toBe(true);
    expect(apiMock.delete).toHaveBeenCalledWith(deleteFixture.path);
  });

  it('na troca de conta durante getExpoPushTokenAsync, usa captureSessionOwner e nunca registra na conta errada', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    const pendingToken = deferred<{ type: 'expo'; data: string }>();
    notificationsMock.getExpoPushTokenAsync.mockReturnValueOnce(pendingToken.promise);

    // Conta A inicia o registro
    const registration = pushService.registerCurrentDevice();
    await Promise.resolve();
    await Promise.resolve();

    // Antes do token voltar, usuário troca para Conta B
    loginAs('user-2', 2);

    pendingToken.resolve({ type: 'expo', data: registerFixture.token });
    await expect(registration).resolves.toBe(false);

    // Nunca chamou POST /push/devices para o request da Conta A
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('na troca de conta durante o diálogo do sistema, não registra o token na conta nova', async () => {
    const pendingPerm = deferred<{ granted: boolean; status: string }>();
    notificationsMock.requestPermissionsAsync.mockReturnValueOnce(pendingPerm.promise);

    await pushService.onRecordSaved(Date.UTC(2026, 10, 1, 12, 0, 0));
    const accepting = pushService.acceptPermissionPrompt();
    await Promise.resolve();

    // Troca de conta antes de o usuário responder ao diálogo do SO
    loginAs('user-2', 2);
    pendingPerm.resolve({ granted: true, status: 'granted' });

    await expect(accepting).resolves.toBe(false);
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});

describe('pushService — parseNotificationTap e POST /push/opened (B4)', () => {
  it.each(payloadsFixture.known)(
    'mapeia passo $data.step ($data.deep_link) para a rota exata do contrato',
    ({ data, route }) => {
      expect(parseNotificationTap(data)).toEqual({
        sendId: data.send_id,
        route,
      });
    },
  );

  it('push de recompensa de indicação abre a rota Referral', () => {
    expect(parseNotificationTap({ type: 'referral_reward' })).toEqual({
      sendId: null,
      route: { name: 'Referral' },
    });
  });

  it.each(payloadsFixture.ignored)('ignora payload desconhecido %o', ({ data }) => {
    expect(parseNotificationTap(data)).toBeNull();
  });

  it('reportNotificationOpened envia POST /push/opened com send_id e deduplica o mesmo toque', async () => {
    expect(await pushService.reportNotificationOpened(openedFixture.send_id)).toBe(true);
    expect(await pushService.reportNotificationOpened(openedFixture.send_id)).toBe(false);

    expect(apiMock.post).toHaveBeenCalledTimes(1);
    expect(apiMock.post).toHaveBeenCalledWith(
      '/push/opened',
      openedFixture,
      expect.objectContaining({ caloriaOwner: { userId: 'user-1', generation: 1 } }),
    );
  });
});
