export type PrivateAudioStatus = {
  playing: boolean;
  isLoaded: boolean;
  didJustFinish: boolean;
  error: string | null;
};
export type PrivateAudioPlayer = {
  replace(source: { uri: string }): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): Promise<void>;
};
