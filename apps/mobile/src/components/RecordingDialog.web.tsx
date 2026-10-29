import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Mic } from 'lucide-react-native';
import { base64 } from '@scure/base';
import type { BookController } from '@life/sync';
import { Button, Dialog, Hint, serif, usePalette } from '@life/ui';

export function RecordingDialog({
  controller,
  onClose,
  onSaved,
}: {
  controller: BookController;
  onClose: () => void;
  onSaved: () => void;
}) {
  const c = usePalette();
  const session = useRef<string | undefined>(undefined);
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const stream = useRef<MediaStream | undefined>(undefined);
  const started = useRef(0);
  const elapsed = useRef(0);
  const chunks = useRef<{ blob: Blob; index: number; durationMs: number; saved: boolean }[]>([]);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const completion = useRef<Promise<void>>(Promise.resolve());
  const interrupted = useRef(false);
  const discarded = useRef(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const limit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [phase, setPhase] = useState<'idle' | 'recording' | 'pending'>('idle');
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const report = (message: string) => {
    if (mounted.current) setError(message);
  };

  async function flush() {
    if (!session.current || discarded.current) return;
    for (const chunk of chunks.current) {
      if (chunk.saved || discarded.current) continue;
      const encoded = base64.encode(new Uint8Array(await chunk.blob.arrayBuffer()));
      if (discarded.current) return;
      await controller.appendCaptureChunk(session.current, chunk.index, encoded, chunk.durationMs);
      chunk.saved = true;
    }
  }
  const stop = () => {
    if (recorder.current?.state === 'recording') {
      elapsed.current = Math.max(1, Math.round(performance.now() - started.current));
      recorder.current.stop();
    }
    return completion.current;
  };
  useEffect(() => {
    mounted.current = true;
    const timer = setInterval(() => {
      if (recorder.current?.state === 'recording')
        setDuration(Math.round(performance.now() - started.current));
    }, 200);
    const hide = () => {
      if (document.hidden && recorder.current?.state === 'recording') {
        interrupted.current = true;
        void stop();
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      clearTimeout(limit.current);
      document.removeEventListener('visibilitychange', hide);
      if (recorder.current?.state === 'recording') {
        interrupted.current = true;
        void stop();
      }
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const instance = new MediaRecorder(
        stream.current,
        preferred ? { mimeType: preferred, audioBitsPerSecond: 128000 } : {},
      );
      const mimeType = instance.mimeType.startsWith('audio/mp4') ? 'audio/mp4' : 'audio/webm';
      session.current = await controller.beginCapture({
        type: 'voice',
        mimeType,
        originalName: 'voice-note',
      });
      recorder.current = instance;
      chunks.current = [];
      discarded.current = false;
      interrupted.current = false;
      let complete!: () => void;
      completion.current = new Promise<void>((resolve) => {
        complete = resolve;
      });
      instance.ondataavailable = (event) => {
        if (!event.data.size || discarded.current) return;
        chunks.current.push({
          blob: event.data,
          index: chunks.current.length,
          durationMs: Math.max(1, Math.round(performance.now() - started.current)),
          saved: false,
        });
        writes.current = writes.current.catch(() => {}).then(flush);
        void writes.current.catch(() => {
          report('录音暂未保存成功，已停止采集。可重试保存或放弃。');
          interrupted.current = true;
          void stop();
        });
      };
      instance.onerror = () => {
        interrupted.current = true;
        report('录音被中断，已保存的部分仍保留。');
        void stop();
      };
      instance.onstop = () => {
        clearTimeout(limit.current);
        stream.current?.getTracks().forEach((track) => track.stop());
        void (async () => {
          try {
            await writes.current;
            if (!discarded.current)
              await controller.finishCapture(
                session.current!,
                elapsed.current || Math.max(1, Math.round(performance.now() - started.current)),
                interrupted.current,
              );
          } catch {
            report('录音尚未全部保存，可重试保存。');
          } finally {
            if (mounted.current && !discarded.current) {
              setPhase('pending');
              setDuration(elapsed.current);
            }
            complete();
          }
        })();
      };
      started.current = performance.now();
      elapsed.current = 0;
      instance.start(2000);
      setPhase('recording');
      limit.current = setTimeout(() => {
        void stop();
      }, 300000);
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      if (session.current) await controller.discardCapture(session.current).catch(() => {});
      report('暂时无法开始录音，请检查麦克风权限与本机存储。');
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (inFlight.current || !session.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await stop();
      await flush();
      await controller.finishCapture(session.current, elapsed.current || duration || 1, interrupted.current);
      await controller.promoteCapture(session.current);
      if (mounted.current) onSaved();
    } catch {
      report('录音尚未收好，已保存的部分仍在本机，可以重试保存。');
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function discard() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    discarded.current = true;
    try {
      await stop();
      await writes.current.catch(() => {});
      if (session.current) await controller.discardCapture(session.current);
      onClose();
    } catch {
      report('暂时没能移除录音，请重试。');
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <Dialog
      title="说给以后的自己"
      onClose={busy || phase !== 'idle' ? () => report('原声尚未收好，请先保存或放弃录音。') : onClose}
    >
      <View style={{ alignItems: 'center', padding: 25, gap: 18 }}>
        <Mic color={phase === 'recording' ? c.red : c.green} size={40} />
        <Text style={{ fontSize: 32, color: c.ink, fontFamily: serif }}>
          {Math.floor(duration / 60000)
            .toString()
            .padStart(2, '0')}
          :
          {Math.floor((duration / 1000) % 60)
            .toString()
            .padStart(2, '0')}
        </Text>
        <Hint>
          {phase === 'recording'
            ? '正在记录。说完就可以收好。'
            : phase === 'pending'
              ? '原声已停止，等待保存。'
              : '不必想好要说什么。'}
        </Hint>
      </View>
      {error ? <Hint>{error}</Hint> : null}
      <Button busy={busy} onPress={() => void (phase === 'idle' ? start() : save())}>
        {phase === 'recording'
          ? '结束并保存'
          : phase === 'pending'
            ? error
              ? '重试保存录音'
              : '收好这段录音'
            : '开始录音'}
      </Button>
      {phase !== 'idle' && (
        <Button variant="danger" disabled={busy} onPress={() => void discard()}>
          放弃录音并关闭
        </Button>
      )}
      <Hint>
        最长 5
        分钟。录音会持续保存到本机；切到后台会停止，回到应用后再收好。系统突然退出时，最后尚未保存的部分可能缺失。
      </Hint>
    </Dialog>
  );
}
