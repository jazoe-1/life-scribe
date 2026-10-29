import React, { useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import type { Evidence, Library, SourceConflict } from '@life/core';
import type { BookController } from '@life/sync';
import { friendlyError } from '@life/ai';
import { checksumText } from '@life/platform';
import { Button, Hint, usePalette } from '@life/ui';
import { usePrivateAudio } from '../hooks/usePrivateAudio';

function Original({
  source,
  assetId,
  checksum,
  controller,
  label,
}: {
  source: Evidence;
  assetId?: string;
  checksum?: string;
  controller: BookController;
  label: string;
}) {
  const c = usePalette();
  const [uri, setUri] = useState('');
  const [error, setError] = useState('');
  const { player, status } = usePrivateAudio();
  useEffect(() => {
    let live = true;
    if (assetId && source.mimeType)
      void controller.vault
        .readAsset(assetId)
        .then(async (bytes) => {
          if (!bytes || (checksum && (await checksumText(bytes)) !== checksum))
            throw new Error('Missing retained media');
          if (!live) return;
          const next = `data:${source.mimeType};base64,${bytes}`;
          if (source.type === 'voice') player.replace({ uri: next });
          setUri(next);
        })
        .catch(() => {
          if (live) setError('暂时无法读取这份保留材料，请先保留备份。');
        });
    return () => {
      live = false;
    };
  }, [assetId, checksum, source.mimeType, source.type, controller, player]);
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: c.ink, fontWeight: '600' }}>{label}</Text>
      <Hint>
        {source.occurredOn} · {source.type === 'text' ? '文字' : source.type === 'photo' ? '照片' : '录音'} ·{' '}
        {source.timezone}
      </Hint>
      <Text selectable style={{ color: c.ink, lineHeight: 24 }}>
        {source.text || '这份材料没有文字说明。'}
      </Text>
      {source.type === 'photo' && uri && (
        <Image
          accessibilityRole="image"
          accessibilityLabel={`${label}的原始照片`}
          source={{ uri }}
          style={{ width: '100%', height: 200 }}
          resizeMode="contain"
          onError={() => setError('暂时无法显示照片，保留的文件仍在本机。')}
        />
      )}
      {source.type === 'voice' && uri && (
        <Button
          variant="quiet"
          onPress={() => {
            try {
              if (status.playing) player.pause();
              else {
                if (status.didJustFinish) void player.seekTo(0);
                player.play();
              }
            } catch {
              setError('暂时无法播放，保留的录音仍在本机。');
            }
          }}
        >
          {status.playing ? `暂停${label}录音` : `试听${label}录音`}
        </Button>
      )}
      {(error || status.error) && <Hint>{error || '暂时无法播放，保留的录音仍在本机。'}</Hint>}
    </View>
  );
}

function Conflict({ item, controller }: { item: SourceConflict; controller: BookController }) {
  const c = usePalette();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const resolve = async (choice: 'local' | 'both') => {
    setBusy(true);
    setError('');
    try {
      await controller.sources.incoming.resolve(item.id, choice);
    } catch (error) {
      setError(
        friendlyError(
          error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SYNC_FAILED',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      testID="source-conflict"
      style={{ gap: 12, borderWidth: 1, borderColor: c.line, borderRadius: 8, padding: 16 }}
    >
      <Text style={{ color: c.ink }}>
        {item.remote.source.occurredOn} ·{' '}
        {item.reason === 'source' ? '同一份素材有不同内容' : '原文件编号对应不同文件'}
      </Text>
      <Hint>
        {item.archived ? '从备份恢复的保留材料，不带联网授权。' : '双方原件已分别保存在本机，等你核对。'}
      </Hint>
      <Text style={{ color: c.ink }} testID="source-conflict-resolution">
        {item.resolution === 'pending'
          ? '待你决定'
          : item.resolution === 'local'
            ? '已选择保留本机，服务端版本仍在此保留'
            : '已另存服务端副本，双方材料均保留'}
      </Text>
      <Button variant="quiet" onPress={() => setExpanded(!expanded)}>
        {expanded ? '收起双方材料' : '查看双方材料'}
      </Button>
      {expanded && (
        <>
          {item.localSource ? (
            <Original
              source={item.localSource}
              assetId={item.localSource.assetId}
              controller={controller}
              label="本机保留版本"
            />
          ) : (
            <Hint>本机没有同编号的文字素材，存在文件编号冲突。</Hint>
          )}
          <Original
            source={item.remote.source}
            assetId={item.remoteAssetId}
            checksum={item.remote.assetChecksum}
            controller={controller}
            label="服务端保留版本"
          />
          <Hint>
            另存副本会添加一份新素材，同一天的手改或锁定正文保持原样。副本需由你手动整理；以后删除关联的原素材时，它也会一并移除。
          </Hint>
          {item.resolution !== 'both' && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <Button
                variant="secondary"
                disabled={busy || item.resolution === 'local'}
                onPress={() => void resolve('local')}
              >
                保留本机，暂不合并
              </Button>
              <Button busy={busy} onPress={() => void resolve('both')}>
                保留两份，另存服务端副本
              </Button>
            </View>
          )}
        </>
      )}
      {error && <Hint>{error}</Hint>}
    </View>
  );
}

export function SourceReview({ library, controller }: { library: Library; controller: BookController }) {
  const c = usePalette();
  const conflicts = [...library.sourceConflicts].sort(
    (a, b) => Number(b.resolution === 'pending') - Number(a.resolution === 'pending'),
  );
  const [limit, setLimit] = useState(10);
  const [error, setError] = useState('');
  return (
    <View testID="source-review" style={{ gap: 14 }}>
      <Text style={{ color: c.ink }} testID="source-pull-counts">
        已取回 {library.sourceReplicas.length} · 下载中{' '}
        {library.sourceDownloads.filter((item) => !item.archived).length} · 待核对{' '}
        {conflicts.filter((item) => item.resolution === 'pending').length}
      </Text>
      {library.sourcePeers
        .filter((item) => item.errorCode)
        .map((item) => (
          <Hint key={`${item.serviceUrl}/${item.scopeId}`}>{friendlyError(item.errorCode!)}</Hint>
        ))}
      {library.sourceDownloads.map((item) => (
        <View key={item.id} style={{ gap: 8 }}>
          <Hint>
            {item.remote.source.occurredOn} ·{' '}
            {item.archived ? '备份中保留的下载片段，不会自动续传' : '完整性检查通过前，这份材料暂不进入日页'}{' '}
            · 已保留 {item.chunks.length} 个分片
          </Hint>
          {item.archived && (
            <Button
              variant="quiet"
              onPress={() =>
                void controller.sources.incoming
                  .discardArchive(item.id)
                  .catch(() => setError('暂时未能移除下载片段，请重试。'))
              }
            >
              移除这份备份下载片段
            </Button>
          )}
        </View>
      ))}
      {conflicts.slice(0, limit).map((item) => (
        <Conflict key={item.id} item={item} controller={controller} />
      ))}
      {conflicts.length > limit && (
        <Button variant="quiet" onPress={() => setLimit(limit + 10)}>
          查看更多保留材料
        </Button>
      )}
      {error && <Hint>{error}</Hint>}
    </View>
  );
}
