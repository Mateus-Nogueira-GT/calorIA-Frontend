export type NotificationPermissionStatus = 'unavailable' | 'granted' | 'denied' | 'undetermined';

export function hasNativeNotificationsModule(): boolean {
  return false;
}

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  return 'unavailable';
}
