import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { billingFilterSchema, type BillingFilter, type FeeRecord } from '@life/core';
import { friendlyError } from '@life/ai';
import { downloadFile } from '@life/platform';
import { BookController, RequestError } from '@life/sync';
import { Button, Dialog, Field, Hint, Pill, serif, usePalette } from '@life/ui';

const money = (micros: number) => `¥${(micros / 1000000).toFixed(6).replace(/0{1,4}$/, '')}`;
const kindLabel: Record<string, string> = {
  diary: '日页',
  portrait: '双面小传',
  share: '隐去分享',
  illustration: '显影',
};
const statusLabel: Record<string, string> = {
  reserved: '预留中',
  estimated: '用量估算',
  uncertain: '费用待确认',
  'review-requested': '已申请核对',
  confirmed: '人工核定',
  'review-required': '新增用量待复核',
};
const stepLabel: Record<string, string> = {
  vision: '读取照片',
  asr: '录音转写',
  draft: '整理日页',
  verify: '事实复核',
  portrait: '双面小传',
  redact: '隐去文字',
  privacy: '隐私检查',
  'image-prompt': '显影提示词',
  image: '生成插画',
  'image-check': '画面检查',
};
const matches = (record: FeeRecord, filter: BillingFilter) =>
  (!filter.month || record.month === filter.month) &&
  (!filter.day || record.createdAt.startsWith(filter.day)) &&
  (!filter.kind || (record.kind ?? 'diary') === filter.kind);
const offlineReviewMessage = '暂时无法连接费用服务；已保存的费用记录和核对申请仍在本机。';

