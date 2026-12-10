import { Platform } from 'react-native';
import { create } from 'zustand';
import api from './api';
import { kvStorage } from './storage';
import {
  bindRequestToOwner,
  captureSessionOwner,
  isCurrentOwner,
  type SessionOwner,
} from './session-owner';
import {
  getDeviceTimezone,
  getExpoPushToken,
  getNativeAppVersion,
  getNotificationPermissionStatus,
  hasNativeNotificationsModule,
  requestSystemNotificationPermission,
} from './native-notifications';
import appConfig from '../../../app.json';

const EAS_PROJECT_ID = appConfig.extra.eas.projectId;
const DEVICE_STORAGE_KEY = 'caloria:push:device';
const promptStorageKey = (userId: string) => `caloria:push:prompt:${userId}`;

/**
 * Regras anti-flood da folha própria de permissão no app (spec §8.3):
 * - 1 apresentação após o primeiro registro salvo;
 * - no máximo +2 reapresentações (= 3 exibições no total);
 * - intervalo mínimo de 14 dias entre apresentações após recusa.
 */
export const PUSH_PROMPT_POLICY = {
  maxPromptCount: 3,
  repromptIntervalMs: 14 * 24 * 60 * 60 * 1000,
} as const;

interface PromptHistory {
  shownCount: number;
  lastPromptedAt: number | null;
  accepted: boolean;
}

interface RegisteredDeviceSnapshot {
  userId: string;
  token: string;
  platform: 'ios' | 'android';
  timezone: string;
  app_version: string;
}

interface PushPromptState {
  visible: boolean;
  owner: SessionOwner | null;
  show: (owner: SessionOwner) => void;
  dismiss: () => void;
}

export const usePushPromptStore = create<PushPromptState>((set) => ({
  visible: false,
  owner: null,
  show: (owner) => set({ visible: true, owner }),
  dismiss: () => set({ visible: false, owner: null }),
}));

export type PushRouteTarget =
  | { name: 'Scanner'; params: { screen: 'Capture' } }
  | { name: 'App'; params: { screen: 'Dashboard' | 'Coach' } }
  | { name: 'Evolution' }
  | { name: 'Referral' };

export interface ParsedNotificationTap {
  sendId: string | null;
  route: PushRouteTarget;
}

const REENGAGEMENT_DEEP_LINKS: Record<string, PushRouteTarget> = {
  scanner: { name: 'Scanner', params: { screen: 'Capture' } },
  diet_today: { name: 'App', params: { screen: 'Dashboard' } },
  evolution: { name: 'Evolution' },
  coach: { name: 'App', params: { screen: 'Coach' } },
  dashboard: { name: 'App', params: { screen: 'Dashboard' } },
};

/**
 * Converte o `data` da notificação no destino do app (contrato §7.2 e
 * `notification-payloads.json`). Ignora `kind` e `deep_link` desconhecidos.
 */
export function parseNotificationTap(data: unknown): ParsedNotificationTap | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.type === 'referral_reward') return { sendId: null, route: { name: 'Referral' } };
  if (record.kind !== 'reengagement') return null;
  if (typeof record.deep_link !== 'string') return null;
  const route = REENGAGEMENT_DEEP_LINKS[record.deep_link];
  if (!route) return null;
  const sendId =
    typeof record.send_id === 'string' && record.send_id.trim().length > 0
      ? record.send_id.trim()
      : null;
  return { sendId, route };
}

/**
 * Estado registrado NESTA abertura do app (apenas em memória).
 * Em toda abertura nova começa `null` para garantir que `POST /push/devices`
 * rode e reative aparelhos desativados pelo Expo (`disabled_at`), evitando
 * chamadas duplicadas apenas dentro da mesma abertura.
 */
let sessionRegisteredDevice: RegisteredDeviceSnapshot | null = null;
let registerInFlight: Promise<boolean> | null = null;
let registerInFlightOwner: SessionOwner | null = null;
const reportedOpenedSendIds = new Set<string>();

export function resetPushRuntimeState(): void {
  sessionRegisteredDevice = null;
  registerInFlight = null;
  registerInFlightOwner = null;
  reportedOpenedSendIds.clear();
  usePushPromptStore.setState({ visible: false, owner: null });
}

async function readPromptHistory(userId: string): Promise<PromptHistory> {
  try {
    const raw = await kvStorage.getItem(promptStorageKey(userId));
    if (!raw) return { shownCount: 0, lastPromptedAt: null, accepted: false };
    const parsed = JSON.parse(raw) as Partial<PromptHistory>;
    return {
      shownCount: typeof parsed.shownCount === 'number' ? parsed.shownCount : 0,
      lastPromptedAt: typeof parsed.lastPromptedAt === 'number' ? parsed.lastPromptedAt : null,
      accepted: parsed.accepted === true,
    };
  } catch {
    return { shownCount: 0, lastPromptedAt: null, accepted: false };
  }
}

