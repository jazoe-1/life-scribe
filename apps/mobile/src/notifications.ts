import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { LocalNotification } from '@life/sync';

/** Deliver local notifications only after the user has already granted access.
 * The settings UI is responsible for requesting permission on an explicit
 * gesture; background execution must never pop a permission prompt. */
export async function deliverNativeNotifications(
  plan: LocalNotification[],
  options: { soundAndVibration?: boolean } = {},
): Promise<void> {
  if (Platform.OS === 'web' || plan.length === 0) return;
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
  if (Platform.OS === 'web') return false;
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
