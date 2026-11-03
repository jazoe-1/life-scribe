import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, Mic } from 'lucide-react-native';
import { Button, Field, Hint, IconButton, Pill, usePalette } from '@life/ui';
import type { Locale } from '../i18n';

export type StoryStructure = 'unit' | 'serial';

export type MaterialValue = {
  happening: string;
  /** Alias used by the workspace adapter. */
  event?: string;
  inspiration: string;
  direction: string;
};

export type RecentMaterial = MaterialValue & {
  id: string;
  date?: string;
  label?: string;
};

export type MaterialComposerProps = {
  date?: string;
  structure?: StoryStructure;
  value?: Partial<MaterialValue>;
  recentMaterials?: RecentMaterial[];
  busy?: boolean;
  error?: string;
  onSubmit: (value: MaterialValue) => void | Promise<void>;
  onStructure?: (structure: StoryStructure) => void;
  onVoice?: () => void;
  onPhoto?: () => void;
  onSelectRecent?: (material: RecentMaterial) => void;
  onDeleteRecent?: (material: RecentMaterial) => void;
  locale?: Locale;
};

const initialValue: MaterialValue = { happening: '', inspiration: '', direction: '' };

/** The single-record input surface from the v2.5 writing flow. */
export function MaterialComposer({
  date,
  structure = 'unit',
  value,
  recentMaterials = [],
  busy = false,
  error = '',
  onSubmit,
  onStructure,
  onVoice,
  onPhoto,
  onSelectRecent,
  onDeleteRecent,
  locale = 'zh',
}: MaterialComposerProps) {
  const c = usePalette();
  const en = locale === 'en';
  const [draft, setDraft] = useState<MaterialValue>({
    ...initialValue,
    ...value,
    happening: value?.happening ?? value?.event ?? '',
  });
  const hasContent = Boolean(draft.happening.trim() || draft.inspiration.trim());
  const submitLabel =
    structure === 'serial' ? (en ? 'Write section' : '写这一节') : en ? 'Write story' : '写这篇';
  const today = useMemo(() => date ?? new Date().toISOString().slice(0, 10), [date]);

  const update = (patch: Partial<MaterialValue>) => setDraft((current) => ({ ...current, ...patch }));
  const submit = () => {
    if (!hasContent || busy) return;
    void onSubmit({
      happening: draft.happening.trim(),
      event: draft.happening.trim(),
      inspiration: draft.inspiration.trim(),
      direction: draft.direction.trim(),
    });
  };

  return (
    <View testID="material-composer" style={{ gap: 18 }}>
      <View style={{ gap: 5 }}>
        <Text style={{ color: c.ink, fontSize: 28, fontWeight: '600' }}>{en ? 'Write' : '写'}</Text>
        <Text style={{ color: c.muted, fontSize: 13 }}>
          {en ? 'Today' : '今天'} · {today}
        </Text>
      </View>
      <View
        style={{
          backgroundColor: c.surface,
          borderColor: c.line,
          borderRadius: 16,
          borderWidth: 1,
          gap: 16,
          padding: 20,
        }}
      >
        <Field
          label={en ? 'What happened today' : '今天发生了什么'}
          value={draft.happening}
          onChangeText={(happening) => update({ happening })}
          placeholder={en ? 'What happened today…' : '今天发生了什么……'}
          multiline
          numberOfLines={5}
          testID="material-happening"
        />
        <Field
          label={en ? 'Inspiration' : '灵感'}
          value={draft.inspiration}
          onChangeText={(inspiration) => update({ inspiration })}
          placeholder={en ? 'An idea…' : '一个灵感……'}
          multiline
          numberOfLines={3}
          testID="material-inspiration"
        />
        <Field
          label={en ? 'Direction (optional)' : '方向（可选）'}
          value={draft.direction}
          onChangeText={(direction) => update({ direction })}
          placeholder={en ? 'For example, quieter, set by the sea' : '例如，写得更克制，落在海边'}
          multiline
          numberOfLines={2}
          maxLength={160}
          testID="material-direction"
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {onVoice ? (
            <IconButton label="添加语音" onPress={onVoice} testID="material-voice">
              <Mic size={18} color={c.blue} />
            </IconButton>
          ) : null}
          {onPhoto ? (
            <IconButton label="添加照片" onPress={onPhoto} testID="material-photo">
              <Camera size={18} color={c.blue} />
            </IconButton>
          ) : null}
          <Text style={{ color: c.muted, fontSize: 12 }}>
            {en ? 'Text, voice, or photos work.' : '文字、语音、照片都可以。'}
          </Text>
        </View>
        {error ? <Hint>{error}</Hint> : null}
        <Button disabled={!hasContent} busy={busy} onPress={submit} testID="material-submit">
          {submitLabel}
        </Button>
      </View>
      {onStructure ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.muted, fontSize: 13 }}>{en ? 'Story structure' : '故事结构'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button
              variant={structure === 'unit' ? 'primary' : 'secondary'}
              onPress={() => onStructure('unit')}
            >
              {en ? 'Unit story' : '单元故事'}
            </Button>
            <Button
              variant={structure === 'serial' ? 'primary' : 'secondary'}
              onPress={() => onStructure('serial')}
            >
              {en ? 'Serial story' : '连续故事'}
            </Button>
          </View>
        </View>
      ) : null}
      {recentMaterials.length > 0 ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: c.ink, fontSize: 16, fontWeight: '600' }}>最近素材</Text>
          {recentMaterials.slice(0, 5).map((material) => (
            <View
              key={material.id}
              style={{
                alignItems: 'center',
                borderBottomColor: c.line,
                borderBottomWidth: 1,
                flexDirection: 'row',
                gap: 10,
                paddingVertical: 10,
              }}
            >
              <Button
                variant="quiet"
                style={{ alignItems: 'flex-start', flex: 1, paddingHorizontal: 0 }}
                onPress={() => onSelectRecent?.(material)}
              >
                <Text style={{ color: c.ink, flex: 1 }} numberOfLines={1}>
                  {material.date ? `${material.date} · ` : ''}
                  {material.label || material.happening || material.inspiration}
                </Text>
              </Button>
              {onDeleteRecent ? (
                <Button variant="quiet" onPress={() => onDeleteRecent(material)}>
                  删除
                </Button>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <Pill>
        {structure === 'serial'
          ? en
            ? 'Serial story · one section'
            : '连续故事 · 本次写一节'
          : en
            ? 'Unit story · one story'
            : '单元故事 · 本次写一篇'}
      </Pill>
    </View>
  );
}

export default MaterialComposer;
