import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());

it('hydrates account exports with complete remote media assets from the manifest', async () => {
  const controller = new BookController(await createVault(`account-export-${crypto.randomUUID()}`));
  await controller.initialize();
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/v1/data/export'))
        return Response.json({
          format: 'life-scribe-account-v1',
          mediaManifest: {
            originals: [
              { complete: true, deleted: false, downloadPath: '/v1/data/export/original/original' },
              { complete: false, deleted: false, downloadPath: '/v1/data/export/original/pending' },
            ],
            generatedImages: [
              { downloadPath: '/v1/data/export/generated/art-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
            ],
          },
        });
      if (url.endsWith('/original/original'))
        return Response.json({ asset: { id: 'original', mimeType: 'image/png', base64: 'AAAA' } });
      if (url.endsWith('/generated/art-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))
        return Response.json({ asset: { id: 'art-a', mimeType: 'image/png', base64: 'BBBB' } });
      return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
    }),
  );
  const exported = JSON.parse(await controller.exportAccountData()) as {
    mediaAssets: { originals: { base64: string }[]; generatedImages: { base64: string }[] };
  };
  expect(exported.mediaAssets.originals.map((asset) => asset.base64)).toEqual(['AAAA']);
  expect(exported.mediaAssets.generatedImages.map((asset) => asset.base64)).toEqual(['BBBB']);
  expect(calls).toHaveLength(3);
});
