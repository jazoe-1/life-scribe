import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, ScrollView, Text, View } from 'react-native';
import { Button, Hint, serif, usePalette, useReducedMotion } from '@life/ui';
import type { StoryDraft } from './DraftCard';

export type ReaderProps = {
  story?: StoryDraft;
  title?: string;
  text?: string;
  label?: string;
  aiGenerated?: boolean;
  page?: number;
  totalPages?: number;
  onEdit?: () => void;
  onRewrite?: () => void;
  onMore?: () => void;
  onExport?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  readingMotion?: boolean;
  onBack?: () => void;
};

/** Book layer reader. Paper styling is kept separate from the neutral shell. */
export function Reader({
  title,
  text,
  story,
  label = '单元故事',
  aiGenerated = true,
  page,
  totalPages,
  onEdit,
  onRewrite,
  onMore,
  onExport,
  onPrevious,
  onNext,
  readingMotion = true,
  onBack,
}: ReaderProps) {
  const c = usePalette();
  const reduced = useReducedMotion();
  const resolvedTitle = story?.title ?? title ?? '未命名故事';
  const resolvedText = story?.text ?? text ?? '';
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    opacity.setValue(0);
    Animated.timing(opacity, {
      toValue: 1,
      duration: reduced || !readingMotion ? 120 : 360,
      useNativeDriver: true,
    }).start();
  }, [opacity, reduced, readingMotion, resolvedTitle, resolvedText]);
  return (
    <View
      testID="reader"
      style={{
        backgroundColor: c.paper,
        borderColor: c.paperLine,
        borderRadius: 16,
        borderWidth: 1,
        flex: 1,
        minHeight: 420,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          alignItems: 'center',
          flexDirection: 'row',
          gap: 10,
          justifyContent: 'space-between',
          padding: 18,
        }}
      >
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c.paperMuted, fontSize: 12 }}>{label}</Text>
          <Text style={{ color: c.paperInk, fontFamily: serif, fontSize: 22 }}>{resolvedTitle}</Text>
        </View>
        {aiGenerated ? <Text style={{ color: c.paperMuted, fontSize: 11 }}>AI 生成 · 虚构</Text> : null}
      </View>
      <Animated.View style={{ flex: 1, opacity }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 28, paddingTop: 4 }}>
          <Text selectable style={{ color: c.paperInk, fontFamily: serif, fontSize: 16, lineHeight: 30 }}>
            {resolvedText}
          </Text>
        </ScrollView>
      </Animated.View>
      <View style={{ borderTopColor: c.paperLine, borderTopWidth: 1, gap: 10, padding: 14 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {onEdit ? <Button onPress={onEdit}>编辑</Button> : null}
          {onRewrite ? (
            <Button variant="secondary" onPress={onRewrite}>
              重写
            </Button>
          ) : null}
          {onMore ? (
            <Button variant="quiet" onPress={onMore}>
              更多
            </Button>
          ) : null}
          {onExport ? (
            <Button variant="quiet" onPress={onExport}>
              导出
            </Button>
          ) : null}
        </View>
        {onBack ? (
          <Button variant="quiet" onPress={onBack}>
            返回
          </Button>
        ) : null}
        {page !== undefined && totalPages !== undefined ? (
          <Hint>
            第 {page} / {totalPages} 页
          </Hint>
        ) : null}
        {page !== undefined && totalPages !== undefined && (onPrevious || onNext) ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="上一页"
              disabled={!onPrevious || page <= 1}
              onPress={onPrevious}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: !onPrevious || page <= 1 ? c.muted : c.blue }}>上一页</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="下一页"
              disabled={!onNext || page >= totalPages}
              onPress={onNext}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: !onNext || page >= totalPages ? c.muted : c.blue }}>下一页</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default Reader;
