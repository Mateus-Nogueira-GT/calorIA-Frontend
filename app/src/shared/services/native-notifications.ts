import { Platform, TurboModuleRegistry } from 'react-native';

export type NotificationPermissionStatus = 'unavailable' | 'granted' | 'denied' | 'undetermined';

interface NativePermissionResponse {
  granted?: boolean;
  status?: string;
}

interface NativeNotificationPermissionsModule {
  getPermissionsAsync?: () => Promise<NativePermissionResponse>;
}

interface ExpoGlobal {
  expo?: {
    modules?: Record<string, unknown>;
  };
}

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
  if (!permissions || typeof permissions.getPermissionsAsync !== 'function') {
    return 'unavailable';
  }
  try {
    const response = await permissions.getPermissionsAsync();
    return normalizePermissionStatus(response);
  } catch {
    return 'unavailable';
  }
}
