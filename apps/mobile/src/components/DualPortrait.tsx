import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Text, useWindowDimensions, View } from 'react-native';
import type { PortraitClaim } from '@life/core';
import { Button, Hint, uiTokens, usePalette, useReducedMotion } from '@life/ui';

type Scope = 'daily' | 'dual' | 'imagination';

export function DualPortrait({
  real,
  imagined,
  history,
  busy,
  onSource,
  onAccept,
  onReject,
}: {
  real: PortraitClaim[];
  imagined: PortraitClaim[];
  history: boolean;
  busy: boolean;
  onSource: (claim: PortraitClaim) => void;
  onAccept: (claim: PortraitClaim) => void;
  onReject: (claim: PortraitClaim) => void;
}) {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const desktop = width >= 680;
  const [scope, setScope] = useState<Scope>('dual');
  const [ratio, setRatio] = useState(0.5);
  const [trackSize, setTrackSize] = useState(0);
  const animatedRatio = useRef(new Animated.Value(0.5)).current;
  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;
  const dragStart = useRef(0.5);

  useEffect(() => {
    Animated.timing(animatedRatio, {
      toValue: ratio,
      duration: reducedMotion ? uiTokens.motion.reduced : uiTokens.motion.dualPortrait,
      useNativeDriver: false,
    }).start();
  }, [animatedRatio, ratio, reducedMotion]);

  const updateRatio = (value: number) => {
    const next = Math.max(0, Math.min(1, value));
    setRatio(next);
  };
  const snapRatio = (value: number) => {
    const snapped = value <= 0.08 ? 0 : value >= 0.92 ? 1 : Math.abs(value - 0.5) <= 0.08 ? 0.5 : value;
    updateRatio(snapped);
  };
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => scope === 'dual',
        onMoveShouldSetPanResponder: () => scope === 'dual',
        onPanResponderGrant: () => {
          dragStart.current = ratioRef.current;
        },
        onPanResponderMove: (_, gesture) => {
          if (!trackSize) return;
          updateRatio(dragStart.current + (desktop ? gesture.dx : gesture.dy) / trackSize);
        },
        onPanResponderRelease: () => snapRatio(ratioRef.current),
        onPanResponderTerminate: () => snapRatio(ratioRef.current),
      }),
    [desktop, scope, trackSize],
  );
  const realWidth = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  const imaginedWidth = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['100%', '0%'] });
  const realHeight = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  const imaginedHeight = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['100%', '0%'] });

  const claims = (items: PortraitClaim[], label: string, tone: 'real' | 'imagined') => (
    <View style={{ flex: 1, gap: 12, minWidth: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: tone === 'real' ? c.blue : '#E9744B',
          }}
        />
        <Text accessibilityRole="header" style={{ color: c.ink, fontSize: 18, fontWeight: '600' }}>
          {label}
        </Text>
      </View>
      {!items.some((item) => item.review !== 'rejected') && <Hint>这一边先留白。</Hint>}
      {items
        .filter((item) => item.review !== 'rejected')
        .map((item) => (
          <View
            key={item.id}
            style={{
              gap: 10,
              padding: 14,
              backgroundColor: tone === 'real' ? c.pale : '#E9744B12',
              borderWidth: 1,
              borderColor: tone === 'real' ? c.line : '#E9744B45',
              borderRadius: 10,
            }}
          >
            <Text selectable style={{ color: c.ink, fontSize: 16, lineHeight: 27 }}>
              {item.text}
            </Text>
            <Hint>
              {item.review === 'accepted'
                ? '你已确认'
                : tone === 'real'
                  ? '待核对 · AI 整理'
                  : '想象层 · 独立存在'}
            </Hint>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Button variant="quiet" onPress={() => onSource(item)}>
                查看依据
              </Button>
              {!history && tone === 'real' && (
                <>
                  <Button
                    variant="quiet"
                    disabled={busy || item.review === 'accepted'}
                    onPress={() => onAccept(item)}
                  >
                    确认像我
                  </Button>
                  <Button variant="quiet" disabled={busy} onPress={() => onReject(item)}>
                    这条不对
                  </Button>
                </>
              )}
            </View>
          </View>
        ))}
    </View>
  );

  const realLayer = claims(real, '真实层', 'real');
  const imaginedLayer = claims(imagined, '想象层', 'imagined');
  const splitView = desktop ? (
    <View
      onLayout={(event) => setTrackSize(event.nativeEvent.layout.width)}
      style={{ minHeight: 250, position: 'relative', flexDirection: 'row', gap: 12, overflow: 'hidden' }}
      {...panResponder.panHandlers}
    >
      <Animated.View style={{ width: realWidth, minWidth: 0, overflow: 'hidden' }}>
        <View style={{ minWidth: Math.max(trackSize * 0.5, 260) }}>{realLayer}</View>
      </Animated.View>
      <Animated.View style={{ width: imaginedWidth, minWidth: 0, overflow: 'hidden' }}>
        <View style={{ minWidth: Math.max(trackSize * 0.5, 260) }}>{imaginedLayer}</View>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-80, '100%'] as any }) as any,
          top: '50%',
          marginTop: -80,
          width: 160,
          height: 160,
          borderRadius: 80,
          backgroundColor: '#E9744B1C',
          borderWidth: 1,
          borderColor: '#E9744B55',
        }}
      />
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-48, '100%'] as any }) as any,
          top: 0,
          width: 96,
          height: '100%',
          borderRadius: 48,
          backgroundColor: '#FFFFFF3D',
          borderWidth: 1,
          borderColor: '#FFFFFF80',
          ...(PlatformGlass as object),
        }}
      />
    </View>
  ) : (
    <View
      onLayout={(event) => setTrackSize(event.nativeEvent.layout.height)}
      style={{
        height: Math.max(360, Math.min(560, Math.round(width * 1.2))),
        position: 'relative',
        gap: 12,
        overflow: 'hidden',
      }}
      {...panResponder.panHandlers}
    >
      <Animated.View style={{ height: realHeight, minHeight: 0, overflow: 'hidden' }}>
        <View style={{ minHeight: Math.max(trackSize * 0.5, 220) }}>{realLayer}</View>
      </Animated.View>
      <Animated.View style={{ height: imaginedHeight, minHeight: 0, overflow: 'hidden' }}>
        <View style={{ minHeight: Math.max(trackSize * 0.5, 220) }}>{imaginedLayer}</View>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-80, '100%'] as any }) as any,
          marginTop: -80,
          width: '100%',
          height: 160,
          borderRadius: 80,
          backgroundColor: '#E9744B1C',
          borderWidth: 1,
          borderColor: '#E9744B55',
        }}
      />
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-48, '100%'] as any }) as any,
          width: '100%',
          height: 96,
          borderRadius: 48,
          backgroundColor: '#FFFFFF3D',
          borderWidth: 1,
          borderColor: '#FFFFFF80',
          ...(PlatformGlass as object),
        }}
      />
    </View>
  );

  const singleView = scope === 'daily' ? realLayer : imaginedLayer;
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.ink, fontSize: 14, fontWeight: '600' }}>记录范围</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(
            [
              ['daily', '只记日常'],
              ['dual', '双面'],
              ['imagination', '只记想象'],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              variant={scope === value ? 'primary' : 'secondary'}
              accessibilityLabel={`记录范围：${label}`}
              onPress={() => setScope(value)}
            >
              {label}
            </Button>
          ))}
        </View>
        {scope === 'dual' ? (
          <Hint>拖动中央流幕调整两层的阅读范围，松手会吸附到单面或 1:1。</Hint>
        ) : (
          <Hint>单面模式隐藏分屏、玻璃带和拖动手柄。</Hint>
        )}
      </View>
      {scope === 'dual' ? (
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="双面阅读范围"
          accessibilityValue={{
            min: 0,
            max: 100,
            now: Math.round(ratio * 100),
            text: `${Math.round(ratio * 100)}%`,
          }}
          accessibilityHint="使用左右或上下方向键调整，松手后吸附到单面或一比一"
          onAccessibilityAction={(event) => {
            const action = event.nativeEvent.actionName;
            if (action === 'increment') snapRatio(ratioRef.current + 0.1);
            if (action === 'decrement') snapRatio(ratioRef.current - 0.1);
          }}
        >
          {splitView}
        </View>
      ) : (
        singleView
      )}
      <Hint>真实层始终清晰显示；想象层是独立的旁注，不替代原始记录。</Hint>
    </View>
  );
}

// Native React Native has no blur view in the shared package. The web style is
// applied opportunistically while the translucent fallback keeps the glass band
// legible on Windows and Android.
const PlatformGlass = {
  ...(typeof document !== 'undefined'
    ? { backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)' }
    : {}),
} as const;
