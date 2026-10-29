import React, { useEffect, useRef, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import { cleanupTemporaryMedia, readMedia } from '@life/platform';
import type { BookController } from '@life/sync';
import { Button, Dialog, Hint } from '@life/ui';

export function CameraDialog({
  controller,
  onClose,
  onSaved,
}: {
  controller: BookController;
  onClose: () => void;
  onSaved: () => void;
}) {
  const camera = useRef<CameraView>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const session = useRef<string | undefined>(undefined);
  const [permission, requestPermission] = useCameraPermissions();
  const [facing, setFacing] = useState<CameraType>('back');
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ uri: string }>();
  const [error, setError] = useState('');

  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', (state) => {
      setActive(state === 'active');
      setReady(false);
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, []);

  async function capture() {
    if (inFlight.current || (!pending && (!ready || !active))) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    let photo = pending;
    try {
      if (!photo) {
        session.current = await controller.beginCapture({
          type: 'photo',
          mimeType: 'image/jpeg',
          originalName: 'camera.jpg',
        });
        let picture;
        for (let attempt = 0; attempt < 20; attempt++) {
          try {
            picture = await camera.current?.takePictureAsync({ quality: 0.85, imageType: 'jpg' });
            break;
          } catch (error) {
            // On web Expo announces a stream before its first video frame is available.
            if (!(error instanceof Error) || !('code' in error) || error.code !== 'ERR_CAMERA_NOT_READY')
              throw error;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        if (!picture?.uri) throw new Error('CAMERA_UNAVAILABLE');
        photo = { uri: picture.uri };
        setPending(photo);
      }
      if (!session.current) throw new Error('CAPTURE_MISSING');
      await controller.setCaptureUri(session.current, photo.uri);
      const media = await readMedia(photo.uri);
      await controller.appendCaptureChunk(session.current, 0, media.base64);
      await controller.finishCapture(session.current);
      await controller.promoteCapture(session.current);
      try {
        await cleanupTemporaryMedia(photo.uri);
      } catch {
        /* The original is already committed to the encrypted vault. */
      }
      setPending(undefined);
      if (mounted.current) onSaved();
    } catch {
      if (!photo && session.current) {
        await controller.discardCapture(session.current).catch(() => {});
        session.current = undefined;
      }
      setError(
        photo ? '照片尚未收好。拍到的照片会留在这里，可以重试保存。' : '相机还没准备好，请稍候再拍一次。',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function discard() {
    if (inFlight.current) return;
    if (session.current) await controller.discardCapture(session.current);
    if (pending) await cleanupTemporaryMedia(pending.uri).catch(() => {});
    onClose();
  }

  return (
    <Dialog
      title="记下这一刻"
      onClose={() => {
        if (inFlight.current) return;
        if (pending) setError('照片还未保存。可以重试，也可以选择放弃这张照片。');
        else onClose();
      }}
    >
      {!permission?.granted ? (
        <>
          <Hint>打开相机后，按一次快门就会收进本机私书。</Hint>
          <Button
            onPress={() => {
              void (permission?.canAskAgain === false ? Linking.openSettings() : requestPermission()).catch(
                () => setError('相机未能打开，请检查权限，也可以从相册补记。'),
              );
            }}
          >
            {permission?.canAskAgain === false ? '前往设置开启相机' : '打开相机'}
          </Button>
        </>
      ) : pending ? (
        <Hint>照片已拍下，等待保存到本机。</Hint>
      ) : active ? (
        <View style={{ height: 300, borderRadius: 8, overflow: 'hidden' }}>
          <CameraView
            ref={camera}
            style={{ flex: 1 }}
            facing={facing}
            mode="picture"
            onCameraReady={() => setReady(true)}
            onMountError={() => {
              setReady(false);
              setError('暂时无法使用相机，请检查权限；也可以从相册补记。');
            }}
          />
        </View>
      ) : (
        <Hint>回到应用后继续拍照。</Hint>
      )}
      {error ? <Hint>{error}</Hint> : null}
      {permission?.granted && (
        <>
          <Button busy={busy} disabled={!pending && (!ready || !active)} onPress={() => void capture()}>
            {pending ? '重试保存照片' : '拍下并收好'}
          </Button>
          {pending ? (
            <Button variant="danger" disabled={busy} onPress={() => void discard()}>
              放弃这张照片
            </Button>
          ) : (
            <Button
              variant="quiet"
              disabled={busy || !active}
              onPress={() => {
                setReady(false);
                setFacing((value) => (value === 'back' ? 'front' : 'back'));
              }}
            >
              切换摄像头
            </Button>
          )}
        </>
      )}
      <Hint>照片先保存在本机，看图整理需要你另行授权。</Hint>
    </Dialog>
  );
}
