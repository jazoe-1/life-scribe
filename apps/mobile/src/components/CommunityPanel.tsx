import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { CommunityPublication, CommunityReport, LetterReport, Library, WeeklyIssue } from '@life/core';
import type { BookController } from '@life/sync';
import { Button, Field, Hint, Pill, serif, usePalette } from '@life/ui';

export type CommunityPanelProps = {
  library: Library;
  controller: BookController;
  onOpenShare?: (shareId: string) => void;
  notify?: (text: string) => void;
};

function issuePublications(issue: WeeklyIssue, publications: CommunityPublication[]) {
  const byId = new Map(publications.map((publication) => [publication.id, publication]));
  return issue.publicationIds
    .map((id) => byId.get(id))
    .filter((publication): publication is CommunityPublication => Boolean(publication));
}

export function CommunityPanel({ library, controller, onOpenShare, notify = () => {} }: CommunityPanelProps) {
  const c = usePalette();
  const [operatorToken, setOperatorToken] = useState('');
  const [operatorBusy, setOperatorBusy] = useState(false);
  const [operatorError, setOperatorError] = useState('');
  const [featuredPublicationId, setFeaturedPublicationId] = useState<string>();
  const [operatorQueue, setOperatorQueue] = useState<{
    publications: { owner: string; publication: CommunityPublication }[];
    reports: { owner: string; report: CommunityReport }[];
    letterReports: { owner: string; report: LetterReport }[];
  }>();
  useEffect(() => {
    void controller.syncCommunity().catch(() => undefined);
  }, [controller]);
  const blocked = new Set(
    library.communityBlocks
      .filter((item) => item.blockerId === 'local-owner')
      .map((item) => item.publicationId),
  );
  const published = library.communityPublications.filter(
    (publication) => publication.status === 'published' && !blocked.has(publication.id),
  );
  const featuredPublication = published.find((publication) => publication.id === featuredPublicationId);
  const pending = library.communityPublications.filter(
    (publication) => publication.status === 'pending_review' || publication.moderation === 'pending',
  );
  const latestIssue = [...library.weeklyIssues]
    .filter((issue) => issue.status === 'published')
    .sort((a, b) => b.issueDate.localeCompare(a.issueDate))[0];
  const run = async (action: () => Promise<void>, success: string, failure: string) => {
    try {
      await action();
      notify(success);
    } catch {
      notify(failure);
    }
  };
  const loadOperatorQueue = async () => {
    setOperatorBusy(true);
    setOperatorError('');
    try {
      setOperatorQueue(await controller.fetchCommunityModeration(operatorToken));
      notify('运营审核队列已加载。');
    } catch {
      setOperatorError('运营审核队列加载失败，请检查 token 和连接服务。');
    } finally {
      setOperatorBusy(false);
    }
  };
  const applyOperatorDecision = async (id: string, action: 'approve' | 'remove') => {
    setOperatorBusy(true);
    setOperatorError('');
    try {
      const publication =
        action === 'approve'
          ? await controller.reviewCommunityModeration(operatorToken, id, true)
          : await controller.removeCommunityModeration(operatorToken, id, '运营方移除：需要重新核对隐私。');
      setOperatorQueue((current) =>
        current
          ? {
              ...current,
              publications: current.publications.filter((item) => item.publication.id !== publication.id),
              reports: current.reports.filter((item) => item.report.publicationId !== publication.id),
            }
          : current,
      );
      notify(action === 'approve' ? '已通过运营审核。' : '已从运营队列移除。');
    } catch {
      setOperatorError('运营审核操作没有保存成功。');
    } finally {
      setOperatorBusy(false);
    }
  };
  const reviewLetterReport = async (reportId: string) => {
    setOperatorBusy(true);
    setOperatorError('');
    try {
      await controller.reviewLetterModeration(operatorToken, reportId);
      setOperatorQueue((current) =>
        current
          ? { ...current, letterReports: current.letterReports.filter((item) => item.report.id !== reportId) }
          : current,
      );
      notify('来信举报已标记为已处理。');
    } catch {
      setOperatorError('来信举报处理没有保存成功。');
    } finally {
      setOperatorBusy(false);
    }
  };
  const card = {
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 16,
    padding: 20,
    gap: 14,
  } as const;
  const publicationCard = (publication: CommunityPublication, moderation = false) => (
    <View key={publication.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 14, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 18, flex: 1 }}>{publication.title}</Text>
        <Pill>{publication.fiction ? '虚构 · AI' : '匿名 · AI 标识'}</Pill>
      </View>
      <Text style={{ color: c.ink, lineHeight: 24 }}>{publication.text}</Text>
      <Hint>
        {publication.anonymousId} · {publication.aiLabel}
        {publication.status === 'pending_review' ? ' · 等待审核' : ''}
      </Hint>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {moderation ? (
          <>
            <Button
              variant="secondary"
              onPress={() =>
                void run(
                  () => controller.reviewCommunityPublication(publication.id, true),
                  '已通过本地审核。',
                  '审核没有保存成功。',
                )
              }
            >
              通过审核
            </Button>
            <Button
              variant="quiet"
              disabled={!library.shares.some((share) => share.id === publication.shareId)}
              onPress={() =>
                void run(
                  () => controller.reviewCommunityPublication(publication.id, false, '需要重新核对隐私。'),
                  '已退回这份候选。',
                  '审核没有保存成功。',
                )
              }
            >
              退回
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              onPress={() =>
                void run(
                  () => controller.resonateCommunityPublication(publication.id),
                  '已留下共鸣。',
                  '这页已经留下过共鸣，或暂不可见。',
                )
              }
            >
              共鸣
            </Button>
            <Button
              variant="quiet"
              disabled={!library.shares.some((share) => share.id === publication.shareId)}
              onPress={() =>
                void run(
                  () => controller.revokeCommunityPublication(publication.id),
                  '已撤回这份公开副本。',
                  '撤回没有完成。',
                )
              }
            >
              撤回
            </Button>
            <Button
              variant="quiet"
              onPress={() =>
                void run(
                  () => controller.reportCommunityPublication(publication.id, '需要人工复核这页内容。'),
                  '举报已提交，等待人工复核。',
                  '举报没有保存成功。',
                )
              }
            >
              举报
            </Button>
            <Button
              variant="quiet"
              onPress={() =>
                void run(
                  () => controller.blockCommunityPublication(publication.id),
                  '已屏蔽这页，之后不会再出现在人间。',
                  '屏蔽没有保存成功。',
                )
              }
            >
              屏蔽
            </Button>
          </>
        )}
      </View>
    </View>
  );

  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 6 }}>
        <Text style={{ color: c.muted, fontSize: 11, letterSpacing: 2 }}>COMMUNITY · 人间</Text>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 26 }}>一页一页，慢慢相遇。</Text>
        <Hint>只有共鸣和来信；没有评论区、粉丝数或排行榜。</Hint>
      </View>

      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>人间周刊</Text>
        {latestIssue ? (
          <>
            <Hint>
              {latestIssue.issueDate} · {latestIssue.title}
            </Hint>
            {issuePublications(latestIssue, published).map((publication) => publicationCard(publication))}
          </>
        ) : (
          <Hint>周刊由人工挑选，当前还没有已发布的期次。</Hint>
        )}
      </View>

      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>匿名图书馆</Text>
        {published.length ? (
          published.map((publication) => publicationCard(publication))
        ) : (
          <Hint>还没有可翻开的匿名页。</Hint>
        )}
      </View>
      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>随机翻开</Text>
        <Hint>从公开的人间页中随机翻开一页；每天最多三页，不会改变作者的共鸣、举报或屏蔽状态。</Hint>
        <Button
          variant="secondary"
          disabled={!published.length}
          onPress={() =>
            void run(
              async () => setFeaturedPublicationId(await controller.randomCommunityPublication()),
              '已翻开一页。',
              '今天的随机页已看完，明天再来看看。',
            )
          }
        >
          随机翻开一页
        </Button>
        {featuredPublication ? publicationCard(featuredPublication) : <Hint>还没有可翻开的匿名页。</Hint>}
      </View>

      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>审核队列</Text>
        {pending.length ? (
          pending.map((publication) => publicationCard(publication, true))
        ) : (
          <Hint>没有等待审核的候选。</Hint>
        )}
        {onOpenShare && library.shares.length > 0 && (
          <Button variant="secondary" onPress={() => onOpenShare(library.shares[0]!.id)}>
            打开最近一份隐去副本
          </Button>
        )}
      </View>

      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>运营审核</Text>
        <Hint>运营 token 只在本机内存中使用，不会写入私书或备份。</Hint>
        <Field
          label="运营审核 token"
          value={operatorToken}
          onChangeText={setOperatorToken}
          secureTextEntry
          editable={!operatorBusy}
        />
        <Button
          variant="secondary"
          busy={operatorBusy}
          disabled={!operatorToken.trim()}
          onPress={() => void loadOperatorQueue()}
        >
          加载运营队列
        </Button>
        {operatorError ? <Hint>{operatorError}</Hint> : null}
        {operatorQueue ? (
          <View style={{ gap: 10 }}>
            <Hint>
              待审核 {operatorQueue.publications.length} · 举报 {operatorQueue.reports.length}
            </Hint>
            {operatorQueue.publications.map(({ owner, publication }) => (
              <View
                key={`${owner}-${publication.id}`}
                style={{ gap: 6, borderTopWidth: 1, borderColor: c.line, paddingTop: 10 }}
              >
                <Text style={{ color: c.ink, fontFamily: serif }}>{publication.title}</Text>
                <Hint>
                  {owner} · {publication.anonymousId}
                </Hint>
                <Text style={{ color: c.ink, lineHeight: 22 }}>{publication.text}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    variant="secondary"
                    disabled={operatorBusy}
                    onPress={() => void applyOperatorDecision(publication.id, 'approve')}
                  >
                    通过运营审核
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={operatorBusy}
                    onPress={() => void applyOperatorDecision(publication.id, 'remove')}
                  >
                    移除并处理举报
                  </Button>
                </View>
              </View>
            ))}
            {operatorQueue.reports.map(({ owner, report }) => (
              <View
                key={`report-${owner}-${report.id}`}
                style={{ gap: 6, borderTopWidth: 1, borderColor: c.line, paddingTop: 10 }}
              >
                <Hint>
                  举报 · {owner} · {report.publicationId}
                </Hint>
                <Text style={{ color: c.ink, lineHeight: 22 }}>{report.reason}</Text>
                <Button
                  variant="quiet"
                  disabled={operatorBusy}
                  onPress={() => void applyOperatorDecision(report.publicationId, 'remove')}
                >
                  处理举报并移除
                </Button>
              </View>
            ))}
            {operatorQueue.letterReports.map(({ owner, report }) => (
              <View
                key={`letter-report-${owner}-${report.id}`}
                style={{ gap: 6, borderTopWidth: 1, borderColor: c.line, paddingTop: 10 }}
              >
                <Hint>
                  来信举报 · {owner} · {report.threadId}
                </Hint>
                <Text style={{ color: c.ink, lineHeight: 22 }}>{report.reason}</Text>
                <Button
                  variant="quiet"
                  disabled={operatorBusy}
                  onPress={() => void reviewLetterReport(report.id)}
                >
                  标记来信举报已处理
                </Button>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <View style={card}>
        <Text style={{ color: c.ink, fontFamily: serif, fontSize: 20 }}>来信与邮册</Text>
        <Hint>一页一段通信；没有已读回执、AI 代写或公开转发。</Hint>
        {library.letterThreads.length ? (
          library.letterThreads.map((thread) => {
            const latest = library.letters.filter((letter) => letter.threadId === thread.id).at(-1);
            const blocked = library.letterBlocks.some(
              (block) => block.threadId === thread.id && block.blockerId === 'local-owner',
            );
            const reported = library.letterReports.some(
              (report) => report.threadId === thread.id && report.reporterId === 'local-owner',
            );
            return (
              <View
                key={thread.id}
                style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 14, gap: 8 }}
              >
                <Text style={{ color: c.ink, fontSize: 13 }}>页面 {thread.pageId}</Text>
                <Hint>
                  {thread.status === 'closed'
                    ? '已结束'
                    : thread.status === 'quietly_archived'
                      ? '安静归档'
                      : latest?.status === 'read'
                        ? '等待下一回合'
                        : '有一封信待阅读'}
                </Hint>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {thread.status === 'active' && (
                    <Button
                      variant="quiet"
                      onPress={() =>
                        void run(() => controller.closeLetter(thread.id), '通信已结束。', '通信没有关闭。')
                      }
                    >
                      到此为止
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    onPress={() =>
                      void run(
                        () => controller.reportLetterRemote(thread.id, '需要人工处理这段来信。'),
                        reported ? '已提交过这段来信的举报。' : '举报已提交。',
                        '举报没有保存成功。',
                      )
                    }
                    disabled={reported}
                  >
                    {reported ? '已举报' : '举报来信'}
                  </Button>
                  <Button
                    variant="quiet"
                    onPress={() =>
                      void run(
                        () => controller.blockLetterRemote(thread.id, !blocked),
                        blocked ? '已解除屏蔽。' : '已屏蔽这段来信。',
                        '屏蔽状态没有保存成功。',
                      )
                    }
                  >
                    {blocked ? '解除屏蔽' : '屏蔽来信'}
                  </Button>
                  {latest && latest.mailbox !== 'none' && (
                    <Button
                      variant="secondary"
                      onPress={() =>
                        void run(
                          () => controller.setLetterMailbox(latest.id, false),
                          '已从邮册取出。',
                          '邮册状态没有保存成功。',
                        )
                      }
                    >
                      取出这封信
                    </Button>
                  )}
                  {latest && latest.senderId === 'local-owner' && (
                    <Button
                      variant="quiet"
                      onPress={() =>
                        void run(
                          () =>
                            controller.setLetterExportPermissionRemote(latest.id, !latest.exportApprovedAt),
                          latest.exportApprovedAt ? '已取消收入成书的授权。' : '已允许这封信收入成书附录。',
                          '来信导出授权没有保存成功。',
                        )
                      }
                    >
                      {latest.exportApprovedAt ? '取消成书授权' : '允许收入成书'}
                    </Button>
                  )}
                </View>
              </View>
            );
          })
        ) : (
          <Hint>分享页开启接收来信后，通信会出现在这里。</Hint>
        )}
      </View>
    </View>
  );
}
