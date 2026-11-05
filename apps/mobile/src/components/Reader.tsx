import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  const readerPages = useMemo(() => {
    const paragraphs = resolvedText
      .split(/\n{2,}/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!paragraphs.length) return [''];
    const pages: string[] = [];
    let current = '';
    for (const paragraph of paragraphs) {
      for (let offset = 0; offset < paragraph.length; offset += 900) {
        const piece = paragraph.slice(offset, offset + 900);
        const candidate = current ? `${current}\n\n${piece}` : piece;
        if (current && candidate.length > 900) {
          pages.push(current);
          current = piece;
        } else current = candidate;
      }
    }
    if (current) pages.push(current);
    return pages;
  }, [resolvedText]);
  const [internalPage, setInternalPage] = useState(0);
  const [turnDirection, setTurnDirection] = useState(1);
  const [readerWidth, setReaderWidth] = useState(0);
  const activePageIndex =
    page === undefined ? internalPage : Math.max(0, Math.min(readerPages.length - 1, page - 1));
  const pageText = readerPages[activePageIndex] ?? '';
  const displayPage = page ?? activePageIndex + 1;
  const displayTotal = totalPages ?? readerPages.length;
  const pageSignature = `${resolvedTitle}\u0000${resolvedLabel}\u0000${pageText}\u0000${displayPage}`;
  const turnProgress = useRef(new Animated.Value(0)).current;
  const previousPage = useRef<{ title: string; label: string; text: string } | undefined>(undefined);
  const previousSignature = useRef<string | undefined>(undefined);
  const [outgoingPage, setOutgoingPage] = useState<
    { title: string; label: string; text: string } | undefined
  >(undefined);
  const translateDistance = Math.max(28, readerWidth * 0.08);
  const opacity = turnProgress.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 0.82, 1] });
  const translateX = turnProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [translateDistance * turnDirection, 0],
  });
  const rotateY = turnProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [`${-8 * turnDirection}deg`, '0deg'],
  });
  const outgoingOpacity = turnProgress.interpolate({ inputRange: [0, 0.55, 1], outputRange: [1, 0.66, 0] });
  const outgoingTranslateX = turnProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -translateDistance * turnDirection],
  });
  const outgoingRotateY = turnProgress.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', `${8 * turnDirection}deg`],
  });
  useEffect(() => {
    setInternalPage(0);
  }, [resolvedTitle, resolvedText]);
  useEffect(() => {
    const currentPage = { title: resolvedTitle, label: resolvedLabel, text: pageText };
    const changed = previousSignature.current !== undefined && previousSignature.current !== pageSignature;
    const priorPage = previousPage.current;
    previousSignature.current = pageSignature;
    previousPage.current = currentPage;
    if (!changed || !priorPage) {
      turnProgress.setValue(0);
      setOutgoingPage(undefined);
    } else {
      setOutgoingPage(priorPage);
      turnProgress.setValue(0);
    }
    const duration = reduced || !readingMotion ? 120 : 360;
    const animation = Animated.timing(turnProgress, {
      toValue: 1,
      duration,
      easing: reduced || !readingMotion ? Easing.out(Easing.quad) : Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setOutgoingPage(undefined);
    });
    return () => animation.stop();
  }, [turnProgress, reduced, readingMotion, pageSignature, resolvedTitle, resolvedLabel, pageText]);
  const goToPage = (nextPage: number, direction: number, callback?: () => void) => {
    setTurnDirection(direction);
    if (page === undefined) setInternalPage(nextPage);
    callback?.();
  };
  const canPrevious = page !== undefined ? Boolean(onPrevious) && displayPage > 1 : internalPage > 0;
  const canNext =
    page !== undefined
      ? Boolean(onNext) && displayPage < displayTotal
      : internalPage < readerPages.length - 1;
  const pageLayer = {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };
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
      <View
        onLayout={(event) => setReaderWidth(event.nativeEvent.layout.width)}
        style={{ flex: 1, position: 'relative' }}
      >
        {outgoingPage ? (
          <Animated.View
            pointerEvents="none"
            style={{
              ...pageLayer,
              opacity: outgoingOpacity,
              backfaceVisibility: 'hidden',
              transform:
                readingMotion && !reduced
                  ? [{ perspective: 1000 }, { rotateY: outgoingRotateY }, { translateX: outgoingTranslateX }]
                  : undefined,
            }}
          >
            <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 28, paddingTop: 4 }}>
              <Text style={{ color: c.paperInk, fontFamily: serif, fontSize: 16, lineHeight: 30 }}>
                {outgoingPage.text}
              </Text>
            </ScrollView>
          </Animated.View>
        ) : null}
        <Animated.View
          style={{
            ...pageLayer,
            opacity,
            backfaceVisibility: 'hidden',
            transform:
              readingMotion && !reduced ? [{ perspective: 1000 }, { rotateY }, { translateX }] : undefined,
          }}
        >
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 28, paddingTop: 4 }}>
            <Text selectable style={{ color: c.paperInk, fontFamily: serif, fontSize: 16, lineHeight: 30 }}>
              {pageText}
            </Text>
          </ScrollView>
        </Animated.View>
      </View>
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
        {displayTotal > 1 ? (
          <Hint>
            第 {displayPage} / {displayTotal} 页
          </Hint>
        ) : null}
        {displayTotal > 1 ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Pressable
              testID="reader-previous-page"
              accessibilityRole="button"
              accessibilityLabel="上一页"
              disabled={!canPrevious}
              onPress={() =>
                canPrevious &&
                goToPage(page === undefined ? internalPage - 1 : displayPage - 2, -1, onPrevious)
              }
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: !canPrevious ? c.muted : c.blue }}>上一页</Text>
            </Pressable>
            <Pressable
              testID="reader-next-page"
              accessibilityRole="button"
              accessibilityLabel="下一页"
              disabled={!canNext}
              onPress={() =>
                canNext && goToPage(page === undefined ? internalPage + 1 : displayPage, 1, onNext)
              }
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: !canNext ? c.muted : c.blue }}>下一页</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default Reader;
