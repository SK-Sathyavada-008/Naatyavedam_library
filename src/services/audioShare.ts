import type { Song } from '../types';
import { getSongAudioBlob } from './db';
import { supabase, isSupabaseConfigured } from '../lib/supabase';

export interface ShareAudioResult {
  success: boolean;
  fallbackDownloaded?: boolean;
  needsUserGesture?: boolean;
  preparedFile?: File;
  shareTitle?: string;
  shareText?: string;
  convertedToWav?: boolean;
  error?: string;
}

const MAX_WEB_SHARE_WAV_BYTES = 38 * 1024 * 1024; // Keep comfortably under Chromium's 50MB share cap

/**
 * Ordered MIME type candidates per extension, prioritizing Chromium's Web Share API Level 2 allowlist
 * (third_party/blink/renderer/modules/webshare/FILE_TYPES.md).
 */
const EXTENSION_TO_MIME_CANDIDATES: Record<string, string[]> = {
  '.mp3': ['audio/mpeg', 'audio/mp3'],
  '.m4a': ['audio/x-m4a', 'audio/m4a', 'audio/mp4'],
  '.wav': ['audio/wav', 'audio/x-wav', 'audio/wave'],
  '.ogg': ['audio/ogg', 'application/ogg'],
  '.oga': ['audio/ogg', 'application/ogg'],
  '.opus': ['audio/ogg', 'audio/opus'],
  '.flac': ['audio/flac', 'audio/x-flac'],
  '.weba': ['audio/webm'],
  '.webm': ['audio/webm', 'video/webm'],
  '.aac': ['audio/aac', 'audio/x-aac', 'audio/mp4'],
  '.mp4': ['audio/mp4', 'video/mp4'],
  '.amr': ['audio/amr'],
  '.3gp': ['audio/3gpp'],
};

const MIME_TO_EXTENSION: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'application/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/webm': '.weba',
  'audio/aac': '.aac',
  'audio/x-aac': '.aac',
  'audio/amr': '.amr',
  'audio/3gpp': '.3gp',
};

/**
 * Infer canonical lowercase file extension from filename or MIME type.
 */
export function inferAudioExtension(filename?: string, mimeType?: string): string {
  if (filename) {
    const match = filename.trim().match(/(\.[a-zA-Z0-9]{2,5})$/);
    if (match) {
      return match[1].toLowerCase();
    }
  }
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && MIME_TO_EXTENSION[cleanMime]) {
    return MIME_TO_EXTENSION[cleanMime];
  }
  return '.mp3';
}

/**
 * Produce a clean, safe filename preserving a valid lowercase audio extension.
 */
export function normalizeShareFilename(
  originalFilename?: string,
  songTitle?: string,
  mimeType?: string
): string {
  const ext = inferAudioExtension(originalFilename, mimeType);
  const rawBase = originalFilename
    ? originalFilename.replace(/\.[^/.]+$/, '')
    : songTitle || 'kuchipudi_audio';

  const safeBase =
    rawBase
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim() || 'kuchipudi_audio';

  return `${safeBase}${ext}`;
}

/**
 * Build an ordered list of File candidates with normalized MIME types and container aliases
 * so Chromium's strict Web Share API allowlist accepts non-MP3 formats (e.g. .m4a with audio/x-m4a,
 * .opus as .ogg/audio/ogg, .wav with audio/wav, .flac with audio/flac).
 */
