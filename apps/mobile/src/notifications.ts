import { isRunningInExpoGo } from 'expo';
import { Platform } from 'react-native';
import type { LocalNotification } from '@life/sync';

type NotificationsModule = typeof import('expo-notifications');
let notificationsModule: NotificationsModule | null | undefined;

/**
 * Expo Go SDK 53+ deliberately removes Android remote-notification support and
 * throws as soon as expo-notifications tries to register a push token. Keep the
 * import lazy so the rest of the native app can still be smoke-tested in Expo
 * Go; standalone/development builds retain the full notification path.
 */
function getNotifications(): NotificationsModule | null {
  if (Platform.OS === 'web' || isRunningInExpoGo()) return null;
  if (notificationsModule !== undefined) return notificationsModule;
  try {
    notificationsModule = require('expo-notifications') as NotificationsModule;
  } catch {
    notificationsModule = null;
  }
  return notificationsModule;
}

/** Deliver local notifications only after the user has already granted access.
 * The settings UI is responsible for requesting permission on an explicit
 * gesture; background execution must never pop a permission prompt. */
export async function deliverNativeNotifications(
  plan: LocalNotification[],
  options: { soundAndVibration?: boolean } = {},
): Promise<void> {
  const Notifications = getNotifications();
  if (!Notifications || plan.length === 0) return;
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) return;
  const soundAndVibration = options.soundAndVibration === true;
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync('life-scribe', {
      name: '生平提醒',
      importance: Notifications.AndroidImportance.DEFAULT,
      sound: soundAndVibration ? 'default' : undefined,
      enableVibrate: soundAndVibration,
      vibrationPattern: soundAndVibration ? [0, 250, 250, 250] : undefined,
    });
  for (const item of plan)
    await Notifications.scheduleNotificationAsync({
      content: {
        title: item.title,
        body: item.body,
        sound: soundAndVibration ? 'default' : undefined,
        data: { key: item.key },
      },
      trigger: null,
    });
}

export async function requestNativeNotificationPermission(): Promise<boolean> {
  const Notifications = getNotifications();
  if (!Notifications) return false;
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  const next = await Notifications.requestPermissionsAsync();
  return next.granted;
}

export async function requestBrowserNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission !== 'default') return false;
  return (await Notification.requestPermission()) === 'granted';
}
