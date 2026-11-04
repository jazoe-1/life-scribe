import React from 'react';
import { Text, View } from 'react-native';
import { Button, Hint, Pill, usePalette } from '@life/ui';
import type { Locale } from '../i18n';

export type AIPlanValue = {
  nextStep?: string;
  goal?: string;
  unitSuggestion?: string;
  chapterGoal?: string;
  reminder?: string;
  settingConstraint?: string;
};

export type AIPlanCardProps = {
  plan?: AIPlanValue | null;
  nextStep?: string;
  collapsed?: boolean;
  onNext?: () => void | Promise<void>;
  onIgnore?: () => void | Promise<void>;
  onToggle?: () => void;
  locale?: Locale;
  busy?: boolean;
};

/** Read-only AI plan. It deliberately has no goal input. */
export function AIPlanCard({
  plan,
  nextStep,
  collapsed = false,
  onNext,
  onIgnore,
  onToggle,
  locale = 'zh',
  busy = false,
}: AIPlanCardProps) {
  const c = usePalette();
  const en = locale === 'en';
  const next = nextStep || plan?.nextStep || plan?.unitSuggestion || plan?.chapterGoal;
  return (
    <View
      testID="ai-plan-card"
      style={{
        backgroundColor: c.surface,
        borderColor: c.line,
        borderRadius: 16,
        borderWidth: 1,
        gap: 12,
        padding: 18,
      }}
    >
      <View style={{ alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' }}>
        <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8 }}>
          <Text style={{ color: c.ink, fontSize: 16, fontWeight: '600' }}>{en ? 'AI plan' : 'AI 计划'}</Text>
          <Pill>{en ? 'Read only' : '只读'}</Pill>
        </View>
        {onToggle ? (
          <Button variant="quiet" onPress={onToggle}>
            {collapsed ? (en ? 'Expand' : '展开') : en ? 'Collapse' : '收起'}
          </Button>
        ) : null}
      </View>
      {!collapsed ? (
        <>
          {next ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.muted, fontSize: 12 }}>{en ? 'Next step' : '下一步'}</Text>
              <Text style={{ color: c.ink, fontSize: 15, lineHeight: 24 }}>{next}</Text>
            </View>
          ) : null}
          {plan?.goal ? <Hint>{plan.goal}</Hint> : null}
          {plan?.reminder ? <Hint>{plan.reminder}</Hint> : null}
          {plan?.settingConstraint ? <Hint>作品设定：{plan.settingConstraint}</Hint> : null}
          {!next && !plan?.goal && !plan?.reminder && !plan?.settingConstraint ? (
            <Hint>{en ? 'No next step yet.' : '还没有下一步。'}</Hint>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {onNext ? (
              <Button disabled={busy} busy={busy} onPress={() => void onNext()}>
                {busy ? (en ? 'Generating…' : '生成中…') : en ? 'Another' : '换一个'}
              </Button>
            ) : null}
            {onIgnore ? (
              <Button disabled={busy} variant="quiet" onPress={() => void onIgnore()}>
                {en ? 'Ignore' : '忽略'}
              </Button>
            ) : null}
          </View>
        </>
      ) : null}
    </View>
  );
}

export default AIPlanCard;
