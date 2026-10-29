import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Platform, Switch, Text, View, useWindowDimensions } from 'react-native';
import { zipSync } from 'fflate';
import { base64 } from '@scure/base';
import {
  scanSharePrivacy,
  splitShareCards,
  shareSourceCurrent,
  illustrationCurrent,
  type ShareDocument,
  type SharePayload,
  type ShareIllustrationPayload,
} from '@life/core';
import { friendlyError, type Estimate } from '@life/ai';
import { downloadFile, saveSharePng } from '@life/platform';
import { BookController, RequestError } from '@life/sync';
import { Button, Dialog, Field, Hint, Pill, serif, usePalette } from '@life/ui';
import { ShareCard, type ShareCardHandle, type ShareForm } from './ShareCard';
import { IllustrationDialog, IllustrationGallery } from './IllustrationDialog';
import { ModelServices } from './ModelServices';

const levels = [
  { value: 1 as const, label: 'L1 · 轻度', description: '替换称谓，地点最多保留城市，日期改为季节。' },
  { value: 2 as const, label: 'L2 · 中度', description: '抽象化专名、地点与人物关系，默认选用。' },
  { value: 3 as const, label: 'L3 · 高度', description: '只留明确表达的情绪、主题与意象。' },
  { value: 4 as const, label: 'L4 · 虚构化', description: '改写为虚构短篇，始终标注“虚构”。' },
];
function fields(share?: ShareDocument) {
  return {
    title: share?.title ?? '',
    text: share?.text ?? '',
    originalText: share?.originalText ?? '',
    terms: share?.privateTerms.join(',') ?? '',
    level: share?.level ?? (2 as const),
  };
}

