import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Image, Text, View } from 'react-native';
import { usePrivateAudio } from '../hooks/usePrivateAudio';
import type { CaptureDraft } from '@life/core';
import type { BookController } from '@life/sync';
import { Button, Hint, serif, usePalette } from '@life/ui';
import { downloadFile } from '@life/platform';
import { base64 } from '@scure/base';

function PendingCapture({ draft, controller }: { draft: CaptureDraft; controller: BookController }) {
  const c = usePalette();
  const [uri, setUri] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const { player, status } = usePrivateAudio();
  useEffect(() => {
    let active = true;
    if (draft.chunks.length)
      void controller
        .readCapture(draft.id)
        .then((media) => {
          if (!active) return;
          const uri = `data:${media.mimeType};base64,${media.base64}`;
          if (draft.type === 'voice') player.replace({ uri });
          setUri(uri);
        })
        .catch(() => {
          if (active) setError('暂时无法读取保存的片段，请保留待收好记录后再试。');
        });
    return () => {
      active = false;
    };
  }, [draft.id, draft.revision, controller, player]);
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setError('这次没有完成，已保存的内容仍在本机，可以重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <View
      testID="pending-capture"
      style={{ gap: 10, borderTopWidth: 1, borderColor: c.line, paddingTop: 15 }}
    >
      <Text style={{ color: c.ink }}>
        {draft.type === 'voice' ? '待收好的录音' : '待收好的照片'} · {draft.occurredOn}
      </Text>
      {draft.recovered && <Hint>上次采集曾中断，保留的是已保存部分，末尾可能缺失。请先查看或试听。</Hint>}
      {draft.status === 'unavailable' && (
        <Hint>上次采集没有留下可读取的文件。该记录不会被当作成功保存的素材。</Hint>
      )}
      {draft.type === 'photo' && uri && (
        <Image
          accessibilityRole="image"
          accessibilityLabel="待收好的本机照片"
          source={{ uri }}
          style={{ width: '100%', height: 180, borderRadius: 5 }}
          resizeMode="contain"
          onError={() => {
            setImageFailed(true);
            setError('这份照片片段暂时无法显示，已保存的文件仍保留。');
          }}
        />
      )}
      {draft.type === 'voice' && uri && (
        <Button
          variant="quiet"
          disabled={busy}
          onPress={() => {
            try {
              if (status.playing) player.pause();
              else {
                if (status.didJustFinish) void player.seekTo(0);
                player.play();
              }
            } catch {
              setError('这份片段暂时无法播放，已保存的文件仍保留。');
            }
          }}
        >
          {status.playing ? '暂停待保存录音' : '试听待保存录音'}
        </Button>
      )}
      {error ? <Hint>{error}</Hint> : null}
      {draft.type === 'voice' && status.error && (
        <Hint>这份录音片段暂时无法播放。可以先带走已保留的文件，留待修复。</Hint>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <Button
          disabled={
            busy ||
            !uri ||
            imageFailed ||
            (draft.type === 'voice' && (!status.isLoaded || Boolean(status.error)))
          }
          onPress={() => void act(() => controller.promoteCapture(draft.id))}
        >
          收进私书
        </Button>
        {(imageFailed || (draft.type === 'voice' && status.error)) && (
          <Button
            variant="secondary"
            disabled={busy || !uri}
            onPress={() =>
              void act(async () => {
                const media = await controller.readCapture(draft.id);
                const extension = draft.mimeType.split('/')[1]!.replace('x-m4a', 'm4a');
                await downloadFile(
                  `life-scribe-recovered.${extension}`,
                  base64.decode(media.base64),
                  media.mimeType,
                );
              })
            }
          >
            带走已保留的文件
          </Button>
        )}
        <Button
          variant="danger"
          disabled={busy}
          onPress={() => void act(() => controller.discardCapture(draft.id))}
        >
          放弃这份待收好素材
        </Button>
      </View>
    </View>
  );
}

export function CaptureRecovery({ controller }: { controller: BookController }) {
  const c = usePalette();
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const drafts = library.captureDrafts.filter((draft) => draft.status !== 'recording');
  if (!drafts.length) return null;
  return (
    <View
      style={{
        gap: 14,
        padding: 18,
        borderWidth: 1,
        borderColor: c.line,
        backgroundColor: c.pale,
        borderRadius: 8,
      }}
    >
      <Text accessibilityRole="header" style={{ color: c.ink, fontFamily: serif, fontSize: 21 }}>
        还有 {drafts.length} 份素材待收好
      </Text>
      <Hint>这些内容只保存在本机，尚未进入日页，也不会自动交给 AI。收好或放弃由你决定。</Hint>
      {drafts.map((draft) => (
        <PendingCapture key={draft.id} controller={controller} draft={draft} />
      ))}
    </View>
  );
}