export function buildShareFileCandidates(blob: Blob, song: Pick<Song, 'title' | 'originalFilename' | 'fileType'>): File[] {
  const cleanFilename = normalizeShareFilename(
    song.originalFilename,
    song.title,
    song.fileType || blob.type
  );
  const ext = inferAudioExtension(cleanFilename, song.fileType || blob.type);
  const baseName = cleanFilename.slice(0, cleanFilename.length - ext.length);

  const mimeSet = new Set<string>();
  const addMime = (mime?: string) => {
    const clean = (mime || '').split(';')[0].trim().toLowerCase();
    if (clean && clean !== 'application/octet-stream') {
      mimeSet.add(clean);
    }
  };

  // Prioritize Chromium's Web Share canonical MIME types first
  const mappedMimes = EXTENSION_TO_MIME_CANDIDATES[ext] || [];
  for (const m of mappedMimes) {
    addMime(m);
  }
  addMime(song.fileType);
  addMime(blob.type);

  if (mimeSet.size === 0) {
    mimeSet.add('audio/mpeg');
  }

  const candidates: File[] = [];
  const seenKeys = new Set<string>();
  const pushCandidate = (name: string, type: string) => {
    const key = `${name}|${type}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      candidates.push(new File([blob], name, { type }));
    }
  };

  for (const mime of mimeSet) {
    pushCandidate(cleanFilename, mime);
  }

  // Container-compatible aliases when Android/Chrome blocks the extension directly:
  // - .opus files from WhatsApp are Ogg Opus streams; .ogg + audio/ogg is universally accepted
  // - .webm audio works via .weba + audio/webm
  // - .oga works via .ogg + audio/ogg
  // - .mp4 audio containers work as .m4a + audio/x-m4a
  if (ext === '.opus' || ext === '.oga') {
    pushCandidate(`${baseName}.ogg`, 'audio/ogg');
  } else if (ext === '.webm') {
    pushCandidate(`${baseName}.weba`, 'audio/webm');
  } else if (ext === '.mp4') {
    pushCandidate(`${baseName}.m4a`, 'audio/x-m4a');
  }

  return candidates;
}

/**
 * Trigger browser file download as fallback when native Web Share API with files is unavailable.
 */
export function downloadAudioBlobFallback(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Feature detection: Check whether the current browser supports sharing audio files via native share sheet.
 */
export function canShareAudioFile(file: File): boolean {
  if (typeof navigator === 'undefined' || !navigator.share || !navigator.canShare) {
    return false;
  }
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * Encode an AudioBuffer into a standard 16-bit PCM WAV Blob.
 */
function encodeAudioBufferToWavBlob(audioBuffer: AudioBuffer): Blob {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numSamples = audioBuffer.length;
  const dataSize = numSamples * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true); // Bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const clamped = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Convert any browser-playable audio format (such as .aac, .amr, .3gp) into a standard
 * audio/wav File so Android Chrome's Web Share API allows sharing it natively.
 */
async function transcodeAudioBlobToShareableWav(blob: Blob, baseName: string): Promise<File | null> {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  const audioCtx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    const duration = decoded.duration;

    // Pick sample rate & channels to guarantee output stays under Chromium's 50MB share cap
    let targetChannels = Math.min(2, decoded.numberOfChannels || 1);
    let targetSampleRate = decoded.sampleRate || 44100;

    const estimateBytes = (rate: number, ch: number) => Math.ceil(duration * rate * ch * 2) + 44;
    if (estimateBytes(targetSampleRate, targetChannels) > MAX_WEB_SHARE_WAV_BYTES) {
      targetChannels = 1;
    }
    if (estimateBytes(targetSampleRate, targetChannels) > MAX_WEB_SHARE_WAV_BYTES) {
      targetSampleRate = 22050;
    }
    if (estimateBytes(targetSampleRate, targetChannels) > MAX_WEB_SHARE_WAV_BYTES) {
      targetSampleRate = 16000;
    }

    let outputBuffer = decoded;
    if (
      typeof OfflineAudioContext !== 'undefined' &&
      (targetChannels !== decoded.numberOfChannels || targetSampleRate !== decoded.sampleRate)
    ) {
      const frameCount = Math.max(1, Math.ceil(duration * targetSampleRate));
      const offlineCtx = new OfflineAudioContext(targetChannels, frameCount, targetSampleRate);
      const source = offlineCtx.createBufferSource();
      source.buffer = decoded;
      source.connect(offlineCtx.destination);
      source.start(0);
      outputBuffer = await offlineCtx.startRendering();
    }

    const wavBlob = encodeAudioBufferToWavBlob(outputBuffer);
    return new File([wavBlob], `${baseName}.wav`, { type: 'audio/wav' });
  } catch (err) {
    console.warn('[AudioShare] Web Audio WAV conversion failed:', err);
    return null;
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

/**
 * Execute a prepared native Web Share call directly inside a user tap handler.
 */
export async function executePreparedShare(
  preparedFile: File,
  shareTitle: string,
  shareText: string
): Promise<ShareAudioResult> {
  try {
    await navigator.share({
      files: [preparedFile],
      title: shareTitle,
      text: shareText,
    });
    return { success: true };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { success: false, error: 'Share was dismissed.' };
    }
    if (err instanceof Error && err.name === 'NotAllowedError') {
      return {
        success: false,
        needsUserGesture: true,
        preparedFile,
        shareTitle,
        shareText,
      };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unable to share file.',
    };
  }
}

/**
 * Share song audio using native Android Share Sheet (Web Share API Level 2).
 * Shares the ACTUAL audio File attachment (not just a link) for any format:
 * 1. Normalizes MIME types & container aliases so Chromium allows .m4a, .wav, .ogg, .opus, .flac, .weba, .mp3.
 * 2. Converts unlisted formats (e.g. .aac, .amr, .3gp) to shareable .wav if the device supports file sharing.
 * 3. Handles transient user-activation expiration cleanly via a 1-tap retry prompt.
 * 4. Falls back to direct download only when file sharing is truly unsupported by the browser.
 */
export async function shareSongAudio(
  song: Song,
  providedBlob?: Blob | null
): Promise<ShareAudioResult> {
  try {
    // 1. Get binary audio blob (from IndexedDB or Supabase Storage)
    let audioBlob = providedBlob;
    if (!audioBlob) {
      audioBlob = await getSongAudioBlob(song.id);
    }

    if (!audioBlob && isSupabaseConfigured()) {
      let storagePath = song.storagePath;
      if (!storagePath) {
        const { data: fileRow } = await supabase
          .from('song_files')
          .select('storage_path')
          .eq('song_id', song.id)
          .maybeSingle();
        storagePath = fileRow?.storage_path;
      }

      if (storagePath) {
        const { data, error } = await supabase.storage
          .from('music-library')
          .download(storagePath);
        if (!error && data) {
          audioBlob = data;
        }
      }
    }

    if (!audioBlob) {
      return {
        success: false,
        error: `Audio file for "${song.title}" is not available locally. Please download it first before sharing.`,
      };
    }

    const cleanFilename = normalizeShareFilename(
      song.originalFilename,
      song.title,
      song.fileType || audioBlob.type
    );
    const shareText = `Kuchipudi Dance: ${song.title} (${song.category || 'Repertoire'})`;

    // 2. Try native candidates with normalized MIME types / aliases
    const candidates = buildShareFileCandidates(audioBlob, song);
    const shareableCandidates = candidates.filter((file) => canShareAudioFile(file));

    for (const candidate of shareableCandidates) {
      try {
        await navigator.share({
          files: [candidate],
          title: song.title,
          text: shareText,
        });
        return { success: true };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { success: false, error: 'Share was dismissed.' };
        }
        if (err instanceof Error && err.name === 'NotAllowedError') {
          return {
            success: false,
            needsUserGesture: true,
            preparedFile: candidate,
            shareTitle: song.title,
            shareText,
          };
        }
        console.warn(`[AudioShare] Candidate ${candidate.name} (${candidate.type}) rejected by share:`, err);
      }
    }

    // 3. If raw format (e.g. .aac, .amr, .3gp) is blocked by Chromium's Web Share allowlist,
    // verify whether this browser supports WAV file sharing and transcode in-memory.
    const wavProbe = new File([new Uint8Array(4)], 'probe.wav', { type: 'audio/wav' });
    if (canShareAudioFile(wavProbe)) {
      const baseName = cleanFilename.replace(/\.[^/.]+$/, '');
      const wavFile = await transcodeAudioBlobToShareableWav(audioBlob, baseName);
      if (wavFile && canShareAudioFile(wavFile)) {
        try {
          await navigator.share({
            files: [wavFile],
            title: song.title,
            text: shareText,
          });
          return { success: true, convertedToWav: true };
        } catch (err: unknown) {
          if (err instanceof Error && err.name === 'AbortError') {
            return { success: false, error: 'Share was dismissed.' };
          }
          if (err instanceof Error && err.name === 'NotAllowedError') {
            return {
              success: false,
              needsUserGesture: true,
              preparedFile: wavFile,
              shareTitle: song.title,
              shareText,
              convertedToWav: true,
            };
          }
          console.warn('[AudioShare] Converted WAV share failed:', err);
        }
      }
    }

    // 4. Download Fallback: Only when browser genuinely does not support file sharing
    downloadAudioBlobFallback(audioBlob, cleanFilename);
    return {
      success: true,
      fallbackDownloaded: true,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown share error';
    return { success: false, error: msg };
  }
}
