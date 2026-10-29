import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Image, Text, View } from 'react-native';
import {
  illustrationCurrent,
  illustrationStyles,
  pageShareText,
  type Illustration,
  type IllustrationStyle,
  type Page,
} from '@life/core';
import { friendlyError, type Estimate } from '@life/ai';
import { BookController, RequestError } from '@life/sync';
import { Button, Dialog, Field, Hint, Pill, usePalette } from '@life/ui';
import { ModelServices } from './ModelServices';

function IllustrationItem({ art, controller }: { art: Illustration; controller: BookController }) {
  const c = usePalette();
  const [uri, setUri] = useState('');
  const [error, setError] = useState('');
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = illustrationCurrent(library, art);
  const job = library.jobs.find((item) => item.illustrationId === art.id);
  useEffect(() => {
    let active = true;
    if (art.image)
      void controller.vault
        .readAsset(art.image.assetId)
        .then((bytes) => {
          if (active) setUri(bytes ? `data:image/png;base64,${bytes}` : '');
        })
        .catch(() => {
          if (active) setError('图片暂时无法读取。');
        });
    return () => {
      active = false;
    };
  }, [art.image?.assetId, controller]);
  async function act(action: () => Promise<void>) {
    try {
      await action();
    } catch {
      setError('这次没有保存成功，请重试。');
    }
  }
  return (
    <View style={{ gap: 10, paddingVertical: 16, borderTopWidth: 1, borderColor: c.line }}>
      <Pill>{`显影 · AI 插画 / 非实拍 · ${illustrationStyles[art.style]}`}</Pill>
      {uri ? (
        <Image
          accessibilityRole="image"
          testID="generated-illustration"
          accessibilityLabel={art.alt || 'AI 生成插画'}
          source={{ uri }}
          style={{ width: '100%', aspectRatio: art.image!.width / art.image!.height, borderRadius: 8 }}
          resizeMode="contain"
        />
      ) : (
        <Hint>
          {job && ['queued', 'running'].includes(job.status)
            ? '显影处理中，可以先关闭这一页。'
            : '本次尚无可用的显影图。'}
        </Hint>
      )}
      {art.alt ? <Text style={{ color: c.muted }}>{art.alt}</Text> : null}
      {art.model ? <Hint>生图模型：{art.model}。这张图属于想象层，不作为事实依据。</Hint> : null}
      {!current && <Hint>原书页或分享文字已有变化，这张旧图不会用于当前版本的导出。</Hint>}
      {art.image && !art.serverValidated && (
        <Hint>这张图来自备份，仅供私书阅读。分享插画需要为当前候选重新生成和检查。</Hint>
      )}
      {job?.errorCode && <Hint>{friendlyError(job.errorCode)}</Hint>}
      {error ? <Hint>{error}</Hint> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {art.image && current && (
          <Button
            variant="secondary"
            onPress={() => void act(() => controller.reviewIllustration(art.id, !art.reviewed))}
          >
            {art.reviewed ? '取消选用这张图' : '我已核对，选用这张图'}
          </Button>
        )}
        <Button variant="quiet" onPress={() => void act(() => controller.removeIllustration(art.id))}>
          {job && ['queued', 'running'].includes(job.status) ? '取消这次显影' : '移除这张显影'}
        </Button>
      </View>
    </View>
  );
}

export function IllustrationGallery({
  controller,
  pageId,
  shareId,
}: {
  controller: BookController;
  pageId: string;
  shareId?: string;
}) {
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return (
    <View>
      {library.illustrations
        .filter((art) => art.pageId === pageId && art.shareId === shareId)
        .map((art) => (
          <IllustrationItem key={art.id} art={art} controller={controller} />
        ))}
    </View>
  );
}

export function IllustrationDialog({
  controller,
  page,
  shareId,
  onClose,
}: {
  controller: BookController;
  page: Page;
  shareId?: string;
  onClose: () => void;
}) {
  const c = usePalette();
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const share = library.shares.find((item) => item.id === shareId);
  const [sourceRevision] = useState(page.revision);
  const [shareRevision] = useState(share?.revision);
  const [fragment, setFragment] = useState((share ? share.text : pageShareText(page)).slice(0, 2000));
  const [style, setStyle] = useState<IllustrationStyle>('watercolor');
  const [estimate, setEstimate] = useState<Estimate>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = library.jobs.some(
    (job) =>
      job.kind === 'illustration' && job.pageId === page.id && ['queued', 'running'].includes(job.status),
  );
  const options = { pageId: page.id, fragment, style, shareId, sourceRevision, shareRevision };
  const current = sourceRevision === page.revision && (!shareId || shareRevision === share?.revision);
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (error) {
      setError(error instanceof RequestError ? error.message : '这次没有完成，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={shareId ? '为分享文字显影' : '把这段文字显影'} onClose={busy ? () => {} : onClose}>
      <Hint>
        只发送你选中的文字片段到连接服务与模型，先抽象化身份细节，再生成插画并检查画面。原图与原声不发送给生图模型。插画属于想象层。
      </Hint>
      <Field
        label="本次显影片段（原文中的连续选段，最多 2000 字）"
        value={fragment}
        onChangeText={(value) => {
          setFragment(value);
          setEstimate(undefined);
        }}
        multiline
        maxLength={2000}
        editable={!busy && !pending}
        style={{ minHeight: 130 }}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(Object.entries(illustrationStyles) as [IllustrationStyle, string][]).map(([key, label]) => (
          <Button
            key={key}
            variant={style === key ? 'primary' : 'secondary'}
            disabled={busy || pending}
            onPress={() => {
              setStyle(key);
              setEstimate(undefined);
            }}
          >
            {label}
            {style === key ? ' · 已选' : ''}
          </Button>
        ))}
      </View>
      {!current && <Hint>原书页或分享文字已有变化，请关闭后重新选择片段。</Hint>}
      {busy && <ActivityIndicator color={c.green} />}
      {error ? <Hint>{error}</Hint> : null}
      {estimate ? (
        <View style={{ gap: 10 }}>
          <Hint>
            生图：{estimate.capabilities.imageModel || '尚未配置'} · 画面检查：
            {estimate.capabilities.visionModel || '尚未配置'}
          </Hint>
          <Text style={{ color: c.ink }}>
            本次费用预留 ¥{(estimate.estimatedMicros / 1000000).toFixed(4)}
          </Text>
          <Hint>
            包含提示词、生图和画面检查。图片费用按服务配置估算，以供应商账单为准；检查不通过仍记录已发生的费用，不自动重试。
          </Hint>
          {estimate.capabilities.imageQuota && (
            <Hint>
              本周显影 {estimate.capabilities.imageQuota.used} / {estimate.capabilities.imageQuota.limit} 次 ·
              周一 00:00 UTC 更新
            </Hint>
          )}
          {!estimate.capabilities.image && <Hint>{friendlyError('IMAGE_NOT_CONFIGURED')}</Hint>}
          <ModelServices disclosure={estimate.disclosure} />
          <Button
            busy={busy}
            disabled={
              !current ||
              pending ||
              !estimate.capabilities.image ||
              !estimate.disclosure ||
              library.settings.aiPaused ||
              estimate.estimatedMicros > library.settings.monthlyBudgetMicros ||
              (estimate.capabilities.imageQuota
                ? estimate.capabilities.imageQuota.used >= estimate.capabilities.imageQuota.limit
                : false)
            }
            onPress={() =>
              void act(async () => {
                await controller.queueIllustration(
                  options,
                  estimate.estimatedMicros,
                  estimate.disclosure?.revision,
                  estimate.serviceUrl,
                );
                setEstimate(undefined);
              })
            }
          >
            确认发送并显影
          </Button>
        </View>
      ) : (
        <Button
          disabled={!current || pending || busy || !fragment.trim()}
          onPress={() => void act(async () => setEstimate(await controller.estimateIllustration(options)))}
        >
          查看显影费用
        </Button>
      )}
      <IllustrationGallery controller={controller} pageId={page.id} shareId={shareId} />
    </Dialog>
  );
}
