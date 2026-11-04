import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, ScrollView, Text, View } from 'react-native';
import { Button, Hint, serif, usePalette, useReducedMotion } from '@life/ui';
import type { StoryDraft } from './DraftCard';
import type { Locale } from '../i18n';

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
  locale?: Locale;
};

/** Book layer reader. Paper styling is kept separate from the neutral shell. */
export function Reader({
  title,
  text,
  story,
  label,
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
  locale = 'zh',
}: ReaderProps) {
  const c = usePalette();
  const en = locale === 'en';
  const reduced = useReducedMotion();
  const resolvedTitle = story?.title ?? title ?? (en ? 'Untitled story' : '未命名故事');
  const resolvedLabel = label ?? (en ? 'Unit story' : '单元故事');
  const resolvedText = story?.text ?? text ?? '';
  const turnProgress = useRef(new Animated.Value(0)).current;
  const opacity = turnProgress.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 0.82, 1] });
  const translateX = turnProgress.interpolate({ inputRange: [0, 1], outputRange: [28, 0] });
  const rotateY = turnProgress.interpolate({ inputRange: [0, 1], outputRange: ['-8deg', '0deg'] });
  useEffect(() => {
    turnProgress.setValue(0);
    const duration = reduced || !readingMotion ? 120 : 360;
    Animated.parallel([
      Animated.timing(turnProgress, {
        toValue: 1,
        duration,
        easing: reduced || !readingMotion ? Easing.out(Easing.quad) : Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [turnProgress, reduced, readingMotion, resolvedTitle, resolvedText, page]);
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
          <Text style={{ color: c.paperMuted, fontSize: 12 }}>{resolvedLabel}</Text>
          <Text style={{ color: c.paperInk, fontFamily: serif, fontSize: 22 }}>{resolvedTitle}</Text>
        </View>
        {aiGenerated ? (
          <Text style={{ color: c.paperMuted, fontSize: 11 }}>
            {en ? 'AI generated · Fiction' : 'AI 生成 · 虚构'}
          </Text>
        ) : null}
      </View>
      <Animated.View
        style={{
          flex: 1,
          opacity,
          backfaceVisibility: 'hidden',
          transform:
            readingMotion && !reduced ? [{ perspective: 1000 }, { rotateY }, { translateX }] : undefined,
        }}
      >
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 28, paddingTop: 4 }}>
          <Text selectable style={{ color: c.paperInk, fontFamily: serif, fontSize: 16, lineHeight: 30 }}>
            {resolvedText}
          </Text>
        </ScrollView>
      </Animated.View>
      <View style={{ borderTopColor: c.paperLine, borderTopWidth: 1, gap: 10, padding: 14 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {onEdit ? <Button onPress={onEdit}>{en ? 'Edit' : '编辑'}</Button> : null}
          {onRewrite ? (
            <Button variant="secondary" onPress={onRewrite}>
              {en ? 'Rewrite' : '重写'}
            </Button>
          ) : null}
          {onMore ? (
            <Button variant="quiet" onPress={onMore}>
              {en ? 'More' : '更多'}
            </Button>
          ) : null}
          {onExport ? (
            <Button variant="quiet" onPress={onExport}>
              {en ? 'Export' : '导出'}
            </Button>
          ) : null}
        </View>
        {onBack ? (
          <Button variant="quiet" onPress={onBack}>
            {en ? 'Back' : '返回'}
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
