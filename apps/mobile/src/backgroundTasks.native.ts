import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { Platform } from 'react-native';
import type { AutomationExecution } from '@life/sync';
import { getBookController } from './controller';
import { automationEnvironment } from './automationEnvironment';
import { deliverNativeNotifications } from './notifications';

const TASK = 'life-scribe-authorized-automation-v1';
// Must be defined at module scope: headless launches have no mounted React views.
if (!TaskManager.isTaskDefined(TASK))
  TaskManager.defineTask(TASK, async ({ error }) => {
    if (error) return BackgroundTask.BackgroundTaskResult.Failed;
    const execution: AutomationExecution = {
      environment: automationEnvironment,
      deadline: Date.now() + 20000,
    };
    const expiration =
      Platform.OS === 'ios'
        ? BackgroundTask.addExpirationListener(() => {
            execution.stopped = true;
          })
        : undefined;
    try {
      const controller = await getBookController();
      await controller.sources.run(execution);
      await deliverNativeNotifications(controller.runNotificationCycle(), {
        soundAndVibration: controller.snapshot().notificationSchedule.soundAndVibration,
      });
      await controller.runAutomation(execution);
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      // Locked/unavailable secure storage defers work; never create a replacement key.
      return BackgroundTask.BackgroundTaskResult.Failed;
    } finally {
      execution.stopped = true;
      expiration?.remove();
    }
  });

export async function backgroundCapability(): Promise<'foreground' | 'available' | 'restricted'> {
  if (!(await TaskManager.isAvailableAsync())) return 'restricted';
  return (await BackgroundTask.getStatusAsync()) === BackgroundTask.BackgroundTaskStatus.Available
    ? 'available'
    : 'restricted';
}

export async function reconcileBackgroundRegistration(
  enabled: boolean,
): Promise<'foreground' | 'available' | 'restricted'> {
  if (!(await TaskManager.isAvailableAsync())) return 'restricted';
  if (!enabled) {
    await BackgroundTask.unregisterTaskAsync(TASK);
    return (await BackgroundTask.getStatusAsync()) === BackgroundTask.BackgroundTaskStatus.Available
      ? 'available'
      : 'restricted';
  }
  if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available)
    return 'restricted';
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  return 'available';
}
