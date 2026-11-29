import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';

export type NotificationPermissionStatus = 'unavailable' | 'granted' | 'denied' | 'undetermined';

export const ANDROID_REMINDERS_CHANNEL_ID = 'lembretes';
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';
const FALLBACK_APP_VERSION = '1.0.0';

interface NativePermissionResponse {
  granted?: boolean;
  status?: string;
}

interface NativeNotificationPermissionsModule {
  getPermissionsAsync?: () => Promise<NativePermissionResponse>;
}

interface ExpoConstantsNative {
  nativeAppVersion?: string | null;
  expoVersion?: string | null;
}

interface ExpoGlobal {
  expo?: {
    modules?: Record<string, unknown>;
  };
}

type ExpoNotificationsModule = typeof import('expo-notifications');

function getOptionalNativeModule<T>(moduleName: string): T | null {
  try {
    const expoModules = (globalThis as unknown as ExpoGlobal).expo?.modules;
    if (expoModules && expoModules[moduleName]) {
      return expoModules[moduleName] as T;
    }
    const turbo = TurboModuleRegistry.get(moduleName);
    return (turbo as T | null) ?? null;
  } catch {
    return null;
  }
}

/**
 * Detecta em tempo de execução se o binário instalado contém os módulos nativos
 * do expo-notifications. Permite entregar telas JS por OTA antes do build de
 * loja sem quebrar binários antigos.
 */
export function hasNativeNotificationsModule(): boolean {
  if (Platform.OS === 'web') return false;
  const permissions = getOptionalNativeModule<NativeNotificationPermissionsModule>(
    'ExpoNotificationPermissionsModule',
  );
  const pushTokens = getOptionalNativeModule<Record<string, unknown>>('ExpoPushTokenManager');
  return Boolean(permissions && pushTokens);
}

/**
 * Carrega `expo-notifications` apenas depois de confirmar em tempo de execução
 * que os módulos nativos existem no binário (o pacote chama requireNativeModule
 * no topo do módulo).
 */
export function loadNotificationsModule(): ExpoNotificationsModule | null {
  if (!hasNativeNotificationsModule()) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications') as ExpoNotificationsModule;
  } catch {
    return null;
  }
}

function normalizePermissionStatus(
  res: NativePermissionResponse | null | undefined,
): NotificationPermissionStatus {
  if (!res) return 'undetermined';
  if (res.granted === true || res.status === 'granted') return 'granted';
  if (res.status === 'denied') return 'denied';
  return 'undetermined';
}

/**
 * Consulta o status atual da permissão no sistema SEM abrir diálogo.
 * Devolve `'unavailable'` quando o módulo nativo não está presente no binário.
 */
export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (!hasNativeNotificationsModule()) return 'unavailable';
  const permissions = getOptionalNativeModule<NativeNotificationPermissionsModule>(
    'ExpoNotificationPermissionsModule',
  );
  if (permissions && typeof permissions.getPermissionsAsync === 'function') {
    try {
      const response = await permissions.getPermissionsAsync();
      return normalizePermissionStatus(response);
    } catch {
      return 'unavailable';
    }
  }
  const notifications = loadNotificationsModule();
  if (!notifications) return 'unavailable';
  try {
    const response = await notifications.getPermissionsAsync();
    return normalizePermissionStatus(response);
  } catch {
    return 'unavailable';
  }
}

/**
 * Garante que o canal `lembretes` exista no Android antes de pedir permissão
 * ou buscar token (Android 13+ exige ao menos um canal para exibir o diálogo).
 */
export async function ensureAndroidNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const notifications = loadNotificationsModule();
  if (!notifications) return;
  try {
    await notifications.setNotificationChannelAsync(ANDROID_REMINDERS_CHANNEL_ID, {
      name: 'Lembretes',
      description: 'Lembretes de refeição e acompanhamento do CalorIA',
      importance: notifications.AndroidImportance.DEFAULT,
    });
  } catch {
    // Canal já existe ou plataforma indisponível.
  }
}

/**
 * Abre o diálogo nativo de permissão de notificações. Só deve ser chamado
 * depois que o usuário tocar em "Sim" na folha própria do app.
 */
export async function requestSystemNotificationPermission(): Promise<NotificationPermissionStatus> {
  const notifications = loadNotificationsModule();
  if (!notifications) return 'unavailable';
  await ensureAndroidNotificationChannel();
  try {
    const response = await notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: true,
        allowSound: true,
      },
    });
    return normalizePermissionStatus(response);
  } catch {
    return 'denied';
  }
}

export async function getExpoPushToken(projectId: string): Promise<string | null> {
  const notifications = loadNotificationsModule();
  if (!notifications) return null;
  await ensureAndroidNotificationChannel();
  try {
    const token = await notifications.getExpoPushTokenAsync({ projectId });
    const value = typeof token?.data === 'string' ? token.data.trim() : '';
    return value || null;
  } catch {
    return null;
  }
}

export function getDeviceTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.trim().length > 0 ? tz.trim() : DEFAULT_TIMEZONE;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function getNativeAppVersion(): string {
  try {
    const constants =
      getOptionalNativeModule<ExpoConstantsNative>('ExponentConstants') ??
      (NativeModules?.ExponentConstants as ExpoConstantsNative | undefined);
    const nativeVersion = constants?.nativeAppVersion;
    if (typeof nativeVersion === 'string' && nativeVersion.trim().length > 0) {
      return nativeVersion.trim();
    }
  } catch {
    // Fallback abaixo.
  }
  return FALLBACK_APP_VERSION;
}

function extractNotificationData(response: unknown): Record<string, unknown> | null {
  const data = (
    response as { notification?: { request?: { content?: { data?: unknown } } } } | null | undefined
  )?.notification?.request?.content?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

/**
 * Lê a notificação que abriu o app fechado (cold start), sem depender do
 * módulo nativo em binários antigos.
 */
export async function getInitialNotificationData(): Promise<Record<string, unknown> | null> {
  const notifications = loadNotificationsModule();
  if (!notifications) return null;
  try {
    const syncResponse =
      typeof notifications.getLastNotificationResponse === 'function'
        ? notifications.getLastNotificationResponse()
        : undefined;
    if (syncResponse !== undefined) {
      return extractNotificationData(syncResponse);
    }
    if (typeof notifications.getLastNotificationResponseAsync === 'function') {
      const asyncResponse = await notifications.getLastNotificationResponseAsync();
      return extractNotificationData(asyncResponse);
    }
  } catch {
    return null;
  }
  return null;
}

export function clearInitialNotificationResponse(): void {
  const notifications = loadNotificationsModule();
  if (!notifications) return;
  try {
    if (typeof notifications.clearLastNotificationResponse === 'function') {
      notifications.clearLastNotificationResponse();
    } else if (typeof notifications.clearLastNotificationResponseAsync === 'function') {
      notifications.clearLastNotificationResponseAsync().catch(() => {});
    }
  } catch {
    // Ignora falha ao limpar resposta consumida.
  }
}

export function subscribeNotificationResponses(
  onData: (data: Record<string, unknown>) => void,
): () => void {
  const notifications = loadNotificationsModule();
  if (!notifications || typeof notifications.addNotificationResponseReceivedListener !== 'function') {
    return () => {};
  }
  const subscription = notifications.addNotificationResponseReceivedListener((response) => {
    const data = extractNotificationData(response);
    if (data) onData(data);
  });
  return () => {
    subscription.remove();
  };
}
