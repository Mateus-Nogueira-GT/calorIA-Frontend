export type NotificationPermissionStatus = 'unavailable' | 'granted' | 'denied' | 'undetermined';

export const ANDROID_REMINDERS_CHANNEL_ID = 'lembretes';
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

export function hasNativeNotificationsModule(): boolean {
  return false;
}

export function loadNotificationsModule(): null {
  return null;
}

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  return 'unavailable';
}

export async function ensureAndroidNotificationChannel(): Promise<void> {}

export async function requestSystemNotificationPermission(): Promise<NotificationPermissionStatus> {
  return 'unavailable';
}

export async function getExpoPushToken(_projectId: string): Promise<string | null> {
  return null;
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
  return 'web';
}

export async function getInitialNotificationData(): Promise<Record<string, unknown> | null> {
  return null;
}

export function clearInitialNotificationResponse(): void {}

export function subscribeNotificationResponses(
  _onData: (data: Record<string, unknown>) => void,
): () => void {
  return () => {};
}
