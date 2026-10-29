import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

if (process.platform !== 'win32') throw new Error('WINDOWS_ONLY');

const run = promisify(execFile);
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifact = path.join(workspace, '.work', 'desktop-install-check.json');
const installer = path.join(
  workspace,
  'apps',
  'desktop',
  'src-tauri',
  'target',
  'release',
  'bundle',
  'nsis',
  'Life Scribe_0.1.0_x64-setup.exe',
);
const installDir = path.join(workspace, '.work', `desktop-install-check-${process.pid}`);
const appExe = path.join(installDir, 'life-scribe-desktop.exe');
const registryRoot = 'HKCU\\Software\\Classes\\life-scribe';
const registryCommand = `${registryRoot}\\shell\\open\\command`;

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function regQuery(key, value) {
  try {
    const result = await run('reg.exe', ['query', key, ...(value ? ['/v', value] : [])], {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return result.stdout;
  } catch {
    return '';
  }
}

async function powershell(command) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function stopApp() {
  await powershell(
    "Get-Process -Name 'life-scribe-desktop' -ErrorAction SilentlyContinue | Stop-Process -Force",
  ).catch(() => {});
}

const report = {
  checkedAt: new Date().toISOString(),
  installer,
  installDir,
  checks: {},
};

await mkdir(path.dirname(artifact), { recursive: true });
await rm(installDir, { recursive: true, force: true });
try {
  report.checks.installerExists = await exists(installer);
  if (!report.checks.installerExists) throw new Error('DESKTOP_INSTALLER_MISSING');

  await run(installer, ['/S', `/D=${installDir}`], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  report.checks.installedExecutable = await exists(appExe);
  const protocol = await regQuery(registryRoot, 'URL Protocol');
  const command = await regQuery(registryCommand, '');
  report.checks.urlProtocolRegistered = /URL Protocol/i.test(protocol);
  report.checks.deepLinkCommandRegistered = command.includes(appExe) && command.includes('%1');
  if (!report.checks.installedExecutable || !report.checks.urlProtocolRegistered || !report.checks.deepLinkCommandRegistered)
    throw new Error('DESKTOP_DEEP_LINK_REGISTRATION_FAILED');

  await powershell("Start-Process -FilePath 'life-scribe://open'");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const processes = await powershell(
    "@(Get-Process -Name 'life-scribe-desktop' -ErrorAction SilentlyContinue).Count",
  );
  report.checks.deepLinkLaunch = Number(processes.stdout.trim()) > 0;
  if (!report.checks.deepLinkLaunch) throw new Error('DESKTOP_DEEP_LINK_LAUNCH_FAILED');
  await stopApp();
  await new Promise((resolve) => setTimeout(resolve, 750));

  const uninstall = path.join(installDir, 'uninstall.exe');
  await run(uninstall, ['/S'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  report.checks.uninstalled = !(await exists(installDir));
  report.checks.registryCleaned = !(await regQuery(registryRoot, 'URL Protocol'));
  if (!report.checks.uninstalled || !report.checks.registryCleaned) throw new Error('DESKTOP_UNINSTALL_CLEANUP_FAILED');
  report.passed = true;
  report.note = 'Windows NSIS installation, life-scribe:// protocol registration/launch, and uninstall cleanup were verified.';
} catch (error) {
  await stopApp();
  report.passed = false;
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  await rm(installDir, { recursive: true, force: true });
  await writeFile(artifact, JSON.stringify(report, null, 2));
}

if (!report.passed) {
  process.stderr.write(`Desktop install check failed: ${report.error}\nArtifact: .work/desktop-install-check.json\n`);
  process.exitCode = 1;
} else process.stdout.write('Desktop install check passed. Artifact: .work/desktop-install-check.json\n');
