import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Network from 'expo-network';
import * as Battery from 'expo-battery';
import type { BookController } from '@life/sync';
import { evidenceFingerprint } from '@life/core';
import { deliverBrowserNotifications, notificationWakeRequired } from '@life/sync';
import { automationEnvironment } from '../automationEnvironment';
import { reconcileBackgroundRegistration } from '../backgroundTasks';
import { deliverNativeNotifications } from '../notifications';

export function useAutomation(controller: BookController) {
  useEffect(() => {
    let disposed = false;
    let registered: boolean | undefined;
    let registration = Promise.resolve();
    const syncRegistration = () => {
      const library = controller.snapshot();
      const settings = library.settings;
      const enabled =
        notificationWakeRequired(library.notificationSchedule) ||
        (settings.automation && !!settings.automationGrant && !settings.aiPaused) ||
        (!!settings.sourceSyncGrant &&
          settings.sourceSyncPolicy.schedule !== 'manual' &&
          !settings.sourceSyncPaused);
      if (registered === enabled) return;
      registered = enabled;
      registration = registration
        .then(() => reconcileBackgroundRegistration(enabled))
        .then(() => {})
        .catch(() => {});
    };
    const wake = () => {
      if (disposed || AppState.currentState !== 'active') return;
      syncRegistration();
      const execution = { environment: automationEnvironment, deadline: Date.now() + 20000 };
      void controller.sources
        .run(execution)
        .then(() => controller.books.run(execution))
        .then(() => {
          // Keep notification eligibility on the same wake cycle as authorized
          // automation. Platform adapters may deliver these events; the
          // controller deduplicates keys across repeated wakes.
          const plan = controller.runNotificationCycle();
          deliverBrowserNotifications(plan);
          void deliverNativeNotifications(plan, {
            soundAndVibration: controller.snapshot().notificationSchedule.soundAndVibration,
          });
          return controller.runAutomation(execution);
        })
        .catch(() => {});
    };
    const recover = () => {
      void controller.syncDeletes();
      void controller.recoverPending({ includeAutomatic: false }).catch(() => {});
      wake();
    };
    const workToken = () => {
      const library = controller.snapshot();
      return JSON.stringify([
        evidenceFingerprint(library.evidence),
        library.settings.sourceSyncGrant?.id,
        library.settings.sourceSyncPaused,
        library.settings.automationGrant?.id,
        library.settings.aiPaused,
      ]);
    };
    let previousWork = workToken();
    const stop = controller.subscribe(() => {
      syncRegistration();
      const next = workToken();
      if (next !== previousWork) {
        previousWork = next;
        wake();
      }
    });
    const state = AppState.addEventListener('change', (value) => {
      if (value === 'active') recover();
    });
    const network = Network.addNetworkStateListener(wake);
    // SDK 56's web battery module exposes getters but no addListener method.
    // Web/Tauri use the bounded getter on the regular wake interval instead.
    const battery = Platform.OS === 'web' ? undefined : Battery.addBatteryStateListener(wake);
    const timer = setInterval(wake, 30000);
    recover();
    return () => {
      disposed = true;
      stop();
      state.remove();
      network.remove();
      battery?.remove();
      clearInterval(timer);
    };
  }, [controller]);
}
