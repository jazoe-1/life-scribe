import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  View,
  useColorScheme,
  useWindowDimensions,
  type ViewStyle,
} from 'react-native';
import {
  BookOpen,
  Archive,
  Settings,
  Feather,
  Sprout,
  LockKeyhole,
  Plus,
  Camera,
  ImagePlus,
  Mic,
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  Check,
  History,
  FileDown,
  Trash2,
  Play,
  Pause,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Moon,
  Sun,
  ShieldCheck,
  FileText,
  MoreHorizontal,
  Sparkles,
  Users,
  UserRound,
  MessageCircle,
  Mail,
  Eye,
  EyeOff,
  SlidersHorizontal,
} from 'lucide-react-native';
import { StatusBar } from 'expo-status-bar';
import * as ImagePicker from 'expo-image-picker';
import { usePrivateAudio } from './hooks/usePrivateAudio';
import {
  currentVersion,
  echoWeekKey,
  findEchoCallback,
  localDate,
  type Evidence,
  type Library,
  type Page,
  type Settings as BookSettings,
  type AssistantMessage,
} from '@life/core';
import { friendlyError } from '@life/ai';
import {
  cleanupTemporaryMedia,
  downloadFile,
  pickBackupFile,
  uriToBase64,
  onDesktopAction,
} from '@life/platform';
import { BookController, RequestError } from '@life/sync';
import {
  Button,
  Dialog,
  Field,
  Hint,
  IconButton,
  palettes,
  Pill,
  resolvePalette,
  serif,
  ThemeContext,
  uiTokens,
  usePalette,
} from '@life/ui';
import { GenerateDialog } from './components/GenerateDialog';
import { ModelServiceSettings } from './components/ModelServices';
import { BillingPanel } from './components/BillingPanel';
import { RecordingDialog } from './components/RecordingDialog';
import { CameraDialog } from './components/CameraDialog';
import { ExportDialog } from './components/ExportDialog';
import { PortraitDialog } from './components/PortraitDialog';
import { ShareDialog } from './components/ShareDialog';
import { IllustrationDialog, IllustrationGallery } from './components/IllustrationDialog';
import { CaptureRecovery } from './components/CaptureRecovery';
import { openForegroundController } from './controller';
import { useAutomation } from './hooks/useAutomation';
import { AutomationPanel } from './components/AutomationPanel';
import { SourceSyncPanel } from './components/SourceSyncPanel';
import { DevicePanel } from './components/DevicePanel';
import { automationEnvironment } from './automationEnvironment';
import { CommunityPanel } from './components/CommunityPanel';
import { requestBrowserNotificationPermission, requestNativeNotificationPermission } from './notifications';

type Tab = 'echo' | 'book' | 'assistant' | 'community' | 'mail' | 'me' | 'basket' | 'settings';
type DialogState =
  | 'capture'
  | 'record'
  | 'camera'
  | 'portrait'
  | 'share'
  | 'edit'
  | 'history'
  | 'note'
  | 'generate'
  | 'illustration'
  | 'assistant'
  | 'delete'
  | 'sample'
  | 'sources'
  | 'export'
  | null;

export default function App() {
  const [controller, setController] = useState<BookController>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void openForegroundController()
      .then((instance) => {
        if (active) setController(instance);
      })
      .catch((error: unknown) => {
        if (active)
          setError(
            error instanceof Error && error.message === 'VAULT_OPEN_ELSEWHERE'
              ? '这本私书已在另一个窗口打开。请先关闭那个窗口，再刷新这里。'
              : error instanceof Error && error.message === 'SYSTEM_KEYSTORE_UNAVAILABLE'
                ? '系统凭据库暂时不可用，请解锁系统钥匙串后重新打开。私书仍保留在本机。'
                : error instanceof Error &&
                    ['VAULT_KEY_MISSING', 'VAULT_KEY_INVALID', 'VAULT_CORRUPT'].includes(error.message)
                  ? '本机私书的密钥或完整性检查未通过。已有文件未被覆盖，可从完整备份恢复。'
                  : '暂时无法打开本地私书。已有数据未被覆盖，请检查浏览器存储权限或使用 HTTPS / localhost。',
          );
      });
    return () => {
      active = false;
    };
  }, []);
  if (!controller)
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: palettes.paper.background,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 20,
          padding: 32,
        }}
      >
        <Sprout color={palettes.paper.green} size={32} />
        <Text style={{ color: palettes.paper.ink }}>{error || '翻开你的书…'}</Text>
        {!error && <ActivityIndicator color={palettes.paper.green} />}
      </View>
    );
  return <PrivateBook controller={controller} />;
}

function PrivateBook({ controller }: { controller: BookController }) {
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const colorScheme = useColorScheme();
  const palette = resolvePalette(library.settings.theme, colorScheme);
  return (
    <ThemeContext.Provider value={palette}>
      <BookWorkspace controller={controller} library={library} />
    </ThemeContext.Provider>
  );
}

