import React, { useEffect, useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import {
  automationPolicySchema,
  type AutomationPolicy,
  type AutomationReason,
  type Library,
  type ModelDisclosure,
} from '@life/core';
import type { BookController } from '@life/sync';
import { Button, Field, Hint, serif, usePalette } from '@life/ui';
import { ModelServices } from './ModelServices';
import { automationEnvironment } from '../automationEnvironment';
import { backgroundCapability } from '../backgroundTasks';

const reasons: Record<AutomationReason, string> = {
  disabled: '目前由你手动整理。',
  paused: 'AI 处理已暂停。',
  authorization: '设置已改变，请重新查看并授权。',
  offline: '等待联网。',
  wifi: '等待确认连接到 Wi-Fi。',
  charging: '等待确认设备正在充电。',
  idle: '目前没有可自动整理的新页，或已达到本周期页数上限。',
  working: '已有任务在处理，下次唤醒会继续收取结果。',
  budget: '本月预算不足，自动整理已等待。可查看费用账本或调整预算后重新授权。',
  estimate: '单页估算超过授权上限，尚未开始整理。可手动查看这一页的估算。',
  disclosure: '模型服务说明已有变化，等待重新查看并授权。',
  service: '连接的服务尚未启用写作模型。',
  deferred: '本次执行时间已到，等待下次唤醒继续。',
  error: '有一项等待人工处理，请查看任务与费用记录。',
};
const schedules = [
  ['manual', '手动'],
  ['immediate', '记录后'],
  ['nightly', '每晚'],
  ['weekly', '每周'],
] as const;
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const money = (micros: number) => `¥${(micros / 1000000).toFixed(4)}`;

export function AutomationPanel({ controller, library }: { controller: BookController; library: Library }) {
  const c = usePalette();
  const settings = library.settings;
  const [policy, setPolicy] = useState<AutomationPolicy>(() => ({
    ...settings.automationPolicy,
    timezone: settings.automationGrant
      ? settings.automationPolicy.timezone
      : Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
  const [disclosure, setDisclosure] = useState<ModelDisclosure>();
  const [capability, setCapability] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setDisclosure(undefined);
    void controller
      .serverDisclosure(settings.apiUrl)
      .then((value) => {
        if (live) setDisclosure(value);
      })
      .catch(() => {
        if (live) setError('暂时无法读取服务说明，联网后可刷新。自动整理仍按已保存的设置等待。');
      });
    return () => {
      live = false;
    };
  }, [controller, settings.apiUrl, refresh]);
  useEffect(() => {
    let live = true;
    void backgroundCapability()
      .then((value) => {
        if (live) setCapability(value);
      })
      .catch(() => {
        if (live) setCapability('restricted');
      });
    return () => {
      live = false;
    };
  }, [settings.automation, settings.automationGrant?.id, settings.aiPaused]);
  const valid = automationPolicySchema.safeParse(policy).success;
  const enabled = settings.automation && !!settings.automationGrant;
  const authorize = async (next: AutomationPolicy) => {
    setBusy(true);
    setError('');
    try {
      await controller.configureAutomation(
        next,
        next.schedule === 'manual'
          ? undefined
          : {
              serviceUrl: settings.apiUrl,
              disclosureRevision: disclosure!.revision,
              monthlyBudgetMicros: settings.monthlyBudgetMicros,
            },
      );
      setPolicy(next);
      if (next.schedule !== 'manual')
        await controller.runAutomation({ environment: automationEnvironment, deadline: Date.now() + 20000 });
    } catch (error) {
      setError(error instanceof Error ? error.message : '这次设置没有保存成功，请重试。');
    } finally {
      setBusy(false);
    }
  };
  const toggle = (label: string, value: boolean, onChange: (value: boolean) => void) => (
    <View style={{ flexDirection: 'row', gap: 16, alignItems: 'center', justifyContent: 'space-between' }}>
      <Text style={{ color: c.ink, flex: 1, fontSize: 14 }}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        disabled={busy}
        trackColor={{ true: c.green }}
      />
    </View>
  );
  return (
    <View
      style={{
        gap: 18,
        backgroundColor: c.surface,
        borderWidth: 1,
        borderColor: c.line,
        borderRadius: 9,
        padding: 24,
      }}
      testID="automation-panel"
    >
      <Text style={{ color: c.ink, fontFamily: serif, fontSize: 21 }}>自动整理，先由你定好边界</Text>
      <Hint>
        可整理现有与之后新增的原始页。手改、已接纳、锁定的页会跳过；失败或取消过的页留给你手动决定。每页生成后等待校订，不会自动分享。
      </Hint>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {schedules.map(([value, label]) => (
          <Button
            key={value}
            variant={policy.schedule === value ? 'primary' : 'secondary'}
            disabled={busy}
            onPress={() => setPolicy({ ...policy, schedule: value })}
          >
            {label}
          </Button>
        ))}
      </View>
      {policy.schedule !== 'manual' && (
        <>
          <Hint>
            {policy.schedule === 'immediate'
              ? '素材至少安静两分钟后整理；每日按所选时区计算页数上限。'
              : '到设定时间后择机执行，错过时在下次打开或系统唤醒时补做，受每周期页数上限约束。'}
          </Hint>
          <Field
            label="自动整理时区"
            value={policy.timezone}
            onChangeText={(timezone) => setPolicy({ ...policy, timezone })}
            autoCapitalize="none"
            placeholder="Asia/Shanghai"
          />
          {policy.schedule !== 'immediate' && (
            <Field
              label="整理时间（24 小时）"
              value={policy.time}
              onChangeText={(time) => setPolicy({ ...policy, time })}
              placeholder="02:00"
            />
          )}
          {policy.schedule === 'weekly' && (
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {weekdays.map((label, weekday) => (
                <Button
                  key={label}
                  variant={policy.weekday === weekday ? 'primary' : 'secondary'}
                  onPress={() => setPolicy({ ...policy, weekday })}
                >
                  {label}
                </Button>
              ))}
            </View>
          )}
          {toggle('仅在 Wi-Fi 下自动整理', policy.wifiOnly, (wifiOnly) => setPolicy({ ...policy, wifiOnly }))}
          {toggle('仅在充电时自动整理', policy.chargingOnly, (chargingOnly) =>
            setPolicy({ ...policy, chargingOnly }),
          )}
          {Platform.OS === 'web' && (
            <Hint>
              浏览器和桌面无法确认 Wi-Fi 类型，保留“仅
              Wi-Fi”会等待。无法确认充电状态时同样等待；也可明确放开对应条件。
            </Hint>
          )}
          <Field
            label="每周期最多整理页数"
            value={String(policy.maxPagesPerWindow)}
            keyboardType="number-pad"
            onChangeText={(text) => {
              if (/^\d{0,2}$/.test(text)) setPolicy({ ...policy, maxPagesPerWindow: Number(text) });
            }}
          />
          <Field
            label="自动整理单页费用上限（元）"
            value={String(policy.perTaskMaxMicros / 1000000)}
            keyboardType="decimal-pad"
            onChangeText={(text) => {
              if (/^\d*(\.\d{0,6})?$/.test(text))
                setPolicy({ ...policy, perTaskMaxMicros: Math.round(Number(text) * 1000000) });
            }}
          />
          {toggle('持续允许模型读取原始照片', policy.mediaConsent.photos, (photos) =>
            setPolicy({ ...policy, mediaConsent: { ...policy.mediaConsent, photos } }),
          )}
          {toggle('持续允许模型转写原始录音', policy.mediaConsent.audio, (audio) =>
            setPolicy({ ...policy, mediaConsent: { ...policy.mediaConsent, audio } }),
          )}
          <Hint>
            文字与已存在的机器文字会发送给连接服务及其模型供应商。开启照片或录音授权后，对应原始媒体也会上传；未授权的原始媒体不会因自动整理而上传。
          </Hint>
          <Hint>
            单页最高 {money(policy.perTaskMaxMicros)}，每周期最多 {policy.maxPagesPerWindow}{' '}
            页，周期授权合计最高 {money(policy.perTaskMaxMicros * policy.maxPagesPerWindow)}；月预算 ¥
            {(settings.monthlyBudgetMicros / 1000000).toFixed(2)}
            。每次先估算，超限则等待，费用以供应商账单核对为准。
          </Hint>
          <ModelServices disclosure={disclosure} />
          <Button
            variant="quiet"
            disabled={busy}
            onPress={() => {
              setError('');
              setRefresh((value) => value + 1);
            }}
          >
            刷新自动整理服务说明
          </Button>
          <Button
            busy={busy}
            disabled={
              !valid || !disclosure || settings.monthlyBudgetMicros === 0 || settings.mode !== 'platform'
            }
            onPress={() => void authorize(policy)}
          >
            确认持续授权并启用自动整理
          </Button>
        </>
      )}
      {policy.schedule === 'manual' && (
        <Button busy={busy} onPress={() => void authorize(policy)}>
          保存为手动整理
        </Button>
      )}
      {enabled && (
        <Button
          variant="secondary"
          busy={busy}
          onPress={() => void authorize({ ...settings.automationPolicy, schedule: 'manual' })}
        >
          停用自动整理
        </Button>
      )}
      <Hint>
        保存新授权或停用时，会取消尚未结束的旧自动任务；已经发出的远端请求可能继续处理并产生费用。改变服务地址、月预算或模型说明后需要重新授权。
      </Hint>
      <Hint>
        {capability === 'available'
          ? '支持系统后台唤醒，执行时间由系统安排。'
          : capability === 'restricted'
            ? '当前系统限制后台唤醒，保持应用打开或下次打开时继续。'
            : '此版本在应用打开时检查；关闭、休眠或断网后，下次打开再继续。'}
      </Hint>
      {Platform.OS !== 'web' && (
        <Hint>锁屏时可能等待解锁后再整理。系统强制关闭应用后，也可能需要你重新打开。</Hint>
      )}
      <Text style={{ color: c.ink, fontSize: 14 }} testID="automation-status">
        {busy
          ? '正在核对条件与预算…'
          : reasons[library.automationStatus?.reason ?? (enabled ? 'idle' : 'disabled')]}
      </Text>
      {library.automationStatus?.budgetWarning && (
        <Hint>本月费用与预留已达到预算的 80%，请留意费用账本。</Hint>
      )}
      {error && <Hint>{error}</Hint>}
    </View>
  );
}