async function writePromptHistory(userId: string, history: PromptHistory): Promise<void> {
  try {
    await kvStorage.setItem(promptStorageKey(userId), JSON.stringify(history));
  } catch {
    // Storage indisponível: evita quebrar o fluxo do registro.
  }
}

async function readPersistedDevice(): Promise<RegisteredDeviceSnapshot | null> {
  try {
    const raw = await kvStorage.getItem(DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RegisteredDeviceSnapshot>;
    if (
      typeof parsed.userId === 'string' &&
      typeof parsed.token === 'string' &&
      (parsed.platform === 'ios' || parsed.platform === 'android') &&
      typeof parsed.timezone === 'string' &&
      typeof parsed.app_version === 'string'
    ) {
      return parsed as RegisteredDeviceSnapshot;
    }
  } catch {
    // Storage corrompido: ignora e recria no próximo registro.
  }
  return null;
}

async function writeRegisteredDevice(snapshot: RegisteredDeviceSnapshot): Promise<void> {
  sessionRegisteredDevice = snapshot;
  try {
    await kvStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Segue em memória.
  }
}

async function clearRegisteredDevice(): Promise<void> {
  sessionRegisteredDevice = null;
  try {
    await kvStorage.removeItem(DEVICE_STORAGE_KEY);
  } catch {
    // Ignora falha de storage no logout.
  }
}

function isSameDeviceSnapshot(
  a: RegisteredDeviceSnapshot | null,
  b: RegisteredDeviceSnapshot,
): boolean {
  if (!a) return false;
  return (
    a.userId === b.userId &&
    a.token === b.token &&
    a.platform === b.platform &&
    a.timezone === b.timezone &&
    a.app_version === b.app_version
  );
}

function resolveNativePlatform(): 'ios' | 'android' | null {
  if (Platform.OS === 'ios') return 'ios';
  if (Platform.OS === 'android') return 'android';
  return null;
}

async function runRegisterCurrentDevice(owner: SessionOwner): Promise<boolean> {
  if (!owner.userId || !hasNativeNotificationsModule()) return false;
  const platform = resolveNativePlatform();
  if (!platform) return false;

  const status = await getNotificationPermissionStatus();
  if (!isCurrentOwner(owner) || status !== 'granted') return false;

  const token = await getExpoPushToken(EAS_PROJECT_ID);
  if (!isCurrentOwner(owner) || !token) return false;

  const nextSnapshot: RegisteredDeviceSnapshot = {
    userId: owner.userId,
    token,
    platform,
    timezone: getDeviceTimezone(),
    app_version: getNativeAppVersion(),
  };

  if (isSameDeviceSnapshot(sessionRegisteredDevice, nextSnapshot)) {
    return false;
  }

  const binding = bindRequestToOwner(owner);
  try {
    await api.post(
      '/push/devices',
      {
        token: nextSnapshot.token,
        platform: nextSnapshot.platform,
        timezone: nextSnapshot.timezone,
        app_version: nextSnapshot.app_version,
      },
      binding.config,
    );
    if (!isCurrentOwner(owner)) return false;
    await writeRegisteredDevice(nextSnapshot);
    return true;
  } catch {
    return false;
  } finally {
    binding.release();
  }
}

export const pushService = {
  /**
   * Chamado depois de um registro salvo (refeição no diário, refeição do plano
   * concluída ou peso). Exibe a folha própria de permissão respeitando o teto
   * de 1 + 2 reapresentações com intervalo mínimo de 14 dias. Nunca abre o
   * diálogo do sistema diretamente.
   */
  async onRecordSaved(now: number = Date.now()): Promise<boolean> {
    const owner = captureSessionOwner();
    if (!owner.userId || !hasNativeNotificationsModule()) return false;

    const status = await getNotificationPermissionStatus();
    if (!isCurrentOwner(owner)) return false;

    if (status === 'granted') {
      await pushService.registerCurrentDevice();
      return false;
    }
    if (status !== 'undetermined') return false;
    if (usePushPromptStore.getState().visible) return false;

    const history = await readPromptHistory(owner.userId);
    if (!isCurrentOwner(owner)) return false;
    if (history.accepted || history.shownCount >= PUSH_PROMPT_POLICY.maxPromptCount) {
      return false;
    }
    if (
      history.lastPromptedAt !== null &&
      now - history.lastPromptedAt < PUSH_PROMPT_POLICY.repromptIntervalMs
    ) {
      return false;
    }

    await writePromptHistory(owner.userId, {
      shownCount: history.shownCount + 1,
      lastPromptedAt: now,
      accepted: false,
    });
    if (!isCurrentOwner(owner)) return false;

    usePushPromptStore.getState().show(owner);
    return true;
  },

  /** Fecha a folha própria quando o usuário escolhe "Agora não". */
  dismissPermissionPrompt(): void {
    usePushPromptStore.getState().dismiss();
  },

  /**
   * Chamado apenas quando o usuário toca em "Sim" na folha própria.
   * Abre o diálogo do sistema e, se autorizado, registra o token Expo.
   */
  async acceptPermissionPrompt(): Promise<boolean> {
    const promptState = usePushPromptStore.getState();
    const owner = promptState.owner ?? captureSessionOwner();
    usePushPromptStore.getState().dismiss();

    if (!owner.userId || !isCurrentOwner(owner) || !hasNativeNotificationsModule()) {
      return false;
    }

    const history = await readPromptHistory(owner.userId);
    if (!isCurrentOwner(owner)) return false;
    await writePromptHistory(owner.userId, { ...history, accepted: true });

    const status = await requestSystemNotificationPermission();
    if (!isCurrentOwner(owner) || status !== 'granted') {
      return false;
    }

    return pushService.registerCurrentDevice();
  },

  /**
   * Obtém o token Expo (somente quando a permissão do sistema já está
   * concedida) e faz POST /push/devices uma vez a cada abertura do app (para
   * reativar aparelhos que o Expo tenha desativado) ou quando conta, token,
   * fuso ou versão mudarem dentro da mesma abertura.
   */
  registerCurrentDevice(): Promise<boolean> {
    const owner = captureSessionOwner();
    if (!owner.userId || !hasNativeNotificationsModule()) {
      return Promise.resolve(false);
    }
    if (
      registerInFlight &&
      registerInFlightOwner &&
      registerInFlightOwner.userId === owner.userId &&
      registerInFlightOwner.generation === owner.generation
    ) {
      return registerInFlight;
    }

    const task = runRegisterCurrentDevice(owner).finally(() => {
      if (registerInFlight === task) {
        registerInFlight = null;
        registerInFlightOwner = null;
      }
    });
    registerInFlight = task;
    registerInFlightOwner = owner;
    return task;
  },

  /**
   * Chamado ao voltar para o primeiro plano: envia POST /push/devices/seen
   * com token e fuso IANA atual para alimentar a regra anti-flood R5.
   */
  async reportForegroundSeen(): Promise<boolean> {
    const owner = captureSessionOwner();
    if (!owner.userId || !hasNativeNotificationsModule()) return false;

    const registered = sessionRegisteredDevice;
    if (!registered || registered.userId !== owner.userId) {
      return pushService.registerCurrentDevice();
    }

    const timezone = getDeviceTimezone();
    const binding = bindRequestToOwner(owner);
    try {
      await api.post(
        '/push/devices/seen',
        { token: registered.token, timezone },
        binding.config,
      );
      if (!isCurrentOwner(owner)) return false;
      if (registered.timezone !== timezone) {
        await writeRegisteredDevice({ ...registered, timezone });
      }
      return true;
    } catch {
      return false;
    } finally {
      binding.release();
    }
  },

  /**
   * Chamado no logout, enquanto o JWT ainda é válido: remove o token do
   * aparelho via DELETE /push/devices/:token e limpa o estado local.
   */
  async unregisterOnLogout(): Promise<boolean> {
    usePushPromptStore.getState().dismiss();
    const registered = sessionRegisteredDevice ?? (await readPersistedDevice());
    try {
      if (!registered?.token) return false;
      await api.delete(`/push/devices/${encodeURIComponent(registered.token)}`);
      return true;
    } catch {
      return false;
    } finally {
      await clearRegisteredDevice();
    }
  },

  /**
   * Registra a abertura de uma notificação via POST /push/opened (contrato §7.1).
   * Deduplica por send_id em memória para evitar envio duplo quando cold start e
   * listener de resposta disparam pelo mesmo toque.
   */
  async reportNotificationOpened(sendId: string): Promise<boolean> {
    const normalized = sendId.trim();
    if (!normalized) return false;
    const owner = captureSessionOwner();
    if (!owner.userId) return false;
    const dedupeKey = `${owner.userId}:${normalized}`;
    if (reportedOpenedSendIds.has(dedupeKey)) return false;

    reportedOpenedSendIds.add(dedupeKey);
    const binding = bindRequestToOwner(owner);
    try {
      await api.post('/push/opened', { send_id: normalized }, binding.config);
      return true;
    } catch {
      reportedOpenedSendIds.delete(dedupeKey);
      return false;
    } finally {
      binding.release();
    }
  },
};
