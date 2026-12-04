import { useState, useCallback } from 'react';
import type { Song } from '../types';
import {
  shareSongAudio,
  executePreparedShare,
  downloadAudioBlobFallback,
} from '../services/audioShare';

export interface PendingPreparedShare {
  songTitle: string;
  preparedFile: File;
  shareTitle: string;
  shareText: string;
  convertedToWav?: boolean;
}

/**
 * Shared audio-sharing hook that handles preparation loading state,
 * transient user-gesture recovery on mobile, and clean error reporting.
 */
export function useAudioShare() {
  const [isPreparingShare, setIsPreparingShare] = useState(false);
  const [preparingSongTitle, setPreparingSongTitle] = useState<string | null>(null);
  const [pendingShare, setPendingShare] = useState<PendingPreparedShare | null>(null);

  const triggerShare = useCallback(async (song: Song) => {
    setIsPreparingShare(true);
    setPreparingSongTitle(song.title);
    try {
      const res = await shareSongAudio(song);

      if (res.needsUserGesture && res.preparedFile) {
        setPendingShare({
          songTitle: song.title,
          preparedFile: res.preparedFile,
          shareTitle: res.shareTitle || song.title,
          shareText: res.shareText || `Kuchipudi Dance: ${song.title}`,
          convertedToWav: res.convertedToWav,
        });
        return;
      }

      if (res.fallbackDownloaded) {
        alert(
          `Direct file sharing is not supported by your current browser. We downloaded "${song.title}" to your device instead so you can send it via WhatsApp or Files.`
        );
      } else if (!res.success && res.error && res.error !== 'Share was dismissed.') {
        alert(res.error);
      }
    } finally {
      setIsPreparingShare(false);
      setPreparingSongTitle(null);
    }
  }, []);

  const confirmPreparedShare = useCallback(async () => {
    if (!pendingShare) return;
    const current = pendingShare;
    const res = await executePreparedShare(
      current.preparedFile,
      current.shareTitle,
      current.shareText
    );
    if (res.success || res.error === 'Share was dismissed.') {
      setPendingShare(null);
    } else if (res.error) {
      alert(res.error);
    }
  }, [pendingShare]);

  const downloadPreparedShare = useCallback(() => {
    if (!pendingShare) return;
    downloadAudioBlobFallback(pendingShare.preparedFile, pendingShare.preparedFile.name);
    setPendingShare(null);
  }, [pendingShare]);

  const cancelPendingShare = useCallback(() => {
    setPendingShare(null);
  }, []);

  return {
    isPreparingShare,
    preparingSongTitle,
    pendingShare,
    triggerShare,
    confirmPreparedShare,
    downloadPreparedShare,
    cancelPendingShare,
  };
}
