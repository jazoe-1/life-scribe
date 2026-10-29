import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AccessibilityInfo,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { X } from 'lucide-react-native';

export const palettes = {
  paper: {
    // UI spec v0.3: neutral Apple surfaces; content supplies the colour.
    background: '#F2F2F7',
    surface: '#FFFFFF',
    sidebar: '#FFFFFFD9',
    ink: '#1D1D1F',
    muted: '#8E8E93',
    line: '#E5E5EA',
    blue: '#007AFF',
    accent: '#E9744B',
    green: '#34C759',
    pale: '#F2F2F7',
    amber: '#FF9500',
    red: '#FF3B30',
  },
  night: {
    background: '#000000',
    surface: '#1C1C1E',
    sidebar: '#1C1C1EEB',
    ink: '#F5F5F7',
    muted: '#8E8E93',
    line: '#2C2C2E',
    blue: '#0A84FF',
    accent: '#FF9F0A',
    green: '#30D158',
    pale: '#1C1C1E',
    amber: '#FF9F0A',
    red: '#FF453A',
  },
};
export type Palette = typeof palettes.paper;
export const ThemeContext = createContext<Palette>(palettes.paper);
export function usePalette() {
  return useContext(ThemeContext);
}

export function resolvePalette(
  theme: 'paper' | 'night' | 'system',
  colorScheme?: 'light' | 'dark' | 'unspecified' | null,
) {
  if (theme === 'system') return palettes[colorScheme === 'dark' ? 'night' : 'paper'];
  return palettes[theme];
}

/** Follow the OS reduced-motion setting for shared modal transitions. Web,
 * desktop and native surfaces all expose this through React Native's
 * AccessibilityInfo adapter; unavailable adapters safely keep motion enabled.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (active) setReduced(value);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}
export const serif = Platform.select({
  ios: 'Georgia',
  android: 'serif',
  default: 'Georgia, "Noto Serif SC", "Songti SC", serif',
});
export const sans = Platform.select({
  ios: 'SF Pro Text',
  android: 'sans-serif',
  default:
    'system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif',
});

/** Shared spacing and shape tokens from UI spec v0.3.
 * Keeping these in the shared package makes the Expo and Tauri surfaces use
 * the same rhythm even while individual screens are being migrated.
 */
export const uiTokens = {
  fontFamily: { sans, serif },
  spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
  radius: { card: 16, control: 999, dialog: 18, screen: 37 },
  touchTarget: 44,
  motion: { contentReveal: 240, reduced: 120 },
} as const;

function accessibleText(children: React.ReactNode): string | undefined {
  const text = React.Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      if (React.isValidElement<{ children?: React.ReactNode }>(child))
        return accessibleText(child.props.children) ?? '';
      return '';
    })
    .filter(Boolean)
    .join('')
    .trim();
  return text || undefined;
}

export function Button({
  children,
  onPress,
  disabled,
  busy,
  variant = 'primary',
  accessibilityLabel,
  testID,
  style,
}: {
  children: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
  accessibilityLabel?: string;
  testID?: string;
  style?: ViewStyle;
}) {
  const c = usePalette();
  const filled = variant === 'primary';
  const color = filled ? c.surface : variant === 'danger' ? c.red : c.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? accessibleText(children)}
      accessibilityState={{ disabled: Boolean(disabled || busy) }}
      testID={testID}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        {
          paddingHorizontal: 18,
          minHeight: uiTokens.touchTarget,
          paddingVertical: 11,
          borderRadius: uiTokens.radius.control,
          justifyContent: 'center',
          alignItems: 'center',
          flexDirection: 'row',
          gap: 8,
          backgroundColor: filled ? c.blue : variant === 'secondary' ? c.surface : 'transparent',
          borderWidth: variant === 'secondary' ? 1 : 0,
          borderColor: c.line,
          opacity: disabled || busy ? 0.5 : pressed ? 0.72 : 1,
        },
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : null}
      {typeof children === 'string' ? (
        <Text style={{ color, fontFamily: uiTokens.fontFamily.sans, fontSize: 14, fontWeight: '500' }}>
          {children}
        </Text>
      ) : (
        children
      )}
    </Pressable>
  );
}

/** Icon-only actions keep the UI spec's 44px target and expose a stable label. */
export function IconButton({
  children,
  label,
  onPress,
  disabled,
  testID,
  style,
}: {
  children: React.ReactNode;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  style?: ViewStyle;
}) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      testID={testID}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minWidth: uiTokens.touchTarget,
          minHeight: uiTokens.touchTarget,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: uiTokens.radius.control,
          opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
        },
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const c = usePalette();
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontFamily: uiTokens.fontFamily.sans, fontSize: 13, color: c.muted }}>{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={props.accessibilityLabel ?? label}
        placeholderTextColor={c.muted}
        style={[
          {
            borderWidth: 1,
            borderColor: c.line,
            borderRadius: 12,
            backgroundColor: c.surface,
            color: c.ink,
            fontFamily: uiTokens.fontFamily.sans,
            padding: 13,
            fontSize: 16,
            minHeight: 50,
            textAlignVertical: 'top',
          },
          props.style,
        ]}
      />
    </View>
  );
}

export function Dialog({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  return (
    <Modal transparent animationType={reducedMotion ? 'none' : 'fade'} visible onRequestClose={onClose}>
      <View
        style={[
          styles.overlay,
          Platform.OS === 'web'
            ? ({ backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' } as any)
            : undefined,
        ]}
      >
        <View
          style={{
            width: '100%',
            maxWidth: wide ? 780 : 560,
            maxHeight: '90%',
            backgroundColor: c.surface,
            borderRadius: uiTokens.radius.dialog,
            borderWidth: 1,
            borderColor: c.line,
            overflow: 'hidden',
            ...(Platform.OS === 'web'
              ? ({ boxShadow: '0 20px 50px rgba(0,0,0,.18)' } as any)
              : { elevation: 12 }),
          }}
          accessibilityViewIsModal
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 24,
              paddingTop: 20,
              paddingBottom: 12,
            }}
          >
            <Text accessibilityRole="header" style={{ fontFamily: serif, color: c.ink, fontSize: 23 }}>
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              onPress={onClose}
              style={{
                minWidth: uiTokens.touchTarget,
                minHeight: uiTokens.touchTarget,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={20} color={c.muted} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 24, paddingTop: 8, gap: 20 }}
          >
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function Hint({ children }: { children: React.ReactNode }) {
  const c = usePalette();
  return (
    <Text style={{ color: c.muted, fontFamily: uiTokens.fontFamily.sans, fontSize: 13, lineHeight: 22 }}>
      {children}
    </Text>
  );
}
export function Pill({ children }: { children: string }) {
  const c = usePalette();
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: uiTokens.radius.control,
        backgroundColor: c.pale,
      }}
    >
      <Text style={{ fontFamily: uiTokens.fontFamily.sans, fontSize: 11, color: c.green }}>{children}</Text>
    </View>
  );
}
const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(28,28,30,.34)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
});
