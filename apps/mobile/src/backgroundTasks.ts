// Browsers and Tauri run automation while the application is open.
export async function backgroundCapability(): Promise<'foreground' | 'available' | 'restricted'> {
  return 'foreground';
}
export async function reconcileBackgroundRegistration(
  _enabled: boolean,
): Promise<'foreground' | 'available' | 'restricted'> {
  return 'foreground';
}
