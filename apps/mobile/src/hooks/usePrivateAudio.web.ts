import { useEffect, useState } from 'react';
import type { PrivateAudioPlayer, PrivateAudioStatus } from './privateAudio.types';

const initial: PrivateAudioStatus = { playing: false, isLoaded: false, didJustFinish: false, error: null };
class LocalAudioPlayer implements PrivateAudioPlayer {
  private media: HTMLAudioElement | undefined;
  private attempt = 0;
  private wantsPlayback = false;
  private active = true;
  private state = { ...initial };
  constructor(private readonly notify: (status: PrivateAudioStatus) => void) {}
  activate() {
    this.active = true;
  }
  private update(value: Partial<PrivateAudioStatus>) {
    this.state = { ...this.state, ...value };
    if (this.active) this.notify(this.state);
  }
  private clear() {
    this.attempt++;
    this.wantsPlayback = false;
    const media = this.media;
    this.media = undefined;
    if (!media) return;
    media.onplay = media.onpause = media.onended = media.onloadeddata = media.onerror = null;
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
  replace(source: { uri: string }) {
    this.clear();
    this.update({ ...initial });
    if (!/^data:audio\/(?:mp4|m4a|x-m4a|webm|wav|mpeg);base64,[A-Za-z0-9+/]*={0,2}$/.test(source.uri)) {
      this.update({ error: '原声格式暂时无法读取。' });
      return;
    }
    const media = new Audio(source.uri);
    media.preload = 'auto';
    this.media = media;
    const current = () => this.active && this.media === media;
    media.onloadeddata = () => {
      if (current()) this.update({ isLoaded: true });
    };
    media.onplay = () => {
      if (current()) this.update({ playing: this.wantsPlayback && !media.paused, didJustFinish: false });
    };
    media.onpause = () => {
      if (current()) this.update({ playing: this.wantsPlayback && !media.paused });
    };
    media.onended = () => {
      if (current()) {
        this.wantsPlayback = false;
        this.update({ playing: false, didJustFinish: true });
      }
    };
    media.onerror = () => {
      if (current()) {
        this.wantsPlayback = false;
        this.update({ playing: false, isLoaded: false, error: '原声暂时无法播放，请保留原文件后再试。' });
      }
    };
  }
  play() {
    const media = this.media;
    if (!media || !this.active) return;
    const attempt = ++this.attempt;
    this.wantsPlayback = true;
    this.update({ playing: true, didJustFinish: false, error: null });
    const failed = () => {
      // A later pause, source replacement or unmount supersedes this play request.
      if (!this.active || this.media !== media || this.attempt !== attempt || !this.wantsPlayback) return;
      this.wantsPlayback = false;
      media.pause();
      this.update({ playing: false, error: '原声暂时无法播放，可重试。' });
    };
    try {
      if (media.ended) media.currentTime = 0;
      void media.play().catch(failed);
    } catch {
      failed();
    }
  }
  pause() {
    this.attempt++;
    this.wantsPlayback = false;
    this.media?.pause();
    this.update({ playing: false });
  }
  async seekTo(seconds: number) {
    try {
      if (this.media) this.media.currentTime = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    } catch {
      this.update({ error: '原声暂时无法定位，可重新播放。' });
    }
  }
  release() {
    this.active = false;
    this.clear();
  }
}
export function usePrivateAudio(): { player: PrivateAudioPlayer; status: PrivateAudioStatus } {
  const [status, setStatus] = useState<PrivateAudioStatus>({ ...initial });
  const [player] = useState(() => new LocalAudioPlayer(setStatus));
  useEffect(() => {
    player.activate();
    return () => player.release();
  }, [player]);
  return { player, status };
}
