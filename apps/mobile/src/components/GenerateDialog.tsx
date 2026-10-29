import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Switch, Text, View } from 'react-native';
import type { Page } from '@life/core';
import { friendlyError, type Estimate, type MediaConsent } from '@life/ai';
import { BookController, RequestError } from '@life/sync';
import { Button, Dialog, Hint, usePalette } from '@life/ui';
import { ModelServices } from './ModelServices';

const money = (micros: number) => `¥${(micros / 1000000).toFixed(4)}`;

export function GenerateDialog({
  page,
  controller,
  onClose,
  onQueued,
}: {
  page: Page;
  controller: BookController;
  onClose: () => void;
  onQueued: () => void;
}) {
  const c = usePalette();
  const [consent, setConsent] = useState<MediaConsent>({ photos: false, audio: false });
  const [estimate, setEstimate] = useState<Estimate>();
  const [capabilities, setCapabilities] = useState<Estimate['capabilities']>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const library = controller.snapshot();
  const directMode = library.settings.mode !== 'platform';
  const evidence = library.evidence.filter((source) => page.evidenceIds.includes(source.id));
  const photoCount = evidence.filter(
    (source) =>
      source.type === 'photo' &&
      !library.enrichments.some((item) => item.evidenceId === source.id && item.observation),
  ).length;
  const audioCount = evidence.filter(
    (source) =>
      source.type === 'voice' &&
      !library.enrichments.some((item) => item.evidenceId === source.id && item.transcript),
  ).length;
  const hasWords = evidence.some(
    (source) =>
      source.text ||
      library.enrichments.some(
        (item) => item.evidenceId === source.id && (item.transcript || item.observation),
      ),
  );
  const canProduce = hasWords || (photoCount > 0 && consent.photos) || (audioCount > 0 && consent.audio);

  useEffect(() => {
    let live = true;
    setEstimate(undefined);
    setError('');
    void controller
      .estimate(page.id, consent)
      .then((value) => {
        if (live) {
          setEstimate(value);
          setCapabilities(value.capabilities);
        }
      })
      .catch((error: unknown) => {
        if (live)
          setError(error instanceof RequestError ? error.message : '暂时无法连接整理服务。原始记录已保存。');
      });
    return () => {
      live = false;
    };
  }, [controller, page.id, consent.photos, consent.audio]);

  return (
    <Dialog title="把这一页整理成文" onClose={busy ? () => {} : onClose}>
      <Hint>文字将发送到你连接的服务及其模型供应商。原话保留，生成内容先以未校订版本呈现。</Hint>
      {directMode && (
        <Hint>
          直连模式：文字日页始终支持；已配置的看图或转写模型会在本机端点处理对应媒体，画像、分享和生图仍需平台服务。
        </Hint>
      )}
      {photoCount > 0 && (
        <View style={{ gap: 9 }}>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}
          >
            <Text style={{ color: c.ink, fontSize: 14 }}>允许读取 {photoCount} 张照片</Text>
            <Switch
              accessibilityLabel="允许模型读取照片"
              disabled={!capabilities?.vision || busy}
              value={consent.photos}
              onValueChange={(photos) => setConsent({ ...consent, photos })}
              trackColor={{ true: c.green }}
            />
          </View>
          <Hint>
            {capabilities?.vision
              ? `使用 ${capabilities.visionModel} 描述可见内容。原图上传后加密保存，交给模型前移除照片元数据。`
              : '连接的服务尚未启用看图模型，照片仍可保存在书中。'}
          </Hint>
        </View>
      )}
      {audioCount > 0 && (
        <View style={{ gap: 9 }}>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}
          >
            <Text style={{ color: c.ink, fontSize: 14 }}>允许转写 {audioCount} 段录音</Text>
            <Switch
              accessibilityLabel="允许模型转写录音"
              disabled={!capabilities?.asr || busy}
              value={consent.audio}
              onValueChange={(audio) => setConsent({ ...consent, audio })}
              trackColor={{ true: c.green }}
            />
          </View>
          <Hint>
            {capabilities?.asr
              ? `使用 ${capabilities.asrModel} 转写。录音上传后加密保存，机器转写与原声分别保留。`
              : '连接的服务尚未启用语音转写，原声仍可保存和回听。'}
          </Hint>
        </View>
      )}
      {!canProduce && <Hint>这一页还没有可整理的文字。可以开启可用的读图或转写，也可以先补一句背景。</Hint>}
      {estimate ? (
        <View style={{ gap: 10, borderWidth: 1, borderColor: c.line, borderRadius: 8, padding: 16 }}>
          <Hint>写作模型：{estimate.model || '尚未连接'}</Hint>
          <Hint>整理与事实复核：{money(estimate.breakdown.draftMicros)}</Hint>
          <Hint>
            看图：{money(estimate.breakdown.visionMicros)} · 转写：{money(estimate.breakdown.asrMicros)}
          </Hint>
          <Text style={{ color: c.ink, fontSize: 15 }}>本次预留估算 {money(estimate.estimatedMicros)}</Text>
          <Hint>
            本月预算 ¥{(library.settings.monthlyBudgetMicros / 1000000).toFixed(2)}
            。按服务配置单价估算，供应商账单为准；录音时长会在上传后再次核实，高于本次授权时不会开始调用模型。
          </Hint>
          {!estimate.configured && <Hint>{friendlyError('MODEL_NOT_CONFIGURED')}</Hint>}
        </View>
      ) : !error ? (
        <ActivityIndicator color={c.green} />
      ) : null}
      {error ? <Hint>{error}</Hint> : null}
      {estimate && <ModelServices disclosure={estimate.disclosure} />}
      <Button
        disabled={
          !estimate?.configured ||
          !estimate.disclosure ||
          !canProduce ||
          estimate.estimatedMicros > library.settings.monthlyBudgetMicros ||
          library.settings.aiPaused
        }
        busy={busy}
        onPress={() => {
          if (!estimate) return;
          setBusy(true);
          void controller
            .queueDraft(page.id, {
              mediaConsent: consent,
              authorizedMaxMicros: estimate.estimatedMicros,
              authorizedDisclosure: estimate.disclosure?.revision,
              authorizedServiceUrl: estimate.serviceUrl,
            })
            .then(onQueued)
            .catch((error: unknown) => setError(error instanceof Error ? error.message : '暂时无法整理。'))
            .finally(() => setBusy(false));
        }}
      >
        {consent.photos || consent.audio ? '确认上传并整理' : '确认整理文字'}
      </Button>
    </Dialog>
  );
}
