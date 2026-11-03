import React from 'react';
import { Text, View } from 'react-native';
import { Button, Hint, Pill, serif, usePalette } from '@life/ui';
import type { StoryStructure } from './MaterialComposer';
import type { Locale } from '../i18n';

export type DraftCardValue = {
  id?: string;
  title: string;
  text: string;
  scope?: StoryStructure;
  status?: 'draft' | 'failed' | 'accepted';
  preview?: string;
  createdAt?: string;
};

export type StoryDraft = DraftCardValue;

export type DraftCardProps = {
  draft: DraftCardValue;
  busy?: boolean;
  error?: string;
  onAccept?: () => void | Promise<void>;
  onRewrite?: () => void | Promise<void>;
  onEdit?: (text: string) => void;
  onRead?: () => void;
  compact?: boolean;
  locale?: Locale;
};

/** Preview and actions for one AI generated story draft. */
export function DraftCard({
  draft,
  busy = false,
  error = '',
  onAccept,
  onRewrite,
  onEdit,
  onRead,
  compact = false,
  locale = 'zh',
}: DraftCardProps) {
  const c = usePalette();
  const en = locale === 'en';
  const scopeLabel =
    draft.scope === 'serial' ? (en ? 'Section draft' : '本节草稿') : en ? 'Unit story draft' : '单元故事草稿';
  const preview = draft.preview ?? draft.text;
  const canAct = draft.status !== 'accepted';
  return (
    <View
      testID="draft-card"
      style={{
        backgroundColor: c.paper,
        borderColor: c.paperLine,
        borderRadius: 16,
        borderWidth: 1,
        gap: 14,
        padding: compact ? 14 : 20,
      }}
    >
      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' }}>
        <View style={{ flex: 1, gap: 5 }}>
          <Text style={{ color: c.paperInk, fontSize: 17, fontWeight: '600' }}>{draft.title}</Text>
          <Text style={{ color: c.paperMuted, fontSize: 12 }}>{scopeLabel}</Text>
        </View>
        <Pill>{en ? 'AI generated' : 'AI 生成'}</Pill>
      </View>
      {draft.createdAt ? <Text style={{ color: c.paperMuted, fontSize: 11 }}>{draft.createdAt}</Text> : null}
      <Text
        style={{ color: c.paperInk, fontFamily: serif, fontSize: 16, lineHeight: 30 }}
        numberOfLines={compact ? 2 : 4}
      >
        {preview || '还没有内容'}
      </Text>
      {draft.status === 'failed' ? (
        <Hint>{en ? 'It did not work this time. Try again.' : '这次没写成，重试'}</Hint>
      ) : null}
      {error ? <Hint>{error}</Hint> : null}
      {draft.status === 'accepted' ? (
        <Pill>{en ? 'Accepted' : '已收下'}</Pill>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {onAccept ? (
            <Button disabled={!canAct} busy={busy} onPress={() => void onAccept()} testID="draft-accept">
              {en ? 'Accept' : '收下'}
            </Button>
          ) : null}
          {onRewrite ? (
            <Button
              disabled={busy}
              variant="secondary"
              onPress={() => void onRewrite()}
              testID="draft-rewrite"
            >
              {en ? 'Rewrite' : '重写'}
            </Button>
          ) : null}
          {onEdit ? (
            <Button disabled={busy} variant="quiet" onPress={() => onEdit(draft.text)} testID="draft-edit">
              {en ? 'Edit' : '编辑'}
            </Button>
          ) : null}
          {onRead ? (
            <Button disabled={busy} variant="quiet" onPress={onRead}>
              {en ? 'Read' : '阅读'}
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );
}

export default DraftCard;
