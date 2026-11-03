import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Field, Hint, usePalette } from '@life/ui';
import type { StoryStructure } from './MaterialComposer';
import type { Library } from '@life/core';
import type { BookController } from '@life/sync';
import type { Locale } from '../i18n';

export type WorkSettingsValue = {
  world: string;
  characters: string;
  environment: string;
  rules: string;
  tone: '温柔' | '克制' | '悬疑' | '明亮';
  genre: '小说' | '散文' | '自传' | '剧本';
  viewpoint: '第一人称' | '第三人称';
  style: '短句' | '细腻' | '口语' | '留白';
  length: '短篇' | '长篇';
  pace: '慢' | '中' | '快';
  structure: StoryStructure;
  taboo: string;
};

export type BookSettingsProps = {
  value?: WorkSettingsValue;
  controller?: BookController;
  library?: Library;
  busy?: boolean;
  onChange?: (value: WorkSettingsValue) => void;
  onSave?: (value: WorkSettingsValue) => void | Promise<void>;
  locale?: Locale;
};

const choices = {
  tone: ['温柔', '克制', '悬疑', '明亮'],
  genre: ['小说', '散文', '自传', '剧本'],
  viewpoint: ['第一人称', '第三人称'],
  style: ['短句', '细腻', '口语', '留白'],
  length: ['短篇', '长篇'],
  pace: ['慢', '中', '快'],
  structure: ['unit', 'serial'],
} as const;

function ChoiceRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: c.muted, fontSize: 13 }}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((option) => (
          <Button
            key={option}
            variant={option === value ? 'primary' : 'secondary'}
            onPress={() => onChange(option)}
          >
            {option}
          </Button>
        ))}
      </View>
    </View>
  );
}

/** Editable work constraints shared by unit and serial stories. */
const defaultSettings: WorkSettingsValue = {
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
};

export function BookSettings({
  value,
  controller,
  library,
  busy = false,
  onChange,
  onSave,
  locale = 'zh',
}: BookSettingsProps) {
  const c = usePalette();
  const en = locale === 'en';
  const [draft, setDraft] = useState<WorkSettingsValue>(value ?? defaultSettings);
  const update = <K extends keyof WorkSettingsValue>(key: K, next: WorkSettingsValue[K]) => {
    setDraft((current) => {
      const updated = { ...current, [key]: next };
      onChange?.(updated);
      return updated;
    });
  };
  return (
    <View testID="book-settings" style={{ gap: 18 }}>
      <View style={{ gap: 5 }}>
        <Text style={{ color: c.ink, fontSize: 24, fontWeight: '600' }}>
          {en ? 'Work settings' : '作品设定'}
        </Text>
        <Hint>
          {en
            ? 'These settings define boundaries for AI. You can change them anytime.'
            : '这些内容给 AI 设定边界。可以随时修改，不需要写大纲。'}
        </Hint>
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
          label={en ? 'World' : '世界观'}
          value={draft.world}
          onChangeText={(v) => update('world', v)}
          multiline
          placeholder={en ? 'What is this world like?' : '这个世界是什么样的'}
        />
        <Field
          label={en ? 'Characters' : '人物'}
          value={draft.characters}
          onChangeText={(v) => update('characters', v)}
          multiline
          placeholder={en ? 'People and relationships' : '人物与关系'}
        />
        <Field
          label={en ? 'Environment' : '环境'}
          value={draft.environment}
          onChangeText={(v) => update('environment', v)}
          multiline
          placeholder={en ? 'Places, seasons, atmosphere' : '地点、季节、氛围'}
        />
        <Field
          label={en ? 'Rules' : '规则'}
          value={draft.rules}
          onChangeText={(v) => update('rules', v)}
          multiline
          placeholder={en ? 'Rules this world must follow' : '这个世界必须遵守的规则'}
        />
        <ChoiceRow
          label={en ? 'Tone' : '作品基调'}
          value={draft.tone}
          options={choices.tone}
          onChange={(v) => update('tone', v)}
        />
        <ChoiceRow
          label={en ? 'Genre' : '体裁'}
          value={draft.genre}
          options={choices.genre}
          onChange={(v) => update('genre', v)}
        />
        <ChoiceRow
          label={en ? 'Viewpoint' : '视角'}
          value={draft.viewpoint}
          options={choices.viewpoint}
          onChange={(v) => update('viewpoint', v)}
        />
        <ChoiceRow
          label={en ? 'Style' : '风格'}
          value={draft.style}
          options={choices.style}
          onChange={(v) => update('style', v)}
        />
        <ChoiceRow
          label={en ? 'Length' : '篇幅'}
          value={draft.length}
          options={choices.length}
          onChange={(v) => update('length', v)}
        />
        <ChoiceRow
          label={en ? 'Pace' : '节奏'}
          value={draft.pace}
          options={choices.pace}
          onChange={(v) => update('pace', v)}
        />
        <ChoiceRow
          label={en ? 'Story structure' : '故事结构'}
          value={draft.structure}
          options={choices.structure}
          onChange={(v) => update('structure', v)}
        />
        <Field
          label={en ? 'Taboos' : '禁忌'}
          value={draft.taboo}
          onChangeText={(v) => update('taboo', v)}
          multiline
          placeholder={en ? 'What should not be written' : '不写什么'}
        />
        {onSave || controller ? (
          <Button
            busy={busy}
            onPress={() => {
              if (onSave) void onSave(draft);
              else if (controller)
                void controller.saveSettings({ bookTitle: library?.settings.bookTitle ?? '未命名作品' });
            }}
          >
            {en ? 'Save work settings' : '保存作品设定'}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

export default BookSettings;