function BookWorkspace({ controller, library }: { controller: BookController; library: Library }) {
  useAutomation(controller);
  const c = usePalette();
  const colorScheme = useColorScheme();
  const resolvedTheme =
    library.settings.theme === 'system'
      ? colorScheme === 'dark'
        ? 'night'
        : 'paper'
      : library.settings.theme;
  const { width } = useWindowDimensions();
  const desktop = width >= 950;
  const desktopGlass = desktop
    ? ({
        backgroundColor: 'rgba(255,255,255,0.76)',
        ...(Platform.OS === 'web'
          ? ({ backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' } as object)
          : {}),
      } as any)
    : undefined;
  const [tab, setTab] = useState<Tab>(library.settings.lastTab);
  const selectTab = (next: Tab) => {
    setTab(next);
    // Persist navigation intent with the encrypted library so desktop and mobile
    // reopen on the same page without introducing a second storage layer.
    if (next !== 'mail') void controller.saveSettings({ lastTab: next }).catch(() => undefined);
  };
  const [selected, setSelected] = useState<string>();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [sourceToDelete, setSourceToDelete] = useState<string>();
  const [shareId, setShareId] = useState<string>();
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void onDesktopAction((action) => {
      if (!active) return;
      if (action === 'book') {
        selectTab('book');
        setDialog(null);
      } else if (action === 'settings') {
        selectTab('settings');
        setDialog(null);
      } else {
        setDialog(action);
      }
    }).then((stop) => {
      if (active) unsubscribe = stop;
      else stop();
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  const pages = [...library.pages].sort((a, b) => b.date.localeCompare(a.date));
  const page = pages.find((item) => item.id === selected) ?? pages[0];
  const selectedIndex = page ? pages.findIndex((item) => item.id === page.id) : -1;
  const source = page ? library.evidence.filter((item) => page.evidenceIds.includes(item.id)) : [];
  const act = async (action: () => Promise<void>, message?: string) => {
    setBusy(true);
    try {
      await action();
      if (message) setNotice(message);
    } catch (error) {
      setNotice(
        error instanceof RequestError
          ? error.message
          : error instanceof Error && error.message === 'EXPORT_CANCELLED'
            ? '已取消导出。'
            : error instanceof Error && error.message === 'VAULT_WRITE_CONFLICT'
              ? '书中已有新的修改，已加载最新内容。本次输入尚未保存，请核对后再保存。'
              : error instanceof Error && error.message === 'PAGE_LOCKED'
                ? '这页已锁定，先解锁再修改。'
                : '这次没有保存成功，请重试。已有记录仍保留在书中。',
      );
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 6500);
    return () => clearTimeout(timer);
  }, [notice]);

  async function pickPhoto() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: 12,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
        quality: 0.85,
        exif: true,
      });
      if (result.canceled) return;
      setBusy(true);
      let saved = 0;
      for (const asset of result.assets) {
        const exifDate = asset.exif?.DateTimeOriginal as string | undefined;
        const parsedDate = exifDate?.match(/^(\d{4}):(\d{2}):(\d{2})/);
        const date = parsedDate ? `${parsedDate[1]}-${parsedDate[2]}-${parsedDate[3]}` : localDate();
        const mimeType = ['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType ?? '')
          ? asset.mimeType!
          : 'image/jpeg';
        await controller.addEvidence({
          type: 'photo',
          date,
          dateSource: parsedDate ? 'exif' : 'import',
          asset: { base64: await uriToBase64(asset.uri), mimeType, name: asset.fileName ?? 'photo.jpg' },
        });
        try {
          await cleanupTemporaryMedia(asset.uri);
        } catch {
          /* The encrypted source and page are already committed. */
        }
        saved++;
      }
      setNotice(`${saved} 张照片已收进私书。`);
      selectTab('book');
      setSelected(undefined);
    } catch {
      setNotice('照片未全部导入。已保存的照片仍在书中，请检查文件大小与格式后重试。');
    } finally {
      setBusy(false);
    }
  }

  const navigation: { id: Tab; label: string; Icon: typeof BookOpen; caption: string }[] = [
    { id: 'echo', label: '回响', Icon: Sparkles, caption: '先看见过去，再想记录' },
    { id: 'book', label: '书', Icon: BookOpen, caption: '一页一页，慢慢长大' },
    { id: 'community', label: '社区', Icon: Users, caption: '陌生人的一页，慢慢相遇' },
    { id: 'me', label: '我的', Icon: UserRound, caption: '按你的方式记录' },
  ];
  const legacyNavigation: { id: Tab; label: string; Icon: typeof BookOpen; caption: string }[] = [
    { id: 'basket', label: '素材篓', Icon: Archive, caption: '先留下，再整理' },
    { id: 'settings', label: '偏好设置', Icon: Settings, caption: '设备、AI 与数据' },
  ];
  const assistantNavigation = {
    id: 'assistant' as const,
    label: '助手',
    Icon: MessageCircle,
    caption: '一句话处理，不做陪伴',
  };
  const mailNavigation = {
    id: 'mail' as const,
    label: '邮册',
    Icon: Mail,
    caption: '寄出的信，和收到的回声',
  };
  const allNavigation = desktop
    ? [
        navigation[0]!,
        navigation[1]!,
        assistantNavigation,
        navigation[2]!,
        mailNavigation,
        navigation[3]!,
        ...legacyNavigation,
      ]
    : [...navigation, assistantNavigation, ...legacyNavigation];
  const desktopNavigation = [
    navigation[0]!,
    navigation[1]!,
    assistantNavigation,
    navigation[2]!,
    mailNavigation,
    navigation[3]!,
  ];
  const immersiveEcho = !desktop && tab === 'echo';
  const quickAction = (Icon: typeof Camera, label: string, onPress: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 9,
        paddingVertical: 17,
        opacity: pressed || busy ? 0.5 : 1,
      })}
    >
      <Icon size={18} color={c.green} />
      <Text style={{ color: c.ink, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.background }}>
      <StatusBar style={resolvedTheme === 'night' ? 'light' : 'dark'} />
      {desktop && (
        <View
          style={{
            width: 224,
            ...desktopGlass,
            borderRightWidth: 1,
            borderColor: c.line,
            paddingHorizontal: 22,
            paddingVertical: 24,
          }}
        >
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8, marginBottom: 38 }}
          >
            <Sprout color={c.green} size={29} />
            <View>
              <Text style={{ color: c.ink, fontSize: 27, fontFamily: serif, letterSpacing: 5 }}>生平</Text>
              <Text style={{ color: c.muted, fontSize: 8, letterSpacing: 3, marginTop: 3 }}>LIFE SCRIBE</Text>
            </View>
          </View>
          <View style={{ gap: 5 }}>
            {desktopNavigation.map(({ id, label, Icon, caption }) =>
              id === 'assistant' ? (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => selectTab(id)}
                  style={{
                    marginVertical: 5,
                    padding: 13,
                    borderRadius: 14,
                    backgroundColor: tab === id ? 'rgba(242,242,247,0.95)' : 'rgba(255,255,255,0.56)',
                    borderWidth: 1,
                    borderColor: tab === id ? c.blue : c.line,
                    gap: 7,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Icon color={tab === id ? c.blue : c.muted} size={17} />
                    <Text style={{ color: tab === id ? c.ink : c.muted, fontSize: 13 }}>{label}</Text>
                  </View>
                  <Text style={{ color: c.muted, fontSize: 10, marginLeft: 27 }}>{caption}</Text>
                </Pressable>
              ) : (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => selectTab(id)}
                  style={{
                    paddingHorizontal: 13,
                    paddingVertical: 11,
                    borderRadius: 11,
                    backgroundColor: tab === id ? 'rgba(255,255,255,0.92)' : 'transparent',
                    borderWidth: tab === id ? 1 : 0,
                    borderColor: tab === id ? c.line : 'transparent',
                    gap: 6,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
                    <Icon color={tab === id ? c.green : c.muted} size={18} />
                    <Text
                      style={{
                        color: tab === id ? c.ink : c.muted,
                        fontSize: 14,
                        fontWeight: tab === id ? '600' : '400',
                      }}
                    >
                      {label}
                    </Text>
                  </View>
                  {tab === id && (
                    <Text style={{ fontSize: 10, color: c.muted, marginLeft: 29 }}>{caption}</Text>
                  )}
                </Pressable>
              ),
            )}
          </View>
          <View style={{ marginTop: 18, gap: 3, borderTopWidth: 1, borderColor: c.line, paddingTop: 13 }}>
            {legacyNavigation.map(({ id, label, Icon }) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => selectTab(id)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingVertical: 7,
                  paddingHorizontal: 4,
                }}
              >
                <Icon color={c.muted} size={15} />
                <Text style={{ color: c.muted, fontSize: 12 }}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={{ flex: 1 }} />
          <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 20, gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <LockKeyhole size={13} color={c.muted} />
              <Text style={{ fontSize: 11, color: c.muted }}>这是只属于你的书</Text>
            </View>
            <Text style={{ fontSize: 11, color: c.muted, lineHeight: 21 }}>
              {'不用每天写。\n生活会替你积攒下一页。'}
            </Text>
          </View>
        </View>
      )}
      <View style={{ flex: 1 }}>
        {(!immersiveEcho || Platform.OS === 'web') && (
          <View
            style={{
              paddingHorizontal: desktop ? 38 : 22,
              paddingTop: desktop ? 18 : 52,
              paddingBottom: desktop ? 16 : 22,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderBottomWidth: 1,
              borderColor: c.line,
              gap: 10,
              ...(desktopGlass ?? {}),
            }}
          >
            <View>
              <Text style={{ color: c.muted, fontSize: 10, letterSpacing: 2, marginBottom: 8 }}>
                {desktop ? 'THE PRIVATE LIBRARY' : '生平 · LIFE SCRIBE'}
              </Text>
              <Text
                accessibilityRole="header"
                style={{
                  color: c.ink,
                  fontSize: desktop ? 23 : 26,
                  fontFamily: desktop ? undefined : serif,
                  fontWeight: desktop ? '600' : undefined,
                }}
              >
                {allNavigation.find((item) => item.id === tab)?.label}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              {desktop && (
                <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                  <ShieldCheck size={13} color={c.muted} />
                  <Text style={{ color: c.muted, fontSize: 11 }}>仅自己可见</Text>
                </View>
              )}
              <Button
                disabled={!!library.identityJoin && library.identityJoin.kind !== 'recovery-key'}
                onPress={() => setDialog('capture')}
              >
                <Plus size={15} color={c.surface} />
                <Text style={{ color: c.surface, fontSize: 13 }}>记下一刻</Text>
              </Button>
            </View>
          </View>
        )}
        {!desktop && (!immersiveEcho || Platform.OS === 'web') && (
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'flex-end',
              gap: 12,
              paddingHorizontal: 22,
              paddingTop: 8,
            }}
          >
            {legacyNavigation.map(({ id, label }) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => selectTab(id)}
              >
                <Text style={{ color: c.muted, fontSize: 10 }}>{label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {notice ? (
          <Pressable
            accessibilityRole="alert"
            onPress={() => setNotice('')}
            style={{ backgroundColor: c.pale, padding: 13, paddingHorizontal: desktop ? 46 : 22 }}
          >
            <Text style={{ color: c.green, fontSize: 13, lineHeight: 21 }}>{notice}</Text>
          </Pressable>
        ) : null}
        <ScrollView
          contentContainerStyle={{
            padding: immersiveEcho ? 0 : desktop ? 42 : 20,
            paddingBottom: immersiveEcho ? 0 : 34,
            gap: immersiveEcho ? 0 : 24,
          }}
        >
          {library.identityJoin && library.identityJoin.kind !== 'recovery-key' && (
            <View style={{ gap: 10 }}>
              <Hint>设备连接尚未完成，请在偏好设置继续或取消。原有私书仍可阅读。</Hint>
              {tab !== 'settings' && (
                <Button variant="secondary" onPress={() => selectTab('settings')}>
                  继续设备连接
                </Button>
              )}
            </View>
          )}
          {dialog !== 'record' && dialog !== 'camera' && <CaptureRecovery controller={controller} />}
          {tab === 'echo' && (
            <EchoHome
              library={library}
              controller={controller}
              desktop={desktop}
              immersive={immersiveEcho}
              onOpen={(id) => {
                setSelected(id);
                selectTab('book');
              }}
              onCapture={() => setDialog('capture')}
            />
          )}
          {tab === 'community' && (
            <CommunityHome
              library={library}
              controller={controller}
              onMe={() => selectTab('me')}
              notify={setNotice}
              onOpenShare={(id) => {
                setShareId(id);
                setDialog('share');
              }}
            />
          )}
          {tab === 'mail' && desktop && <MailHome library={library} controller={controller} />}
          {tab === 'me' && (
            <MeHome
              library={library}
              controller={controller}
              onSettings={() => selectTab('settings')}
              onAssistant={() => (desktop ? selectTab('assistant') : setDialog('assistant'))}
              notify={setNotice}
            />
          )}
          {tab === 'assistant' && desktop && <AssistantPage controller={controller} library={library} />}
          {tab === 'book' && (
            <>
              {!desktop && (
                <View style={{ gap: 14 }}>
                  <View style={{ flexDirection: 'row', gap: 14, alignItems: 'stretch' }}>
                    <View
                      style={{
                        width: 108,
                        minHeight: 146,
                        borderRadius: 12,
                        backgroundColor: c.green,
                        padding: 14,
                        justifyContent: 'space-between',
                      }}
                    >
                      <Text style={{ color: '#FFFFFFB8', fontSize: 9, letterSpacing: 1.5 }}>LIFE SCRIBE</Text>
                      <Text style={{ color: '#FFFFFF', fontFamily: serif, fontSize: 20, lineHeight: 28 }}>
                        第一卷
                      </Text>
                      <Text style={{ color: '#FFFFFFB8', fontSize: 9 }}>{new Date().getFullYear()}</Text>
                    </View>
                    <View style={{ flex: 1, justifyContent: 'center', gap: 10 }}>
                      <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 1.5 }}>
                        你的生活，正在成书
                      </Text>
                      <Text style={{ color: c.ink, fontFamily: serif, fontSize: 22, lineHeight: 31 }}>
                        第一卷
                      </Text>
                      <Text style={{ color: c.muted, fontSize: 12, lineHeight: 19 }}>
                        {pages.length ? `已经留下 ${pages.length} 页记忆` : '写下第一句，故事从这里开始'}
                      </Text>
                    </View>
                  </View>
                  {library.bookStats.show && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {[
                        ['页数', `${pages.length}`],
                        ['素材', `${library.evidence.length}`],
                        ['章节', `${Math.max(1, pages.length ? Math.ceil(pages.length / 7) : 1)}`],
                      ].map(([label, value]) => (
                        <View
                          key={label}
                          style={{
                            flex: 1,
                            backgroundColor: c.surface,
                            borderRadius: 12,
                            paddingVertical: 12,
                            paddingHorizontal: 10,
                            gap: 4,
                          }}
                        >
                          <Text style={{ color: c.muted, fontSize: 10 }}>{label}</Text>
                          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>{value}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              )}
              <View style={{ flexDirection: desktop ? 'row' : 'column', gap: 30 }}>
                <View style={{ flex: 1, gap: 22 }}>
                  {desktop && (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 24,
                        paddingBottom: 8,
                      }}
                    >
                      <View style={{ width: 190, gap: 10 }}>
                        <View
                          style={{
                            width: 176,
                            height: 232,
                            borderRadius: 8,
                            backgroundColor: '#F1E7D2',
                            padding: 18,
                            justifyContent: 'space-between',
                            shadowColor: '#1D1D1F',
                            shadowOpacity: 0.12,
                            shadowRadius: 16,
                            shadowOffset: { width: 0, height: 8 },
                            elevation: 4,
                          }}
                        >
                          <Text style={{ color: '#9D8E76', fontSize: 9, letterSpacing: 2 }}>
                            LIFE · SCRIBE
                          </Text>
                          <Text style={{ color: '#2A2A2A', fontFamily: serif, fontSize: 24, lineHeight: 29 }}>
                            {'未\n命\n名\n自\n传'}
                          </Text>
                          <Text style={{ color: '#9D8E76', fontSize: 9, letterSpacing: 1.5 }}>
                            VOL. 01 · 2026
                          </Text>
                        </View>
                        {library.bookStats.show && (
                          <View style={{ flexDirection: 'row', gap: 6 }}>
                            {[
                              ['42', '页'],
                              ['128', '天'],
                              ['6', '章'],
                            ].map(([value, label]) => (
                              <View
                                key={label}
                                style={{
                                  flex: 1,
                                  paddingVertical: 8,
                                  borderRadius: 8,
                                  backgroundColor: c.surface,
                                  alignItems: 'center',
                                  gap: 2,
                                }}
                              >
                                <Text style={{ color: c.ink, fontSize: 15, fontWeight: '600' }}>{value}</Text>
                                <Text style={{ color: c.muted, fontSize: 9 }}>{label}</Text>
                              </View>
                            ))}
                          </View>
                        )}
                      </View>
                      <View
                        style={{
                          flex: 1,
                          minHeight: 232,
                          justifyContent: 'space-between',
                          gap: 14,
                          paddingTop: 4,
                        }}
                      >
                        <View style={{ gap: 8 }}>
                          <Text style={{ color: c.muted, fontSize: 10, letterSpacing: 1.5 }}>
                            第一卷 · 2026
                          </Text>
                          <Text style={{ color: c.ink, fontSize: 24, fontWeight: '600' }}>未命名自传</Text>
                          <Text style={{ color: c.muted, fontSize: 11, lineHeight: 18 }}>
                            每一段生活，都有自己的位置。
                          </Text>
                        </View>
                        <View style={{ gap: 0, borderTopWidth: 1, borderColor: c.line }}>
                          {[
                            '第一章 · 夏天',
                            '第二章 · 秋天',
                            '双面画像 · 十月',
                            '平行卷 · 没有发生的人生',
                          ].map((label, index) => (
                            <View
                              key={label}
                              style={{
                                flexDirection: 'row',
                                justifyContent: 'space-between',
                                paddingVertical: 12,
                                borderBottomWidth: 1,
                                borderColor: c.line,
                              }}
                            >
                              <Text style={{ color: c.ink, fontSize: 12 }}>{label}</Text>
                              <Text style={{ color: c.muted, fontSize: 11 }}>
                                {index < 2 ? `${index ? 18 : 12} 页` : '›'}
                              </Text>
                            </View>
                          ))}
                        </View>
                        <Text style={{ color: c.muted, fontSize: 10 }}>书是结果，不是任务。慢慢来。</Text>
                      </View>
                    </View>
                  )}
                  <View
                    style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <View>
                      <Text style={{ color: c.muted, fontSize: 12 }}>正在续写 · 第一卷</Text>
                      <Text style={{ color: c.ink, fontSize: 19, fontFamily: serif, marginTop: 8 }}>
                        {library.settings.bookTitle}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end', gap: 4 }}>
                      {library.bookStats.show && (
                        <Text style={{ color: c.muted, fontSize: 11 }}>
                          {pages.length ? `${pages.length} 页记忆` : '故事从这里开始'}
                        </Text>
                      )}
                      <IconButton
                        label={library.bookStats.show ? '隐藏统计' : '显示统计'}
                        onPress={() => void controller.setBookStatsVisible(!library.bookStats.show)}
                        style={{ flexDirection: 'row', gap: 4 }}
                      >
                        {library.bookStats.show ? (
                          <EyeOff size={13} color={c.muted} />
                        ) : (
                          <Eye size={13} color={c.muted} />
                        )}
                        <Text style={{ color: c.muted, fontSize: 10 }}>
                          {library.bookStats.show ? '隐藏统计' : '显示统计'}
                        </Text>
                      </IconButton>
                    </View>
                  </View>
                  {page && (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: 16,
                        backgroundColor: c.pale,
                        borderRadius: 8,
                      }}
                    >
                      <View style={{ gap: 5 }}>
                        <Text style={{ color: c.green, fontFamily: serif, fontSize: 17 }}>
                          {page.date.slice(0, 7)} · 章首小传
                        </Text>
                        <Hint>记录里的你，和你说过的想象。</Hint>
                      </View>
                      <Button variant="quiet" onPress={() => setDialog('portrait')}>
                        翻开双面小传
                      </Button>
                    </View>
                  )}
                  {page ? (
                    <View
                      style={{
                        backgroundColor: c.surface,
                        borderWidth: 1,
                        borderColor: c.line,
                        borderRadius: 3,
                        padding: desktop ? 38 : 24,
                        minHeight: 460,
                        gap: 23,
                        borderLeftWidth: 5,
                        ...(desktop
                          ? ({
                              shadowColor: '#1D1D1F',
                              shadowOpacity: 0.06,
                              shadowRadius: 24,
                              shadowOffset: { width: 0, height: 12 },
                              elevation: 2,
                            } as object)
                          : {}),
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>
                          {prettyDate(page.date)}
                        </Text>
                        <Pill>
                          {page.status === 'locked'
                            ? '已锁定'
                            : page.status === 'accepted'
                              ? '已校订'
                              : page.status === 'unreviewed'
                                ? '未校订 · AI 整理'
                                : '原始记录'}
                        </Pill>
                      </View>
                      <Text
                        accessibilityRole="header"
                        style={{ fontFamily: serif, fontSize: 29, color: c.ink, lineHeight: 43 }}
                      >
                        {currentVersion(page).title}
                      </Text>
                      {currentVersion(page).statements.map((statement) => (
                        <View key={statement.id} style={{ gap: 8 }}>
                          <Text
                            style={{
                              fontFamily: serif,
                              color: c.ink,
                              fontSize: library.settings.fontSize,
                              lineHeight: library.settings.fontSize * 1.95,
                            }}
                          >
                            {statement.text}
                          </Text>
                          {currentVersion(page).source === 'ai' && statement.evidenceIds.length > 0 && (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel="查看这句话的原始依据"
                              onPress={() => setDialog('sources')}
                            >
                              <Text style={{ color: c.muted, fontSize: 10 }}>
                                依据 ·{' '}
                                {statement.evidenceIds
                                  .map((id) => `素材 ${source.findIndex((item) => item.id === id) + 1}`)
                                  .join('、')}{' '}
                                ↗
                              </Text>
                            </Pressable>
                          )}
                        </View>
                      ))}
                      {source
                        .filter((item) => item.type === 'photo')
                        .slice(0, 4)
                        .map((item) => (
                          <EvidenceImage key={item.id} evidence={item} controller={controller} />
                        ))}
                      {source
                        .filter((item) => item.type === 'voice')
                        .map((item) => (
                          <AudioClip key={item.id} evidence={item} controller={controller} />
                        ))}
                      {currentVersion(page).imaginedText ? (
                        <View style={{ borderLeftWidth: 2, borderColor: c.amber, paddingLeft: 18, gap: 8 }}>
                          <Text style={{ color: c.amber, fontSize: 11 }}>想象旁注 · AI 生成 / 虚构</Text>
                          <Text style={{ color: c.muted, fontSize: 15, lineHeight: 27, fontFamily: serif }}>
                            {currentVersion(page).imaginedText}
                          </Text>
                        </View>
                      ) : null}
                      {page.notes.map((note) => (
                        <View
                          key={note.id}
                          style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 19, gap: 8 }}
                        >
                          <Text style={{ fontSize: 10, color: c.amber }}>
                            后来补的一句话 · {note.createdAt.slice(0, 10)}
                          </Text>
                          <Text style={{ color: c.ink, fontSize: 15, lineHeight: 27 }}>{note.text}</Text>
                        </View>
                      ))}
                      <IllustrationGallery controller={controller} pageId={page.id} />
                      <View style={{ flex: 1, minHeight: 15 }} />
                      <View
                        style={{
                          borderTopWidth: 1,
                          borderColor: c.line,
                          paddingTop: 18,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <Text style={{ color: c.muted, fontSize: 10 }}>
                          {currentVersion(page).source === 'ai'
                            ? `AI 生成 · ${currentVersion(page).model}`
                            : currentVersion(page).source === 'user'
                              ? '由你写下'
                              : '原话与素材 · 尚未 AI 整理'}
                        </Text>
                        {library.bookStats.show && (
                          <Text style={{ color: c.muted, fontSize: 10 }}>
                            — {String(pages.length - selectedIndex).padStart(2, '0')} —
                          </Text>
                        )}
                      </View>
                    </View>
                  ) : (
                    <EmptyBook
                      title={library.settings.bookTitle}
                      onCapture={() => setDialog('capture')}
                      onSample={() => setDialog('sample')}
                    />
                  )}
                  {page && (
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                      <Button
                        disabled={page.status === 'locked'}
                        onPress={() => setDialog('generate')}
                        variant="secondary"
                      >
                        <Feather size={14} color={c.green} />
                        <Text style={{ color: c.ink, fontSize: 12 }}>整理这一页</Text>
                      </Button>
                      <Button variant="secondary" onPress={() => setDialog('illustration')}>
                        显影插图
                      </Button>
                      <Button
                        disabled={page.status === 'locked'}
                        onPress={() => setDialog('edit')}
                        variant="quiet"
                      >
                        亲手修改
                      </Button>
                      <Button onPress={() => setDialog('note')} variant="quiet">
                        补一句话
                      </Button>
                      <Button onPress={() => setDialog('sources')} variant="quiet">
                        原始依据
                      </Button>
                      <Button
                        variant="quiet"
                        disabled={busy}
                        onPress={() =>
                          void act(async () => {
                            const id = await controller.prepareShare(page.id);
                            setShareId(id);
                            setDialog('share');
                          })
                        }
                      >
                        寄出这一页
                      </Button>
                      <Button onPress={() => setDialog('history')} variant="quiet">
                        <History size={15} color={c.muted} />
                        <Text style={{ color: c.muted, fontSize: 12 }}>版本</Text>
                      </Button>
                      <Button
                        variant="quiet"
                        onPress={() =>
                          void act(
                            () =>
                              controller.setPageStatus(
                                page.id,
                                page.status === 'locked' ? 'accepted' : 'locked',
                              ),
                            page.status === 'locked' ? '这页已解锁。' : '这页已锁定，自动整理不会覆盖它。',
                          )
                        }
                      >
                        {page.status === 'locked' ? '解锁' : '锁定'}
                      </Button>
                      {page.status === 'unreviewed' && (
                        <Button
                          variant="quiet"
                          onPress={() =>
                            void act(
                              () => controller.setPageStatus(page.id, 'accepted'),
                              '这一版已收入你的书。',
                            )
                          }
                        >
                          <Check size={15} color={c.green} />
                          <Text style={{ color: c.green, fontSize: 12 }}>像我，收下</Text>
                        </Button>
                      )}
                    </View>
                  )}
                  {pages.length > 1 && (
                    <View
                      style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <Button
                        variant="quiet"
                        disabled={selectedIndex >= pages.length - 1}
                        onPress={() => setSelected(pages[selectedIndex + 1]?.id)}
                      >
                        <ArrowLeft size={14} color={c.muted} />
                        <Text style={{ color: c.muted, fontSize: 12 }}>前一页</Text>
                      </Button>
                      <Text style={{ color: c.muted, fontSize: 11 }}>
                        {pages.length - selectedIndex} / {pages.length}
                      </Text>
                      <Button
                        variant="quiet"
                        disabled={selectedIndex <= 0}
                        onPress={() => setSelected(pages[selectedIndex - 1]?.id)}
                      >
                        <Text style={{ color: c.muted, fontSize: 12 }}>后一页</Text>
                        <ArrowRight size={14} color={c.muted} />
                      </Button>
                    </View>
                  )}
                </View>
                {desktop && (
                  <View
                    style={{
                      width: 230,
                      gap: 20,
                      padding: 16,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: c.line,
                      ...desktopGlass,
                    }}
                  >
                    <View style={{ paddingBottom: 19, borderBottomWidth: 1, borderColor: c.line, gap: 11 }}>
                      <Text style={{ fontFamily: serif, fontSize: 16, color: c.ink }}>这一卷的目录</Text>
                      <Text style={{ color: c.muted, fontSize: 11 }}>每段生活，都有自己的位置。</Text>
                    </View>
                    <ChapterList pages={pages} selectedId={page?.id} onSelect={setSelected} />
                    <View
                      style={{
                        marginTop: 4,
                        padding: 16,
                        backgroundColor: c.pale,
                        borderRadius: 12,
                        gap: 11,
                      }}
                    >
                      <Feather size={19} color={c.green} />
                      <Text style={{ fontFamily: serif, color: c.green, fontSize: 14, lineHeight: 26 }}>
                        {'有些日子不必写满。\n留白，也是生活的一部分。'}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
              <View
                style={{
                  borderTopWidth: 1,
                  borderBottomWidth: 1,
                  borderColor: c.line,
                  flexDirection: 'row',
                  marginTop: 4,
                }}
              >
                {quickAction(Feather, '写一句', () => setDialog('capture'))}
                {quickAction(ImagePlus, '相册补记', () => void pickPhoto())}
                {quickAction(Camera, '拍一张', () => setDialog('camera'))}
                {quickAction(Mic, '说几句', () => setDialog('record'))}
              </View>
              <Text style={{ color: c.muted, fontSize: 10, textAlign: 'center', letterSpacing: 1 }}>
                你负责生活，故事慢慢长大。
              </Text>
            </>
          )}
          {tab === 'basket' && (
            <View style={{ gap: 24, maxWidth: 900 }}>
              <View style={{ gap: 8 }}>
                <Text style={{ fontFamily: serif, fontSize: 25, color: c.ink }}>先留下，不急着整理。</Text>
                <Hint>记录已保存在本机。只有你选择整理时，相关文字才会发送到连接的服务。</Hint>
              </View>
              {library.jobs.length > 0 && (
                <View style={{ gap: 12 }}>
                  <Text style={{ color: c.muted, fontSize: 12 }}>整理进度</Text>
                  {[...library.jobs].reverse().map((job) => (
                    <View
                      key={job.id}
                      style={{
                        backgroundColor: c.surface,
                        borderWidth: 1,
                        borderColor: c.line,
                        borderRadius: 9,
                        padding: 18,
                        gap: 10,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <Text style={{ color: c.ink, fontSize: 14 }}>
                          {job.kind === 'portrait' ? `${job.portraitMonth} · 双面小传` : job.date}
                        </Text>
                        <Pill>
                          {
                            {
                              queued: '等待连接',
                              running:
                                job.phase === 'uploading'
                                  ? '正在上传'
                                  : job.phase === 'enriching'
                                    ? '看图与转写'
                                    : job.phase === 'checking'
                                      ? '核对事实'
                                      : '正在整理',
                              completed: '已整理',
                              failed: '暂未完成',
                              cancelled: '已取消',
                              stale: '已保留你的新修改',
                            }[job.status]
                          }
                        </Pill>
                      </View>
                      {job.errorCode && <Hint>{friendlyError(job.errorCode)}</Hint>}
                      {job.phase === 'uploading' && job.uploadProgress !== undefined && (
                        <Hint>已上传约 {Math.round(job.uploadProgress * 100)}%</Hint>
                      )}
                      {['queued', 'running'].includes(job.status) && (
                        <Button
                          variant="secondary"
                          onPress={() =>
                            void act(() =>
                              job.automatic
                                ? controller.runAutomation({
                                    environment: automationEnvironment,
                                    deadline: Date.now() + 20000,
                                  })
                                : controller.runPending(job.id),
                            )
                          }
                        >
                          {job.automatic ? '检查自动整理条件' : '继续整理'}
                        </Button>
                      )}
                    </View>
                  ))}
                </View>
              )}
              {library.evidence.length === 0 ? (
                <View
                  style={{
                    borderWidth: 1,
                    borderStyle: 'dashed',
                    borderColor: c.line,
                    padding: 40,
                    alignItems: 'center',
                    gap: 16,
                  }}
                >
                  <Archive color={c.muted} size={30} />
                  <Hint>还没有素材。先留下一句话就好。</Hint>
                  <Button onPress={() => setDialog('capture')}>写下第一句</Button>
                </View>
              ) : (
                [...library.evidence].reverse().map((item) => (
                  <View
                    key={item.id}
                    style={{
                      backgroundColor: c.surface,
                      borderWidth: 1,
                      borderColor: c.line,
                      borderRadius: 8,
                      padding: 20,
                      gap: 13,
                    }}
                  >
                    <View
                      style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <Text style={{ fontSize: 11, color: c.muted }}>
                        {item.occurredOn} · {{ text: '原话', photo: '照片', voice: '录音' }[item.type]}
                      </Text>
                      <IconButton
                        label="删除这份素材"
                        onPress={() => {
                          setSourceToDelete(item.id);
                          setDialog('delete');
                        }}
                      >
                        <Trash2 size={15} color={c.muted} />
                      </IconButton>
                    </View>
                    {item.text ? (
                      <Text style={{ color: c.ink, fontSize: 16, lineHeight: 28 }}>{item.text}</Text>
                    ) : null}
                    {item.type === 'photo' && (
                      <EvidenceImage evidence={item} controller={controller} compact />
                    )}
                    {item.type === 'voice' && <AudioClip evidence={item} controller={controller} />}
                    <Text style={{ color: c.muted, fontSize: 10 }}>
                      本地已保存 ·{' '}
                      {item.dateSource === 'exif'
                        ? '照片拍摄日期'
                        : item.dateSource === 'import'
                          ? '导入日期，可另作补记'
                          : '记录日期'}
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}
          {tab === 'settings' && <Preferences library={library} controller={controller} notify={setNotice} />}
        </ScrollView>
        {!desktop && (
          <View
            style={{
              flexDirection: 'row',
              borderTopWidth: 1,
              borderColor: immersiveEcho ? '#FFFFFF26' : c.line,
              backgroundColor: immersiveEcho ? '#162033E6' : c.surface,
              paddingBottom: Platform.OS === 'ios' ? 22 : 8,
              ...(immersiveEcho ? { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20 } : {}),
            }}
          >
            {navigation.map(({ id, label, Icon }) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => selectTab(id)}
                style={{ flex: 1, alignItems: 'center', paddingTop: 13, gap: 6 }}
              >
                <Icon color={immersiveEcho ? '#FFFFFF' : tab === id ? c.green : c.muted} size={20} />
                <Text
                  style={{ color: immersiveEcho ? '#FFFFFF' : tab === id ? c.green : c.muted, fontSize: 10 }}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
      {dialog === 'capture' && (
        <CaptureDialog
          controller={controller}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            selectTab('book');
            setSelected(undefined);
            setNotice('已收进私书，先回到生活吧。');
          }}
        />
      )}
      {dialog === 'export' && <ExportDialog controller={controller} onClose={() => setDialog(null)} />}
      {dialog === 'share' && shareId && (
        <ShareDialog controller={controller} shareId={shareId} onClose={() => setDialog(null)} />
      )}
      {dialog === 'portrait' && page && (
        <PortraitDialog
          month={page.date.slice(0, 7)}
          controller={controller}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'camera' && (
        <CameraDialog
          controller={controller}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            selectTab('book');
            setSelected(undefined);
            setNotice('照片已收进私书。');
          }}
        />
      )}
      {dialog === 'record' && (
        <RecordingDialog
          controller={controller}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setSelected(undefined);
            setNotice('原录音已保存在私书。');
          }}
        />
      )}
      {dialog === 'edit' && page && (
        <EditDialog
          page={page}
          controller={controller}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setNotice('修改已保存，上一版也还在。');
          }}
        />
      )}
      {dialog === 'note' && page && (
        <NoteDialog page={page} controller={controller} onClose={() => setDialog(null)} />
      )}
      {dialog === 'history' && page && (
        <Dialog title="这一页的版本" onClose={() => setDialog(null)}>
          {[...page.versions].reverse().map((version) => (
            <View
              key={version.id}
              style={{ gap: 12, paddingBottom: 18, borderBottomWidth: 1, borderColor: c.line }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: c.ink, fontSize: 14 }}>
                  第 {version.number} 版 ·{' '}
                  {version.source === 'ai' ? 'AI 整理' : version.source === 'user' ? '亲手修改' : '原始记录'}
                </Text>
                {version.id === page.currentVersionId && <Pill>当前版本</Pill>}
              </View>
              <Text style={{ color: c.muted, fontSize: 13, lineHeight: 24 }}>
                {version.statements.map((item) => item.text).join('\n')}
              </Text>
              {version.id !== page.currentVersionId && (
                <Button
                  variant="secondary"
                  disabled={page.status === 'locked'}
                  onPress={() =>
                    void act(async () => {
                      await controller.restore(page.id, version.id);
                      setDialog(null);
                    }, '已恢复这一版。')
                  }
                >
                  恢复这一版
                </Button>
              )}
            </View>
          ))}
        </Dialog>
      )}
      {dialog === 'illustration' && page && (
        <IllustrationDialog controller={controller} page={page} onClose={() => setDialog(null)} />
      )}
      {dialog === 'assistant' && (
        <AssistantDialog controller={controller} library={library} onClose={() => setDialog(null)} />
      )}
      {dialog === 'generate' && page && (
        <GenerateDialog
          page={page}
          controller={controller}
          onClose={() => setDialog(null)}
          onQueued={() => {
            setDialog(null);
            setNotice('已开始整理，你可以先做别的事。');
          }}
        />
      )}
      {dialog === 'delete' && sourceToDelete && (
        <Dialog title="移除这份素材" onClose={() => setDialog(null)}>
          <Hint>
            这份素材及受它影响的生成文字、旧版本会一起移除。相关书页会回到剩余原始素材；已导出的备份不会随之改变。
          </Hint>
          <Button
            variant="danger"
            busy={busy}
            onPress={() =>
              void act(async () => {
                await controller.removeEvidence(sourceToDelete);
                setDialog(null);
              }, '素材已从本机移除，服务端删除会在连接后同步。')
            }
          >
            确认移除
          </Button>
        </Dialog>
      )}
      {dialog === 'sample' && (
        <Dialog title="一页示例" onClose={() => setDialog(null)}>
          <Pill>仅供体验 · 不会收入你的私书</Pill>
          <Text style={{ fontFamily: serif, color: c.ink, fontSize: 24 }}>搬家的那一天</Text>
          <Text style={{ fontFamily: serif, color: c.ink, fontSize: 18, lineHeight: 36 }}>
            {'你说，今天搬了家。\n\n那盆薄荷留下了。'}
          </Text>
          <Hint>示例原话：“今天搬家，留下了那盆薄荷。” 书页保留原话和来源，只整理你愿意留下的部分。</Hint>
          <Button onPress={() => setDialog('capture')}>写下我的第一句</Button>
        </Dialog>
      )}
      {dialog === 'sources' && (
        <Dialog title="这一页的原始依据" onClose={() => setDialog(null)}>
          {source.map((item, index) => (
            <View
              key={item.id}
              style={{ gap: 12, borderBottomWidth: 1, borderColor: c.line, paddingBottom: 20 }}
            >
              <Pill>{`素材 ${index + 1} · ${item.type === 'text' ? '原话' : item.type === 'photo' ? '照片' : '录音'}`}</Pill>
              {item.text ? (
                <Text style={{ color: c.ink, fontSize: 16, lineHeight: 28 }}>{item.text}</Text>
              ) : null}
              {item.type === 'photo' && <EvidenceImage evidence={item} controller={controller} />}
              {item.type === 'voice' && <AudioClip evidence={item} controller={controller} />}
              <EnrichmentNote evidence={item} controller={controller} />
              <Hint>
                发生于 {item.occurredOn}；记录于 {item.capturedAt.slice(0, 10)}；时区 {item.timezone}
              </Hint>
            </View>
          ))}
        </Dialog>
      )}
    </View>
  );
}

function EchoHome({
  library,
  controller,
  desktop,
  immersive = false,
  onOpen,
  onCapture,
}: {
  library: Library;
  controller: BookController;
  desktop: boolean;
  immersive?: boolean;
  onOpen: (id: string) => void;
  onCapture: () => void;
}) {
  const c = usePalette();
  const pages = [...library.pages].sort((a, b) => a.date.localeCompare(b.date));
  const [quoteIndex, setQuoteIndex] = useState(0);
  const openingLoaded = useRef(false);
  useEffect(() => {
    if (openingLoaded.current) return;
    openingLoaded.current = true;
    void controller.refreshOpening();
  }, [controller]);
  const page = library.opening.pageId
    ? pages.find((item) => item.id === library.opening.pageId)
    : library.opening.refreshedAt
      ? undefined
      : pages[pages.length - 1];
  const version = page ? currentVersion(page) : undefined;
  const callback = page ? findEchoCallback(pages, page.id) : undefined;
  const callbackPage = callback ? pages.find((item) => item.id === callback.pageId) : undefined;
  const saved = page ? library.opening.savedPageIds.includes(page.id) : false;
  const weekly = library.opening.weeklyShown.find((entry) => entry.week === echoWeekKey());
  const weeklyRemaining = Math.max(library.opening.weeklyLimit - (weekly?.pageIds.length ?? 0), 0);
  const quotes = version?.statements.map((item) => item.text).filter(Boolean) ?? [];
  const source = page ? library.evidence.find((item) => page.evidenceIds.includes(item.id)) : undefined;
  const quote = library.opening.quote || (quotes.length ? quotes[quoteIndex % quotes.length] : '');
  const rotatePage = () => {
    void controller.refreshOpening();
    setQuoteIndex(0);
  };
  const rotateQuote = () => {
    if (!page || !quotes.length) return;
    const next = quotes[(quoteIndex + 1) % quotes.length]!;
    setQuoteIndex((value) => value + 1);
    void controller.setOpening(page.id, next, version?.source === 'ai' ? 'ai' : 'user');
  };
  const saveCurrent = () => {
    if (page) void controller.saveEcho(page.id);
  };
  const ignoreCurrent = () => {
    if (page) void controller.ignoreEcho(page.id).then(() => controller.refreshOpening());
  };
  const restoreIgnored = () => {
    void controller.restoreEcho().then(() => controller.refreshOpening());
  };
  if (immersive) {
    return (
      <View
        style={{
          minHeight: 760,
          flex: 1,
          backgroundColor: '#162033',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {source?.type === 'photo' ? (
          <EvidenceImage evidence={source} controller={controller} opening />
        ) : (
          <View style={{ flex: 1, backgroundColor: '#26364d' }} />
        )}
        <View
          pointerEvents="none"
          style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(5,12,24,.50)' }}
        />
        <View
          style={{
            position: 'absolute',
            top: 22,
            left: 22,
            right: 22,
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <View style={{ gap: 5 }}>
            <Text style={{ color: '#FFFFFFB8', fontSize: 11, letterSpacing: 2 }}>回响 · OPENING</Text>
            <Text style={{ color: '#FFFFFFE6', fontFamily: serif, fontSize: 18 }}>
              先看见过去，再想记录。
            </Text>
          </View>
          <IconButton
            label={Platform.OS === 'web' ? '快速记录' : '记下一刻'}
            onPress={onCapture}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: '#FFFFFF26',
            }}
          >
            <Plus size={22} color="#FFFFFF" />
          </IconButton>
        </View>
        <View style={{ position: 'absolute', left: 22, right: 22, bottom: 104, gap: 14 }}>
          <Text style={{ color: '#FFFFFFB8', fontSize: 11 }}>
            {page && version ? `${prettyDate(page.date)} · ${version.title}` : '你的私书'}
          </Text>
          <Text style={{ color: '#FFFFFF', fontFamily: serif, fontSize: 29, lineHeight: 43 }}>
            {quote || '这是你以后会看到的样子。'}
          </Text>
          <Text style={{ color: '#FFFFFFB8', fontSize: 12 }}>
            {page
              ? library.opening.quoteSource === 'ai'
                ? 'AI 整理'
                : '来自你留下的原话'
              : '从一句话、一张照片或一段声音开始'}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {page ? (
              <Button onPress={() => onOpen(page.id)}>翻开这一页</Button>
            ) : (
              <Button onPress={onCapture}>写下第一句</Button>
            )}
            <Button variant="secondary" onPress={rotatePage}>
              换一页
            </Button>
            {page && quotes.length > 1 && (
              <Button variant="quiet" onPress={rotateQuote}>
                换一句
              </Button>
            )}
            {page && (
              <Button variant="quiet" onPress={saveCurrent}>
                {saved ? '已收藏' : '收藏回响'}
              </Button>
            )}
          </View>
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 22 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>回响 · OPENING</Text>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 28 }}>先看见过去，再想记录。</Text>
        <Hint>随机翻到你曾经留下的一页。本周还可翻 {weeklyRemaining} 次。</Hint>
        {library.opening.savedPageIds.length > 0 && (
          <Button variant="quiet" onPress={() => void controller.openSavedEcho()}>
            打开收藏的回响（{library.opening.savedPageIds.length}）
          </Button>
        )}
      </View>
      {page && version ? (
        <View
          style={{
            backgroundColor: c.surface,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: c.line,
            overflow: 'hidden',
          }}
        >
          {desktop ? (
            <View style={{ height: 470, position: 'relative', backgroundColor: '#1D1D1F' }}>
              {source?.type === 'photo' ? (
                <EvidenceImage evidence={source} controller={controller} opening />
              ) : (
                <View style={{ flex: 1, backgroundColor: '#273548' }}>
                  <View style={{ flex: 1, backgroundColor: '#3B4A5C', opacity: 0.72 }} />
                  <View
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: '54%',
                      backgroundColor: '#152235',
                      opacity: 0.86,
                    }}
                  />
                </View>
              )}
              <View
                pointerEvents="none"
                style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,.42)' }}
              />
              <View style={{ position: 'absolute', left: 30, right: 30, bottom: 28, gap: 14 }}>
                <Text style={{ color: '#FFFFFFB8', fontSize: 11 }}>
                  {prettyDate(page.date)} · {version.title}
                </Text>
                <Text style={{ color: '#FFFFFF', fontFamily: serif, fontSize: 30, lineHeight: 43 }}>
                  {quote || '这一页还在等你回来看。'}
                </Text>
                <Text style={{ color: '#FFFFFFB8', fontSize: 12 }}>
                  {library.opening.quoteSource === 'ai' ? 'AI 整理' : '来自你留下的原话'}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }} pointerEvents="auto">
                  <Button onPress={() => onOpen(page.id)}>翻开这一页</Button>
                  <Button variant="secondary" onPress={rotatePage}>
                    换一页
                  </Button>
                  {quotes.length > 1 && (
                    <Button variant="quiet" onPress={rotateQuote}>
                      换一句
                    </Button>
                  )}
                  <Button variant="quiet" onPress={saveCurrent}>
                    {saved ? '已收藏' : '收藏回响'}
                  </Button>
                  <Button variant="quiet" onPress={ignoreCurrent}>
                    忽略这页
                  </Button>
                </View>
              </View>
            </View>
          ) : null}
          {!desktop && (
            <View style={{ padding: 24, gap: 18 }}>
              {source?.type === 'photo' && <EvidenceImage evidence={source} controller={controller} />}
              <Text style={{ color: c.muted, fontSize: 11 }}>
                {prettyDate(page.date)} · {version.title}
              </Text>
              <Text style={{ color: c.ink, fontFamily: serif, fontSize: 23, lineHeight: 37 }}>
                {quote || '这一页还在等你回来看。'}
              </Text>
              <Hint>
                {quote
                  ? library.opening.quoteSource === 'ai'
                    ? '来自你的书页 · AI 整理'
                    : library.opening.quoteSource === 'public-domain'
                      ? '公版配文'
                      : '来自你当时写下的原话'
                  : '这是你以后会看到的样子。'}
              </Hint>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Button onPress={() => onOpen(page.id)}>翻开这一页</Button>
                <Button variant="secondary" onPress={rotatePage}>
                  换一页
                </Button>
                {quotes.length > 1 && (
                  <Button variant="quiet" onPress={rotateQuote}>
                    换一句
                  </Button>
                )}
                <Button variant="quiet" onPress={saveCurrent}>
                  {saved ? '已收藏' : '收藏回响'}
                </Button>
                <Button variant="quiet" onPress={ignoreCurrent}>
                  忽略这页
                </Button>
              </View>
            </View>
          )}
        </View>
      ) : (
        <View
          style={{
            backgroundColor: desktop ? '#202D3B' : c.surface,
            borderRadius: 18,
            padding: 30,
            borderWidth: 1,
            borderColor: desktop ? '#FFFFFF24' : c.line,
            minHeight: desktop ? 430 : undefined,
            justifyContent: desktop ? 'center' : undefined,
            gap: 15,
          }}
        >
          <Sparkles color={desktop ? '#FFFFFFB8' : c.green} size={28} />
          <Text style={{ color: desktop ? '#FFFFFF' : c.ink, fontFamily: serif, fontSize: 22 }}>
            这是你以后会看到的样子。
          </Text>
          <Text style={{ color: desktop ? '#FFFFFFB8' : c.muted, fontSize: 13, lineHeight: 22 }}>
            从一句话、一张照片或一段声音开始。你不用每天记录。
          </Text>
          <Button style={{ alignSelf: 'flex-start' }} onPress={onCapture}>
            写下第一句
          </Button>
          {library.opening.ignoredPageIds.length > 0 && (
            <Button variant="secondary" onPress={restoreIgnored}>
              恢复忽略的旧页
            </Button>
          )}
        </View>
      )}
      {callback && callbackPage ? (
        <View
          style={{
            backgroundColor: c.surface,
            borderRadius: 16,
            padding: 20,
            borderWidth: 1,
            borderColor: c.line,
            gap: 10,
          }}
        >
          <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 1.5 }}>伏笔回收 · 本地关联</Text>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>
            这一页和过去的一页，留下了相同的线索。
          </Text>
          <Hint>
            {prettyDate(callback.date)} · {callback.title} · 共同词：
            {callback.sharedTerms.slice(0, 4).join('、')}
          </Hint>
          <Hint>只根据书中已有文字匹配，不会新增事实。</Hint>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <Button variant="secondary" onPress={() => onOpen(callbackPage.id)}>
              翻开旧页
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function CommunityHome({
  library,
  controller,
  onMe,
  notify,
  onOpenShare,
}: {
  library: Library;
  controller: BookController;
  onMe: () => void;
  notify: (text: string) => void;
  onOpenShare: (id: string) => void;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: 22 }}>
      <CommunityPanel library={library} controller={controller} onOpenShare={onOpenShare} notify={notify} />
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>COMMUNITY · 人间</Text>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 28 }}>陌生人的一页。</Text>
        <Hint>没有评论、粉丝或排行榜，只有共鸣和一封信。</Hint>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: c.line,
          padding: 24,
          gap: 16,
        }}
      >
        <Users color={c.green} size={25} />
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 21 }}>
          {library.weeklyIssues.some((item) => item.status === 'published')
            ? '人间周刊'
            : '人间周刊正在准备中'}
        </Text>
        <Hint>
          {library.weeklyIssues.some((item) => item.status === 'published')
            ? '每周一页精选；没有评论区、粉丝数或排行榜。'
            : '分享卡会先留在你的私书里。等你确认隐去和接收来信规则后，再进入匿名图书馆。'}
        </Hint>
        {library.communityPublications
          .filter((item) => item.status === 'published')
          .slice(0, 3)
          .map((publication) => (
            <View
              key={publication.id}
              style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 8 }}
            >
              <Text style={{ color: c.ink, fontFamily: serif, fontSize: 18 }}>{publication.title}</Text>
              <Text style={{ color: c.ink, lineHeight: 24 }}>{publication.text}</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <Button
                  variant="secondary"
                  onPress={() =>
                    void controller
                      .resonateCommunityPublication(publication.id)
                      .then(() => notify('已留下共鸣。'))
                      .catch(() => notify('这页已经留下过共鸣，或暂不可见。'))
                  }
                >
                  共鸣
                </Button>
                <Pill>{`匿名 · ${publication.anonymousId}`}</Pill>
              </View>
            </View>
          ))}
        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
          <Button variant="secondary" onPress={onMe}>
            查看分享与隐私设置
          </Button>
          <Pill>{library.shares.length ? `${library.shares.length} 张候选分享卡` : '尚未发布'}</Pill>
        </View>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: c.line,
          padding: 24,
          gap: 14,
        }}
      >
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>来信与邮册</Text>
        <Hint>一页一段通信；没有已读回执、AI 代写或公开评论。</Hint>
        {library.letterThreads.length === 0 ? (
          <Hint>当你把一页寄出并打开接收来信后，通信会出现在这里。</Hint>
        ) : (
          library.letterThreads.map((thread) => {
            const threadLetters = library.letters.filter((letter) => letter.threadId === thread.id);
            const latest = threadLetters.at(-1);
            return (
              <View
                key={thread.id}
                style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 8 }}
              >
                <Text style={{ color: c.ink, fontSize: 13 }}>来自页面 {thread.pageId}</Text>
                <Hint>
                  {thread.status === 'closed'
                    ? '已结束'
                    : thread.status === 'quietly_archived'
                      ? '安静归档'
                      : latest?.status === 'read'
                        ? '等待下一回合'
                        : '有一封信待阅读'}
                </Hint>
                <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                  {latest?.mailbox !== 'none' && latest && (
                    <Button
                      variant="secondary"
                      onPress={() => void controller.setLetterMailbox(latest.id, false)}
                    >
                      收起这封信
                    </Button>
                  )}
                  {thread.status === 'active' && (
                    <Button variant="quiet" onPress={() => void controller.closeLetter(thread.id)}>
                      到此为止
                    </Button>
                  )}
                </View>
              </View>
            );
          })
        )}
      </View>
    </View>
  );
}

