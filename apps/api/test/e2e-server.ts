// Local protocol fixture only. This process never reads vendor credentials or contacts a real model.
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import sharp from 'sharp';
import type { BlobStore } from '../src/media';
import { MediaService } from '../src/media';
import { DataCipher, MemoryRepository } from '../src/repository';
import { DraftService } from '../src/service';
import { createApp } from '../src/app';

const port = Number(process.env.LIFE_SCRIBE_FIXTURE_PORT ?? 4010);
const testOrigin = process.env.PREVIEW_PORT ?? '8082';
const provider = new Hono();
provider.use(
  '*',
  cors({
    origin: [`http://localhost:${testOrigin}`, `http://127.0.0.1:${testOrigin}`],
    allowHeaders: ['Content-Type', 'Authorization'],
    allowMethods: ['POST', 'OPTIONS'],
  }),
);
provider.post('/v1/chat/completions', async (c) => {
  const payload = await c.req.json();
  if (JSON.stringify(payload.messages[1]?.content).includes('费用待确认验收'))
    return c.json({ choices: [{ message: { content: '{}' } }] }); // Deliberately omit usage in this synthetic case.
  let value: unknown;
  if (payload.messages[0].content.startsWith('把文字片段提炼成一张非纪实插画'))
    value = { scene: 'An abstract mint plant on a windowsill in soft green shapes', alt: '窗边的薄荷意象' };
  else if (payload.messages[0].content.startsWith('检查这张 AI 生成插画'))
    value = {
      safe: true,
      hasPeople: false,
      identifiablePeople: false,
      photorealistic: false,
      readableText: false,
      identifyingDetails: false,
      reason: '本地协议测试画面',
    };
  else if (payload.model === 'vision-protocol-fixture') value = { observation: '画面中有一片浅绿色。' };
  else if (payload.messages[0].content.startsWith('为用户准备一份与私书原文分开的分享文本')) {
    value = {
      title: payload.messages[0].content.includes('L4 虚构化') ? '虚构的小城' : '沿途的一页',
      text: payload.messages[0].content.includes('L4 虚构化')
        ? '在那座虚构的小城，一位旅人把心事折成纸船，交给了想象中的河流。'
        : '在一个温暖的季节，一位旅人想起了一段平静的时光。',
    };
  } else if (payload.messages[0].content.startsWith('对最终待分享的 title/text 做隐私体检')) {
    const { candidate } = JSON.parse(payload.messages[1].content);
    const risks = ['张小明', '星河科技']
      .filter((word) => `${candidate.title}\n${candidate.text}`.includes(word))
      .map((word) => ({ category: 'person', excerpt: word, reason: '仍有可识别姓名或机构。' }));
    value = { score: risks.length ? 75 : 0, risks, hasOtherPeople: true };
  } else if (
    payload.messages[0].content.includes('核对自传') ||
    payload.messages[0].content.includes('核对双面小传')
  )
    value = { supported: true };
  else if (payload.messages[0].content.includes('章首双面小传')) {
    const { sources, corrections } = JSON.parse(payload.messages[1].content);
    const source = sources.find((source: { text: string }) => source.text.includes('图书馆'));
    value = {
      title: '图书馆与海边的愿望',
      real: corrections.length
        ? []
        : [
            {
              text: '这段记录里，你提到了去图书馆。',
              kind: 'theme',
              citations: [{ evidenceId: source.evidenceId, field: 'text', quote: '今天去了图书馆。' }],
            },
          ],
      imagined: [
        {
          text: '你说过想有一天住在海边。',
          kind: 'wish',
          citations: [{ evidenceId: source.evidenceId, field: 'text', quote: '我想有一天住在海边。' }],
        },
      ],
    };
  } else {
    const { sources } = JSON.parse(payload.messages[1].content) as {
      sources: {
        id: string;
        userWords: string;
        machineEnrichment?: { transcript?: string; observation?: string };
      }[];
    };
    if (sources.some((source) => source.userWords.includes('重开恢复验收')))
      await new Promise((resolve) => setTimeout(resolve, 2500));
    value = {
      title: '被收好的一天',
      statements: sources.map((source) => ({
        text: source.machineEnrichment?.observation
          ? '你留下一张浅绿色的照片。'
          : source.machineEnrichment?.transcript || source.userWords,
        kind: source.machineEnrichment?.observation ? 'observed' : 'reported',
        evidenceIds: [source.id],
      })),
      imaginedText: '',
    };
  }
  return c.json({
    choices: [{ message: { content: JSON.stringify(value) } }],
    usage: { prompt_tokens: 100, completion_tokens: 30 },
  });
});
provider.post('/v1/audio/transcriptions', async (c) => {
  const form = await c.req.formData();
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return c.json({ error: 'missing_audio' }, 400);
  return c.json({ text: '这是一段协议测试录音的转写。' });
});

const rows = new Map<string, string>();
const blobs: BlobStore = {
  async get(key) {
    return rows.get(key) ?? null;
  },
  async put(key, value) {
    rows.set(key, value);
  },
  async remove(key) {
    rows.delete(key);
  },
};
const repository = new MemoryRepository();
const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
const service = new DraftService(
  repository,
  {
    baseUrl: `http://127.0.0.1:${port}/model/v1`,
    apiKey: 'local-fixture-only',
    model: 'text-protocol-fixture',
    providerPolicies: {
      text: {
        name: '本地协议夹具（非真实供应商）',
        region: '本机协议测试',
        retention: '仅测试进程内存；测试结束后移除，不用于训练。',
        downstream: '同一测试进程，无外部服务商。',
      },
    },
    visionModel: 'vision-protocol-fixture',
    asrModel: 'asr-protocol-fixture',
    inputPriceMicros: 1,
    outputPriceMicros: 5,
    asrPriceMicrosPerMinute: 0,
    imageBaseUrl: `http://127.0.0.1:${port}/model/v1`,
    imageModel: 'image-protocol-fixture',
    imagePriceMicros: 2000,
    imageWeeklyLimit: 3,
  },
  undefined,
  media,
);
const image = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#cbd8ba' } })
  .png()
  .toBuffer();
const generatedImage = await sharp(
  Buffer.from(
    '<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg"><rect width="512" height="512" fill="#e8d8b5"/><circle cx="256" cy="210" r="145" fill="#84ab7a"/><path d="M160 310h192l-35 150H195z" fill="#a36f4f"/></svg>',
  ),
)
  .png()
  .toBuffer();
provider.post('/v1/images/generations', (c) =>
  c.json({ data: [{ b64_json: generatedImage.toString('base64') }] }),
);
const app = new Hono();
app.route('/model', provider);
app.get(
  '/fixture/photo',
  (c) => new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png' } }),
);
app.route(
  '/',
  createApp(
    service,
    async (owner, id) => {
      void service.process(owner, id);
    },
    [
      'http://localhost:8081',
      'http://127.0.0.1:8081',
      'http://localhost:8082',
      'http://127.0.0.1:8082',
      `http://localhost:${testOrigin}`,
      `http://127.0.0.1:${testOrigin}`,
      'http://tauri.localhost',
      'tauri://localhost',
    ],
    'billing-fixture-operator-only'.padEnd(64, 'x'),
  ),
);
let usingExistingServer = false;
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port });
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    usingExistingServer = true;
    process.stdout.write(`life-scribe local protocol fixture already running http://127.0.0.1:${port}\n`);
    return;
  }
  throw error;
});
process.stdout.write('life-scribe local protocol fixture http://127.0.0.1:4010 (not a real AI provider)\n');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
process.on('exit', () => {
  if (!usingExistingServer) server.close();
});