export function ShareDialog({
  controller,
  shareId,
  onClose,
}: {
  controller: BookController;
  shareId: string;
  onClose: () => void;
}) {
  const c = usePalette();
  const { width } = useWindowDimensions();
  const library = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const share = library.shares.find((item) => item.id === shareId);
  const [draft, setDraft] = useState(() => fields(share));
  const [view, setView] = useState<'edit' | 'confirm' | 'preview' | 'delete' | 'illustration'>('edit');
  const [form, setForm] = useState<ShareForm>('illustrated');
  const [loadedArt, setLoadedArt] = useState<ShareIllustrationPayload>();
  const [operation, setOperation] = useState<'redact' | 'check'>('redact');
  const [estimate, setEstimate] = useState<Estimate>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [anonymousId, setAnonymousId] = useState('鏃呬汉-0001');
  const [receiveLetters, setReceiveLetters] = useState(Boolean(share?.receiveLetters));
  const [selectExcerpt, setSelectExcerpt] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [reviewChoice, setReviewChoice] = useState(share?.reviewedPrivacy ?? false);
  const image = useRef<ShareCardHandle>(null);
  const pending = library.jobs.find(
    (job) => job.kind === 'share' && job.shareId === shareId && ['queued', 'running'].includes(job.status),
  );
  const lastJob = library.jobs.filter((job) => job.shareId === shareId).at(-1);
  const terms = [
    ...new Set(
      draft.terms
        .split(/[,锛?锛沑n]/)
        .map((term) => term.trim())
        .filter(Boolean),
    ),
  ];
  const dirty = Boolean(
    share &&
      (draft.title !== share.title ||
        draft.text !== share.text ||
        draft.originalText !== share.originalText ||
        draft.level !== share.level ||
        receiveLetters !== Boolean(share.receiveLetters) ||
        JSON.stringify(terms) !== JSON.stringify(share.privateTerms)),
  );
  const localRisks = scanSharePrivacy(draft.title, draft.text, terms);
  const excerptDirty = Boolean(share && draft.originalText !== share.originalText);
  const current = Boolean(share && shareSourceCurrent(library, share));
  const checked = Boolean(share?.check && share.check.revision === share.revision && !dirty);
  const passed =
    checked &&
    share!.check!.report.score === 0 &&
    share!.check!.report.risks.length === 0 &&
    localRisks.length === 0;
  const eligibleArt = [...library.illustrations]
    .reverse()
    .find(
      (art) =>
        art.shareId === shareId &&
        art.image &&
        art.reviewed &&
        art.serverValidated &&
        illustrationCurrent(library, art),
    );
  const publicArt =
    loadedArt?.id === eligibleArt?.id && loadedArt?.checksum === eligibleArt?.image?.checksum
      ? loadedArt
      : undefined;
  useEffect(() => {
    let active = true;
    setLoadedArt(undefined);
    if (form !== 'text' && eligibleArt && share?.reviewedPrivacy && !dirty)
      void controller
        .shareIllustration(shareId, eligibleArt.id)
        .then((art) => {
          if (active) setLoadedArt(art);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [controller, shareId, form, eligibleArt?.id, share?.revision, share?.reviewedPrivacy, dirty]);

  useEffect(() => {
    setDraft(fields(share));
  }, [share?.revision]);
  useEffect(() => {
    setReviewChoice(share?.reviewedPrivacy ?? false);
  }, [share?.reviewedPrivacy, share?.revision]);
  useEffect(() => {
    setCardIndex(0);
  }, [share?.revision, form]);
  useEffect(() => {
    if (view !== 'confirm') return;
    let active = true;
    setEstimate(undefined);
    setError('');
    void controller
      .estimateShare(shareId, operation)
      .then((value) => {
        if (active) setEstimate(value);
      })
      .catch((error: unknown) => {
        if (active) setError(error instanceof RequestError ? error.message : 'Unable to load estimate.');
      });
    return () => {
      active = false;
    };
  }, [controller, shareId, operation, view, share?.revision]);

  function message(error: unknown): string {
    if (error instanceof RequestError) return error.message;
    const code = error instanceof Error ? error.message : '';
    if (code === 'EXPORT_CANCELLED') return 'Export cancelled.';
    if (code === 'SHARE_CARD_TOO_LONG') return 'The share card is too long.';
    if (code === 'PRIVATE_TERMS_LIMIT') return 'Private terms are invalid.';
    if (code.startsWith('SHARE_')) return friendlyError(code);
    return 'This did not complete; the private original remains.';
  }
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (terms.length > 50 || terms.some((term) => term.length > 100)) throw new Error('PRIVATE_TERMS_LIMIT');
    if (dirty) {
      await controller.editShare(shareId, {
        title: draft.title,
        text: draft.text,
        originalText: draft.originalText,
        privateTerms: terms,
        level: draft.level,
        receiveLetters,
      });
      const publication = library.communityPublications.find(
        (item) => item.shareId === shareId && item.status === 'published',
      );
      if (publication && Boolean(publication.receiveLetters) !== receiveLetters)
        await controller.setCommunityPublicationReceiveLetters(publication.id, receiveLetters);
    }
  }
  const close = () => {
    if (!busy)
      void act(async () => {
        if (!pending) await save();
        onClose();
      });
  };
  let payload: SharePayload | undefined;
  try {
    if (!dirty) payload = controller.approvedShare(shareId);
  } catch {
    /* Preview/export stays unavailable until the exact version passes. */
  }
  let cardPayloads: SharePayload[] = [];
  let cardError = '';
  if (payload) {
    try {
      cardPayloads = splitShareCards(payload, { privateTerms: share?.privateTerms, maxCharacters: 900 });
    } catch (error) {
      cardError = error instanceof Error ? error.message : 'SHARE_CARD_LIMIT_REACHED';
    }
  }
  const activeCard = cardPayloads[Math.min(cardIndex, Math.max(0, cardPayloads.length - 1))] ?? payload;

  if (!share)
    return (
      <Dialog title="分享副本已移除" onClose={onClose}>
        <Hint>原始素材被移除时，受影响的分享副本也会一并清理。</Hint>
      </Dialog>
    );

  if (view === 'illustration')
    return (
      <IllustrationDialog
        controller={controller}
        page={library.pages.find((page) => page.id === share.pageId)!}
        shareId={shareId}
        onClose={() => setView('edit')}
      />
    );

  if (view === 'confirm')
    return (
      <Dialog
        title={operation === 'redact' ? '准备脱敏副本' : '检查最终分享文字'}
        onClose={busy ? () => {} : () => setView('edit')}
      >
        <Hint>
          {operation === 'redact'
            ? 'The current excerpt is ready for privacy review.'
            : 'The current excerpt still has privacy risks to review.'}
          The original media and other pages are excluded from this upload.
        </Hint>
        {estimate ? (
          <View style={{ gap: 10 }}>
            <Hint>Model: {estimate.model || 'not configured'}</Hint>
            <Text style={{ color: c.ink }}>
              鏈棰勭暀浼扮畻 楼{(estimate.estimatedMicros / 1000000).toFixed(4)}
            </Text>
            <Hint>
              鏈湀棰勭畻 楼{(library.settings.monthlyBudgetMicros / 1000000).toFixed(2)}
              Estimated cost and budget are shown above.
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
            !current ||
            Boolean(pending) ||
            library.settings.aiPaused ||
            (estimate?.estimatedMicros ?? Infinity) > library.settings.monthlyBudgetMicros
          }
          onPress={() =>
            void act(async () => {
              await controller.queueShare(
                shareId,
                operation,
                estimate!.estimatedMicros,
                estimate!.disclosure?.revision,
                estimate!.serviceUrl,
              );
              setView('edit');
            })
          }
        >
          确认发送并{operation === 'redact' ? '脱敏' : '检查'}
        </Button>
      </Dialog>
    );

  if (view === 'delete')
    return (
      <Dialog title="移除分享副本" onClose={busy ? () => {} : () => setView('edit')}>
        <Hint>
          杩欎唤鏈湴鍊欓€夈€侀殣绉佹鏌ョ粨鏋滀笌鐩稿叧鏈嶅姟绔换鍔′細绉婚櫎锛屽師涔﹂〉浠嶄繚鐣欍€傚凡缁忎笅杞姐€佽浆鍙戞垨鎴浘鐨勫壇鏈棤娉曟浛浣犳敹鍥炪€?{' '}
        </Hint>
        {error ? <Hint>{error}</Hint> : null}
        <Button
          variant="danger"
          busy={busy}
          onPress={() =>
            void act(async () => {
              await controller.removeShare(shareId);
              onClose();
            })
          }
        >
          确认移除分享副本
        </Button>
      </Dialog>
    );

  if (view === 'preview')
    return (
      <Dialog title="预览这一页" onClose={busy ? () => {} : () => setView('edit')} wide>
        {activeCard && (form === 'text' || publicArt) ? (
          <ShareCard ref={image} payload={activeCard} form={form} illustration={publicArt} />
        ) : (
          <Hint>鍘熷唴瀹规垨妫€鏌ョ姸鎬佸凡鏈夊彉鍖栵紝璇疯繑鍥炲伐浣滃彴閲嶆柊鏍稿銆?</Hint>
        )}
        <Hint>
          {form === 'text'
            ? 'Plain-text share card.'
            : form === 'image'
              ? 'Image share card with the required labels.'
              : 'Illustrated share card.'}
          涓嬭浇銆佽浆鍙戞垨鎴浘鐨勫壇鏈棤娉曚繚璇佹敹鍥烇紱杩欎竴姝ョ敱浣犻€夋嫨淇濆瓨鎴栨帴鏀跺簲鐢紝涓嶄細鑷姩鍙戝竷鍒扮ぞ鍖恒€?{' '}
        </Hint>
        {cardError ? <Hint>{friendlyError(cardError)}</Hint> : null}
        {cardPayloads.length > 1 ? (
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
          >
            <Button
              variant="secondary"
              disabled={busy || cardIndex === 0}
              onPress={() => setCardIndex((index) => Math.max(0, index - 1))}
            >
              涓婁竴寮?
            </Button>
            <Hint>
              绗?{Math.min(cardIndex + 1, cardPayloads.length)} / {cardPayloads.length} 寮?{' '}
            </Hint>
            <Button
              variant="secondary"
              disabled={busy || cardIndex >= cardPayloads.length - 1}
              onPress={() => setCardIndex((index) => Math.min(cardPayloads.length - 1, index + 1))}
            >
              涓嬩竴寮?
            </Button>
          </View>
        ) : null}
        {notice ? (
          <Text accessibilityRole="alert" style={{ color: c.green }}>
            {notice}
          </Text>
        ) : null}
        {error ? <Hint>{error}</Hint> : null}
        <Button
          busy={busy}
          disabled={!payload || !activeCard || Boolean(cardError) || (form !== 'text' && !publicArt)}
          onPress={() =>
            void act(async () => {
              const before = controller.approvedShare(shareId);
              const artBefore =
                form === 'text' ? undefined : await controller.shareIllustration(shareId, publicArt!.id);
              const encodings: string[] = [];
              for (let index = 0; index < cardPayloads.length; index += 1) {
                setCardIndex(index);
                await new Promise((resolve) => setTimeout(resolve, 0));
                const encoded = await image.current?.png();
                if (!encoded) throw new Error('SHARE_IMAGE_FAILED');
                encodings.push(encoded);
              }
              const after = controller.approvedShare(shareId);
              if (
                before.revision !== after.revision ||
                before.title !== after.title ||
                before.text !== after.text ||
                before.fiction !== after.fiction
              )
                throw new Error('SHARE_STALE');
              if (artBefore) {
                const artAfter = await controller.shareIllustration(shareId, artBefore.id);
                if (artAfter.checksum !== artBefore.checksum) throw new Error('SHARE_STALE');
              }
              if (encodings.length <= 1 || Platform.OS !== 'web') {
                await saveSharePng(encodings[0]!, before.fiction, Boolean(artBefore));
              } else {
                const files = Object.fromEntries(
                  encodings.map((encoded, index) => [
                    `life-scribe-share-${index + 1}.png`,
                    base64.decode(encoded),
                  ]),
                );
                await downloadFile('life-scribe-share-cards.zip', zipSync(files), 'application/zip');
              }
              setNotice(
                encodings.length > 1 && Platform.OS === 'web'
                  ? `Exported ${encodings.length} share cards as a ZIP.`
                  : 'Share card ready. Choose a location to save it.',
              );
            })
          }
        >
          确认导出分享卡
        </Button>
      </Dialog>
    );

  return (
    <Dialog title="隐去工作台" onClose={close} wide>
      <Hint>
        杩欓噷鍒朵綔涓€浠戒笌绉佷功鍘熸枃鍒嗗紑鐨勫壇鏈€傜収鐗囦笉杩涘叆鍒嗕韩灞傦紱濮撳悕銆佸叧绯诲拰鐙壒缁忓巻闇€瑕佹ā鍨嬩笌浣犱竴璧锋牳瀵广€?{' '}
      </Hint>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(
          [
            { value: 'illustrated', label: 'AI 插画页' },
            { value: 'text', label: '无图纯文字页' },
            { value: 'image', label: '纯意象图' },
          ] as const
        ).map((option) => (
          <Button
            key={option.value}
            variant={form === option.value ? 'primary' : 'secondary'}
            onPress={() => setForm(option.value)}
          >
            {option.label}
            {form === option.value ? ' · 已选' : ''}
          </Button>
        ))}
      </View>
      {!current && <Hint>原书页已经变化。请关闭工作台，再从当前书页重新准备；这份旧副本无法导出。</Hint>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {levels.map((level) => (
          <Button
            key={level.value}
            variant={draft.level === level.value ? 'primary' : 'secondary'}
            disabled={Boolean(pending) || busy}
            onPress={() => {
              if (draft.level !== level.value)
                void act(async () => {
                  await save();
                  await controller.editShare(shareId, { level: level.value });
                });
            }}
          >
            {level.label}
            {draft.level === level.value ? ' · 已选' : ''}
          </Button>
        ))}
      </View>
      <Hint>{levels.find((item) => item.value === draft.level)!.description}</Hint>
      <Hint>Changing the level or excerpt clears the existing candidate and requires a new check.</Hint>
      <View style={{ flexDirection: width >= 950 ? 'row' : 'column', gap: 20 }}>
        <View style={{ flex: 1, gap: 12, padding: 16, backgroundColor: c.pale, borderRadius: 8 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>Private excerpt</Text>
          <Text style={{ color: c.muted }}>{share.originalTitle}</Text>
          <Text
            selectable
            numberOfLines={selectExcerpt ? undefined : 8}
            style={{ color: c.ink, lineHeight: 26 }}
          >
            {draft.originalText}
          </Text>
          <Button
            variant="quiet"
            disabled={Boolean(pending)}
            onPress={() => setSelectExcerpt(!selectExcerpt)}
          >
            璋冩暣鏈閫夋
          </Button>
          {selectExcerpt && (
            <Field
              label="杩欐鍑嗗鍒嗕韩鐨勯€夋"
              value={draft.originalText}
              onChangeText={(originalText) => setDraft({ ...draft, originalText })}
              multiline
              maxLength={12000}
              editable={!busy && !pending}
              style={{ minHeight: 160 }}
            />
          )}
          {excerptDirty && (
            <Button
              variant="secondary"
              disabled={busy || Boolean(pending)}
              onPress={() =>
                void act(async () => {
                  await controller.editShare(shareId, { originalText: draft.originalText });
                  setSelectExcerpt(false);
                })
              }
            >
              淇濆瓨閫夋骞舵竻绌哄€欓€?
            </Button>
          )}
        </View>
        <View style={{ flex: 1, gap: 12 }}>
          <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>
            鍒嗕韩鍊欓€?路 鍏堟鏌ュ啀瀵煎嚭
          </Text>
          <Field
            label="分享标题"
            value={draft.title}
            onChangeText={(title) => setDraft({ ...draft, title })}
            maxLength={60}
            editable={!busy && !pending && !excerptDirty}
          />
          <Field
            label="分享正文"
            value={draft.text}
            onChangeText={(text) => setDraft({ ...draft, text })}
            maxLength={12000}
            multiline
            editable={!busy && !pending && !excerptDirty}
            style={{ minHeight: 190, lineHeight: 27 }}
          />
        </View>
      </View>
      <Field
        label="需要隐去的词（姓名、地点等，用逗号分开）"
        value={draft.terms}
        onChangeText={(terms) => setDraft({ ...draft, terms })}
        maxLength={5000}
        editable={!busy && !pending}
      />
      {dirty && (
        <Hint>
          鏈夊皻鏈繚瀛樼殑淇敼锛屾棫妫€鏌ヤ笉鑳界敤浜庢湰娆″€欓€夈€傚叧闂伐浣滃彴鏃朵細淇濆瓨鍒版湰鏈恒€?
        </Hint>
      )}
      {pending && (
        <View style={{ gap: 10 }}>
          <Pill>
            {pending.phase === 'checking'
              ? 'Checking privacy'
              : pending.status === 'queued'
                ? '绛夊緟杩炴帴'
                : '姝ｅ湪鑴辨晱'}
          </Pill>
          <Button
            variant="secondary"
            disabled={library.settings.aiPaused}
            onPress={() => void controller.runPending(pending.id)}
          >
            缁х画鏈浠诲姟
          </Button>
        </View>
      )}
      {lastJob?.errorCode && !pending && <Hint>{friendlyError(lastJob.errorCode)}</Hint>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <Button
          disabled={!current || busy || Boolean(pending) || library.settings.aiPaused}
          onPress={() =>
            void act(async () => {
              await save();
              setOperation('redact');
              setView('confirm');
            })
          }
        >
          让 AI 准备脱敏副本
        </Button>
        <Button
          variant="secondary"
          disabled={
            !current ||
            busy ||
            Boolean(pending) ||
            excerptDirty ||
            library.settings.aiPaused ||
            !draft.title.trim() ||
            !draft.text.trim()
          }
          onPress={() =>
            void act(async () => {
              await save();
              setOperation('check');
              setView('confirm');
            })
          }
        >
          检查我修改后的文字
        </Button>
        <Button
          variant="quiet"
          disabled={busy || Boolean(pending) || !dirty}
          onPress={() =>
            void act(async () => {
              await save();
              setNotice('Candidate saved locally; the private original is unchanged.');
            })
          }
        >
          保存候选
        </Button>
      </View>
      <View style={{ gap: 10, padding: 16, borderWidth: 1, borderColor: c.line, borderRadius: 8 }}>
        <Text style={{ color: c.ink, fontSize: 18, fontFamily: serif }}>闅愮浣撴</Text>
        <Hint>
          {passed
            ? '当前版本已通过规则与模型检查，请继续亲自核对。'
            : checked
              ? '当前版本还有需要修改的线索。'
              : '当前候选还没有完成检查。'}
        </Hint>
        {checked && (
          <Hint>
            {share.check!.model} 路 妯″瀷椋庨櫓浼拌 {share.check!.report.score}
            /100锛堟湭缁忔牎鍑嗭紝涓嶈兘璇佹槑缁濆鍖垮悕锛?{' '}
          </Hint>
        )}
        {[...localRisks, ...(checked ? share.check!.report.risks : [])].slice(0, 20).map((risk, index) => (
          <Hint key={`${index}-${risk.category}`}>
            {risk.excerpt ? `鈥?{risk.excerpt}鈥?路 ` : ''}
            {risk.reason}
          </Hint>
        ))}
        <Hint>
          鏈満瑙勫垯鍙瘑鍒父瑙佽仈绯绘柟寮忋€佹椂闂村湴鐐瑰拰宸叉爣璁扮殑璇嶃€傝繕闇€鏍稿濮撳悕銆佸崟浣嶃€佺嫭鐗圭粡鍘嗭紝浠ュ強浠栦汉鐨勯殣绉佷笌鍙瘑鍒俊鎭€?{' '}
        </Hint>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <Text style={{ flex: 1, color: c.ink, lineHeight: 25 }}>
          鎴戝凡鏍稿鑷繁涓庝粬浜虹殑闅愮锛屾効鎰忓垎浜繖浠藉€欓€夈€?{' '}
        </Text>
        <Switch
          accessibilityLabel="我已核对自己与他人的隐私"
          disabled={!passed || !current || busy || Boolean(pending)}
          value={reviewChoice && !dirty}
          onValueChange={(value) => {
            setReviewChoice(value);
            void act(async () => {
              try {
                await controller.reviewShare(shareId, value);
              } catch (error) {
                setReviewChoice(false);
                throw error;
              }
            });
          }}
          trackColor={{ true: c.green }}
        />
      </View>
      <View style={{ gap: 10, padding: 16, borderWidth: 1, borderColor: c.line, borderRadius: 8 }}>
        <Text style={{ color: c.ink, fontSize: 18, fontFamily: serif }}>瀵勫叆浜洪棿</Text>
        <Hint>Submit this copy for community review; it will only appear after approval.</Hint>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}
        >
          <Text style={{ flex: 1, color: c.ink }}>接收来信（默认关闭）</Text>
          <Switch
            accessibilityLabel="接收来信"
            disabled={busy || Boolean(pending) || !current}
            value={receiveLetters}
            onValueChange={setReceiveLetters}
            trackColor={{ true: c.green }}
          />
        </View>
        <Field
          label="鍖垮悕缂栧彿"
          value={anonymousId}
          onChangeText={setAnonymousId}
          placeholder="鏃呬汉-0001"
          maxLength={7}
          autoCapitalize="none"
        />
        <Button
          variant="secondary"
          disabled={
            !passed || !reviewChoice || busy || Boolean(pending) || !/^鏃呬汉-\d{4}$/.test(anonymousId)
          }
          onPress={() =>
            void act(async () => {
              await controller.publishCommunityShare(shareId, anonymousId);
              setNotice('Submitted for community review.');
            })
          }
        >
          鎻愪氦浜洪棿瀹℃牳
        </Button>
      </View>
      {notice ? (
        <Text accessibilityRole="alert" style={{ color: c.green }}>
          {notice}
        </Text>
      ) : null}
      {error ? <Hint>{error}</Hint> : null}
      {form !== 'text' && (
        <View style={{ gap: 10 }}>
          <Hint>插画只依据当前已检查的分享文字生成，原始照片不能选入。生成后还需要你亲自核对画面。</Hint>
          <Button
            variant="secondary"
            disabled={!payload || busy || Boolean(pending)}
            onPress={() => setView('illustration')}
          >
            为当前分享生成插画
          </Button>
          <IllustrationGallery controller={controller} pageId={share.pageId} shareId={shareId} />
        </View>
      )}
      <Button
        disabled={!payload || busy || Boolean(pending) || (form !== 'text' && !publicArt)}
        onPress={() => {
          setError('');
          setNotice('');
          setView('preview');
        }}
      >
        {form === 'text' ? '预览纯文字分享卡' : form === 'image' ? '预览纯意象分享卡' : '预览插画分享卡'}
      </Button>
      <Button variant="danger" disabled={busy} onPress={() => setView('delete')}>
        移除这份分享副本
      </Button>
    </Dialog>
  );
}