function MailHome({ library, controller }: { library: Library; controller: BookController }) {
  const c = usePalette();
  const inbox = library.letters.filter((letter) => letter.mailbox === 'inbox');
  const sent = library.letters.filter((letter) => letter.mailbox === 'sent');
  return (
    <View style={{ maxWidth: 860, gap: 24 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>MAILBOX · 邮册</Text>
        <Text style={{ color: c.ink, fontSize: 30, fontWeight: '600' }}>寄出的信，和收到的回声。</Text>
        <Hint>一页一段通信。信件只留在你的私书里，不公开展示。</Hint>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: c.line,
          padding: 22,
          gap: 18,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <Mail size={18} color={c.green} />
          <Text style={{ color: c.ink, fontSize: 17, fontWeight: '600' }}>收件箱</Text>
          <Pill>{`${inbox.length} 封`}</Pill>
        </View>
        {inbox.length === 0 ? (
          <Hint>还没有收到的信。你分享的一页，可能在某天遇见回声。</Hint>
        ) : (
          inbox.map((letter) => (
            <View key={letter.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 14, gap: 8 }}>
              <Text style={{ color: c.ink, fontSize: 14 }}>{letter.pageId}</Text>
              <Hint>{letter.status === 'read' ? '已读 · 等待下一回合' : '有一封信待阅读'}</Hint>
              <Button variant="secondary" onPress={() => void controller.setLetterMailbox(letter.id, false)}>
                收起这封信
              </Button>
            </View>
          ))
        )}
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: c.line,
          padding: 22,
          gap: 18,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <ArrowUpRight size={18} color={c.muted} />
          <Text style={{ color: c.ink, fontSize: 17, fontWeight: '600' }}>已寄出</Text>
          <Pill>{`${sent.length} 封`}</Pill>
        </View>
        {sent.length === 0 ? (
          <Hint>你还没有寄出信件。先在社区分享一页，再决定是否打开来信。</Hint>
        ) : (
          sent.map((letter) => (
            <View key={letter.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 14, gap: 8 }}>
              <Text style={{ color: c.ink, fontSize: 14 }}>{letter.pageId}</Text>
              <Hint>{letter.status === 'read' ? '对方已读' : '等待对方阅读'}</Hint>
            </View>
          ))
        )}
      </View>
      {library.letterThreads
        .filter((thread) => thread.status === 'active')
        .map((thread) => (
          <View
            key={thread.id}
            style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Hint>通信仍在进行中 · {thread.pageId}</Hint>
            <Button variant="quiet" onPress={() => void controller.closeLetter(thread.id)}>
              到此为止
            </Button>
          </View>
        ))}
    </View>
  );
}

