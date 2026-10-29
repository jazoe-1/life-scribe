import React, { useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import { localDate } from '@life/core';
import { downloadFile, printBook, isDesktop } from '@life/platform';
import type { BookController } from '@life/sync';
import { Button, Dialog, Field, Hint, usePalette } from '@life/ui';

export function ExportDialog({ controller, onClose }: { controller: BookController; onClose: () => void }) {
  const c = usePalette();
  const [month, setMonth] = useState('');
  const [includePhotos, setIncludePhotos] = useState(false);
  const [includeSources, setIncludeSources] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includePortraits, setIncludePortraits] = useState(true);
  const [includeIllustrations, setIncludeIllustrations] = useState(true);
  const [includeParallelVolume, setIncludeParallelVolume] = useState(false);
  const [includeLetters, setIncludeLetters] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const count = controller
    .snapshot()
    .pages.filter((page) => !month || page.date.startsWith(`${month}-`)).length;

  async function generate(format: 'epub' | 'pdf') {
    setBusy(true);
    setNotice('');
    const options = {
      month: month || undefined,
      includePhotos,
      includeSources,
      includeNotes,
      includePortraits,
      includeIllustrations,
      includeParallelVolume,
      includeLetters,
    };
    try {
      if (format === 'epub')
        await downloadFile(
          `life-scribe-${month || localDate()}.epub`,
          await controller.exportEpub(options),
          'application/epub+zip',
        );
      else await printBook(await controller.printHtml(options));
      setNotice(
        format === 'pdf' && isDesktop()
          ? '书稿窗口已打开。可使用“私书 → 打印当前书稿”或 Ctrl/Cmd+P 打印、存为 PDF。'
          : format === 'pdf' && Platform.OS === 'web'
            ? '打印稿已打开。可在打印窗口选择“另存为 PDF”；取消打印不会保存文件。'
            : '书稿已准备好，请选择保存位置。',
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setNotice(
        code === 'EXPORT_CANCELLED'
          ? '已取消导出。'
          : code === 'BOOK_EMPTY'
            ? '这段时间还没有书页，可以换个月份。'
            : code === 'BOOK_MONTH_INVALID'
              ? '请按 2026-10 这样的格式填写月份。'
              : code === 'BOOK_TOO_LARGE'
                ? '图片较多，请按月导出，或先关闭部分图片选项。'
                : code === 'BOOK_MEDIA_MISSING'
                  ? '图片未能完整读取，暂未导出。可以先导出文字，或检查本机备份。'
                  : '书稿尚未导出成功，请重试。',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="把私书带走" onClose={busy ? () => {} : onClose}>
      <Hint>
        按月编排目录。平行卷默认不导出，开启后会作为独立章节并始终标注“全部为虚构”。全部在本机制作。
      </Hint>
      <Field
        label="导出月份（留空为全部）"
        value={month}
        onChangeText={setMonth}
        placeholder="2026-10"
        maxLength={7}
        keyboardType="numbers-and-punctuation"
      />
      <Hint>当前选中 {count} 页。</Hint>
      {[
        { label: '包含原始照片', value: includePhotos, change: setIncludePhotos },
        { label: '包含已选用的显影插画', value: includeIllustrations, change: setIncludeIllustrations },
        { label: '附上原始依据摘录', value: includeSources, change: setIncludeSources },
        { label: '包含后补说明与距离理解', value: includeNotes, change: setIncludeNotes },
        { label: '包含月度双面小传', value: includePortraits, change: setIncludePortraits },
        { label: '包含平行卷（全部为虚构）', value: includeParallelVolume, change: setIncludeParallelVolume },
        { label: '附上人间来信（私密）', value: includeLetters, change: setIncludeLetters },
      ].map((option) => (
        <View
          key={option.label}
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}
        >
          <Text style={{ color: c.ink }}>{option.label}</Text>
          <Switch
            accessibilityLabel={option.label}
            value={option.value}
            onValueChange={option.change}
            disabled={busy}
            trackColor={{ true: c.green }}
          />
        </View>
      ))}
      <Hint>
        原始照片可能包含人物、位置和拍摄信息；依据摘录可能含有正文中未展示的原话。录音文件与旧版本请用“完整备份”带走。导出的文件由你自行保存。
      </Hint>
      {notice ? (
        <Text accessibilityRole="alert" style={{ color: c.ink, lineHeight: 23 }}>
          {notice}
        </Text>
      ) : null}
      <Button busy={busy} disabled={!count} onPress={() => void generate('epub')}>
        导出 EPUB
      </Button>
      <Button variant="secondary" disabled={busy || !count} onPress={() => void generate('pdf')}>
        {Platform.OS === 'web' ? '打印 / 存为 PDF' : '导出 PDF'}
      </Button>
    </Dialog>
  );
}
