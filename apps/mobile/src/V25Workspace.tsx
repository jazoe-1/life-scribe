import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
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
import { ExportDialog } from './components/ExportDialog';
import type { WorkSettingsValue } from './components/BookSettings';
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
  const [exportOpen, setExportOpen] = useState(false);
  const [planIgnored, setPlanIgnored] = useState(false);
  const [planStep, setPlanStep] = useState('');
  const [planBusy, setPlanBusy] = useState(false);
  const [pendingEvidenceId, setPendingEvidenceId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [workTitle, setWorkTitle] = useState(library.settings.bookTitle);
  const [workSettings, setWorkSettings] = useState<WorkSettingsValue>({
    world: '',
    characters: '',
    environment: '',
    rules: '',
    tone: '温柔',
    genre: '小说',
    viewpoint: '第一人称',
    style: '短句',
    length: '短篇',
    pace: '慢',
    structure: 'unit',
    taboo: '',
  });

  useEffect(() => {
    let active = true;
    void controller.vault.getSecret('v25-work-settings').then((raw) => {
      if (!active || !raw) return;
      try {
        const parsed = JSON.parse(raw) as Partial<WorkSettingsValue>;
        setWorkSettings((current) => ({ ...current, ...parsed }));
        if (parsed.structure === 'unit' || parsed.structure === 'serial') setStructure(parsed.structure);
      } catch {
        // Ignore an invalid optional settings secret and keep defaults.
      }
    });
    void controller.vault.getSecret('v25-work-state').then((raw) => {
      if (!active || !raw) return;
      try {
        const parsed = JSON.parse(raw) as { accepted?: StoryDraft[]; draft?: StoryDraft | null };
        if (Array.isArray(parsed.accepted)) setAccepted(parsed.accepted);
        if (parsed.draft) setDraft(parsed.draft);
      } catch {
        // Ignore an invalid optional workspace snapshot.
      }
    });
    void controller.vault.getSecret('v25-ai-plan').then((raw) => {
      if (!active || !raw) return;
      try {
        const parsed = JSON.parse(raw) as { nextStep?: string };
        if (parsed.nextStep) setPlanStep(parsed.nextStep);
      } catch {
        // Ignore an invalid optional plan snapshot.
      }
    });
    return () => {
      active = false;
    };
  }, [controller]);

  useEffect(() => {
    void controller.vault.setSecret('v25-work-state', JSON.stringify({ accepted, draft }));
  }, [accepted, controller, draft]);

  useEffect(() => {
    if (!pendingEvidenceId) return;
    const page = library.pages.find((item) => item.evidenceIds.includes(pendingEvidenceId));
    const version = page?.versions.find((item) => item.id === page.currentVersionId);
    if (!page || !version || version.source !== 'ai') return;
    setDraft({
      id: pendingEvidenceId,
      title: version.title || '未命名故事',
      text: [version.statements.map((item) => item.text).join('\n\n'), version.imaginedText]
        .filter(Boolean)
        .join('\n\n'),
      scope: structure,
      status: 'draft',
    });
    setPendingEvidenceId(undefined);
    setBusy(false);
    setNotice(en ? 'Draft ready' : '草稿已生成');
  }, [en, library.pages, pendingEvidenceId, structure]);

  const materials = useMemo(
    () => [...library.evidence].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn)),
    [library.evidence],
  );
  const pendingPage = pendingEvidenceId
    ? library.pages.find((item) => item.evidenceIds.includes(pendingEvidenceId))
    : undefined;
  const pendingJob = pendingPage
    ? [...library.jobs]
        .reverse()
        .find(
          (item) => item.pageId === pendingPage.id && ['queued', 'running', 'failed'].includes(item.status),
        )
    : undefined;
  const pendingState = pendingJob?.status === 'failed' ? 'failed' : pendingEvidenceId ? 'writing' : 'idle';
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

  const generatePlan = async () => {
    if (planBusy) return;
    setPlanBusy(true);
    try {
      const settings = Object.entries(workSettings)
        .filter(([, value]) => String(value).trim())
        .map(([key, value]) => `${key}=${value}`)
        .join('；');
      const recent = materials
        .slice(0, 5)
        .map((item) => item.text || item.type)
        .join('；');
      const acceptedTitles = stories
        .slice(-5)
        .map((story) => story.title)
        .join('；');
      const result = await controller.sendAssistantMessage(
        [
          '你是 life-scribe 的 AI 计划引擎。请只返回一句“下一步”，不要输出目标、提纲或解释。',
          '计划必须基于作品设定、最近生活素材和已收下故事；单元故事不要强行连接上一回。',
          `作品设定：${settings || '尚未设置'}`,
          `最近素材：${recent || '尚无素材'}`,
          `已收下故事：${acceptedTitles || '尚无故事'}`,
        ].join('\n'),
        'generate',
      );
      const message = [...result.messages]
        .reverse()
        .find((item) => item.role === 'assistant' && item.text.trim());
      if (!result.remote || !message) throw new Error('PLAN_GENERATION_UNAVAILABLE');
      const nextStep = message.text
        .trim()
        .split('\n')
        .find(Boolean)
        ?.replace(/^下一步[:：]\s*/, '')
        .trim();
      if (!nextStep) throw new Error('PLAN_EMPTY');
      setPlanStep(nextStep);
      setPlanIgnored(false);
      await controller.vault.setSecret(
        'v25-ai-plan',
        JSON.stringify({ nextStep, generatedAt: new Date().toISOString() }),
      );
    } catch {
      setNotice(
        en
          ? 'AI plan is unavailable. Configure the AI service and try again.'
          : 'AI 计划暂时不可用，请配置 AI 服务后重试。',
      );
    } finally {
      setPlanBusy(false);
    }
  };

  useEffect(() => {
    if (tab === 'work' && !planStep && !planIgnored) void generatePlan();
  }, [tab, planStep, planIgnored]);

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
      const page = controller.snapshot().pages.find((item) => item.evidenceIds.includes(id));
      if (!page) throw new Error('PAGE_MISSING');
      const estimate = await controller.estimate(page.id);
      if (!estimate.configured || !estimate.disclosure || !estimate.serviceUrl) {
        setNotice(en ? 'Configure an AI service in Me before writing.' : '请先在“我的”中配置 AI 服务。');
        return;
      }
      await controller.queueDraft(page.id, {
        authorizedMaxMicros: estimate.estimatedMicros,
        authorizedDisclosure: estimate.disclosure.revision,
        authorizedServiceUrl: estimate.serviceUrl,
      });
      setPendingEvidenceId(id);
      setNotice(
        structure === 'unit'
          ? en
            ? 'Writing this story'
            : '正在写这篇'
          : en
            ? 'Writing this section'
            : '正在写这一节',
      );
    } catch {
      setNotice('这次没写成，重试');
    } finally {
      setBusy(false);
    }
  };

  const acceptDraft = async () => {
    if (!draft) return;
    const draftId = draft.id ?? '';
    const page = controller
      .snapshot()
      .pages.find((item) => item.id === draftId || item.evidenceIds.includes(draftId));
    if (page) await controller.setPageStatus(page.id, 'accepted').catch(() => undefined);
    setAccepted((items) => [...items, { ...draft, status: 'accepted' }]);
    setDraft(null);
    setNotice(en ? 'Accepted' : '已收下');
    setTab('work');
  };

  const rewriteDraft = async () => {
    if (!draft) return;
    const draftId = draft.id ?? '';
    const page = controller
      .snapshot()
      .pages.find((item) => item.id === draftId || item.evidenceIds.includes(draftId));
    if (!page) {
      setNotice(en ? 'The source page is no longer available.' : '找不到这次素材。');
      return;
    }
    setBusy(true);
    try {
      const estimate = await controller.estimate(page.id);
      if (!estimate.configured || !estimate.disclosure || !estimate.serviceUrl)
        throw new Error('AI_NOT_CONFIGURED');
      await controller.queueDraft(page.id, {
        authorizedMaxMicros: estimate.estimatedMicros,
        authorizedDisclosure: estimate.disclosure.revision,
        authorizedServiceUrl: estimate.serviceUrl,
      });
      const sourceId = page.evidenceIds[0];
      if (!sourceId) throw new Error('SOURCE_MISSING');
      setPendingEvidenceId(sourceId);
      setDraft(null);
      setNotice(en ? 'Rewriting' : '正在重写');
    } catch {
      setNotice(en ? 'Rewrite failed. Try again.' : '这次没写成，重试');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (story: StoryDraft | null) => {
    if (!story) return;
    setEditText(story.text);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!draft || !editText.trim()) return;
    const next = {
      ...draft,
      text: editText.trim(),
      status: draft.status === 'accepted' ? ('accepted' as const) : ('draft' as const),
    };
    const draftId = draft.id ?? '';
    const page = controller
      .snapshot()
      .pages.find((item) => item.id === draftId || item.evidenceIds.includes(draftId));
    if (page)
      await controller
        .edit(
          page.id,
          page.versions.find((item) => item.id === page.currentVersionId)?.title || draft.title,
          editText.trim(),
        )
        .catch(() => undefined);
    setDraft(next);
    setAccepted((items) => items.map((item) => (item.id === next.id ? next : item)));
    setEditing(false);
    setNotice(en ? 'Saved' : '已保存');
  };

  const nav = [
    { id: 'write' as const, label: ui.write, icon: Feather },
    { id: 'work' as const, label: ui.work, icon: BookOpen },
    { id: 'me' as const, label: ui.me, icon: Settings2 },
  ];

  if (view === 'reader' && draft) {
    if (editing) {
      return (
        <StoryEditor
          text={editText}
          locale={locale}
          onChange={setEditText}
          onCancel={() => setEditing(false)}
          onSave={() => void saveEdit()}
        />
      );
    }
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: colors.bg }}>
        <Reader
          story={draft}
          readingMotion={readingMotion}
          onBack={() => setView('home')}
          onEdit={() => startEdit(draft)}
          onRewrite={() => void rewriteDraft()}
          onExport={() => setExportOpen(true)}
          locale={locale}
        />
        {exportOpen && <ExportDialog controller={controller} onClose={() => setExportOpen(false)} />}
      </View>
    );
  }
  if (view === 'portrait') {
    return (
      <PortraitView
        materials={materials}
        stories={stories}
        onBack={() => setView('home')}
        desktop={desktop}
        locale={locale}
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
              onRewrite={() => void rewriteDraft()}
              onVoice={() => setCaptureMode('voice')}
              onPhoto={() => setCaptureMode('photo')}
              locale={locale}
              pendingState={pendingState}
              onRetry={pendingJob?.id ? () => void controller.retry(pendingJob.id) : undefined}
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
              onExport={() => setExportOpen(true)}
              planIgnored={planIgnored}
              planStep={planStep}
              onPlanNext={() => void generatePlan()}
              onPlanIgnore={() => setPlanIgnored(true)}
              planBusy={planBusy}
              onAccept={acceptDraft}
              onRewrite={rewriteDraft}
              onEdit={() => startEdit(draft)}
              title={workTitle}
              onTitleChange={setWorkTitle}
              onSaveTitle={async () => {
                await controller.saveSettings({ bookTitle: workTitle });
                setNotice(en ? 'Saved' : '已保存');
              }}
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
              workSettings={workSettings}
              onWorkSettingsChange={(value: WorkSettingsValue) => {
                setWorkSettings(value);
                setStructure(value.structure);
              }}
              onSaveWorkSettings={async (value: WorkSettingsValue) => {
                await controller.vault.setSecret('v25-work-settings', JSON.stringify(value));
                setWorkSettings(value);
                setStructure(value.structure);
                setNotice(en ? 'Saved' : '已保存');
              }}
              locale={locale}
              onLocaleChange={onLocaleChange}
              onSignOut={onSignOut}
              onExport={() => setExportOpen(true)}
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
      {exportOpen && <ExportDialog controller={controller} onClose={() => setExportOpen(false)} />}
      {editing && draft && (
        <View style={styles.overlay}>
          <View style={styles.editorCard}>
            <Text style={styles.cardTitle}>{en ? 'Edit story' : '编辑故事'}</Text>
            <TextInput
              value={editText}
              onChangeText={setEditText}
              multiline
              autoFocus
              style={styles.editorInput}
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable onPress={() => setEditing(false)} style={styles.secondaryButton}>
                <Text style={styles.secondaryText}>{en ? 'Cancel' : '取消'}</Text>
              </Pressable>
              <Pressable onPress={() => void saveEdit()} style={styles.primaryButton}>
                <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>{en ? 'Save' : '保存'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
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
  pendingState,
  onRetry,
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
      {pendingState !== 'idle' && <TaskCard state={pendingState} locale={locale} onRetry={onRetry} />}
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
  onExport,
  planIgnored,
  planStep,
  planBusy,
  onPlanNext,
  onPlanIgnore,
  onAccept,
  onRewrite,
  onEdit,
  title,
  onTitleChange,
  onSaveTitle,
}: {
  stories: StoryDraft[];
  draft: StoryDraft | null;
  onRead: (story: StoryDraft) => void;
  onPortrait: () => void;
  onSettings: () => void;
  locale: Locale;
  onExport: () => void;
  planIgnored: boolean;
  planStep: string;
  planBusy: boolean;
  onPlanNext: () => void;
  onPlanIgnore: () => void;
  onAccept: () => void;
  onRewrite: () => void;
  onEdit: () => void;
  title: string;
  onTitleChange: (value: string) => void;
  onSaveTitle: () => void | Promise<void>;
}) {
  return (
    <View style={{ gap: 20 }}>
      <View style={[styles.card, { backgroundColor: colors.paper, borderColor: '#E9E2D7' }]}>
        <Text style={{ color: colors.paperInk, fontSize: 13 }}>作品</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <TextInput
            value={title}
            onChangeText={onTitleChange}
            onBlur={() => void onSaveTitle()}
            style={{ color: colors.paperInk, fontFamily: 'serif', fontSize: 30, marginTop: 8, flex: 1 }}
            accessibilityLabel={locale === 'en' ? 'Work title' : '作品名'}
          />
        </View>
        <Text style={{ color: colors.muted, marginTop: 5 }}>短篇 · 第一人称 · 温柔</Text>
      </View>
      <AIPlanCard
        nextStep={planIgnored ? undefined : planStep}
        onNext={onPlanNext}
        onIgnore={onPlanIgnore}
        busy={planBusy}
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
          {locale === 'en' ? 'Two-sided portrait' : '双面画像'}
          <Text style={{ color: colors.muted }}>
            {locale === 'en' ? ' · The real you ↔ The imagined you' : ' · 真实的你 ↔ 想象中的你'}
          </Text>
        </Text>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>
      {draft && (
        <DraftCard
          draft={draft}
          onAccept={onAccept}
          onRewrite={onRewrite}
          onEdit={onEdit}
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
          <Pressable onPress={onExport} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>导出 PDF</Text>
          </Pressable>
          <Pressable onPress={onExport} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>导出 EPUB</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function TaskCard({
  state,
  locale,
  onRetry,
}: {
  state: 'writing' | 'failed';
  locale: Locale;
  onRetry?: () => void;
}) {
  const en = locale === 'en';
  return (
    <View style={styles.taskCard} accessibilityRole="alert">
      <Text style={styles.cardTitle}>
        {state === 'failed'
          ? en
            ? 'It did not work this time.'
            : '这次没写成'
          : en
            ? 'Writing'
            : '正在写这篇'}
      </Text>
      <Text style={{ color: colors.muted }}>
        {state === 'failed'
          ? en
            ? 'Your original material is kept.'
            : '原始素材已保留。'
          : en
            ? 'You can leave this page.'
            : '可以离开这个页面。'}
      </Text>
      {state === 'failed' && onRetry ? (
        <Pressable onPress={onRetry} style={styles.secondaryButton}>
          <Text style={styles.secondaryText}>{en ? 'Retry' : '重试'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function StoryEditor({
  text,
  locale,
  onChange,
  onCancel,
  onSave,
}: {
  text: string;
  locale: Locale;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const en = locale === 'en';
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: 'center', padding: 20 }}>
      <View style={styles.editorCard}>
        <Text style={styles.cardTitle}>{en ? 'Edit story' : '编辑故事'}</Text>
        <TextInput value={text} onChangeText={onChange} multiline autoFocus style={styles.editorInput} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable onPress={onCancel} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>{en ? 'Cancel' : '取消'}</Text>
          </Pressable>
          <Pressable onPress={onSave} style={styles.primaryButton}>
            <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>{en ? 'Save' : '保存'}</Text>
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
  workSettings,
  onWorkSettingsChange,
  onSaveWorkSettings,
  onExport,
}: any) {
  const en = locale === 'en';
  return (
    <View style={{ gap: 16 }}>
      <Pressable onPress={() => setShowSettings(!showSettings)} style={styles.cardLink}>
        <Settings2 size={18} color={colors.blue} />
        <Text style={{ color: colors.ink, flex: 1 }}>{en ? 'Work settings' : '作品设定'}</Text>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>
      {showSettings && (
        <BookSettings
          value={workSettings}
          onChange={onWorkSettingsChange}
          onSave={onSaveWorkSettings}
          locale={locale}
        />
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{en ? 'Writing preferences' : '写作偏好'}</Text>
        <View style={styles.settingRow}>
          <Text style={{ color: colors.ink, flex: 1 }}>{en ? 'Light page turn' : '轻翻效果'}</Text>
          <Switch
            accessibilityLabel={en ? 'Light page turn' : '轻翻效果'}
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
          <Pressable onPress={onExport} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>{en ? 'Export PDF' : '导出 PDF'}</Text>
          </Pressable>
          <Pressable onPress={onExport} style={styles.secondaryButton}>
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
  locale,
}: {
  materials: any[];
  stories: StoryDraft[];
  onBack: () => void;
  desktop: boolean;
  locale: Locale;
}) {
  const en = locale === 'en';
  const [ratio, setRatio] = useState(0.5);
  const [trackSize, setTrackSize] = useState(0);
  const animatedRatio = useRef(new Animated.Value(0.5)).current;
  const ratioRef = useRef(0.5);
  ratioRef.current = ratio;
  const dragStart = useRef(0.5);
  const updateRatio = (next: number, animate: boolean) => {
    const clamped = Math.max(0, Math.min(1, next));
    setRatio(clamped);
    if (animate) {
      Animated.timing(animatedRatio, {
        toValue: clamped,
        duration: 420,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      }).start();
    } else {
      animatedRatio.setValue(clamped);
    }
  };
  const snapRatio = (current: number) => {
    const snapped =
      current <= 0.08 ? 0 : current >= 0.92 ? 1 : Math.abs(current - 0.5) <= 0.08 ? 0.5 : current;
    updateRatio(snapped, true);
  };
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          dragStart.current = ratioRef.current;
        },
        onPanResponderMove: (_, gesture) => {
          if (!trackSize) return;
          const delta = desktop ? gesture.dx : gesture.dy;
          updateRatio(dragStart.current + delta / trackSize, false);
        },
        onPanResponderRelease: () => {
          const current = ratioRef.current;
          snapRatio(current);
        },
      }),
    [desktop, trackSize],
  );
  const realSize = desktop
    ? { width: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }
    : { height: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) };
  const imaginedSize = desktop
    ? { width: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['100%', '0%'] }) }
    : { height: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: ['100%', '0%'] }) };
  const realImageSize = desktop
    ? { width: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [80, trackSize + 80] }) }
    : { height: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [80, trackSize + 80] }) };
  const imaginedImageSize = desktop
    ? { width: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [trackSize + 80, 80] }) }
    : { height: animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [trackSize + 80, 80] }) };
  const fusionOffset = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-80, trackSize] });
  const glassOffset = animatedRatio.interpolate({ inputRange: [0, 1], outputRange: [-48, trackSize] });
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
        <Pressable accessibilityLabel={en ? 'Back' : '返回'} onPress={onBack}>
          <Text style={{ color: colors.blue }}>{en ? 'Back' : '返回'}</Text>
        </Pressable>
        <Text style={{ color: colors.ink, fontSize: 24, fontWeight: '600' }}>
          {en ? 'Two-sided portrait' : '双面画像'}
        </Text>
      </View>
      <View
        onLayout={(event) => {
          setTrackSize(desktop ? event.nativeEvent.layout.width : event.nativeEvent.layout.height);
        }}
        style={{
          flex: 1,
          flexDirection: desktop ? 'row' : 'column',
          position: 'relative',
          overflow: 'hidden',
        }}
        {...panResponder.panHandlers}
      >
        <Animated.View
          testID="dual-portrait-real-image"
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              left: 0,
              top: 0,
              overflow: 'hidden',
              zIndex: 0,
            },
            desktop
              ? { width: realImageSize.width, height: '100%' }
              : { width: '100%', height: realImageSize.height },
          ]}
        >
          <View
            style={[
              {
                backgroundColor: '#E7EEF7',
                justifyContent: 'center',
                overflow: 'hidden',
              },
              desktop ? { width: trackSize, height: '100%' } : { width: '100%', height: trackSize },
            ]}
          >
            <View
              style={{
                position: 'absolute',
                width: 220,
                height: 220,
                borderRadius: 110,
                backgroundColor: 'rgba(122,166,209,0.24)',
                right: -54,
                top: -42,
              }}
            />
            <View
              style={{
                position: 'absolute',
                width: 180,
                height: 180,
                borderRadius: 90,
                backgroundColor: 'rgba(255,255,255,0.32)',
                left: -60,
                bottom: -52,
              }}
            />
          </View>
        </Animated.View>
        <Animated.View
          testID="dual-portrait-imagined-image"
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              right: 0,
              bottom: 0,
              overflow: 'hidden',
              zIndex: 1,
            },
            desktop
              ? { width: imaginedImageSize.width, height: '100%' }
              : { width: '100%', height: imaginedImageSize.height },
          ]}
        >
          <View
            style={[
              {
                position: 'absolute',
                right: 0,
                bottom: 0,
                backgroundColor: colors.paper,
                justifyContent: 'center',
                overflow: 'hidden',
              },
              desktop ? { width: trackSize, height: '100%' } : { width: '100%', height: trackSize },
            ]}
          >
            <View
              style={{
                position: 'absolute',
                width: 260,
                height: 260,
                borderRadius: 130,
                backgroundColor: 'rgba(233,116,75,0.18)',
                left: -70,
                top: -70,
              }}
            />
            <View
              style={{
                position: 'absolute',
                width: 160,
                height: 160,
                borderRadius: 80,
                backgroundColor: 'rgba(255,255,255,0.42)',
                right: -42,
                bottom: -36,
              }}
            />
          </View>
        </Animated.View>
        <Animated.View
          testID="dual-portrait-fusion-band"
          style={{
            position: 'absolute',
            left: desktop ? fusionOffset : 0,
            top: desktop ? 0 : fusionOffset,
            width: desktop ? 160 : '100%',
            height: desktop ? '100%' : 160,
            borderRadius: desktop ? 80 : 48,
            backgroundColor: 'rgba(233,116,75,0.14)',
            borderWidth: 1,
            borderColor: 'rgba(233,116,75,0.28)',
            zIndex: 2,
          }}
        />
        <Animated.View
          testID="dual-portrait-glass-band"
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: desktop ? glassOffset : 0,
            top: desktop ? 0 : glassOffset,
            width: desktop ? 96 : '100%',
            height: desktop ? '100%' : 96,
            borderRadius: desktop ? 48 : 48,
            backgroundColor: 'rgba(255,255,255,0.36)',
            borderWidth: 1,
            borderColor: 'rgba(255,255,255,0.55)',
            zIndex: 3,
            ...(typeof document !== 'undefined'
              ? { backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)' }
              : {}),
          }}
        />
        <Animated.View
          testID="dual-portrait-real-copy"
          pointerEvents="none"
          style={[
            { position: 'absolute', left: 0, top: 0, overflow: 'hidden', zIndex: 4 },
            desktop ? { width: realSize.width, height: '100%' } : { width: '100%', height: realSize.height },
          ]}
        >
          <View
            style={[
              { position: 'absolute', left: 0, top: 0, padding: 24, justifyContent: 'center' },
              desktop ? { width: trackSize, height: '100%' } : { width: '100%', height: trackSize },
            ]}
          >
            <Text style={{ color: colors.muted, fontSize: 13 }}>{en ? 'The real you' : '真实的你'}</Text>
            <Text style={{ color: colors.ink, fontSize: 22, marginTop: 8 }}>
              {materials.length ? materials[0].text : en ? 'Record today first.' : '先记录今天。'}
            </Text>
          </View>
        </Animated.View>
        <Animated.View
          testID="dual-portrait-imagined-copy"
          pointerEvents="none"
          style={[
            { position: 'absolute', right: 0, bottom: 0, overflow: 'hidden', zIndex: 4 },
            desktop
              ? { width: imaginedSize.width, height: '100%' }
              : { width: '100%', height: imaginedSize.height },
          ]}
        >
          <View
            style={[
              { position: 'absolute', right: 0, bottom: 0, padding: 24, justifyContent: 'center' },
              desktop ? { width: trackSize, height: '100%' } : { width: '100%', height: trackSize },
            ]}
          >
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {en ? 'The imagined you · AI-generated / fiction' : '想象中的你 · AI 生成 / 虚构'}
            </Text>
            <Text style={{ color: colors.paperInk, fontFamily: 'serif', fontSize: 22, marginTop: 8 }}>
              {stories.at(-1)?.text.slice(0, 180) || (en ? 'AI has not written yet.' : 'AI 还没写。')}
            </Text>
          </View>
        </Animated.View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20 }}>
        {(
          [
            ['real', en ? 'The real you' : '真实的你'],
            ['dual', en ? 'Compare' : '对比'],
            ['imagined', en ? 'The imagined you' : '想象中的你'],
          ] as const
        ).map(([key, label]) => (
          <Pressable
            key={key}
            onPress={() => updateRatio(key === 'real' ? 1 : key === 'imagined' ? 0 : 0.5, true)}
            style={[
              styles.secondaryButton,
              Math.abs(ratio - (key === 'real' ? 1 : key === 'imagined' ? 0 : 0.5)) < 0.01 && {
                backgroundColor: '#DDEBFF',
              },
            ]}
          >
            <Text style={styles.secondaryText}>{label}</Text>
          </Pressable>
        ))}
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
  taskCard: {
    backgroundColor: '#E8F2FF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#BCD8FF',
    padding: 18,
    gap: 8,
  } as any,
  overlay: {
    position: 'absolute',
    inset: 0,
    backgroundColor: 'rgba(0,0,0,0.34)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  } as any,
  editorCard: {
    width: '100%',
    maxWidth: 680,
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 20,
    gap: 16,
  } as any,
  editorInput: {
    minHeight: 260,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    padding: 14,
    color: colors.ink,
    textAlignVertical: 'top',
  } as any,
  primaryButton: {
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 999,
    backgroundColor: colors.blue,
    justifyContent: 'center',
    alignItems: 'center',
  } as any,
};