function MeHome({
  library,
  controller,
  onSettings,
  onAssistant,
  notify,
}: {
  library: Library;
  controller: BookController;
  onSettings: () => void;
  onAssistant: () => void;
  notify: (text: string) => void;
}) {
  const c = usePalette();
  const [memoryKey, setMemoryKey] = useState('');
  const [memoryValue, setMemoryValue] = useState('');
  const [editingMemoryId, setEditingMemoryId] = useState<string>();
  const [editingMemoryKey, setEditingMemoryKey] = useState('');
  const [editingMemoryValue, setEditingMemoryValue] = useState('');
  const [promptIntent, setPromptIntent] = useState('');
  const [compiledPrompt, setCompiledPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [promptBusy, setPromptBusy] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState<1 | 2>(1);
  const [personalization, setPersonalization] = useState(library.settings.localPersonalization);
  const [delegatedDecisions, setDelegatedDecisions] = useState(library.settings.delegatedDecisions);
  const [anonymousImprovement, setAnonymousImprovement] = useState(library.consents.anonymousImprovement);
  const saveConsent = async () => {
    setBusy(true);
    try {
      await controller.saveConsents({
        localPersonalization: personalization,
        delegatedDecisions,
        anonymousImprovement,
      });
      notify('偏好已保存。');
    } catch {
      notify('偏好暂时没有保存成功。');
    } finally {
      setBusy(false);
    }
  };
  const addMemory = async () => {
    if (!memoryKey.trim() || !memoryValue.trim()) return;
    await controller.addMemory({ category: 'preference', key: memoryKey, value: memoryValue });
    setMemoryKey('');
    setMemoryValue('');
    notify('记忆已保存，可随时删除。');
  };
  const beginEditMemory = (id: string, key: string, value: string) => {
    setEditingMemoryId(id);
    setEditingMemoryKey(key);
    setEditingMemoryValue(value);
  };
  const saveEditedMemory = async () => {
    if (!editingMemoryId || !editingMemoryKey.trim() || !editingMemoryValue.trim()) return;
    await controller.updateMemory(editingMemoryId, {
      key: editingMemoryKey.trim(),
      value: editingMemoryValue.trim(),
    });
    setEditingMemoryId(undefined);
    notify('记忆已更新。');
  };
  return (
    <View style={{ gap: 20 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>MY · 你的控制台</Text>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 28 }}>你决定怎么讲。</Text>
        <Hint>讲法、记忆、AI 和隐私，都可以随时收回。</Hint>
      </View>
      {!library.settings.onboardingCompleted && (
        <View style={{ backgroundColor: c.pale, borderRadius: 16, padding: 20, gap: 14 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>
            第一次使用 · {onboardingStep}/2
          </Text>
          {onboardingStep === 1 ? (
            <>
              <Hint>先选一种讲法。之后可以随时换，不会改变原始记录。</Hint>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {library.packaging.options.map((option) => (
                  <Button
                    key={option.id}
                    variant={library.packaging.selectedId === option.id ? 'primary' : 'secondary'}
                    onPress={() => void controller.selectPackaging(option.kind)}
                  >
                    {option.label}
                  </Button>
                ))}
              </View>
              <Button onPress={() => setOnboardingStep(2)}>继续到隐私授权</Button>
            </>
          ) : (
            <>
              <Hint>你可以拒绝任何一项，仍然可以记录和阅读；所有选择都能在“我的”里撤回。</Hint>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ color: c.ink, flex: 1 }}>本机个性化（可撤回）</Text>
                  <Switch
                    value={personalization}
                    onValueChange={setPersonalization}
                    trackColor={{ true: c.green }}
                  />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ color: c.ink, flex: 1 }}>允许 AI 代做选择（可撤回）</Text>
                  <Switch
                    value={delegatedDecisions}
                    onValueChange={setDelegatedDecisions}
                    trackColor={{ true: c.green }}
                  />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ color: c.ink, flex: 1 }}>匿名改进产品（默认关闭）</Text>
                  <Switch
                    value={anonymousImprovement}
                    onValueChange={setAnonymousImprovement}
                    trackColor={{ true: c.green }}
                  />
                </View>
              </View>
              <Hint>原始照片、录音和文字不会因为这项选择被用于训练模型。</Hint>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="secondary" onPress={() => setOnboardingStep(1)}>
                  返回选讲法
                </Button>
                <Button busy={busy} onPress={() => void saveConsent()}>
                  保存并开始
                </Button>
              </View>
            </>
          )}
        </View>
      )}
      <View
        style={{
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 16,
          padding: 20,
          gap: 15,
        }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>讲法</Text>
          <Pill>{library.packaging.locked ? '已锁定' : '可探索'}</Pill>
        </View>
        <Hint>
          只改变文字和画面，不改变事实。
          {library.packaging.lastReason ? ` ${library.packaging.lastReason}` : ''}
        </Hint>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {library.packaging.options.map((option) => (
            <Button
              key={option.id}
              variant={library.packaging.selectedId === option.id ? 'primary' : 'secondary'}
              onPress={() => void controller.selectPackaging(option.kind)}
            >
              {option.label}
            </Button>
          ))}
          <Button variant="quiet" onPress={() => void controller.setPackagingLock(!library.packaging.locked)}>
            {library.packaging.locked ? '解锁' : '锁定'}
          </Button>
          <Button
            variant="quiet"
            disabled={library.packaging.locked || !library.packaging.aiRecommendationEnabled}
            onPress={() =>
              void controller.recommendPackaging().then(() => notify('已根据本机偏好推荐讲法。'))
            }
          >
            让 AI 推荐
          </Button>
        </View>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 16,
          padding: 20,
          gap: 15,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <MessageCircle color={c.green} size={18} />
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>正常 AI 助手</Text>
        </View>
        <Hint>一句话生成、修改、查找或换一种讲法。它做事，不陪伴。</Hint>
        <Button onPress={onAssistant}>打开助手</Button>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 16,
          padding: 20,
          gap: 14,
        }}
      >
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>Prompt compiler</Text>
        <Hint>
          Compile a reproducible prompt with the selected packaging, confirmed memories, safety rules, and a
          stable template version.
        </Hint>
        <Field
          label="Intent"
          value={promptIntent}
          onChangeText={setPromptIntent}
          placeholder="Rewrite this page with shorter film-like sentences"
          multiline
        />
        <Button
          variant="secondary"
          busy={promptBusy}
          disabled={!promptIntent.trim()}
          onPress={() => {
            setPromptBusy(true);
            void controller
              .compilePrompt(promptIntent)
              .then((result) => setCompiledPrompt(result.prompt))
              .catch(() => notify('Prompt compilation failed.'))
              .finally(() => setPromptBusy(false));
          }}
        >
          Compile and inspect
        </Button>
        {compiledPrompt ? (
          <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 8 }}>
            <Text style={{ color: c.muted, fontSize: 11 }}>
              diary@1 · {library.promptRuns.at(-1)?.dependencies.join(' · ')}
            </Text>
            <Text selectable style={{ color: c.ink, fontSize: 12, lineHeight: 20 }}>
              {compiledPrompt}
            </Text>
          </View>
        ) : null}
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 16,
          padding: 20,
          gap: 15,
        }}
      >
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>AI 对你的了解</Text>
        <Hint>
          {library.memories.length ? `已保存 ${library.memories.length} 条记忆` : '还没有保存的记忆。'}
        </Hint>
        {library.memories.map((item) =>
          editingMemoryId === item.id ? (
            <View key={item.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 10, gap: 8 }}>
              <Field label="记忆名称" value={editingMemoryKey} onChangeText={setEditingMemoryKey} />
              <Field
                label="记忆内容"
                value={editingMemoryValue}
                onChangeText={setEditingMemoryValue}
                multiline
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button variant="secondary" onPress={() => setEditingMemoryId(undefined)}>
                  取消
                </Button>
                <Button
                  disabled={!editingMemoryKey.trim() || !editingMemoryValue.trim()}
                  onPress={() => void saveEditedMemory()}
                >
                  保存修改
                </Button>
              </View>
            </View>
          ) : (
            <View
              key={item.id}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                gap: 10,
                borderTopWidth: 1,
                borderColor: c.line,
                paddingTop: 10,
              }}
            >
              <Text style={{ color: c.ink, flex: 1 }}>
                {item.key} · {item.value}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`编辑记忆 ${item.key}`}
                  onPress={() => beginEditMemory(item.id, item.key, item.value)}
                  style={{
                    minHeight: uiTokens.touchTarget,
                    minWidth: uiTokens.touchTarget,
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ color: c.blue, fontSize: 12 }}>编辑</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`删除记忆 ${item.key}`}
                  onPress={() => void controller.deleteMemory(item.id)}
                  style={{
                    minHeight: uiTokens.touchTarget,
                    minWidth: uiTokens.touchTarget,
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ color: c.red, fontSize: 12 }}>删除</Text>
                </Pressable>
              </View>
            </View>
          ),
        )}
        <Field label="记住什么" value={memoryKey} onChangeText={setMemoryKey} placeholder="例如：照旧" />
        <Field
          label="它的意思"
          value={memoryValue}
          onChangeText={setMemoryValue}
          placeholder="电影感 + 短句"
        />
        <Button
          variant="secondary"
          disabled={!memoryKey.trim() || !memoryValue.trim()}
          onPress={() => void addMemory()}
        >
          保存记忆
        </Button>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 16,
          padding: 20,
          gap: 14,
        }}
      >
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>隐私与设备</Text>
        <Hint>本机个性化默认开启；匿名改进默认关闭。导出、同步、暂停 AI 和清空私书仍在偏好设置中。</Hint>
        <Button variant="secondary" onPress={onSettings}>
          <SlidersHorizontal size={15} color={c.green} />
          <Text style={{ color: c.ink, fontSize: 13 }}>打开偏好设置</Text>
        </Button>
      </View>
    </View>
  );
}

