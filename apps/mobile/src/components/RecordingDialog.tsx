import React, { useEffect, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { Mic } from 'lucide-react-native';
import {
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { cleanupTemporaryMedia, readMedia } from '@life/platform';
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
  const duration = useRef(0);
  const discarding = useRef(false);
  const session = useRef<string | undefined>(undefined);
  const staging = useRef<Promise<void> | undefined>(undefined);
  const interrupted = useRef(false);
  const [pending, setPending] = useState<{ uri: string; durationMs: number }>();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY, (status) => {
    if (status.isFinished && status.url && !discarding.current) {
      setPending({ uri: status.url, durationMs: Math.max(1, Math.round(duration.current)) });
      void stageStopped(status.url, Math.max(1, Math.round(duration.current))).catch(() =>
        setError('录音尚未写入完成，可重试保存。'),
      );
    }
    if (status.hasError) {
      interrupted.current = true;
      setError('录音被系统中断。若已留下原声，可重试保存；也可以先写下一句话。');
    }
  });
  const state = useAudioRecorderState(recorder);
  if (state.isRecording) duration.current = state.durationMillis;
  function recorderIsRecording(): boolean {
    try {
      return recorder.isRecording;
    } catch {
      // expo-audio can release its shared recorder object while React is
      // unmounting the dialog. Treat a released object as already stopped.
      return false;
    }
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const lastCheckpoint = useRef(0);
  useEffect(() => {
    if (session.current && state.isRecording && state.durationMillis - lastCheckpoint.current >= 5000) {
      lastCheckpoint.current = state.durationMillis;
      void controller.checkpointCapture(session.current, state.durationMillis).catch(() => {});
    }
  }, [state.durationMillis, state.isRecording, controller]);
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', (value) => {
      if (value === 'active' || !recorderIsRecording() || discarding.current) return;
      interrupted.current = true;
      const elapsed = Math.max(1, Math.round(recorder.getStatus().durationMillis));
      duration.current = elapsed;
      void recorder
        .stop()
        .then(async () => {
          if (!recorder.uri) return;
          setPending({ uri: recorder.uri, durationMs: elapsed });
          await stageStopped(recorder.uri, elapsed);
        })
        .catch(() => setError('录音因切到后台而停止，回到应用后可重试保存。'));
    });
    return () => {
      mounted.current = false;
      subscription.remove();
      if (session.current && !discarding.current && recorderIsRecording()) {
        interrupted.current = true;
        void controller
          .finishCapture(session.current, Math.max(1, Math.round(duration.current)), true)
          .catch(() => {});
      }
    };
  }, [controller, recorder]);
  async function stageStopped(uri: string, durationMs: number): Promise<void> {
    if (!session.current || discarding.current) return;
    if (!staging.current) {
      const id = session.current;
      staging.current = (async () => {
        await controller.setCaptureUri(id, uri);
        const media = await readMedia(uri);
        await controller.appendCaptureChunk(id, 0, media.base64, durationMs);
        await controller.finishCapture(id, durationMs, interrupted.current);
      })()
        .catch((error) => {
          staging.current = undefined;
          throw error;
        })
        .finally(async () => {
          await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
        });
    }
    await staging.current;
  }

  async function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error('PERMISSION');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      session.current = await controller.beginCapture({
        type: 'voice',
        mimeType: 'audio/mp4',
        originalName: 'voice-note',
        temporaryUri: recorder.uri ?? undefined,
      });
      duration.current = 0;
      interrupted.current = false;
      lastCheckpoint.current = 0;
      recorder.record({ forDuration: 300 });
    } catch {
      if (session.current) {
        await controller.discardCapture(session.current).catch(() => {});
        session.current = undefined;
      }
      setError('暂时无法使用麦克风，请检查权限；也可以先写下一句话。');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      let recording = pending;
      if (!recording) {
        const durationMs = Math.max(1, Math.round(recorder.getStatus().durationMillis));
        if (recorderIsRecording()) await recorder.stop();
        if (!recorder.uri) throw new Error('NO_RECORDING');
        recording = { uri: recorder.uri, durationMs };
        setPending(recording);
      }
      await stageStopped(recording.uri, recording.durationMs);
      if (!session.current) throw new Error('NO_CAPTURE');
      await controller.promoteCapture(session.current);
      try {
        await cleanupTemporaryMedia(recording.uri);
      } catch {
        /* The encrypted original is already durable. */
      }
      try {
        await setAudioModeAsync({ allowsRecording: false });
      } catch {
        /* Saving succeeded; playback mode cleanup must not create a duplicate recording. */
      }
      setPending(undefined);
      if (mounted.current) onSaved();
    } catch {
      setError('录音尚未保存成功。原声仍在这里，可以重试保存。');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function discard() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    discarding.current = true;
    try {
      if (recorderIsRecording()) await recorder.stop();
      await staging.current?.catch(() => {});
      if (session.current) await controller.discardCapture(session.current);
      const uri = pending?.uri ?? recorder.uri;
      if (uri) await cleanupTemporaryMedia(uri).catch(() => {});
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      onClose();
    } catch {
      setError('暂时没能结束录音，请重试。');
    } finally {
      discarding.current = false;
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="说给以后的自己"
      onClose={
        busy || state.isRecording || pending ? () => setError('原声尚未收好，请先结束或重试保存。') : onClose
      }
    >
      <View style={{ alignItems: 'center', padding: 25, gap: 18 }}>
        <Mic color={state.isRecording ? c.red : c.green} size={40} />
        <Text style={{ fontSize: 32, color: c.ink, fontFamily: serif }}>
          {Math.floor((pending?.durationMs ?? state.durationMillis) / 60000)
            .toString()
            .padStart(2, '0')}
          :
          {Math.floor(((pending?.durationMs ?? state.durationMillis) / 1000) % 60)
            .toString()
            .padStart(2, '0')}
        </Text>
        <Hint>
          {state.isRecording
            ? '正在记录。说完就可以收好。'
            : pending
              ? '原声还在，等待保存。'
              : '不必想好要说什么。'}
        </Hint>
      </View>
      {error ? <Hint>{error}</Hint> : null}
      <Button busy={busy} onPress={() => void (state.isRecording || pending ? save() : start())}>
        {state.isRecording ? '结束并保存' : pending ? (error ? '重试保存录音' : '收好这段录音') : '开始录音'}
      </Button>
      {(state.isRecording || pending) && (
        <Button variant="danger" disabled={busy} onPress={() => void discard()}>
          放弃录音并关闭
        </Button>
      )}
      <Hint>单段最长 5 分钟；切到后台会停止并保留待保存录音。原声先保存在本机，转写需要你另行开启。</Hint>
    </Dialog>
  );
}
