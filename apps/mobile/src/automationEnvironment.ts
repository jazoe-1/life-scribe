import * as Network from 'expo-network';
import * as Battery from 'expo-battery';
import type { AutomationEnvironment } from '@life/core';

async function bounded<T>(action: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), 2500);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export async function automationEnvironment(): Promise<AutomationEnvironment> {
  const [network, battery] = await Promise.all([
    bounded(Network.getNetworkStateAsync(), {} as Network.NetworkState),
    bounded(Battery.getBatteryStateAsync(), Battery.BatteryState.UNKNOWN),
  ]);
  const types: Record<string, AutomationEnvironment['network']> = {
    WIFI: 'wifi',
    CELLULAR: 'cellular',
    ETHERNET: 'ethernet',
    NONE: 'offline',
  };
  return {
    online:
      network.isConnected === false || network.isInternetReachable === false
        ? false
        : network.isConnected === true
          ? true
          : null,
    network: types[network.type ?? ''] ?? 'unknown',
    charging:
      battery === Battery.BatteryState.UNKNOWN
        ? null
        : battery === Battery.BatteryState.CHARGING || battery === Battery.BatteryState.FULL,
  };
}
