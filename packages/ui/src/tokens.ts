import { Platform } from 'react-native';

/** v1.8 shell/result design tokens. Keep the shell neutral; result content owns warmth. */
export const palettes = {
  paper: {
    background: '#F2F2F7',
    surface: '#FFFFFF',
    sidebar: 'rgba(255,255,255,0.78)',
    ink: '#1D1D1F',
    ink2: '#6E6E73',
    muted: '#8E8E93',
    muted2: '#C7C7CC',
    line: '#E5E5EA',
    blue: '#007AFF',
    blueSoft: '#EAF2FF',
    accent: '#E9744B',
    green: '#34C759',
    greenSoft: '#E9F9EE',
    pale: '#F2F2F7',
    amber: '#FF9500',
    red: '#FF3B30',
    paper: '#FAF8F3',
    paper2: '#F1ECE2',
    paperInk: '#2B2B2B',
    paperMuted: '#8A8378',
    paperLine: '#E8E1D5',
  },
  night: {
    background: '#000000',
    surface: '#1C1C1E',
    sidebar: 'rgba(28,28,30,0.92)',
    ink: '#F5F5F7',
    ink2: '#C7C7CC',
    muted: '#8E8E93',
    muted2: '#636366',
    line: '#38383A',
    blue: '#0A84FF',
    blueSoft: '#102A4F',
    accent: '#FF9F0A',
    green: '#30D158',
    greenSoft: '#14351F',
    pale: '#1C1C1E',
    amber: '#FF9F0A',
    red: '#FF453A',
    paper: '#FAF8F3',
    paper2: '#F1ECE2',
    paperInk: '#2B2B2B',
    paperMuted: '#8A8378',
    paperLine: '#E8E1D5',
  },
} as const;

export type Palette = (typeof palettes)[keyof typeof palettes];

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

export const designTokens = {
  color: {
    background: '#F2F2F7',
    surface: '#FFFFFF',
    surface2: '#FAFAFC',
    ink: '#1D1D1F',
    ink2: '#6E6E73',
    muted: '#8E8E93',
    muted2: '#C7C7CC',
    line: '#E5E5EA',
    blue: '#007AFF',
    blueSoft: '#EAF2FF',
    green: '#34C759',
    greenSoft: '#E9F9EE',
    accent: '#E9744B',
    red: '#FF3B30',
    amber: '#FF9500',
    paper: '#FAF8F3',
    paper2: '#F1ECE2',
    paperInk: '#2B2B2B',
    paperMuted: '#8A8378',
    paperLine: '#E8E1D5',
  },
  type: {
    display: { size: 34, lineHeight: 40, weight: '600' as const },
    h1: { size: 28, lineHeight: 34, weight: '600' as const },
    h2: { size: 20, lineHeight: 26, weight: '600' as const },
    h3: { size: 17, lineHeight: 22, weight: '600' as const },
    body: { size: 15, lineHeight: 24, weight: '400' as const },
    caption: { size: 12, lineHeight: 18, weight: '400' as const },
    micro: { size: 11, lineHeight: 16, weight: '500' as const },
    button: { size: 15, lineHeight: 20, weight: '600' as const },
    quote: { size: 22, lineHeight: 36, weight: '400' as const },
    bookBody: { size: 16, lineHeight: 30, weight: '400' as const },
  },
  spacing: [0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64] as const,
  radius: { xs: 4, sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const,
  motion: {
    press: 120,
    fast: 160,
    card: 220,
    page: 360,
    slow: 280,
    sheet: 320,
    reveal: 480,
    imageReveal: 600,
    reduced: 120,
  },
  breakpoint: { mobile: 768, desktop: 1100, wide: 1440, minDesktop: 960 } as const,
} as const;

/** Backward-compatible aliases used by existing shared controls. */
export const uiTokens = {
  fontFamily: { sans, serif },
  spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
  radius: { card: 16, control: 999, dialog: 22, screen: 22 },
  touchTarget: 44,
  motion: { contentReveal: 360, dualPortrait: 420, letterMailbox: 680, letterPigeon: 900, reduced: 120 },
} as const;