function AssistantDialog({
  controller,
  library,
  onClose,
}: {
  controller: BookController;
  library: Library;
  onClose: () => void;
}) {
  const c = usePalette();
  const [text, setText] = useState('');
  const [threadId, setThreadId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>(
    () => library.assistantThreads[0]?.messages ?? [],
  );
  const send = async (value = text, options: { confirm?: boolean; packagingId?: string } = {}) => {
    const input = value.trim();
    if (!input || busy) return;
    setBusy(true);
    const action = /记住|记得/.test(input)
      ? 'remember'
      : /分享|发出去|隐去/.test(input)
        ? 'share'
        : /查找|上次|什么时候/.test(input)
          ? 'find'
          : /讲法|画风|包装/.test(input)
            ? 'package'
            : /写|生成/.test(input)
              ? 'generate'
              : /换一版|重写|太煽|冷一点|短一点/.test(input)
                ? 'rewrite'
                : 'chat';
    try {
      const result = await controller.sendAssistantMessage(input, action, threadId, {
        confirm: options.confirm ?? (action === 'package' ? false : undefined),
        packagingId: action === 'package' ? library.packaging.selectedId : undefined,
      });
      setThreadId(result.threadId);
      setMessages((items) => [...items, ...result.messages]);
      setText('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="助手" onClose={onClose} wide>
      <Hint>正常对话 + 少量快捷操作。一次只问一个澄清问题。</Hint>
      <View style={{ gap: 12 }}>
        {messages.map((message, index) => (
          <View
            key={message.id}
            style={{
              alignSelf: message.role === 'user' ? 'flex-end' : 'stretch',
              maxWidth: '88%',
              backgroundColor:
                message.role === 'user' ? c.pale : message.role === 'tool' ? c.background : c.surface,
              borderWidth: 1,
              borderColor: c.line,
              borderRadius: 12,
              padding: 13,
            }}
          >
            {message.role === 'tool' && (
              <Text style={{ color: c.muted, fontSize: 11, marginBottom: 5 }}>
                工具 ·{' '}
                {message.toolStatus === 'applied'
                  ? '已执行'
                  : message.toolStatus === 'preview'
                    ? '待确认'
                    : '未执行'}
              </Text>
            )}
            <Text style={{ color: c.ink, lineHeight: 24 }}>{message.text}</Text>
            {message.role === 'tool' && message.toolStatus === 'preview' && message.action === 'package' && (
              <Button
                variant="secondary"
                onPress={() => {
                  const previous = [...messages.slice(0, index)]
                    .reverse()
                    .find((item) => item.role === 'user');
                  if (previous) void send(previous.text, { confirm: true });
                }}
              >
                确认执行
              </Button>
            )}
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {['写今天', '换一版', '照旧', '短一点'].map((chip) => (
          <Button key={chip} variant="secondary" onPress={() => void send(chip)}>
            {chip}
          </Button>
        ))}
      </View>
      <Field
        label="告诉助手要做什么"
        value={text}
        onChangeText={setText}
        placeholder="例如：把这一页写冷一点"
        multiline
      />
      <Button busy={busy} disabled={!text.trim()} onPress={() => void send()}>
        发送
      </Button>
    </Dialog>
  );
}

/** Desktop version of the assistant: it occupies the main content area rather
 * than opening a second dialog or sidebar. */
function AssistantPage({ controller, library }: { controller: BookController; library: Library }) {
  const c = usePalette();
  const [text, setText] = useState('');
  const [threadId, setThreadId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>(
    () => library.assistantThreads[0]?.messages ?? [],
  );
  const send = async (value = text, options: { confirm?: boolean; packagingId?: string } = {}) => {
    const input = value.trim();
    if (!input || busy) return;
    setBusy(true);
    const action = /记住|记得/.test(input)
      ? 'remember'
      : /分享|发出去|隐去/.test(input)
        ? 'share'
        : /查找|上次|什么时候/.test(input)
          ? 'find'
          : /讲法|画风|包装/.test(input)
            ? 'package'
            : /写|生成/.test(input)
              ? 'generate'
              : /换一版|重写|太煽|冷一点|短一点/.test(input)
                ? 'rewrite'
                : 'chat';
    try {
      const result = await controller.sendAssistantMessage(input, action, threadId, {
        confirm: options.confirm ?? (action === 'package' ? false : undefined),
        packagingId: action === 'package' ? library.packaging.selectedId : undefined,
      });
      setThreadId(result.threadId);
      setMessages((items) => [...items, ...result.messages]);
      setText('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ maxWidth: 820, gap: 22 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>ASSISTANT · 正常助手</Text>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 30 }}>告诉我，要怎么处理这一页。</Text>
        <Hint>生成、修改、包装、查找和分享都可以直接说。它做事，不陪伴。</Hint>
      </View>
      <View
        style={{
          minHeight: 340,
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.line,
          borderRadius: 18,
          padding: 20,
          gap: 12,
        }}
      >
        {messages.length === 0 && <Hint>还没有对话。可以先说“写今天”或“照旧”。</Hint>}
        {messages.map((message, index) => (
          <View
            key={message.id}
            style={{
              alignSelf: message.role === 'user' ? 'flex-end' : 'stretch',
              maxWidth: '88%',
              backgroundColor:
                message.role === 'user' ? c.pale : message.role === 'tool' ? c.background : c.surface,
              borderWidth: 1,
              borderColor: c.line,
              borderRadius: 12,
              padding: 13,
            }}
          >
            {message.role === 'tool' && (
              <Text style={{ color: c.muted, fontSize: 11, marginBottom: 5 }}>
                工具 ·{' '}
                {message.toolStatus === 'applied'
                  ? '已执行'
                  : message.toolStatus === 'preview'
                    ? '待确认'
                    : '未执行'}
              </Text>
            )}
            <Text style={{ color: c.ink, lineHeight: 24 }}>{message.text}</Text>
            {message.role === 'tool' && message.toolStatus === 'preview' && message.action === 'package' && (
              <Button
                variant="secondary"
                onPress={() => {
                  const previous = [...messages.slice(0, index)]
                    .reverse()
                    .find((item) => item.role === 'user');
                  if (previous) void send(previous.text, { confirm: true });
                }}
              >
                确认执行
              </Button>
            )}
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {['写今天', '换一版', '照旧', '短一点'].map((chip) => (
          <Button key={chip} variant="secondary" onPress={() => void send(chip)}>
            {chip}
          </Button>
        ))}
      </View>
      <Field
        label="告诉助手要做什么"
        value={text}
        onChangeText={setText}
        placeholder="例如：把这一页写冷一点"
        multiline
      />
      <Button busy={busy} disabled={!text.trim()} onPress={() => void send()}>
        发送
      </Button>
    </View>
  );
}

function prettyDate(date: string) {
  const parts = date.split('-');
  return `${parts[0]} 年 ${Number(parts[1])} 月 ${Number(parts[2])} 日`;
}

function EmptyBook({
  title,
  onCapture,
  onSample,
}: {
  title: string;
  onCapture: () => void;
  onSample: () => void;
}) {
  const c = usePalette();
  return (
    <View
      style={{
        backgroundColor: c.surface,
        borderWidth: 1,
        borderColor: c.line,
        borderRadius: 4,
        padding: 30,
        minHeight: 460,
        justifyContent: 'center',
        alignItems: 'center',
        gap: 25,
      }}
    >
      <View
        style={{
          width: 142,
          height: 184,
          backgroundColor: '#d5dec7',
          borderRadius: 2,
          borderLeftWidth: 8,
          borderColor: '#bcc9ad',
          padding: 21,
          justifyContent: 'space-between',
          transform: [{ rotate: '-5deg' }],
          boxShadow: '5px 8px 15px #213a251a',
        }}
      >
        <Text style={{ fontFamily: serif, fontSize: 27, color: '#3c553c', lineHeight: 36, letterSpacing: 8 }}>
          生{`\n`}平
        </Text>
        <View style={{ gap: 6 }}>
          <View style={{ width: 22, height: 1, backgroundColor: '#7f9573' }} />
          <Text numberOfLines={1} style={{ fontSize: 9, color: '#5e7456' }}>
            {title}
          </Text>
          <Text style={{ fontSize: 6, color: '#7b8e70', letterSpacing: 2 }}>A LIFE, IN PAGES</Text>
        </View>
      </View>
      <View style={{ gap: 12, alignItems: 'center' }}>
        <Text style={{ fontFamily: serif, fontSize: 24, color: c.ink }}>把日子，慢慢写成一本书。</Text>
        <Text style={{ color: c.muted, fontSize: 13, lineHeight: 25, textAlign: 'center' }}>
          一句话、一张照片，或一段没讲完的心事。{`\n`}从你想留下的这一刻开始。
        </Text>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button onPress={onCapture}>写下第一句</Button>
        <Button onPress={onSample} variant="quiet">
          <Text style={{ color: c.muted, fontSize: 13 }}>读一页示例</Text>
          <ArrowUpRight size={13} color={c.muted} />
        </Button>
      </View>
    </View>
  );
}

function ChapterList({
  pages,
  selectedId,
  onSelect,
}: {
  pages: Page[];
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  const c = usePalette();
  if (!pages.length)
    return (
      <View style={{ paddingVertical: 8, gap: 15 }}>
        <Text style={{ color: c.muted, fontSize: 12 }}>第一章 · 等你落笔</Text>
        <Text style={{ color: c.muted, fontSize: 11, lineHeight: 24 }}>
          不需要标题，也不需要计划。{`\n`}先记下一件小事就好。
        </Text>
      </View>
    );
  let month = '';
  return (
    <View style={{ gap: 7 }}>
      {pages.map((page) => {
        const first = month !== page.date.slice(0, 7);
        month = page.date.slice(0, 7);
        return (
          <View key={page.id}>
            {first && (
              <Text style={{ color: c.muted, fontSize: 10, paddingVertical: 12, letterSpacing: 1 }}>
                {month.replace('-', ' / ')}
              </Text>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`阅读 ${page.date}`}
              onPress={() => onSelect(page.id)}
              style={{
                padding: 12,
                gap: 8,
                borderLeftWidth: 2,
                borderColor: selectedId === page.id ? c.green : 'transparent',
                backgroundColor: selectedId === page.id ? c.pale : 'transparent',
              }}
            >
              <Text style={{ color: c.ink, fontSize: 12 }} numberOfLines={1}>
                {currentVersion(page).title}
              </Text>
              <Text style={{ color: c.muted, fontSize: 10 }}>
                {page.date.slice(5).replace('-', ' 月 ')} 日
              </Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

function CaptureDialog({
  controller,
  onClose,
  onSaved,
}: {
  controller: BookController;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState('');
  const [date, setDate] = useState(localDate());
  const [backfill, setBackfill] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const c = usePalette();
  async function save() {
    setBusy(true);
    try {
      await controller.addEvidence({ type: 'text', text, date });
      onSaved();
    } catch {
      setError('还没有保存成功，请检查日期后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="留下一句话" onClose={busy ? () => {} : onClose}>
      <Field
        label="想留下的话"
        placeholder="不用组织语言，就像说给以后的自己。"
        value={text}
        onChangeText={setText}
        multiline
        autoFocus
        style={{ minHeight: 170, fontFamily: serif, fontSize: 18, lineHeight: 30 }}
        maxLength={20000}
      />
      <Pressable
        accessibilityRole="button"
        onPress={() => setBackfill(!backfill)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
      >
        <Text style={{ color: c.muted, fontSize: 12 }}>补记过去的一天</Text>
        <ChevronDown size={13} color={c.muted} />
      </Pressable>
      {backfill && (
        <Field label="发生日期" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} maxLength={10} />
      )}
      <Hint>先保存在本机。是否交给 AI 整理，稍后再决定。</Hint>
      {error ? <Text style={{ color: c.red }}>{error}</Text> : null}
      <Button disabled={!text.trim()} busy={busy} onPress={() => void save()}>
        收进书里
      </Button>
    </Dialog>
  );
}

function EditDialog({
  page,
  controller,
  onClose,
  onSaved,
}: {
  page: Page;
  controller: BookController;
  onClose: () => void;
  onSaved: () => void;
}) {
  const version = currentVersion(page);
  const [title, setTitle] = useState(version.title);
  const [text, setText] = useState(version.statements.map((item) => item.text).join('\n\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog title="用自己的话写" onClose={onClose}>
      <Field label="这一页的标题" value={title} onChangeText={setTitle} maxLength={80} />
      <Field
        label="正文"
        value={text}
        onChangeText={setText}
        multiline
        style={{ minHeight: 220, lineHeight: 29, fontFamily: serif }}
        maxLength={2000}
      />
      <Hint>原话和旧版本会保留。你的修改不会被正在生成的旧结果覆盖。</Hint>
      {error ? <Hint>{error}</Hint> : null}
      <Button
        busy={busy}
        disabled={!text.trim()}
        onPress={() => {
          setBusy(true);
          void controller
            .edit(page.id, title, text)
            .then(onSaved)
            .catch(() => setError('暂时未能保存，请重试。'))
            .finally(() => setBusy(false));
        }}
      >
        保存这一版
      </Button>
    </Dialog>
  );
}

function NoteDialog({
  page,
  controller,
  onClose,
}: {
  page: Page;
  controller: BookController;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog title="后来补的一句话" onClose={onClose}>
      <Hint>当时的记录留在原处。今天的你，可以在旁边补上新的理解。</Hint>
      <Field
        label="今天想补充的话"
        placeholder="现在再看那一天……"
        value={text}
        onChangeText={setText}
        multiline
        style={{ minHeight: 150, lineHeight: 28 }}
        maxLength={5000}
      />
      {error ? <Hint>{error}</Hint> : null}
      <Button
        busy={busy}
        disabled={!text.trim()}
        onPress={() => {
          setBusy(true);
          void controller
            .addNote(page.id, text)
            .then(onClose)
            .catch(() => setError('暂时未能保存，请重试。'))
            .finally(() => setBusy(false));
        }}
      >
        留在页边
      </Button>
    </Dialog>
  );
}

function EvidenceImage({
  evidence,
  controller,
  compact = false,
  opening = false,
}: {
  evidence: Evidence;
  controller: BookController;
  compact?: boolean;
  opening?: boolean;
}) {
  const [uri, setUri] = useState('');
  useEffect(() => {
    let live = true;
    if (evidence.assetId)
      void controller.vault.readAsset(evidence.assetId).then((data) => {
        if (live && data) setUri(`data:${evidence.mimeType};base64,${data}`);
      });
    return () => {
      live = false;
    };
  }, [evidence.assetId, evidence.mimeType, controller]);
  return uri ? (
    <Image
      accessibilityRole="image"
      source={{ uri }}
      accessibilityLabel="你的原始照片，仅自己可见"
      style={{
        width: '100%',
        maxWidth: compact ? 380 : undefined,
        height: opening ? 430 : compact ? 180 : 260,
        borderRadius: opening ? 0 : 3,
      }}
      resizeMode="cover"
    />
  ) : (
    <Hint>正在打开原图…</Hint>
  );
}

function AudioClip({ evidence, controller }: { evidence: Evidence; controller: BookController }) {
  const c = usePalette();
  const { player, status } = usePrivateAudio();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    if (evidence.assetId)
      void controller.vault.readAsset(evidence.assetId).then((data) => {
        if (live && data) {
          player.replace({ uri: `data:${evidence.mimeType};base64,${data}` });
          setReady(true);
        }
      });
    return () => {
      live = false;
    };
  }, [evidence.assetId, evidence.mimeType, controller, player]);
  return (
    <View
      style={{
        padding: 13,
        borderRadius: 8,
        backgroundColor: c.pale,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 13,
      }}
    >
      <IconButton
        label={status.playing ? '暂停原录音' : '播放原录音'}
        disabled={!ready}
        onPress={() => (status.playing ? player.pause() : player.play())}
      >
        {status.playing ? <Pause size={19} color={c.green} /> : <Play size={19} color={c.green} />}
      </IconButton>
      <View style={{ gap: 5 }}>
        <Text style={{ color: c.green, fontSize: 12 }}>
          {evidence.captureRecovered ? '你的原录音 · 中断恢复' : '你的原录音'}
        </Text>
        {status.error && <Hint>原声暂时无法播放，可重试；原文件仍保留。</Hint>}
        <Text style={{ color: c.muted, fontSize: 10 }}>
          {controller
            .snapshot()
            .enrichments.some((item) => item.evidenceId === evidence.id && item.transcript)
            ? '保留原声 · 转写见原始依据'
            : '保留原声 · 尚未机器转写'}
        </Text>
      </View>
    </View>
  );
}

function EnrichmentNote({ evidence, controller }: { evidence: Evidence; controller: BookController }) {
  const c = usePalette();
  const enrichment = controller.snapshot().enrichments.find((item) => item.evidenceId === evidence.id);
  if (!enrichment) return null;
  const clock = (value: number) => {
    const totalSeconds = Math.floor(value / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const milliseconds = value % 1000;
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`;
  };
  return (
    <View style={{ gap: 9, padding: 14, borderWidth: 1, borderColor: c.line, borderRadius: 7 }}>
      <Hint>
        {enrichment.transcript ? '机器转写' : '机器看图'} · {enrichment.model} · 尚未人工校订
      </Hint>
      <Text selectable style={{ color: c.ink, fontSize: 15, lineHeight: 27 }}>
        {enrichment.transcript || enrichment.observation}
      </Text>
      {enrichment.audioSegments?.length ? (
        <View style={{ gap: 4 }}>
          <Hint>录音时间段（可用于回听定位）</Hint>
          {enrichment.audioSegments.map((segment) => (
            <Text
              key={`${segment.startMs}-${segment.endMs}`}
              style={{ color: c.muted, fontSize: 12, lineHeight: 20 }}
            >
              {clock(segment.startMs)}–{clock(segment.endMs)} · {segment.text}
            </Text>
          ))}
        </View>
      ) : null}
      <Hint>这段文字由模型处理原始素材得到，原话和原文件保持原样。</Hint>
    </View>
  );
}

function Preferences({
  library,
  controller,
  notify,
}: {
  library: Library;
  controller: BookController;
  notify: (text: string) => void;
}) {
  type RevocationReceipt = {
    id: string;
    deletedAt: string;
    externalCopies: Record<string, boolean>;
    notice: string;
  };
  const c = usePalette();
  const [draft, setDraft] = useState<BookSettings>(library.settings);
  const [busy, setBusy] = useState(false);
  const [revocationReceipts, setRevocationReceipts] = useState<RevocationReceipt[]>();
  const [confirmClear, setConfirmClear] = useState(false);
  const [exportBook, setExportBook] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [sealedText, setSealedText] = useState('');
  const [sealedOpenAt, setSealedOpenAt] = useState(
    new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  );
  const [connectionMode, setConnectionMode] = useState<BookSettings['mode']>(library.settings.mode);
  const [connectionEndpoint, setConnectionEndpoint] = useState(library.settings.endpoint);
  const [connectionModel, setConnectionModel] = useState(library.settings.model);
  const [connectionVisionModel, setConnectionVisionModel] = useState(library.settings.visionModel);
  const [connectionAsrModel, setConnectionAsrModel] = useState(library.settings.asrModel);
  const [connectionImageModel, setConnectionImageModel] = useState(library.settings.imageModel);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const setSchedule = async (patch: Partial<Library['notificationSchedule']>) => {
    try {
      if (patch.enabled) {
        const granted =
          Platform.OS === 'web'
            ? await requestBrowserNotificationPermission()
            : await requestNativeNotificationPermission();
        if (!granted) {
          notify('系统通知权限未开启；排期仍会保存，但不会弹出系统提醒。');
        }
      }
      await controller.setNotificationSchedule(patch);
    } catch {
      notify('通知时间格式无效，请使用 HH:MM。');
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const result = await controller.saveSettings({
        bookTitle: draft.bookTitle,
        apiUrl: draft.apiUrl,
        monthlyBudgetMicros: draft.monthlyBudgetMicros,
        aiPaused: draft.aiPaused,
        fontSize: draft.fontSize,
        theme: draft.theme,
        parallelVolumeEnabled: draft.parallelVolumeEnabled,
        defaultReceiveLetters: draft.defaultReceiveLetters,
      });
      notify(
        result.serverSynchronized
          ? '偏好已保存。'
          : '本机偏好已保存；远端任务的暂停状态尚未确认，请在联网后再次保存。',
      );
    } catch {
      notify('偏好没有保存成功，请重试。');
    } finally {
      setBusy(false);
    }
  };
  const saveConnection = async () => {
    setBusy(true);
    try {
      await controller.saveModelConnection(
        {
          mode: connectionMode,
          endpoint: connectionEndpoint.trim(),
          model: connectionModel.trim(),
          visionModel: connectionVisionModel.trim(),
          asrModel: connectionAsrModel.trim(),
          imageModel: connectionImageModel.trim(),
        },
        apiKeyDraft,
      );
      setApiKeyDraft('');
      notify(
        connectionMode === 'platform'
          ? '已切回平台代接。'
          : '连接配置已安全保存在本机；文字、已配置的看图和转写任务可直连。',
      );
    } catch {
      notify('连接配置没有保存成功。');
    } finally {
      setBusy(false);
    }
  };
  const card: ViewStyle = {
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.line,
    padding: 24,
    borderRadius: 9,
    gap: 20,
  };
  async function exportFile(kind: 'json' | 'markdown') {
    setBusy(true);
    try {
      const content = kind === 'json' ? await controller.exportJson() : controller.markdown();
      await downloadFile(
        `life-scribe-${localDate()}.${kind === 'json' ? 'json' : 'md'}`,
        content,
        kind === 'json' ? 'application/json' : 'text/markdown',
      );
      notify('导出已准备好。完整备份包含原始素材，请自行妥善保存。');
    } catch (error) {
      notify(
        error instanceof Error && error.message === 'BACKUP_PENDING_CAPTURE'
          ? '请先停止并处理待收好的素材，再制作完整备份。'
          : error instanceof Error && error.message === 'EXPORT_CANCELLED'
            ? '已取消导出。'
            : '暂时没有导出成功，请重试。',
      );
    } finally {
      setBusy(false);
    }
  }
  async function exportAnnualPortrait() {
    setBusy(true);
    try {
      const year = localDate().slice(0, 4);
      const content = controller.annualPortrait(year);
      if (!content) throw new Error('PORTRAIT_ANNUAL_EMPTY');
      await downloadFile(`life-scribe-portrait-${year}.md`, content, 'text/markdown');
      notify('年度双面画像已准备好。');
    } catch (error) {
      notify(
        error instanceof Error && error.message === 'PORTRAIT_ANNUAL_EMPTY'
          ? '这一年还没有已保存的小传。'
          : '年度双面画像暂时没有导出成功。',
      );
    } finally {
      setBusy(false);
    }
  }
  async function exportAnnualParallelVolume() {
    setBusy(true);
    try {
      const year = localDate().slice(0, 4);
      const content = controller.annualParallelVolume(year);
      if (!content) throw new Error('PARALLEL_VOLUME_EMPTY');
      await downloadFile(`life-scribe-parallel-${year}.md`, content, 'text/markdown');
      notify('年度平行卷已准备好，并已标注为全部虚构。');
    } catch (error) {
      notify(
        error instanceof Error && error.message === 'PARALLEL_VOLUME_EMPTY'
          ? '这一年还没有已保存的想象层内容。'
          : '年度平行卷暂时没有导出成功。',
      );
    } finally {
      setBusy(false);
    }
  }
  async function importBackup() {
    setBusy(true);
    try {
      const raw = await pickBackupFile();
      if (!raw) return;
      await controller.importJson(raw);
      setDraft(controller.snapshot().settings);
      notify('私书已恢复。AI 处理先保持暂停，由你决定何时继续。');
    } catch (error) {
      notify(
        error instanceof Error && error.message === 'IMPORT_REQUIRES_EMPTY_BOOK'
          ? '请在空白私书中恢复备份，避免覆盖已有内容。'
          : error instanceof Error && error.message === 'BACKUP_CONTAINS_DELETED_DATA'
            ? '这份备份含有已被你删除的素材，暂未恢复。'
            : '未能恢复备份。请检查备份是否完整，已有私书未被覆盖。',
      );
    } finally {
      setBusy(false);
    }
  }
  async function exportAccount() {
    setBusy(true);
    try {
      const content = await controller.exportAccountData();
      await downloadFile(`life-scribe-account-${localDate()}.json`, content, 'application/json');
      notify('账户数据导出已准备好；文件包含服务端媒体副本清单，凭据和服务端密钥不会包含在文件中。');
    } catch {
      notify('账户数据导出失败，请联网后重试。');
    } finally {
      setBusy(false);
    }
  }
  async function loadRevocationReceipts() {
    setBusy(true);
    try {
      setRevocationReceipts((await controller.revocationReceipts()) as RevocationReceipt[]);
    } catch {
      notify('撤回记录暂时无法读取，请联网后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ maxWidth: 760, gap: 24 }}>
      <View style={card}>
        <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>这本书，按你的方式</Text>
        <Field
          label="书名"
          value={draft.bookTitle}
          onChangeText={(bookTitle) => setDraft({ ...draft, bookTitle })}
          maxLength={80}
        />
        <View style={{ gap: 12 }}>
          <Text style={{ color: c.muted, fontSize: 13 }}>阅读字号 · {draft.fontSize}</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button
              variant="secondary"
              disabled={draft.fontSize <= 16}
              onPress={() => setDraft({ ...draft, fontSize: draft.fontSize - 1 })}
            >
              小一点
            </Button>
            <Button
              variant="secondary"
              disabled={draft.fontSize >= 28}
              onPress={() => setDraft({ ...draft, fontSize: draft.fontSize + 1 })}
            >
              大一点
            </Button>
          </View>
        </View>
        <View style={{ gap: 10 }}>
          <Text style={{ color: c.ink }}>阅读外观</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(
              [
                ['system', '跟随系统'],
                ['paper', '浅色'],
                ['night', '深色'],
              ] as const
            ).map(([theme, label]) => (
              <Button
                key={theme}
                variant={draft.theme === theme ? 'primary' : 'secondary'}
                accessibilityLabel={label}
                onPress={() => setDraft({ ...draft, theme })}
              >
                {label}
              </Button>
            ))}
          </View>
        </View>
        <View
          style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: c.ink }}>新分享默认接收来信</Text>
            <Hint>默认关闭。只影响之后新建的分享，已有分享仍可单独设置。</Hint>
          </View>
          <Switch
            accessibilityLabel="新分享默认接收来信"
            value={draft.defaultReceiveLetters}
            onValueChange={(defaultReceiveLetters) => setDraft({ ...draft, defaultReceiveLetters })}
            trackColor={{ true: c.green }}
          />
        </View>
      </View>
      <View style={card}>
        <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>AI 整理</Text>
        <Hint>默认按次手动整理。原话始终保留，AI 不会替你发布任何内容。</Hint>
        <Field
          label="连接服务地址"
          value={draft.apiUrl}
          onChangeText={(apiUrl) => setDraft({ ...draft, apiUrl })}
          autoCapitalize="none"
          keyboardType="url"
        />
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.muted, fontSize: 13 }}>模型执行模式</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(
              [
                ['platform', '平台代接'],
                ['byok', 'BYOK'],
                ['local', '本地端点'],
              ] as const
            ).map(([mode, label]) => (
              <Button
                key={mode}
                variant={connectionMode === mode ? 'primary' : 'secondary'}
                onPress={() => setConnectionMode(mode)}
              >
                {label}
              </Button>
            ))}
          </View>
        </View>
        {connectionMode !== 'platform' && (
          <>
            <Field
              label="直连端点（本机保存）"
              value={connectionEndpoint}
              onChangeText={setConnectionEndpoint}
              autoCapitalize="none"
              keyboardType="url"
              placeholder="http://127.0.0.1:11434/v1"
            />
            <Field
              label="模型名"
              value={connectionModel}
              onChangeText={setConnectionModel}
              autoCapitalize="none"
              placeholder="例如：llama3.1"
            />
            <Field
              label="看图模型（可选）"
              value={connectionVisionModel}
              onChangeText={setConnectionVisionModel}
              autoCapitalize="none"
              placeholder="例如：llava"
            />
            <Field
              label="录音转写模型（可选）"
              value={connectionAsrModel}
              onChangeText={setConnectionAsrModel}
              autoCapitalize="none"
              placeholder="例如：whisper-1"
            />
            <Field
              label="显影图像模型（可选）"
              value={connectionImageModel}
              onChangeText={setConnectionImageModel}
              autoCapitalize="none"
              placeholder="例如：sdxl"
            />
            {connectionMode === 'byok' && (
              <Field
                label="API Key（只写入本机凭据库）"
                value={apiKeyDraft}
                onChangeText={setApiKeyDraft}
                autoCapitalize="none"
                secureTextEntry
                placeholder={library.settings.modelKeyRef ? '已保存，留空表示不修改' : '输入用户自己的 Key'}
              />
            )}
            <Hint>
              文字日页始终支持直连；填写看图、转写或显影图像模型后，相应任务会在本机端点处理。图像模型还需要看图模型完成安全检查。
            </Hint>
            <Button variant="secondary" busy={busy} onPress={() => void saveConnection()}>
              保存本机连接配置
            </Button>
          </>
        )}
        <Field
          label="每月预算（元）"
          value={String(draft.monthlyBudgetMicros / 1000000)}
          onChangeText={(text) => {
            if (/^\d*(\.\d{0,2})?$/.test(text))
              setDraft({
                ...draft,
                monthlyBudgetMicros: Math.min(1000000000, Math.round(Number(text) * 1000000)),
              });
          }}
          keyboardType="decimal-pad"
        />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink }}>暂停 AI 处理</Text>
          <Switch
            accessibilityLabel="暂停 AI 处理"
            value={draft.aiPaused}
            onValueChange={(aiPaused) => setDraft({ ...draft, aiPaused })}
            trackColor={{ true: c.green }}
          />
        </View>
        <Hint>已保存的素材和书页仍可离线阅读。正在供应商处理中的请求可能已经产生费用。</Hint>
        <View
          style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: c.ink }}>开启平行卷想象层</Text>
            <Hint>
              默认关闭。开启后，日页可以生成独立的想象旁注；书稿和分享始终标注“虚构”，不进入事实叙述。
            </Hint>
          </View>
          <Switch
            accessibilityLabel="开启平行卷想象层"
            value={draft.parallelVolumeEnabled}
            onValueChange={(parallelVolumeEnabled) => setDraft({ ...draft, parallelVolumeEnabled })}
            trackColor={{ true: c.green }}
          />
        </View>
        <ModelServiceSettings controller={controller} serviceUrl={library.settings.apiUrl} />
      </View>
      <Button busy={busy} onPress={() => void save()}>
        保存偏好
      </Button>
      <AutomationPanel controller={controller} library={library} />
      <View style={card}>
        <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>通知与排期</Text>
        <Hint>只在你允许的时间提醒。没有内容时不会主动催促。</Hint>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink }}>启用排期</Text>
          <Switch
            accessibilityLabel="启用通知排期"
            value={library.notificationSchedule.enabled}
            onValueChange={(enabled) => void setSchedule({ enabled })}
            trackColor={{ true: c.green }}
          />
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink }}>只在有内容时通知</Text>
          <Switch
            accessibilityLabel="只在有内容时通知"
            value={library.notificationSchedule.onlyWhenContent}
            onValueChange={(onlyWhenContent) => void setSchedule({ onlyWhenContent })}
            trackColor={{ true: c.green }}
          />
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink }}>声音和震动</Text>
          <Switch
            accessibilityLabel="声音和震动"
            value={library.notificationSchedule.soundAndVibration}
            onValueChange={(soundAndVibration) => void setSchedule({ soundAndVibration })}
            trackColor={{ true: c.green }}
          />
        </View>
        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
          <Field
            label="显影时间"
            value={library.notificationSchedule.revealTime}
            onChangeText={(revealTime) => void setSchedule({ revealTime })}
            placeholder="22:30"
          />
          <Field
            label="免打扰开始"
            value={library.notificationSchedule.quietStart}
            onChangeText={(quietStart) => void setSchedule({ quietStart })}
            placeholder="23:30"
          />
          <Field
            label="免打扰结束"
            value={library.notificationSchedule.quietEnd}
            onChangeText={(quietEnd) => void setSchedule({ quietEnd })}
            placeholder="08:00"
          />
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: c.ink }}>每周回顾</Text>
          <Switch
            accessibilityLabel="每周回顾"
            value={library.notificationSchedule.weeklyReviewEnabled}
            onValueChange={(weeklyReviewEnabled) => void setSchedule({ weeklyReviewEnabled })}
            trackColor={{ true: c.green }}
          />
        </View>
      </View>
      <View style={card}>
        <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>封存页 · 时间胶囊</Text>
        <Hint>封存后不能修改；到达打开时间前，正文不会出现在回响里。</Hint>
        <Field
          label="写给未来的内容"
          value={sealedText}
          onChangeText={setSealedText}
          placeholder="一年后的你，也许想知道这一天发生了什么。"
          multiline
        />
        <Field
          label="打开时间（ISO）"
          value={sealedOpenAt}
          onChangeText={setSealedOpenAt}
          autoCapitalize="none"
          placeholder="2027-10-28T00:00:00.000Z"
        />
        <Button
          variant="secondary"
          disabled={!sealedText.trim() || !sealedOpenAt.trim()}
          onPress={() =>
            void controller
              .sealPage(sealedText, sealedOpenAt)
              .then(() => {
                setSealedText('');
                notify('封存页已锁定，到期后才能打开。');
              })
              .catch(() => notify('封存失败，请检查打开时间格式。'))
          }
        >
          封存这一页
        </Button>
        {library.sealedPages.map((page) => (
          <View key={page.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 6 }}>
            <Text style={{ color: c.ink, fontSize: 13 }}>打开时间：{page.openAt}</Text>
            <Hint>
              {page.status === 'sealed' ? '封存中' : page.status === 'unlocked' ? '已到期' : '已打开'}
            </Hint>
            {page.status !== 'sealed' && (
              <Button
                variant="quiet"
                onPress={() =>
                  void controller
                    .unlockSealedPage(page.id)
                    .then(() => notify('封存页已打开。'))
                    .catch(() => notify('这页还没到打开时间。'))
                }
              >
                打开
              </Button>
            )}
          </View>
        ))}
      </View>
      <DevicePanel controller={controller} library={library} />
      <SourceSyncPanel controller={controller} library={library} />
      <View style={card}>
        <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>你的数据，随时带走</Text>
        <Hint>
          完整备份包含原始照片、录音、书页与修订历史。Markdown
          适合阅读和继续编辑。恢复备份只在空白私书中进行。
        </Hint>
        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
          <Button variant="secondary" disabled={busy} onPress={() => void exportFile('json')}>
            <FileDown size={15} color={c.green} />
            <Text style={{ color: c.ink, fontSize: 13 }}>导出完整备份</Text>
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void exportFile('markdown')}>
            导出书稿
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void exportAnnualPortrait()}>
            导出年度双面画像
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void exportAnnualParallelVolume()}>
            导出年度平行卷（虚构）
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !library.pages.length}
            onPress={() => setExportBook(true)}
          >
            制作 PDF / EPUB
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void importBackup()}>
            恢复完整备份
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void exportAccount()}>
            导出账户数据
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => void loadRevocationReceipts()}>
            查看删除/撤回记录
          </Button>
          <Button variant="secondary" disabled={busy} onPress={() => setShowPrivacy(true)}>
            查看隐私说明
          </Button>
        </View>
        {revocationReceipts?.length ? (
          <View style={{ gap: 8, padding: 14, backgroundColor: c.pale, borderRadius: 10 }}>
            <Text style={{ color: c.ink, fontFamily: serif, fontSize: 17 }}>撤回审计记录</Text>
            {revocationReceipts.map((receipt) => (
              <View key={receipt.id} style={{ gap: 4 }}>
                <Text style={{ color: c.muted, fontSize: 12 }}>
                  {receipt.deletedAt.slice(0, 19).replace('T', ' ')} · {receipt.id}
                </Text>
                <Text style={{ color: c.ink, fontSize: 12, lineHeight: 19 }}>{receipt.notice}</Text>
                <Text style={{ color: c.muted, fontSize: 11 }}>
                  {Object.entries(receipt.externalCopies)
                    .filter(([, pending]) => pending)
                    .map(([key]) => key)
                    .join('、') || '没有待确认的外部副本'}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <Hint>
          {Platform.OS === 'web'
            ? '浏览器版将加密内容与不可导出的密钥保存在本站存储中。清除站点数据会同时丢失它们，请定期导出备份；此保护不能防御已获本站权限的恶意脚本。'
            : '本机内容加密保存，密钥由系统安全存储保管。卸载、设备丢失或密钥丢失可能导致无法恢复，请定期备份。'}
        </Hint>
        <Button
          variant="danger"
          disabled={busy || (library.evidence.length === 0 && library.captureDrafts.length === 0)}
          onPress={() => setConfirmClear(true)}
        >
          清空这本私书
        </Button>
      </View>
      {showPrivacy && (
        <Dialog title="隐私说明" onClose={() => setShowPrivacy(false)}>
          <Hint>这本私书默认保存在本机加密存储中，原始文字、照片和录音不会进入遥测。</Hint>
          <View style={{ gap: 10 }}>
            <Text style={{ color: c.ink, lineHeight: 23 }}>
              • 只有你主动授权的任务，才会把选定内容发送给连接服务或模型。
            </Text>
            <Text style={{ color: c.ink, lineHeight: 23 }}>
              • BYOK 和本地端点的密钥只保存在本机凭据库，不写入导出备份。
            </Text>
            <Text style={{ color: c.ink, lineHeight: 23 }}>
              • 匿名改进默认关闭；开启后也只允许记录经过授权的匿名用量。
            </Text>
            <Text style={{ color: c.ink, lineHeight: 23 }}>
              • 删除会清理本机和服务端保留记录；已经交给第三方模型或收件人的副本，需要按对方政策另行撤回。
            </Text>
          </View>
          <Button variant="secondary" onPress={() => setShowPrivacy(false)}>
            我知道了
          </Button>
        </Dialog>
      )}
      {exportBook && <ExportDialog controller={controller} onClose={() => setExportBook(false)} />}
      <BillingPanel controller={controller} serviceUrl={library.settings.apiUrl} />
      {library.usage.length > 0 && (
        <View style={card}>
          <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>模型用量估算（历史）</Text>
          <Hint>按模型用量与配置单价计算；人工核定后的金额以费用账本为准。</Hint>
          {library.usage.map((usage) => (
            <View key={usage.id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ color: c.muted, fontSize: 12 }}>
                {usage.createdAt.slice(0, 10)} · {usage.model}
              </Text>
              <Text style={{ color: c.ink, fontSize: 12 }}>¥{(usage.costMicros / 1000000).toFixed(4)}</Text>
            </View>
          ))}
        </View>
      )}
      {confirmClear && (
        <Dialog title="清空这本私书" onClose={() => setConfirmClear(false)}>
          <Hint>
            本机原话、照片、录音、待收好素材、书页和修订记录将被移除。删除请求会在连接服务后同步，已导出的备份需要你自行处理。清空后
            AI 处理保持暂停。 已产生的用量与费用核对记录仍保留。
          </Hint>
          <Button
            variant="danger"
            busy={busy}
            onPress={() => {
              setBusy(true);
              void controller
                .clearBook()
                .then(() => {
                  setConfirmClear(false);
                  setDraft(controller.snapshot().settings);
                  notify('本机私书已清空，远端删除将在连接后同步。');
                })
                .catch(() => notify('清空尚未全部完成，请重试。'))
                .finally(() => setBusy(false));
            }}
          >
            确认清空私书
          </Button>
          <Button
            variant="danger"
            busy={busy}
            onPress={() => {
              setBusy(true);
              void controller
                .deleteAccountData()
                .then((result) => {
                  setConfirmClear(false);
                  setDraft(controller.snapshot().settings);
                  const external = result.revocation?.externalCopies;
                  const hasExternalCopies = external ? Object.values(external).some(Boolean) : false;
                  notify(
                    result.remoteRevocationRequired && hasExternalCopies
                      ? '账户数据已请求删除；模型服务、同步、社区或来信外部副本仍需按服务方确认撤回。'
                      : result.remoteRevocationRequired
                        ? '账户数据已请求删除。'
                        : '账户数据已删除。',
                  );
                })
                .catch(() => notify('账户删除需要联网成功后才会执行，本机数据未被覆盖。'))
                .finally(() => setBusy(false));
            }}
          >
            删除账户数据并清空本机
          </Button>
        </Dialog>
      )}
    </View>
  );
}
