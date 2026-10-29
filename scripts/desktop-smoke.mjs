import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium, expect as playwrightExpect } from '@playwright/test';

if (process.platform !== 'win32') throw new Error('This runtime smoke test currently targets Windows WebView2.');
const expect = playwrightExpect.configure({ timeout: 15000 });
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(root, 'apps/desktop/src-tauri/target/debug/life-scribe-desktop.exe');
const profile = path.join(root, '.work/desktop-smoke', `profile-${randomUUID()}`);
await mkdir(profile, { recursive: true });
const server = createServer();
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const port = server.address().port;
await new Promise((resolve) => server.close(resolve));
const endpoint = `http://127.0.0.1:${port}`;
const env = { ...process.env, LIFE_SCRIBE_TEST_PROFILE: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream` };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let child, browser, page;
let fixture, submitted = 0, sourceAuthorization = '';
const fixtureServer = createServer(); fixtureServer.listen(0, '127.0.0.1'); await once(fixtureServer, 'listening');
const fixturePort = fixtureServer.address().port;
await new Promise((resolve) => fixtureServer.close(resolve));
let output = '';
const errors = [];
async function start() {
  child = spawn(executable, [], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', (error) => { output += error.message; });
  child.stdout.on('data', (bytes) => { output += bytes; });
  child.stderr.on('data', (bytes) => { output += bytes; });
  let ready = false;
  for (let index = 0; index < 120; index++) {
    if (child.exitCode !== null) throw new Error(`Desktop exited (${child.exitCode}): ${output}`);
    try { ready = (await fetch(`${endpoint}/json/version`)).ok; } catch {}
    if (ready) break;
    await delay(250);
  }
  if (!ready) throw new Error(`Desktop debugging endpoint did not start: ${output}`);
  browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  for (let index = 0; index < 60; index++) {
    page = context.pages().find((candidate) => candidate.url().startsWith('http://tauri.localhost'));
    if (page) break;
    await delay(250);
  }
  if (!page) throw new Error(`Main WebView not found: ${context.pages().map((item) => item.url())}`);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => { if (request.url().endsWith(`:${fixturePort}/v1/jobs`) && request.method() === 'POST') submitted++; });
  page.on('request', (request) => { if (request.url().endsWith(`:${fixturePort}/v1/storage/disclosure`)) sourceAuthorization = request.headers().authorization; });
  await page.setViewportSize({ width: 1280, height: 950 });
  await expect(page.getByRole('button', { name: '记下一刻', exact: true })).toBeVisible();
  await expect.poll(async () => {
    const navigation = await page.getByRole('button', { name: '书', exact: true }).boundingBox();
    const heading = await page.getByRole('heading', { name: '回响', exact: true }).boundingBox();
    return Boolean(navigation && heading && heading.x > navigation.x + navigation.width);
  }, { message: 'Desktop sidebar and main content must render side by side with runtime styles applied.' }).toBe(true);
}
async function stop() {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit'); child.kill(); await exited;
  }
  await browser?.close().catch(() => {});
  browser = undefined; page = undefined;
  for (let index = 0; index < 40; index++) {
    try { await fetch(`${endpoint}/json/version`); } catch { break; }
    await delay(100);
  }
}
async function invoke(command, args) {
  return page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
}

const original = `重开恢复验收：桌面原始记录 PRIVATE-DESKTOP-${randomUUID()}`;
try {
  const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
  fixture = spawn(process.execPath, [requireApi.resolve('tsx/cli'), 'apps/api/test/e2e-server.ts'], { cwd: root, windowsHide: true, env: { ...process.env, LIFE_SCRIBE_FIXTURE_PORT: String(fixturePort) }, stdio: ['ignore', 'pipe', 'pipe'] });
  fixture.stdout.on('data', () => {}); fixture.stderr.on('data', (bytes) => { output += bytes; });
  let fixtureReady = false;
  for (let index = 0; index < 100; index++) {
    if (fixture.exitCode !== null) throw new Error(`Protocol fixture exited: ${output}`);
    try { fixtureReady = (await fetch(`http://127.0.0.1:${fixturePort}/health`)).ok; } catch {}
    if (fixtureReady) break; await delay(100);
  }
  if (!fixtureReady) throw new Error('Protocol fixture did not start.');
  await start();
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill(original);
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const saved = JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' }));
  expect(saved.evidence[0].text).toBe(original);
  // Exercise the actual invoke bridge, not just the Rust storage helper.
  const namespace = 'life-scribe-private-v1';
  await expect.poll(async () => JSON.parse(await invoke('vault_get', { namespace, id: 'library' })).sourceSyncStatus?.reason).toBe('disabled');
  await expect.poll(async () => JSON.parse(await invoke('vault_get', { namespace, id: 'library' })).automationStatus?.reason).toBe('disabled');
  const rawBefore = await invoke('vault_get', { namespace, id: 'library' });
  await expect(invoke('vault_commit', { namespace, entries: [['library', rawBefore]], removed: [] })).rejects.toThrow('VAULT_CHECK_REQUIRED');
  await invoke('vault_commit', { namespace, entries: [['library', `${rawBefore}\n`]], removed: [], checkLibrary: true, expectedLibrary: rawBefore });
  await expect(invoke('vault_commit', { namespace, entries: [['asset:stale-orphan', 'unused'], ['library', rawBefore]], removed: [], checkLibrary: true, expectedLibrary: rawBefore })).rejects.toThrow('VAULT_WRITE_CONFLICT');
  expect(await invoke('vault_get', { namespace, id: 'asset:stale-orphan' })).toBeNull();
  await invoke('vault_commit', { namespace, entries: [['library', rawBefore]], removed: [], checkLibrary: true, expectedLibrary: `${rawBefore}\n` });
  const secrets = await Promise.all(['first', 'second'].map((proposed) => invoke('vault_secret_if_absent', { namespace, id: 'secret:smoke-concurrent', proposed })));
  expect(secrets[0]).toBe(secrets[1]);
  await invoke('vault_commit', { namespace, entries: [], removed: ['secret:smoke-concurrent'] });
  await page.screenshot({ path: path.join(profile, 'private-book.png') });
  // Abrupt termination tests SQLite/WAL recovery and the existing OS credential on a fresh process.
  await stop();
  const disk = await readFile(path.join(profile, 'private-v1.sqlite'));
  expect(disk.includes(Buffer.from(original))).toBe(false);
  await start();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const restored = JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' }));
  expect(restored.evidence[0].id).toBe(saved.evidence[0].id);
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill(`http://127.0.0.1:${fixturePort}`);
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  const dispatched = page.waitForResponse((response) => response.url().endsWith(`:${fixturePort}/v1/jobs`) && response.request().method() === 'POST' && response.ok());
  await page.getByRole('button', { name: '确认整理文字', exact: true }).click(); await dispatched;
  await stop(); await start();
  await page.getByRole('button', { name: '书', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: '书', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible();
  expect(submitted).toBe(1);
  const processed = JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' }));
  expect(processed.jobs[0].disclosure.revision).toBe(processed.jobs[0].authorizedDisclosure);
  expect(processed.jobs[0].disclosure.routes[0].policy.name).toBe('本地协议夹具（非真实供应商）');
  const feeLedger = processed.billingLedgers.find((ledger) => ledger.serviceUrl === `http://127.0.0.1:${fixturePort}`);
  expect(feeLedger.records.find((record) => record.jobId === processed.jobs[0].id).recordedMicros).toBeGreaterThan(0);
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('暂停 AI 处理', { exact: true }).check();
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  const sourcePanel = page.getByTestId('source-sync-panel');
  await sourcePanel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await sourcePanel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await sourcePanel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(sourcePanel.getByTestId('source-sync-counts')).toHaveText('已上传 1 · 等待 0 · 需处理 0');
  const nativeSync = JSON.parse(await invoke('vault_get', { namespace, id: 'library' }));
  expect(nativeSync.settings.aiPaused).toBe(true);
  expect(nativeSync.sourceOutbox[0].receipt.storageRevision).toBe(nativeSync.settings.sourceSyncGrant.storageRevision);
  expect(nativeSync.jobs).toHaveLength(1);
  expect(submitted).toBe(1);
  const fixtureUrl = `http://127.0.0.1:${fixturePort}`;
  const photoBytes = Buffer.from(await (await fetch(`${fixtureUrl}/fixture/photo`)).arrayBuffer()).toString('base64');
  const remotePhoto = { ...nativeSync.evidence[0], id: randomUUID(), type: 'photo', text: 'Windows 原生取回验收照片', assetId: randomUUID(), mimeType: 'image/png' };
  const photoChecksum = createHash('sha256').update(photoBytes).digest('hex');
  const authorizedStorage = nativeSync.settings.sourceSyncGrant.storageRevision;
  async function sourceRequest(pathname, method, body) {
    const response = await fetch(`${fixtureUrl}${pathname}`, { method, headers: { Authorization: sourceAuthorization, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Source fixture ${method} ${pathname}: ${response.status}`);
    return response.json();
  }
  await sourceRequest('/v1/source-uploads', 'POST', { authorizedStorage, upload: { id: remotePhoto.assetId, evidenceId: remotePhoto.id, mimeType: 'image/png', encodedLength: photoBytes.length, checksum: photoChecksum } });
  for (let index = 0; index < Math.ceil(photoBytes.length / 262144); index++)
    await sourceRequest(`/v1/source-uploads/${remotePhoto.assetId}/parts/${index}`, 'PUT', { authorizedStorage, base64: photoBytes.slice(index * 262144, (index + 1) * 262144) });
  await sourceRequest(`/v1/source-uploads/${remotePhoto.assetId}/complete`, 'POST', { authorizedStorage });
  await sourceRequest(`/v1/evidence/${remotePhoto.id}`, 'PUT', { authorizedStorage, source: remotePhoto, assetChecksum: photoChecksum });
  await sourcePanel.getByRole('button', { name: '上传并取回', exact: true }).click();
  await sourcePanel.getByLabel('同步原始照片', { exact: true }).check();
  await sourcePanel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await sourcePanel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(sourcePanel.getByTestId('source-pull-counts')).toHaveText('已取回 2 · 下载中 0 · 待核对 0');
  const pulled = JSON.parse(await invoke('vault_get', { namespace, id: 'library' }));
  expect(pulled.evidence.find((item) => item.id === remotePhoto.id)).toEqual(remotePhoto);
  expect(await invoke('vault_get', { namespace, id: `asset:${remotePhoto.assetId}` })).toBe(photoBytes);
  expect(pulled.settings.aiPaused).toBe(true);
  expect(submitted).toBe(1);
  const devicePanel = page.getByTestId('device-panel');
  await devicePanel.getByLabel('这台设备的名字', { exact: true }).fill('Windows 原生设备');
  await devicePanel.getByRole('button', { name: '为这份私书启用设备管理', exact: true }).click();
  await expect(devicePanel.getByTestId('account-connection-status')).toHaveText('已启用独立设备凭据');
  await devicePanel.getByRole('button', { name: '准备新的恢复密钥', exact: true }).click();
  const recoveryKey = await devicePanel.getByLabel('待启用的恢复密钥', { exact: true }).inputValue();
  await devicePanel.getByLabel('我已单独保存新恢复密钥', { exact: true }).check();
  await devicePanel.getByRole('button', { name: '启用恢复密钥', exact: true }).click();
  await expect(devicePanel.getByTestId('device-recovery-preparation')).toBeHidden();
  const previousAuthorization = sourceAuthorization;
  await devicePanel.getByRole('button', { name: '连接已有私书', exact: true }).click();
  await devicePanel.getByLabel('单独保存的恢复密钥', { exact: true }).fill(recoveryKey);
  await devicePanel.getByRole('button', { name: '用恢复密钥准备连接', exact: true }).click();
  await devicePanel.getByLabel('我已单独保存新恢复密钥', { exact: true }).check();
  await devicePanel.getByRole('button', { name: '恢复连接并撤销旧设备', exact: true }).click();
  await expect(devicePanel.getByTestId('device-recovery-preparation')).toBeHidden();
  const reauthorized = JSON.parse(await invoke('vault_get', { namespace, id: 'library' }));
  const nativeCredential = await invoke('vault_get', { namespace, id: `secret:connection-token-${createHash('sha256').update(fixtureUrl).digest('hex')}` });
  expect(nativeCredential.startsWith('lsd1.')).toBe(true);
  expect(reauthorized.deviceConnections[0].deviceId).toBe(nativeCredential.split('.')[2]);
  expect(reauthorized.identityJoin).toBeUndefined();
  expect(reauthorized.evidence).toEqual(pulled.evidence);
  expect(reauthorized.settings.sourceSyncGrant).toBeUndefined();
  expect(await invoke('vault_get', { namespace, id: `asset:${remotePhoto.assetId}` })).toBe(photoBytes);
  expect((await fetch(`${fixtureUrl}/v1/account`, { headers: { Authorization: previousAuthorization } })).status).toBe(401);
  expect(submitted).toBe(1);
  await page.getByRole('button', { name: '制作 PDF / EPUB', exact: true }).click();
  await page.getByRole('button', { name: '打印 / 存为 PDF', exact: true }).click();
  const context = browser.contexts()[0];
  let printPage;
  for (let index = 0; index < 60; index++) {
    printPage = context.pages().find((candidate) => candidate.url().startsWith('http://bookprint.localhost/'));
    if (printPage) break;
    await delay(250);
  }
  expect(printPage).toBeTruthy();
  await expect(printPage.getByText(original, { exact: true })).toBeVisible();
  const privileged = await printPage.evaluate(async () => {
    if (!window.__TAURI_INTERNALS__) return false;
    try { await window.__TAURI_INTERNALS__.invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' }); return true; } catch { return false; }
  });
  expect(privileged).toBe(false);
  const session = await context.newCDPSession(printPage);
  const pdf = await session.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
  await writeFile(path.join(profile, 'book.pdf'), Buffer.from(pdf.data, 'base64'));
  await printPage.screenshot({ path: path.join(profile, 'print-preview.png') });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await expect.poll(async () => JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' })).captureDrafts[0]?.chunks.length ?? 0).toBeGreaterThan(0);
  const pendingVoice = JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' })).captureDrafts[0];
  await stop();
  const recoveredDisk = await readFile(path.join(profile, 'private-v1.sqlite'));
  expect(recoveredDisk.includes(Buffer.from(nativeCredential))).toBe(false);
  expect(recoveredDisk.includes(Buffer.from(recoveryKey))).toBe(false);
  await start();
  await page.getByRole('button', { name: '书', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: '书', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '还有 1 份素材待收好', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(profile, 'pending-recording.png') });
  await page.getByRole('button', { name: '试听待保存录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停待保存录音', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '暂停待保存录音', exact: true }).click();
  await page.getByRole('button', { name: '收进私书', exact: true }).click();
  await expect(page.getByTestId('pending-capture')).toBeHidden();
  const recoveredLibrary = JSON.parse(await invoke('vault_get', { namespace: 'life-scribe-private-v1', id: 'library' }));
  expect(recoveredLibrary.evidence.find((source) => source.id === pendingVoice.id)).toMatchObject({ type: 'voice', captureRecovered: true, capturedAt: pendingVoice.capturedAt });
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await expect(page.getByTestId('device-panel').getByTestId('account-connection-status')).toHaveText('已启用独立设备凭据');
  await page.getByRole('button', { name: '书', exact: true }).click();
  const previousUrl = page.url();
  await page.evaluate(() => { location.href = 'https://outside.invalid/blocked'; });
  await delay(300);
  expect(page.url()).toBe(previousUrl);
  expect(errors).toEqual([]);
  await writeFile(path.join(root, '.work/desktop-smoke-result.json'), JSON.stringify({
    passed: true, profile, checks: ['packaged-frontend', 'desktop-layout', 'native-SQLite-and-OS-credential', 'transactional-stale-write-rejection-through-invoke', 'atomic-service-credential', 'offline-capture', 'abrupt-process-recovery', 'ciphertext-on-disk', 'HTTP-CORS-and-task-recovery-without-resubmission', 'source-upload-while-AI-paused', 'source-pull-original-photo-to-native-SQLite', 'atomic-device-recovery-and-revoked-legacy-credential', 'streaming-audio-after-unclean-process-exit', 'isolated-book-print-preview', 'CDP-PDF-output', 'external-navigation-blocked'],
    note: 'CDP PDF output validates the rendered document; it does not validate the system print/save dialog.',
  }, null, 2));
  process.stdout.write('Desktop runtime smoke checks passed. Artifacts: .work/desktop-smoke-result.json\n');
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(profile, 'failure.png') }).catch(() => {});
    await writeFile(path.join(profile, 'failure.txt'), JSON.stringify({ error: String(error), pages: browser?.contexts().flatMap((context) => context.pages().map((page) => page.url())), body: await page.locator('body').innerText().catch(() => ''), nativeOutput: output, errors }, null, 2));
  }
  throw error;
} finally {
  if (page && !page.isClosed()) {
    try {
      await invoke('vault_clear', { namespace: 'life-scribe-private-v1' });
      await invoke('desktop_test_cleanup');
    } catch {}
  }
  await stop();
  if (fixture && fixture.exitCode === null) { const exited = once(fixture, 'exit'); fixture.kill(); await exited; }
}



