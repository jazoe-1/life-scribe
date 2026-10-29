import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { createVault } from '@life/platform';
import { BookController } from './index';

it('rejects stale edits even when two controllers share a vault and reloads for an explicit retry', async () => {
  const vault = await createVault(`shared-controller-${crypto.randomUUID()}`);
  const first = new BookController(vault);
  const second = new BookController(vault);
  await first.initialize();
  await second.initialize();
  await first.addEvidence({ type: 'text', text: 'first human record', date: '2026-10-25' });
  await expect(
    second.addEvidence({ type: 'text', text: 'unsaved second record', date: '2026-10-25' }),
  ).rejects.toThrow('VAULT_WRITE_CONFLICT');
  expect(second.snapshot().evidence.map((item) => item.text)).toEqual(['first human record']);
  await second.addEvidence({ type: 'text', text: 'retried second record', date: '2026-10-25' });
  const latest = new BookController(vault);
  await latest.initialize();
  expect(latest.snapshot().evidence.map((item) => item.text)).toEqual([
    'first human record',
    'retried second record',
  ]);
  await expect(first.saveSettings({ bookTitle: 'stale human title' })).rejects.toThrow(
    'VAULT_WRITE_CONFLICT',
  );
  expect(first.snapshot().settings.bookTitle).toBe(latest.snapshot().settings.bookTitle);
});

it('cannot resurrect deleted evidence from a stale background snapshot', async () => {
  const name = `delete-conflict-${crypto.randomUUID()}`;
  const first = new BookController(await createVault(name));
  await first.initialize();
  const id = await first.addEvidence({ type: 'text', text: 'deleted private record' });
  const background = new BookController(await createVault(name));
  await background.initialize({ recoverCaptures: false });
  await first.update((library) => ({ ...library, evidence: [], pages: [] }));
  await expect(background.addEvidence({ type: 'text', text: 'new record' })).rejects.toThrow(
    'VAULT_WRITE_CONFLICT',
  );
  expect(background.snapshot().evidence.find((item) => item.id === id)).toBeUndefined();
  expect((await first.vault.load())?.evidence).toEqual([]);
});

it('does not reclaim a foreground recording when initializing a background runtime', async () => {
  const name = `background-capture-${crypto.randomUUID()}`;
  const foreground = new BookController(await createVault(name));
  await foreground.initialize();
  const id = await foreground.beginCapture({
    type: 'voice',
    mimeType: 'audio/webm',
    originalName: 'recording.webm',
  });
  const background = new BookController(await createVault(name));
  await background.initialize({ recoverCaptures: false });
  expect(background.snapshot().captureDrafts.find((item) => item.id === id)?.status).toBe('recording');
});
