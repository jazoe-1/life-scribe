import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { currentVersion, type Library, type BookInbox } from '@life/core';
import type { BookController } from '@life/sync';
import { friendlyError } from '@life/ai';
import { Button, Hint, usePalette } from '@life/ui';

function Entry({
  item,
  controller,
  library,
}: {
  item: BookInbox;
  controller: BookController;
  library: Library;
}) {
  const c = usePalette();
  const localPage = library.pages.find((page) => page.date === item.manifest.date);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const resolve = async (choice: 'local' | string) => {
    setBusy(true);
    setError('');
    try {
      await controller.books.resolve(item.id, choice);
    } catch (value) {
      setError(
        friendlyError(
          value && typeof value === 'object' && 'code' in value ? String(value.code) : 'BOOK_SYNC_FAILED',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      testID="book-review-item"
      style={{ gap: 12, borderWidth: 1, borderColor: c.line, borderRadius: 8, padding: 16 }}
    >
      <Text style={{ color: c.ink }}>书页修订 · {item.manifest.date}</Text>
      {localPage ? (
        <View
          testID="book-review-local"
          style={{ gap: 5, backgroundColor: c.pale, borderRadius: 8, padding: 10 }}
        >
          <Text style={{ color: c.muted, fontSize: 11 }}>当前本机版本 · 保留在本机</Text>
          <Text selectable style={{ color: c.ink }}>
            {currentVersion(localPage)
              .statements.map((statement) => statement.text)
              .join(' ')}
          </Text>
        </View>
      ) : null}
      <Hint>
        {item.reason === 'locked'
          ? '本机书页已锁定，服务端版本不会覆盖。'
          : item.reason === 'ai'
            ? '服务端的新 AI 版本不会覆盖本机手改版本。'
            : item.reason === 'sources'
              ? '等待对应原始素材取回并校验。'
              : item.nodes.length > 1
                ? `存在 ${item.nodes.length} 个并行修订，等待选择。`
                : '有一份跨设备修订等待确认。'}
      </Hint>
      {item.nodes.map((node) => (
        <View key={node.id} testID={`book-review-branch-${node.id}`} style={{ gap: 5 }}>
          <Text style={{ color: c.ink }}>
            远端分支 · {node.id.slice(0, 8)} ·{' '}
            {node.content.intent === 'human' ? '手写' : node.content.intent === 'ai' ? 'AI' : '原始'}
          </Text>
          <Text selectable style={{ color: c.muted }}>
            {node.content.versions
              .find((version) => version.id === node.content.currentVersionId)
              ?.statements.map((statement) => statement.text)
              .join(' ')}
          </Text>
          <Button
            variant="quiet"
            disabled={busy || item.reason === 'locked' || item.reason === 'ai'}
            onPress={() => void resolve(node.id)}
          >
            采用远端分支并保留双方历史
          </Button>
        </View>
      ))}
      <Button
        variant="secondary"
        disabled={busy || item.reason === 'locked'}
        onPress={() => void resolve('local')}
      >
        保留本机版本并归档远端分支
      </Button>
      {error && <Hint>{error}</Hint>}
    </View>
  );
}
export function BookReview({ library, controller }: { library: Library; controller: BookController }) {
  const c = usePalette();
  const pending = library.bookInbox.filter((item) => !item.archived);
  if (
    !pending.length &&
    !library.bookOutbox.some((item) => ['queued', 'uploading', 'blocked'].includes(item.status))
  )
    return null;
  return (
    <View testID="book-review" style={{ gap: 14 }}>
      <Text style={{ color: c.ink }}>
        书页修订审阅 · 待处理 {pending.length} · 上传中{' '}
        {library.bookOutbox.filter((item) => ['queued', 'uploading'].includes(item.status)).length}
      </Text>
      {pending.map((item) => (
        <Entry key={item.id} item={item} controller={controller} library={library} />
      ))}
      {library.bookOutbox
        .filter((item) => item.status === 'blocked')
        .map((item) => (
          <Hint key={item.header.id}>
            书页 {item.header.date} 暂停上传：{friendlyError(item.errorCode ?? 'BOOK_SYNC_FAILED')}
            。本机版本仍保留。
          </Hint>
        ))}
    </View>
  );
}
