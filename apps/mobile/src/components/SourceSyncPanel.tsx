import React, { useEffect, useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import {
  sourceSyncPolicySchema,
  type SourceSyncPolicy,
  type Library,
  type StorageDisclosure,
  type SourceSyncReason,
} from '@life/core';
import { friendlyError } from '@life/ai';
import type { BookController } from '@life/sync';
import { Button, Field, Hint, serif, usePalette } from '@life/ui';
import { automationEnvironment } from '../automationEnvironment';
import { SourceReview } from './SourceReview';
import { BookReview } from './BookReview';

const reasons: Record<SourceSyncReason, string> = {
  disabled: '目前只保存在本机，等待你授权素材同步。',
  paused: '素材同步已暂停，仍可记录与阅读。',
  offline: '等待联网后继续上传。',
  wifi: '等待确认连接到 Wi-Fi。',
  charging: '等待确认设备正在充电。',
  authorization: '同步设置已改变，等待重新查看并授权。',
  disclosure: '存储说明已有变化，等待重新查看并授权。',
  idle: '当前没有正在上传的素材。',
  working: '素材已排队，按条件继续上传。',
  error: '有素材需要处理，原件仍在本机。',
  deferred: '等待下次执行继续上传。',
};
const choices = [
  ['manual', '手动同步'],
  ['when-ready', '符合条件时'],
  ['daily', '每天定时'],
] as const;
export function SourceSyncPanel({ controller, library }: { controller: BookController; library: Library }) {
  const c = usePalette();
  const settings = library.settings;
  const [policy, setPolicy] = useState<SourceSyncPolicy>(() => ({
    ...settings.sourceSyncPolicy,
    timezone: settings.sourceSyncGrant
      ? settings.sourceSyncPolicy.timezone
      : Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
  const [disclosure, setDisclosure] = useState<StorageDisclosure>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const connectionVersion = JSON.stringify(library.deviceConnections);
  useEffect(() => {
    let live = true;
    setDisclosure(undefined);
    void controller.sources
      .disclosure(settings.apiUrl)
      .then((value) => {
        if (live) setDisclosure(value);
      })
      .catch(() => {
        if (live) setError('暂时无法读取存储说明，联网后可刷新。本机素材仍然保留。');
      });
    return () => {
      live = false;
    };
  }, [controller, settings.apiUrl, refresh, connectionVersion]);
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (error) {
      setError(
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? friendlyError(error.code)
          : '这次没有完成，本机原件仍保留。请重试。',
      );
    } finally {
      setBusy(false);
    }
  };
  const run = () =>
    controller.sources
      .run({ environment: automationEnvironment, deadline: Date.now() + 20000 }, true)
      .then(() =>
        controller.books.run({ environment: automationEnvironment, deadline: Date.now() + 20000 }, true),
      );
  const latest = new Map<string, Library['sourceOutbox'][number]>();
  for (const item of library.sourceOutbox)
    if (item.serviceUrl === settings.apiUrl && item.status !== 'cancelled') latest.set(item.evidenceId, item);
  const items = [...latest.values()];
  const waiting = items.filter((item) => ['queued', 'uploading'].includes(item.status)).length;
  const uploaded = items.filter((item) => item.status === 'uploaded').length;
  const failed = items.filter((item) => item.status === 'failed');
  const valid = sourceSyncPolicySchema.safeParse(policy).success && Object.values(policy.types).some(Boolean);
  const shownDisclosure = disclosure ?? settings.sourceSyncGrant?.disclosure;
  const toggle = (label: string, value: boolean, onChange: (value: boolean) => void) => (
    <View style={{ flexDirection: 'row', gap: 16, alignItems: 'center', justifyContent: 'space-between' }}>
      <Text style={{ color: c.ink, fontSize: 14, flex: 1 }}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        disabled={busy}
        trackColor={{ true: c.green }}
      />
    </View>
  );
  return (
    <View
      style={{
        backgroundColor: c.surface,
        borderWidth: 1,
        borderColor: c.line,
        borderRadius: 9,
        padding: 24,
        gap: 18,
      }}
      testID="source-sync-panel"
    >
      <Text style={{ color: c.ink, fontFamily: serif, fontSize: 21 }}>素材先收好，再按条件同步</Text>
      <Hint>
        同步将所选类型的现有与新增原始素材保存到已连接服务。AI 处理沿用独立授权与暂停开关，暂停 AI
        后仍可同步。
      </Hint>
      <Text selectable style={{ color: c.muted, fontSize: 12 }}>
        {settings.apiUrl}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(
          [
            ['upload', '只上传到服务端'],
            ['both', '上传并取回'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            disabled={busy}
            variant={policy.direction === value ? 'primary' : 'secondary'}
            onPress={() => setPolicy({ ...policy, direction: value })}
          >
            {label}
          </Button>
        ))}
      </View>
      {policy.direction === 'both' && (
        <Hint>
          取回同一服务空间中所选类型的原始素材。服务端对已关联素材的删除也会移除本机及其关联副本；取消某种类型不会阻止已关联素材的删除。不同内容会保留双方，等你决定。此项暂不合并书页版本。
        </Hint>
      )}
      {toggle('同步书页修订历史', policy.book, (book) => setPolicy({ ...policy, book }))}
      {policy.book && (
        <Hint>书页会携带原始素材指纹、版本历史和分叉关系；冲突会留在审阅区，不自动覆盖手改或锁定内容。</Hint>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {choices.map(([value, label]) => (
          <Button
            key={value}
            disabled={busy}
            variant={policy.schedule === value ? 'primary' : 'secondary'}
            onPress={() => setPolicy({ ...policy, schedule: value })}
          >
            {label}
          </Button>
        ))}
      </View>
      {policy.schedule === 'daily' && (
        <>
          <Field
            label="素材同步时区"
            value={policy.timezone}
            onChangeText={(timezone) => setPolicy({ ...policy, timezone })}
            autoCapitalize="none"
            placeholder="Asia/Shanghai"
          />
          <Field
            label="素材同步时间（24 小时）"
            value={policy.time}
            onChangeText={(time) => setPolicy({ ...policy, time })}
            placeholder="02:00"
          />
          <Hint>
            到设定时间后择机上传此前收好的素材；错过时下次打开补做。下方“现在按条件同步”可提前处理。
          </Hint>
        </>
      )}
      {toggle('同步文字原话', policy.types.text, (text) =>
        setPolicy({ ...policy, types: { ...policy.types, text } }),
      )}
      {toggle('同步原始照片', policy.types.photos, (photos) =>
        setPolicy({ ...policy, types: { ...policy.types, photos } }),
      )}
      {toggle('同步原始录音', policy.types.audio, (audio) =>
        setPolicy({ ...policy, types: { ...policy.types, audio } }),
      )}
      {toggle('素材仅在 Wi-Fi 下上传', policy.wifiOnly, (wifiOnly) => setPolicy({ ...policy, wifiOnly }))}
      {toggle('素材仅在充电时上传', policy.chargingOnly, (chargingOnly) =>
        setPolicy({ ...policy, chargingOnly }),
      )}
      {Platform.OS === 'web' && (
        <Hint>
          浏览器和桌面无法确认 Wi-Fi 类型，保留此条件会等待。也可明确允许任意网络。充电状态未知时同样等待。
        </Hint>
      )}
      {shownDisclosure ? (
        <View style={{ gap: 8, borderWidth: 1, borderColor: c.line, borderRadius: 8, padding: 14 }}>
          <Text style={{ color: c.ink, fontSize: 14 }}>素材存储说明</Text>
          {!disclosure && <Hint>以下为授权时保存的说明，联网后可刷新。</Hint>}
          <Hint>服务方：{shownDisclosure.policy.name || '未披露'}</Hint>
          <Hint>存储地区：{shownDisclosure.policy.region || '未披露，无法确认是否跨境保存。'}</Hint>
          <Hint>
            保存与删除：{shownDisclosure.policy.retention || '未披露，请核实服务方的保留与删除规则。'}
          </Hint>
          <Hint>
            备份保留：{shownDisclosure.policy.backups || '未披露；删除主存储不表示供应商备份立即清除。'}
          </Hint>
          {shownDisclosure.policy.privacyUrl && (
            <Text selectable style={{ color: c.muted, fontSize: 12 }}>
              {shownDisclosure.policy.privacyUrl}
            </Text>
          )}
          <Hint>
            以上由连接服务声明，尚未独立核验。原始媒体会保留原文件信息；你可以只同步文字。真实照片不进入分享或社区。
          </Hint>
        </View>
      ) : (
        <Hint>等待读取已保存连接的存储说明。缺失说明不会被视为已披露。</Hint>
      )}
      <Button
        variant="quiet"
        disabled={busy}
        onPress={() => {
          setError('');
          setRefresh((value) => value + 1);
        }}
      >
        刷新素材存储说明
      </Button>
      <Button
        busy={busy}
        disabled={
          !valid ||
          !disclosure ||
          settings.mode !== 'platform' ||
          (policy.direction === 'both' && !disclosure.scopeId)
        }
        onPress={() =>
          void act(async () => {
            await controller.sources.configure(policy, {
              serviceUrl: settings.apiUrl,
              revision: disclosure!.revision,
              scopeId: disclosure!.scopeId,
            });
            await controller.sources.run({
              environment: automationEnvironment,
              deadline: Date.now() + 20000,
            });
            await controller.books.run({ environment: automationEnvironment, deadline: Date.now() + 20000 });
          })
        }
      >
        确认同步范围并保存授权
      </Button>
      {settings.sourceSyncGrant && (
        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            disabled={busy || settings.sourceSyncPaused}
            onPress={() => void act(run)}
          >
            现在按条件同步
          </Button>
          <Button
            variant="secondary"
            busy={busy}
            onPress={() => void act(() => controller.sources.pause(!settings.sourceSyncPaused))}
          >
            {settings.sourceSyncPaused ? '继续素材同步' : '暂停素材同步'}
          </Button>
          <Button
            variant="quiet"
            disabled={busy}
            onPress={() => void act(() => controller.sources.disable())}
          >
            停用素材同步
          </Button>
        </View>
      )}
      <Text style={{ color: c.ink, fontSize: 14 }} testID="source-sync-counts">
        已上传 {uploaded} · 等待 {waiting} · 需处理 {failed.length}
      </Text>
      <Text style={{ color: c.ink, fontSize: 14 }} testID="source-sync-status">
        {busy
          ? '正在检查同步条件…'
          : reasons[library.sourceSyncStatus?.reason ?? (settings.sourceSyncGrant ? 'idle' : 'disabled')]}
      </Text>
      {failed.slice(0, 10).map((item) => (
        <View key={item.id} style={{ gap: 8 }}>
          <Hint>
            {library.evidence.find((source) => source.id === item.evidenceId)?.occurredOn} ·{' '}
            {friendlyError(item.errorCode ?? 'SYNC_FAILED')}
          </Hint>
          <Button
            variant="secondary"
            disabled={busy || !settings.sourceSyncGrant || settings.sourceSyncPaused}
            onPress={() =>
              void act(async () => {
                await controller.sources.retry(item.id);
                await run();
              })
            }
          >
            重试这份素材
          </Button>
        </View>
      ))}
      <SourceReview library={library} controller={controller} />
      <BookReview library={library} controller={controller} />
      {library.sourceSyncStatus?.errorCode && (
        <Hint>{friendlyError(library.sourceSyncStatus.errorCode)}</Hint>
      )}
      <Hint>
        断线后只补传缺失部分；以“已上传”的服务回执为准。停用会停止后续上传，已发出的请求可能完成；已上传副本随素材删除请求同步清理，备份保留以服务声明为准。
      </Hint>
      <Hint>
        {Platform.OS === 'web'
          ? '当前在应用打开时检查；关闭或休眠后下次打开继续。'
          : '系统择机后台执行，锁屏可能等待解锁；重新打开时继续。'}
      </Hint>
      {error && <Hint>{error}</Hint>}
    </View>
  );
}
