import { execFile } from 'node:child_process';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = path.join(workspace, 'apps', 'mobile');
const outputDir = path.join(mobile, '.work', 'native-check');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

async function command(file, args, cwd) {
  const result = await run(file, args, {
    cwd,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    shell: process.platform === 'win32',
  });
  return result.stdout.trim();
}

function parseExpoConfig(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('EXPO_CONFIG_NOT_JSON');
  return JSON.parse(raw.slice(start, end + 1));
}

const config = parseExpoConfig(
  await command(pnpm, ['exec', 'expo', 'config', '--type', 'public', '--json'], mobile),
);
const expo = config.expo ?? config;
const plugins = new Set(
  (expo.plugins ?? []).map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin)),
);
const requiredPlugins = [
  'expo-camera',
  'expo-audio',
  'expo-secure-store',
  'expo-sqlite',
  'expo-background-task',
  'expo-notifications',
];
const missingPlugins = requiredPlugins.filter((plugin) => !plugins.has(plugin));
const configChecks = {
  scheme: expo.scheme === 'life-scribe',
  iosBundleIdentifier: expo.ios?.bundleIdentifier === 'app.lifescribe.privatebook',
  androidPackage: expo.android?.package === 'app.lifescribe.privatebook',
  automaticAppearance: expo.userInterfaceStyle === 'automatic',
  requiredPlugins: missingPlugins.length === 0,
};
if (Object.values(configChecks).some((value) => !value))
  throw new Error(`NATIVE_CONFIG_INVALID:${JSON.stringify({ configChecks, missingPlugins })}`);

await mkdir(outputDir, { recursive: true });
await command(
  pnpm,
  ['exec', 'expo', 'export', '--platform', 'android', '--platform', 'ios', '--output-dir', '.work/native-check'],
  mobile,
);

const bundles = {};
for (const platform of ['android', 'ios']) {
  const directory = path.join(outputDir, '_expo', 'static', 'js', platform);
  const entries = await readdir(directory);
  const bundle = entries.find((entry) => entry.endsWith('.hbc'));
  if (!bundle) throw new Error(`NATIVE_BUNDLE_MISSING:${platform}`);
  const info = await stat(path.join(directory, bundle));
  bundles[platform] = { file: bundle, bytes: info.size };
}

const report = {
  passed: true,
  checkedAt: new Date().toISOString(),
  sdkVersion: expo.sdkVersion,
  configChecks,
  bundles,
  note: 'This validates Expo config and Hermes bundles; it does not replace APK/IPA signing or real-device tests.',
};
await writeFile(path.join(workspace, '.work', 'native-check-result.json'), JSON.stringify(report, null, 2));
process.stdout.write(`Native config and Hermes bundle check passed. Artifacts: .work/native-check-result.json\n`);
