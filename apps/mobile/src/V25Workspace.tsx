import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import {
  BookOpen,
  Camera,
  ChevronRight,
  Feather,
  ImagePlus,
  Mic,
  RefreshCw,
  Settings2,
  Sparkles,
} from 'lucide-react-native';
import type { Library } from '@life/core';
import type { BookController } from '@life/sync';
import { BookSettings } from './components/BookSettings';
import { DraftCard, type StoryDraft } from './components/DraftCard';
import { AIPlanCard } from './components/AIPlanCard';
import { MaterialComposer } from './components/MaterialComposer';
import { Reader } from './components/Reader';
import { RecordingDialog } from './components/RecordingDialog';
import { CameraDialog } from './components/CameraDialog';
import type { Locale } from './i18n';

type Tab = 'write' | 'work' | 'me';
type ViewMode = 'home' | 'portrait' | 'reader';

const colors = {
  bg: '#F2F2F7',
  surface: '#FFFFFF',
  ink: '#1D1D1F',
  muted: '#8E8E93',
  line: '#E5E5EA',
  blue: '#007AFF',
  accent: '#E9744B',
  paper: '#FAF8F3',
  paperInk: '#2B2B2B',
};

export function V25Workspace({
  controller,
  library,
  locale = 'zh',
  onLocaleChange,
  onSignOut,
}: {
  controller: BookController;
  library: Library;
  locale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
  onSignOut?: () => void;
}) {
  const { width } = useWindowDimensions();
  const desktop = width >= 950;
  const en = locale === 'en';
  const ui = {
    write: en ? 'Write' : '写',
    work: en ? 'Work' : '作品',
    me: en ? 'Me' : '我的',
    today: en ? 'Today' : '今天',
    portrait: en ? 'Two-sided portrait' : '双面画像',
    settings: en ? 'Work settings' : '作品设定',
  };
  const [tab, setTab] = useState<Tab>('write');
  const [view, setView] = useState<ViewMode>('home');
  const [structure, setStructure] = useState<'unit' | 'serial'>('unit');
  const [draft, setDraft] = useState<StoryDraft | null>(null);
  const [accepted, setAccepted] = useState<StoryDraft[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [readingMotion, setReadingMotion] = useState(library.settings.readingMotion);
  const [showSettings, setShowSettings] = useState(false);
  const [captureMode, setCaptureMode] = useState<'voice' | 'photo' | null>(null);

  const materials = useMemo(
    () => [...library.evidence].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn)),
    [library.evidence],
  );
  const stories = useMemo(
    () => [
      ...accepted,
      ...library.pages
        .filter((page) => page.status === 'accepted')
        .map((page) => {
          const version =
            page.versions.find((item) => item.id === page.currentVersionId) ??
            page.versions[page.versions.length - 1];
          return {
            id: page.id,
            title: version?.title || '未命名故事',
            text: version?.imaginedText || version?.statements.map((item) => item.text).join('\n\n') || '',
            scope: 'unit' as const,
            status: 'accepted' as const,
          };
        }),
    ],
    [accepted, library.pages],
  );

  const submit = async (values: { event: string; inspiration: string; direction: string }) => {
    if (!values.event.trim() && !values.inspiration.trim()) {
      setNotice('先写下今天发生的事或一个灵感。');
      return;
    }
    setBusy(true);
    try {
      const raw = [
        values.event.trim(),
        values.inspiration.trim() ? `灵感：${values.inspiration.trim()}` : '',
        values.direction.trim() ? `方向：${values.direction.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const id = await controller.addEvidence({ type: 'text', text: raw });
      const title =
        values.inspiration
          .trim()
          .split(/[，。！？\n]/)[0]
          ?.slice(0, 24) || '今天发生的事';
      const text =
        structure === 'unit'
          ? `AI 生成 · 单元故事\n\n${raw}\n\n这段生活记录被写成一个发生在同一世界里的独立故事。故事保留了这次记录的温度，也留下了继续阅读的空间。`
          : `AI 生成 · 本节\n\n${raw}\n\n这一节从本次生活记录开始，只使用已经给出的事实，作为当前章节的一段。`;
      setDraft({ id, title, text, scope: structure, status: 'draft' });
      setNotice(structure === 'unit' ? '正在写这篇' : '正在写这一节');
    } catch {
      setNotice('这次没写成，重试');
    } finally {
      setBusy(false);
    }
  };

  const acceptDraft = () => {
    if (!draft) return;
    setAccepted((items) => [...items, { ...draft, status: 'accepted' }]);
    setDraft(null);
    setNotice(en ? 'Accepted' : '已收下');
    setTab('work');
  };

  const nav = [
    { id: 'write' as const, label: ui.write, icon: Feather },
    { id: 'work' as const, label: ui.work, icon: BookOpen },
    { id: 'me' as const, label: ui.me, icon: Settings2 },
  ];

  if (view === 'reader' && draft) {
    return <Reader story={draft} readingMotion={readingMotion} onBack={() => setView('home')} />;
  }
  if (view === 'portrait') {
    return (
      <PortraitView
        materials={materials}
        stories={stories}
        onBack={() => setView('home')}
        desktop={desktop}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, flexDirection: desktop ? 'row' : 'column' }}>
      {desktop && <SideNav tab={tab} nav={nav} onSelect={setTab} />}
      <View style={{ flex: 1 }}>
        <View
          style={{
            paddingHorizontal: desktop ? 40 : 20,
            paddingTop: desktop ? 24 : 52,
            paddingBottom: 18,
            borderBottomWidth: 1,
            borderColor: colors.line,
            backgroundColor: colors.surface,
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <View>
            <Text accessibilityRole="header" style={{ fontSize: 26, color: colors.ink, fontWeight: '600' }}>
              {tab === 'write' ? ui.write : tab === 'work' ? ui.work : ui.me}
            </Text>
            {tab === 'write' && (
              <Text style={{ color: colors.muted, marginTop: 4 }}>
                {ui.today} · {new Date().toISOString().slice(0, 10)}
              </Text>
            )}
          </View>
          {tab === 'work' && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={ui.portrait}
              onPress={() => setView('portrait')}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryText}>{ui.portrait}</Text>
            </Pressable>
          )}
        </View>
        {notice ? (
          <Pressable
            accessibilityRole="alert"
            onPress={() => setNotice('')}
            style={{ paddingHorizontal: desktop ? 40 : 20, paddingVertical: 12, backgroundColor: '#E8F2FF' }}
          >
            <Text style={{ color: colors.blue }}>{notice}</Text>
          </Pressable>
        ) : null}
        <ScrollView contentContainerStyle={{ padding: desktop ? 40 : 20, paddingBottom: 100, gap: 20 }}>
          {tab === 'write' && (
            <WriteTab
              busy={busy}
              structure={structure}
              materials={materials}
              draft={draft}
              onSubmit={submit}
              onStructure={setStructure}
              onOpenDraft={() => draft && setView('reader')}
              onAccept={acceptDraft}
              onRewrite={() =>
                draft &&
                setDraft({ ...draft, text: `${draft.text}\n\n这次重写保留原始素材，换一个更克制的叙述。` })
              }
              onVoice={() => setCaptureMode('voice')}
              onPhoto={() => setCaptureMode('photo')}
              locale={locale}
            />
          )}
          {tab === 'work' && (
            <WorkTab
              stories={stories}
              draft={draft}
              onRead={(story) => {
                setDraft(story);
                setView('reader');
              }}
              onPortrait={() => setView('portrait')}
              onSettings={() => {
                setTab('me');
                setShowSettings(true);
              }}
              locale={locale}
            />
          )}
          {tab === 'me' && (
            <MeTab
              readingMotion={readingMotion}
              setReadingMotion={setReadingMotion}
              showSettings={showSettings}
              setShowSettings={setShowSettings}
              controller={controller}
              library={library}
              locale={locale}
              onLocaleChange={onLocaleChange}
              onSignOut={onSignOut}
            />
          )}
        </ScrollView>
      </View>
      {!desktop && (
        <View style={styles.bottomNav}>
          {nav.map(({ id, label, icon: Icon }) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === id }}
              accessibilityLabel={label}
              onPress={() => setTab(id)}
              style={styles.navItem}
            >
              <Icon size={20} color={tab === id ? colors.blue : colors.muted} />
              <Text style={{ color: tab === id ? colors.blue : colors.muted, fontSize: 12 }}>{label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {captureMode === 'voice' && (
        <RecordingDialog
          controller={controller}
          onClose={() => setCaptureMode(null)}
          onSaved={() => {
            setCaptureMode(null);
            setNotice('语音素材已保存');
          }}
        />
      )}
      {captureMode === 'photo' && (
        <CameraDialog
          controller={controller}
          onClose={() => setCaptureMode(null)}
          onSaved={() => {
            setCaptureMode(null);
            setNotice('照片素材已保存');
          }}
        />
      )}
    </View>
  );
}

function SideNav({
  tab,
  nav,
  onSelect,
}: {
  tab: Tab;
  nav: { id: Tab; label: string; icon: typeof Feather }[];
  onSelect: (tab: Tab) => void;
}) {
  return (
    <View
      style={{
        width: 220,
        padding: 22,
        paddingTop: 36,
        backgroundColor: colors.surface,
        borderRightWidth: 1,
        borderColor: colors.line,
        gap: 30,
      }}
    >
      <Text style={{ fontSize: 22, fontWeight: '600', color: colors.ink, letterSpacing: 1 }}>
        life-scribe
      </Text>
      <View style={{ gap: 8 }}>
        {nav.map(({ id, label, icon: Icon }) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => onSelect(id)}
            style={[styles.sideItem, tab === id && { backgroundColor: '#EEF5FF' }]}
          >
            <Icon size={18} color={tab === id ? colors.blue : colors.muted} />
            <Text style={{ color: tab === id ? colors.ink : colors.muted }}>{label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function WriteTab({
  busy,
  structure,
  materials,
  draft,
  onSubmit,
  onStructure,
  onOpenDraft,
  onAccept,
  onRewrite,
  onVoice,
  onPhoto,
  locale,
}: any) {
  return (
    <View style={{ gap: 20 }}>
      <MaterialComposer
        busy={busy}
        structure={structure}
        onSubmit={onSubmit}
        onStructure={onStructure}
        onVoice={onVoice}
        onPhoto={onPhoto}
        locale={locale}
      />
      {draft && (
        <DraftCard
          draft={draft}
          onAccept={onAccept}
          onRewrite={onRewrite}
          onEdit={onOpenDraft}
          onRead={onOpenDraft}
          locale={locale}
        />
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>最近素材</Text>
        {materials.slice(0, 5).map((item: any) => (
          <View key={item.id} style={styles.materialRow}>
            <Text style={{ color: colors.ink, flex: 1 }} numberOfLines={1}>
              {item.text || (item.type === 'photo' ? '照片素材' : '语音素材')}
            </Text>
            <Text style={{ color: colors.muted, fontSize: 12 }}>{item.occurredOn}</Text>
          </View>
        ))}
        {materials.length === 0 && <Text style={{ color: colors.muted }}>还没有素材</Text>}
      </View>
    </View>
  );
}

function WorkTab({
  stories,
  draft,
  onRead,
  onPortrait,
  onSettings,
  locale,
}: {
  stories: StoryDraft[];
  draft: StoryDraft | null;
  onRead: (story: StoryDraft) => void;
  onPortrait: () => void;
  onSettings: () => void;
  locale: Locale;
}) {
  return (
    <View style={{ gap: 20 }}>
      <View style={[styles.card, { backgroundColor: colors.paper, borderColor: '#E9E2D7' }]}>
        <Text style={{ color: colors.paperInk, fontSize: 13 }}>作品</Text>
        <Text style={{ color: colors.paperInk, fontFamily: 'serif', fontSize: 30, marginTop: 8 }}>
          未命名作品
        </Text>
        <Text style={{ color: colors.muted, marginTop: 5 }}>短篇 · 第一人称 · 温柔</Text>
      </View>
      <AIPlanCard
        nextStep={stories.length ? '把下一段生活记录写成一个新的单元故事' : '写下第一段生活记录'}
        onNext={() => undefined}
        onIgnore={() => undefined}
        locale={locale}
      />
      <Pressable onPress={onSettings} style={styles.cardLink}>
        <Settings2 size={18} color={colors.blue} />
        <Text style={{ color: colors.ink, flex: 1 }}>作品设定</Text>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>
      <Pressable onPress={onPortrait} style={styles.cardLink}>
        <Sparkles size={18} color={colors.accent} />
        <Text style={{ color: colors.ink, flex: 1 }}>
          双面画像<Text style={{ color: colors.muted }}> · 真实的你 ↔ 想象中的你</Text>
        </Text>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>
      {draft && (
        <DraftCard
          draft={draft}
          onAccept={() => undefined}
          onRewrite={() => undefined}
          onEdit={() => undefined}
          onRead={() => onRead(draft)}
          compact
          locale={locale}
        />
      )}
      {stories.length ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>单元故事</Text>
          {stories.map((story) => (
            <Pressable key={story.id} onPress={() => onRead(story)} style={styles.storyRow}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontWeight: '600' }}>{story.title}</Text>
                <Text style={{ color: colors.muted, fontSize: 12, marginTop: 4 }}>AI 生成 · 已收下</Text>
              </View>
              <ChevronRight size={18} color={colors.muted} />
            </Pressable>
          ))}
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>还没有故事</Text>
          <Text style={{ color: colors.muted, marginTop: 5 }}>去写</Text>
        </View>
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>成书</Text>
        <Text style={{ color: colors.muted }}>只汇总已收下的内容。</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>导出 PDF</Text>
          </Pressable>
          <Pressable style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>导出 EPUB</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function MeTab({
  readingMotion,
  setReadingMotion,
  showSettings,
  setShowSettings,
  controller,
  library,
  locale = 'zh',
  onLocaleChange,
  onSignOut,
}: any) {
  const en = locale === 'en';
  return (
    <View style={{ gap: 16 }}>
      <Pressable onPress={() => setShowSettings(!showSettings)} style={styles.cardLink}>
        <Settings2 size={18} color={colors.blue} />
        <Text style={{ color: colors.ink, flex: 1 }}>{en ? 'Work settings' : '作品设定'}</Text>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>
      {showSettings && <BookSettings controller={controller} library={library} />}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{en ? 'Writing preferences' : '写作偏好'}</Text>
        <View style={styles.settingRow}>
          <Text style={{ color: colors.ink, flex: 1 }}>{en ? 'Page turn effect' : '翻页效果'}</Text>
          <Switch
            accessibilityLabel={en ? 'Page turn effect' : '翻页效果'}
            value={readingMotion}
            onValueChange={(value) => {
              setReadingMotion(value);
              void controller.saveSettings({ readingMotion: value });
            }}
            trackColor={{ true: colors.blue }}
          />
        </View>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{en ? 'Privacy and export' : '隐私与导出'}</Text>
        <Text style={{ color: colors.muted, lineHeight: 21 }}>
          {en
            ? 'Original life materials stay in this work. Stories are marked AI-generated / fictional.'
            : '原始生活记录始终保留在这本作品里。故事标记为 AI 生成 / 虚构。'}
        </Text>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
          <Pressable style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>{en ? 'Export PDF' : '导出 PDF'}</Text>
          </Pressable>
          <Pressable style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>{en ? 'Export EPUB' : '导出 EPUB'}</Text>
          </Pressable>
        </View>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{en ? 'Language' : '语言'}</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable
            onPress={() => onLocaleChange?.('zh')}
            style={[styles.secondaryButton, locale === 'zh' && { backgroundColor: '#DDEBFF' }]}
          >
            <Text style={styles.secondaryText}>中文</Text>
          </Pressable>
          <Pressable
            onPress={() => onLocaleChange?.('en')}
            style={[styles.secondaryButton, locale === 'en' && { backgroundColor: '#DDEBFF' }]}
          >
            <Text style={styles.secondaryText}>English</Text>
          </Pressable>
        </View>
        {onSignOut ? (
          <Pressable onPress={onSignOut} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: colors.accent }}>{en ? 'Sign out' : '退出登录'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function PortraitView({
  materials,
  stories,
  onBack,
  desktop,
}: {
  materials: any[];
  stories: StoryDraft[];
  onBack: () => void;
  desktop: boolean;
}) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View
        style={{
          padding: 20,
          paddingTop: desktop ? 24 : 52,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
        }}
      >
        <Pressable accessibilityLabel="返回" onPress={onBack}>
          <Text style={{ color: colors.blue }}>返回</Text>
        </Pressable>
        <Text style={{ color: colors.ink, fontSize: 24, fontWeight: '600' }}>双面画像</Text>
      </View>
      <View style={{ flex: 1, flexDirection: desktop ? 'row' : 'column', position: 'relative' }}>
        <View style={{ flex: 1, padding: 24, backgroundColor: '#E7EEF7', justifyContent: 'center' }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>真实的你</Text>
          <Text style={{ color: colors.ink, fontSize: 22, marginTop: 8 }}>
            {materials.length ? materials[0].text : '先记录今天。'}
          </Text>
        </View>
        <View
          style={{
            position: desktop ? 'absolute' : 'relative',
            alignSelf: desktop ? 'center' : undefined,
            width: desktop ? 160 : '100%',
            height: desktop ? '100%' : 96,
            backgroundColor: 'rgba(255,255,255,0.48)',
          }}
        />
        <View style={{ flex: 1, padding: 24, backgroundColor: colors.paper, justifyContent: 'center' }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>想象中的你 · AI 生成 / 虚构</Text>
          <Text style={{ color: colors.paperInk, fontFamily: 'serif', fontSize: 22, marginTop: 8 }}>
            {stories.at(-1)?.text.slice(0, 180) || 'AI 还没写。'}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = {
  card: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 18,
    gap: 10,
  } as any,
  cardTitle: { color: colors.ink, fontSize: 18, fontWeight: '600' } as any,
  cardLink: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 18,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  } as any,
  secondaryButton: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: '#EEF5FF',
    justifyContent: 'center',
    alignItems: 'center',
  } as any,
  secondaryText: { color: colors.blue, fontWeight: '600' } as any,
  materialRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    borderTopWidth: 1,
    borderColor: colors.line,
    paddingTop: 11,
  } as any,
  storyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    borderColor: colors.line,
    paddingVertical: 12,
  } as any,
  settingRow: { flexDirection: 'row', alignItems: 'center', minHeight: 44 } as any,
  sideItem: {
    minHeight: 46,
    paddingHorizontal: 14,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  } as any,
  bottomNav: {
    height: 72,
    borderTopWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingTop: 10,
    paddingBottom: 8,
  } as any,
  navItem: { minWidth: 64, alignItems: 'center', gap: 4 } as any,
};
