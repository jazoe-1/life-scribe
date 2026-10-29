import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { citationText, portraitFingerprint, type PortraitClaim } from '@life/core';
import { friendlyError, type Estimate } from '@life/ai';
import { BookController } from '@life/sync';
import { Button, Dialog, Field, Hint, Pill, serif, usePalette } from '@life/ui';
import { ModelServices } from './ModelServices';

export function PortraitDialog({
  controller,
  month,
  onClose,
}: {
  controller: BookController;
  month: string;
  onClose: () => void;
}) {
  const c = usePalette();
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const portrait = library.portraits.find((item) => item.month === month);
  const [view, setView] = useState<'read' | 'confirm' | 'reject' | 'source' | 'note' | 'delete'>('read');
  const [versionId, setVersionId] = useState<string>();
  const [selectedClaim, setSelectedClaim] = useState<PortraitClaim>();
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [estimate, setEstimate] = useState<Estimate>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const version =
    portrait?.versions.find((item) => item.id === (versionId ?? portrait.currentVersionId)) ??
    portrait?.versions.at(-1);
  const history = version?.id !== portrait?.currentVersionId;
  const evidence = library.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
  const pending = library.jobs.find(
    (job) =>
      job.kind === 'portrait' && job.portraitMonth === month && ['queued', 'running'].includes(job.status),
  );
  const lastJob = library.jobs.filter((job) => job.kind === 'portrait' && job.portraitMonth === month).at(-1);
  const fingerprint = portraitFingerprint(library, month);
  const batchPlanId = portrait?.batches[0]?.planId;
  const batchesReadyToMerge = Boolean(
    portrait?.batches.length && batchPlanId && portrait.batches.every((batch) => Boolean(batch.draft)),
  );
  const usable = evidence.some(
    (source) =>
      source.text ||
      library.enrichments.some(
        (item) => item.evidenceId === source.id && (item.transcript || item.observation),
      ),
  );
  const go = (next: typeof view) => {
    setError('');
    setView(next);
  };
  async function act(action: () => Promise<void>, after: () => void) {
    setBusy(true);
    setError('');
    try {
      await action();
      after();
    } catch (error) {
      setError(error instanceof Error ? error.message : '这次没有保存成功，请重试。');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (view !== 'confirm') return;
    let active = true;
    setEstimate(undefined);
    setError('');
    void controller
      .estimatePortrait(month)
      .then((result) => {
        if (active) setEstimate(result);
      })
      .catch((error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : '暂时无法获取估算。');
      });
    return () => {
      active = false;
    };
  }, [controller, month, view, fingerprint, portrait?.revision]);

  if (view === 'confirm')
    return (
      <Dialog title="整理本月双面小传" onClose={busy ? () => {} : () => go('read')}>
        <Hint>
          {month} · {evidence.length}{' '}
          份原始记录。确认后，本月原话、已完成的机器转写/观察及最近的纠错记录会发送到连接服务和模型供应商。原图与原声不会在此次上传。
        </Hint>
        <Hint>
          每边都可以留白。小传只概括记录，不替你判断性格，也不替你决定两个自我的距离。新版本先进入未校订状态。
        </Hint>
        {!usable && <Hint>这个月还没有可整理的文字。可以先补一句话，或在日页完成看图/转写。</Hint>}
        {estimate ? (
          <View style={{ gap: 9 }}>
            <Hint>写作与独立复核：{estimate.model || '尚未配置'}</Hint>
            <Text style={{ color: c.ink }}>
              本次预留估算 ¥{(estimate.estimatedMicros / 1000000).toFixed(4)}
            </Text>
            <Hint>
              本月预算 ¥{(library.settings.monthlyBudgetMicros / 1000000).toFixed(2)}
              。按服务配置单价估算，供应商账单为准。重新整理会发起一次新的计费任务。
            </Hint>
            {!estimate.configured && <Hint>{friendlyError('MODEL_NOT_CONFIGURED')}</Hint>}
          </View>
        ) : !error ? (
          <ActivityIndicator color={c.green} />
        ) : null}
        {error ? <Hint>{error}</Hint> : null}
        {estimate && <ModelServices disclosure={estimate.disclosure} />}
        <Button
          busy={busy}
          disabled={
            !estimate?.configured ||
            !estimate.disclosure ||
            !usable ||
            Boolean(pending) ||
            library.settings.aiPaused ||
            (estimate?.estimatedMicros ?? Infinity) > library.settings.monthlyBudgetMicros
          }
          onPress={() =>
            void act(
              () =>
                controller.queuePortrait(
                  month,
                  estimate!.estimatedMicros,
                  estimate!.disclosure?.revision,
                  estimate!.serviceUrl,
                ),
              () => {
                setVersionId(undefined);
                go('read');
              },
            )
          }
        >
          确认发送文字并整理小传
        </Button>
      </Dialog>
    );

  if (view === 'source' && selectedClaim)
    return (
      <Dialog title="这条小传的依据" onClose={() => go('read')}>
        <Text style={{ color: c.ink, fontSize: 17, lineHeight: 29 }}>{selectedClaim.text}</Text>
        {selectedClaim.citations.map((citation, index) => {
          const source = library.evidence.find((item) => item.id === citation.evidenceId);
          const original = citationText(citation, library.evidence, library.enrichments);
          return (
            <View
              key={`${citation.evidenceId}-${index}`}
              style={{ padding: 15, borderWidth: 1, borderColor: c.line, borderRadius: 8, gap: 10 }}
            >
              <Hint>
                {source?.occurredOn} ·{' '}
                {
                  {
                    text: '当时的原话',
                    transcript: '机器转写 · 待核对',
                    observation: '机器看图 · 仅限可见场景',
                  }[citation.field]
                }
              </Hint>
              <Text selectable style={{ color: c.ink, lineHeight: 27 }}>
                引用摘录：{citation.quote}
              </Text>
              {citation.enrichmentCreatedAt && <Hint>机器文字版本：{citation.enrichmentCreatedAt}</Hint>}
              {original && original !== citation.quote ? (
                <Text selectable style={{ color: c.muted, lineHeight: 25 }}>
                  {original}
                </Text>
              ) : !original ? (
                <Hint>当前机器文字已有更新，这里保留生成时引用的摘录。</Hint>
              ) : null}
            </View>
          );
        })}
      </Dialog>
    );

  if (view === 'reject' && selectedClaim && version)
    return (
      <Dialog title="这条描述不是我" onClose={busy ? () => {} : () => go('read')}>
        <Text style={{ color: c.ink, lineHeight: 27 }}>{selectedClaim.text}</Text>
        <Field
          label="想纠正什么（可留空）"
          value={reason}
          onChangeText={setReason}
          maxLength={500}
          multiline
          placeholder="事实不对、推断太多，或只是这句话不像你。"
        />
        <Hint>
          这条描述会从小传正文划去。纠正保存在本机，下次你确认整理时作为限制发送给模型，不会成为新的事实依据。
        </Hint>
        {error ? <Hint>{error}</Hint> : null}
        <Button
          busy={busy}
          onPress={() =>
            void act(
              () => controller.reviewPortrait(month, version.id, selectedClaim.id, 'rejected', reason),
              () => go('read'),
            )
          }
        >
          划去并记住纠正
        </Button>
      </Dialog>
    );

  if (view === 'note')
    return (
      <Dialog title="两个我之间，你怎样理解" onClose={busy ? () => {} : () => go('read')}>
        <Hint>靠近、远离、停留，或暂时说不清，都可以由你自己写下。这段话不会参与小传推断。</Hint>
        <Field
          label="我对这段距离的理解"
          value={note}
          onChangeText={setNote}
          multiline
          maxLength={3000}
          style={{ minHeight: 130 }}
        />
        {error ? <Hint>{error}</Hint> : null}
        <Button
          busy={busy}
          onPress={() =>
            void act(
              () => controller.savePortraitNote(month, note),
              () => go('read'),
            )
          }
        >
          保存我的理解
        </Button>
      </Dialog>
    );

  if (view === 'delete')
    return (
      <Dialog title="移除这段小传" onClose={busy ? () => {} : () => go('read')}>
        <Hint>
          本月小传的所有版本、纠错记录与距离理解会一起移除，待处理的小传任务会取消。原始素材仍留在私书中；已导出的副本需要你自行处理。远端移除请求在联网后同步，已经发生的模型费用仍会记录。
        </Hint>
        {error ? <Hint>{error}</Hint> : null}
        <Button
          variant="danger"
          busy={busy}
          onPress={() => void act(() => controller.removePortrait(month), onClose)}
        >
          确认移除本月小传
        </Button>
      </Dialog>
    );

  const renderClaims = (items: PortraitClaim[], label: string) => (
    <View style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={{ fontFamily: serif, color: c.ink, fontSize: 21 }}>
        {label}
      </Text>
      {!items.some((item) => item.review !== 'rejected') && (
        <Hint>这一边先留白。没有明确记录时，不替你补全。</Hint>
      )}
      {items
        .filter((item) => item.review !== 'rejected')
        .map((item) => (
          <View key={item.id} style={{ gap: 10, padding: 16, backgroundColor: c.pale, borderRadius: 8 }}>
            <Text selectable style={{ color: c.ink, fontSize: 17, lineHeight: 30 }}>
              {item.text}
            </Text>
            <Hint>{item.review === 'accepted' ? '你已确认' : '未校订 · AI 整理'}</Hint>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                variant="quiet"
                onPress={() => {
                  setSelectedClaim(item);
                  go('source');
                }}
              >
                查看这条的依据
              </Button>
              {!history && (
                <>
                  <Button
                    variant="quiet"
                    disabled={busy || item.review === 'accepted'}
                    onPress={() =>
                      void act(
                        () => controller.reviewPortrait(month, version!.id, item.id, 'accepted'),
                        () => {},
                      )
                    }
                  >
                    这条像我
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={busy}
                    onPress={() => {
                      setSelectedClaim(item);
                      setReason('');
                      go('reject');
                    }}
                  >
                    这条不是我
                  </Button>
                </>
              )}
            </View>
          </View>
        ))}
      {items.some((item) => item.review === 'rejected') && (
        <Hint>你已划去 {items.filter((item) => item.review === 'rejected').length} 条描述。</Hint>
      )}
    </View>
  );

  return (
    <Dialog title={`${month} · 双面小传`} onClose={busy ? () => {} : onClose} wide>
      <Hint>只阅读本月原始记录，AI 生成的日页不会成为新的依据。机器文字可能有误，每条判断都可以否决。</Hint>
      {pending && (
        <View style={{ gap: 10 }}>
          <Pill>
            {pending.phase === 'checking'
              ? '正在核对小传依据'
              : pending.status === 'queued'
                ? '小传等待连接'
                : '正在整理小传'}
          </Pill>
          <Button
            variant="secondary"
            disabled={library.settings.aiPaused}
            onPress={() => void controller.runPending(pending.id)}
          >
            继续本月任务
          </Button>
        </View>
      )}
      {lastJob?.errorCode && !pending && <Hint>{friendlyError(lastJob.errorCode)}</Hint>}
      {portrait && (
        <View style={{ gap: 8, padding: 14, borderWidth: 1, borderColor: c.line, borderRadius: 8 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 18 }}>大月份批次</Text>
          <Hint>
            记录较多时可以先按证据拆成可复核的批次。批次计划保存在本机，合并前不会生成新的小传版本。
          </Hint>
          {portrait.batches.length ? (
            <View style={{ gap: 4 }}>
              {portrait.batches.map((batch) => (
                <Hint key={batch.id}>
                  第 {batch.index + 1}/{batch.total} 批 · {batch.evidenceIds.length} 条记录 · {batch.status}
                </Hint>
              ))}
            </View>
          ) : null}
          <Button
            variant="quiet"
            disabled={busy || Boolean(pending) || library.settings.aiPaused}
            onPress={() =>
              void act(
                () => controller.planPortraitBatches(month).then(() => undefined),
                () => {},
              )
            }
          >
            规划本月批次
          </Button>
          {batchesReadyToMerge && (
            <Button
              variant="secondary"
              busy={busy}
              disabled={busy || Boolean(pending)}
              onPress={() =>
                void act(
                  () => controller.mergePortraitBatchPlan(month, batchPlanId!).then(() => undefined),
                  () => setVersionId(undefined),
                )
              }
            >
              合并批次草稿
            </Button>
          )}
        </View>
      )}
      {version ? (
        <>
          <Text accessibilityRole="header" style={{ fontFamily: serif, color: c.ink, fontSize: 26 }}>
            {version.title}
          </Text>
          <Hint>
            AI 生成 · {version.model} · {version.createdAt.slice(0, 10)}
            {history ? ' · 历史版本，仅供回看' : ''}
          </Hint>
          {version.fingerprint !== fingerprint && (
            <Hint>本月有新素材或机器文字更新。这版仍保留生成时的依据，你可以稍后重新整理。</Hint>
          )}
          {renderClaims(version.real, '真实的你 · 这段记录里')}
          {renderClaims(version.imagined, '想象中的你 · 说过的愿望与想象')}
        </>
      ) : !pending ? (
        <Hint>小传还没有写下。记录少时，也可以只是一两句，另一边留白。</Hint>
      ) : null}
      {portrait && (
        <View style={{ gap: 12 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>距离 · 由你理解</Text>
          {portrait.distanceNote ? (
            <Text selectable style={{ color: c.ink, lineHeight: 28 }}>
              {portrait.distanceNote}
            </Text>
          ) : (
            <Hint>还没有补充理解，也可以一直留白。</Hint>
          )}
          <Button
            variant="quiet"
            onPress={() => {
              setNote(portrait.distanceNote);
              go('note');
            }}
          >
            写下我的理解
          </Button>
        </View>
      )}
      {portrait && portrait.versions.length > 1 && (
        <View style={{ gap: 8 }}>
          <Hint>小传版本</Hint>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {portrait.versions.map((item, index) => (
              <Button key={item.id} variant="secondary" onPress={() => setVersionId(item.id)}>
                阅读第 {index + 1} 版小传
              </Button>
            ))}
          </View>
        </View>
      )}
      {portrait && portrait.feedback.length > 0 && (
        <View style={{ gap: 8 }}>
          <Button variant="quiet" onPress={() => setShowFeedback(!showFeedback)}>
            纠错记录（{portrait.feedback.length}）
          </Button>
          {showFeedback &&
            portrait.feedback.map((item) => (
              <View key={item.id} style={{ gap: 8 }}>
                <Text style={{ color: c.muted, textDecorationLine: 'line-through' }}>{item.text}</Text>
                <Hint>{item.reason || '你已否决这条描述。'}</Hint>
              </View>
            ))}
        </View>
      )}
      {error ? <Hint>{error}</Hint> : null}
      <Button disabled={Boolean(pending) || library.settings.aiPaused} onPress={() => go('confirm')}>
        {version ? '重新整理本月小传' : '准备本月小传'}
      </Button>
      {portrait && (
        <Button variant="danger" disabled={busy} onPress={() => go('delete')}>
          移除本月小传
        </Button>
      )}
    </Dialog>
  );
}