export function BillingPanel({ controller, serviceUrl }: { controller: BookController; serviceUrl: string }) {
  const c = usePalette();
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [kind, setKind] = useState<BillingFilter['kind']>();
  const [filter, setFilter] = useState<BillingFilter>({});
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<FeeRecord>();
  const [reason, setReason] = useState('');
  const ledger = library.billingLedgers.find((item) => !item.archived && item.serviceUrl === serviceUrl);
  const archivedRecords = library.billingLedgers
    .filter((item) => item.archived)
    .flatMap((item) => item.records);
  const records = (ledger?.records ?? [])
    .filter((record) => matches(record, filter))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pending = selected
    ? library.billingReviewOutbox.find(
        (item) => !item.archived && item.serviceUrl === serviceUrl && item.jobId === selected.jobId,
      )
    : undefined;
  const outbox = library.billingReviewOutbox.filter((item) => !item.archived);

  useEffect(() => {
    let active = true;
    setBusy(true);
    void controller
      .refreshBilling({ ...filter, serviceUrl })
      .catch(() => {
        if (active) setError('暂时无法读取新费用，下面保留已缓存记录。');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [controller, filter, refresh, serviceUrl]);

  async function act(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (cause) {
      setError(
        cause instanceof RequestError && cause.code === 'OFFLINE'
          ? offlineReviewMessage
          : cause instanceof RequestError
            ? friendlyError(cause.code)
            : '这次操作没有完成。',
      );
    } finally {
      setBusy(false);
    }
  }
  const applyFilter = () => {
    const parsed = billingFilterSchema.safeParse({
      month: month.trim() || undefined,
      day: day.trim() || undefined,
      kind,
    });
    if (parsed.success) setFilter(parsed.data);
    else setError('请检查月份和日期格式。');
  };

  return (
    <View
      style={{
        backgroundColor: c.surface,
        borderWidth: 1,
        borderColor: c.line,
        padding: 24,
        borderRadius: 16,
        gap: 18,
      }}
    >
      <Text style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>费用与预留</Text>
      <Hint>费用记录保留模型调用、预算预留、供应商 request ID 和核对状态。</Hint>
      <Field
        label="费用月份（YYYY-MM）"
        value={month}
        onChangeText={setMonth}
        maxLength={7}
        editable={!busy}
      />
      <Field
        label="费用日期（YYYY-MM-DD）"
        value={day}
        onChangeText={setDay}
        maxLength={10}
        editable={!busy}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {['', 'diary', 'portrait', 'share', 'illustration'].map((value) => (
          <Button
            key={value || 'all'}
            variant={kind === (value || undefined) ? 'secondary' : 'quiet'}
            disabled={busy}
            onPress={() => setKind((value || undefined) as BillingFilter['kind'])}
          >
            {value ? kindLabel[value] : '全部任务'}
          </Button>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <Button variant="secondary" disabled={busy} onPress={applyFilter}>
          筛选费用
        </Button>
        <Button variant="quiet" disabled={busy} onPress={() => setRefresh((value) => value + 1)}>
          刷新用量
        </Button>
        <Button
          variant="quiet"
          disabled={busy}
          onPress={() =>
            void act(async () => {
              const content = await controller.exportBilling(filter);
              await downloadFile(
                `life-scribe-fees-${filter.month ?? 'all'}.json`,
                content,
                'application/json',
              );
            })
          }
        >
          导出费用账本
        </Button>
      </View>
      {busy && !selected ? <ActivityIndicator color={c.green} /> : null}
      {error && !selected ? <Hint>{error}</Hint> : null}
      {!records.length && !busy ? <Hint>这个范围还没有已缓存的费用记录。</Hint> : null}
      {records.map((record) => (
        <View
          key={record.jobId}
          testID="billing-record"
          style={{ gap: 8, paddingVertical: 12, borderBottomWidth: 1, borderColor: c.line }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10 }}>
            <Text style={{ color: c.ink }}>
              {record.createdAt.slice(0, 10)} · {kindLabel[record.kind ?? 'diary']}
            </Text>
            <Pill>{statusLabel[record.status] ?? record.status}</Pill>
          </View>
          <Hint>
            已记录 {money(record.recordedMicros)} · 保留 {money(record.heldMicros)}
          </Hint>
          <Button
            variant="quiet"
            onPress={() => {
              setSelected(record);
              setReason('');
            }}
          >
            查看费用明细
          </Button>
        </View>
      ))}
      {archivedRecords.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 17 }}>历史归档费用</Text>
          {archivedRecords.slice(0, 20).map((record) => (
            <View key={`archive-${record.jobId}`} style={{ gap: 6, opacity: 0.75 }}>
              <Hint>
                {record.createdAt.slice(0, 10)} · {kindLabel[record.kind ?? 'diary']} ·{' '}
                {statusLabel[record.status] ?? record.status}
              </Hint>
              <Button
                variant="quiet"
                onPress={() => {
                  setSelected(record);
                  setReason('');
                }}
              >
                查看归档明细
              </Button>
            </View>
          ))}
        </View>
      ) : null}
      {outbox.length ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: c.ink, fontSize: 16 }}>发送尚未确认的核对申请</Text>
          {outbox.map((item) => (
            <View key={item.id} style={{ gap: 6 }}>
              <Hint>
                任务 {item.jobId} · {item.createdAt.slice(0, 10)}
              </Hint>
              <Text selectable style={{ color: c.ink, lineHeight: 22 }}>
                {item.reason}
              </Text>
              {item.errorCode ? <Hint>{friendlyError(item.errorCode)}</Hint> : null}
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onPress={() => void act(() => controller.sendBillingReview(item.id))}
                >
                  重发核对申请
                </Button>
                <Button
                  variant="quiet"
                  disabled={busy}
                  onPress={() => void act(() => controller.discardBillingReview(item.id))}
                >
                  移除申请
                </Button>
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {selected && (
        <Dialog title="费用明细" onClose={() => setSelected(undefined)}>
          <Text selectable style={{ color: c.ink }}>
            任务 {selected.jobId}
          </Text>
          <Pill>{statusLabel[selected.status] ?? selected.status}</Pill>
          <Hint>
            创建于 {selected.createdAt} · 预算月份 {selected.month}
          </Hint>
          <Hint>
            预估 {money(selected.estimatedMicros)} · 已记录 {money(selected.recordedMicros)} · 保留{' '}
            {money(selected.heldMicros)}
          </Hint>
          {selected.calls.map((call) => (
            <View key={call.stepId} style={{ gap: 3 }}>
              <Hint>
                {stepLabel[call.taskType] ?? call.taskType} · {call.model} · 输入 {call.inputTokens} / 输出{' '}
                {call.outputTokens} tokens · 估算 {money(call.costMicros)}
              </Hint>
              {call.providerRequestId && <Hint>供应商 request ID · {call.providerRequestId}</Hint>}
            </View>
          ))}
          {selected.taskStatus === 'queued' || selected.taskStatus === 'running' ? (
            <Hint>任务结束后才可申请费用核对。</Hint>
          ) : (
            <>
              <Field
                label="费用核对说明"
                value={reason}
                onChangeText={setReason}
                multiline
                maxLength={500}
                editable={!busy}
              />
              <Button
                busy={busy}
                disabled={!reason.trim() || Boolean(pending)}
                onPress={() =>
                  void act(async () => {
                    await controller.requestBillingReview(serviceUrl, selected.jobId, reason);
                    setReason('');
                  })
                }
              >
                向连接服务申请核对
              </Button>
              {pending && <Hint>这项费用已有待发送的核对申请。</Hint>}
            </>
          )}
          {error ? <Hint>{error}</Hint> : null}
        </Dialog>
      )}
    </View>
  );
}
