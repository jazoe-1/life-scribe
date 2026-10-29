import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import type { PrivateAudioPlayer, PrivateAudioStatus } from './privateAudio.types';

export function usePrivateAudio(): { player: PrivateAudioPlayer; status: PrivateAudioStatus } {
  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  return { player, status };
}
