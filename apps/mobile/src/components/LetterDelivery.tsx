import React, { useEffect, useRef } from 'react';
import { Animated, Text, View } from 'react-native';
import { Mail, Send } from 'lucide-react-native';
import { Button, Hint, uiTokens, usePalette, useReducedMotion } from '@life/ui';

export function LetterDelivery({
  mode = 'mailbox',
  onComplete,
  onSkip,
}: {
  mode?: 'mailbox' | 'pigeon';
  onComplete: () => void;
  onSkip: () => void;
}) {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const duration = reducedMotion
    ? uiTokens.motion.reduced
    : mode === 'pigeon'
      ? uiTokens.motion.letterPigeon
      : uiTokens.motion.letterMailbox;
  useEffect(() => {
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) onComplete();
    });
    return () => animation.stop();
  }, [duration, onComplete, progress]);
  const Icon = mode === 'pigeon' ? Send : Mail;
  return (
    <View style={{ gap: 10, padding: 16, backgroundColor: c.pale, borderRadius: 12 }}>
      <Text style={{ color: c.ink, fontSize: 15, fontWeight: '600' }}>
        {mode === 'pigeon' ? '正在寄出这封信' : '正在放入邮册'}
      </Text>
      <View style={{ height: 44, overflow: 'hidden', justifyContent: 'center' }}>
        <Animated.View
          style={{
            transform: [
              {
                translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-44, 220] }),
              },
            ],
            opacity: progress.interpolate({ inputRange: [0, 0.85, 1], outputRange: [0.35, 1, 0] }),
          }}
        >
          <Icon size={24} color={c.blue} />
        </Animated.View>
      </View>
      <Hint>
        {mode === 'pigeon' ? '动画可以跳过，离线时不会伪造寄出成功。' : '本机状态会先保存，动画可以跳过。'}
      </Hint>
      <Button variant="quiet" onPress={onSkip}>
        跳过
      </Button>
    </View>
  );
}
