import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type {
  Song,
  UserProfile,
  PendingOperation,
  DownloadBatchProgress,
  SyncState,
} from '../types';
import {
  db,
  getSongAudioBlob,
  saveSongWithBlob,
  getPendingOperations,
  deletePendingOperation,
  savePendingOperation,
  updateDownloadProgress,
  getAppSetting,
  setAppSetting,
} from './db';
import {
  uploadSongToCloud,
  cloudRenameSong,
  cloudSoftDeleteSong,
  cloudRestoreSong,
  syncFavoriteToCloud,
} from './cloudLibrary';
import { isValidUUID, getUploadPendingOpId } from '../utils';
import {
  computePendingSyncCount,
  createUserSyncMutex,
  groupAndDeduplicateUploadOps,
} from './uploadHelpers';

const STORAGE_BUCKET = 'music-library';
const CHECKPOINT_SETTING_KEY = 'lastSyncCheckpoint';

type SyncListener = (state: SyncState) => void;
const listeners: Set<SyncListener> = new Set();

let currentSyncState: SyncState = {
  isSyncing: false,
  pendingCount: 0,
  lastSyncTime: null,
  error: null,
};

function updateSyncState(partial: Partial<SyncState>) {
  currentSyncState = { ...currentSyncState, ...partial };
  for (const listener of listeners) {
    try {
      listener(currentSyncState);
    } catch (e) {
      console.error('[SyncManager] Listener error:', e);
    }
  }
}

export function subscribeToSyncState(listener: SyncListener): () => void {
  listeners.add(listener);
  listener(currentSyncState);
  return () => {
    listeners.delete(listener);
  };
}

export function getSyncState(): SyncState {
  return currentSyncState;
}

/**
 * Count all pending sync work without double-counting:
 * - all non-UPLOAD pending operations
 * - unique songIds across UPLOAD pending ops and active local_only / pending_upload songs with local audio
 */
export async function getPendingSyncCount(): Promise<number> {
  const [operations, localSongs] = await Promise.all([
    getPendingOperations(),
    db.songs.toArray(),
  ]);
  return computePendingSyncCount(operations, localSongs);
}

/**
 * Recalculate pending sync count and publish it to subscribers.
 */
export async function refreshPendingSyncCount(): Promise<number> {
  const count = await getPendingSyncCount();
  updateSyncState({ pendingCount: count });
  return count;
}

/**
 * Queue an operation locally when offline or before syncing.
 */
export async function queueOfflineOperation(
  type: PendingOperation['type'],
  songId: string,
  payload: Record<string, unknown>
): Promise<PendingOperation> {
  // Use deterministic IDs for UPLOAD, FAVORITE, and PERMANENT_DELETE so retries stay deduplicated
  const deterministicId =
    type === 'UPLOAD'
      ? getUploadPendingOpId(songId)
      : type === 'FAVORITE' || type === 'PERMANENT_DELETE'
        ? `op_${type.toLowerCase()}_${songId}`
        : `op_${type.toLowerCase()}_${songId}_${Date.now()}`;

  const existing =
    type === 'UPLOAD' ? await db.pendingOperations.get(deterministicId) : undefined;

  const op: PendingOperation = {
    id: deterministicId,
    type,
    songId,
    payload: existing ? { ...existing.payload, ...payload } : payload,
    createdAt: existing?.createdAt || new Date().toISOString(),
    lastAttempt: existing?.lastAttempt,
    status: existing?.status === 'processing' ? 'processing' : 'pending',
    retryCount: existing?.retryCount ?? 0,
    error: existing?.error,
  };

  await savePendingOperation(op);
  const count = await getPendingSyncCount();
  updateSyncState({ pendingCount: count });
  return op;
}

/**
 * Process all pending uploads in IndexedDB, reconciling any stranded local_only / pending_upload songs
 * and deduplicating legacy op_upload_* entries by songId.
 */
export async function drainUploadQueue(user: UserProfile): Promise<number> {
  // 1. Reconcile stranded active songs with local audio blobs that lack an UPLOAD pending op
  let operations = await getPendingOperations();
  const existingUploadSongIds = new Set(
    operations.filter((op) => op.type === 'UPLOAD').map((op) => op.songId)
  );

  const localSongs = await db.songs.toArray();
  for (const song of localSongs) {
    if (
      !song.isDeleted &&
      (song.syncStatus === 'local_only' || song.syncStatus === 'pending_upload') &&
      !existingUploadSongIds.has(song.id)
    ) {
      const audioBlob = await getSongAudioBlob(song.id);
      if (!audioBlob) {
        // Align stale isLocalAvailable flag so ghost tracks stop inflating pending counters
        if (song.isLocalAvailable) {
          await db.songs.update(song.id, { isLocalAvailable: false });
        }
        continue;
      }

      // Avoid duplicating already-seeded/already-uploaded cloud songs (e.g. pre-bundled Aalokaye)
      if (song.syncStatus === 'local_only' && isSupabaseConfigured() && isValidUUID(song.id)) {
        try {
          const { data: existingCloudSong } = await supabase
            .from('songs')
            .select('id, song_files(storage_path, bucket_id)')
            .eq('id', song.id)
            .maybeSingle();

          if (existingCloudSong) {
            const files = existingCloudSong.song_files as
              | { storage_path: string; bucket_id: string }[]
              | undefined;
            const primaryFile = Array.isArray(files) && files.length > 0 ? files[0] : null;
            if (primaryFile?.storage_path) {
              await db.songs.update(song.id, {
                syncStatus: 'synced',
                isLocalAvailable: true,
                storagePath: primaryFile.storage_path,
                bucketId: primaryFile.bucket_id || STORAGE_BUCKET,
              });
              continue;
            }
          }
        } catch (checkErr) {
          console.warn('[SyncManager] Cloud existence check warning:', checkErr);
        }
      }

      await savePendingOperation({
        id: getUploadPendingOpId(song.id),
        type: 'UPLOAD',
        songId: song.id,
        payload: {
          songId: song.id,
          title: song.title,
          originalFilename: song.originalFilename,
        },
        createdAt: new Date().toISOString(),
        status: 'pending',
        retryCount: 0,
      });
      await db.songs.update(song.id, {
        syncStatus: 'pending_upload',
        isLocalAvailable: true,
      });
      existingUploadSongIds.add(song.id);
    }
  }

  // 2. Group and deduplicate UPLOAD pending ops by songId (preserving max retryCount)
  operations = await getPendingOperations();
  const uploadGroups = groupAndDeduplicateUploadOps(operations, getUploadPendingOpId);

  let successfulUploads = 0;

  for (const { songId, deterministicId, primaryOp, duplicateOps, maxRetryCount } of uploadGroups) {
    try {
      const song = await db.songs.get(songId);
      if (!song) {
        // Song no longer exists locally — remove all UPLOAD ops for this songId
        await deletePendingOperation(primaryOp.id);
        for (const dup of duplicateOps) {
          await deletePendingOperation(dup.id);
        }
        continue;
      }

      const audioBlob = await getSongAudioBlob(songId);
      if (!audioBlob) {
        await db.songs.update(songId, { isLocalAvailable: false });
        for (const dup of duplicateOps) {
          await deletePendingOperation(dup.id);
        }
        await savePendingOperation({
          ...primaryOp,
          id: deterministicId,
          status: 'failed',
          retryCount: maxRetryCount,
          lastAttempt: new Date().toISOString(),
          error: 'Local audio file missing for upload',
          payload: {
            ...primaryOp.payload,
            error: 'Local audio file missing for upload',
          },
        });
        continue;
      }

      // Remove duplicate legacy ops before invoking uploadSongToCloud
      for (const dup of duplicateOps) {
        await deletePendingOperation(dup.id);
      }

      // Carry over maxRetryCount into deterministic op before uploading
      if (primaryOp.id !== deterministicId || (primaryOp.retryCount || 0) < maxRetryCount) {
        await savePendingOperation({
          ...primaryOp,
          id: deterministicId,
          retryCount: maxRetryCount,
          status: 'processing',
          lastAttempt: new Date().toISOString(),
        });
      }

      const result = await uploadSongToCloud(song, audioBlob, user);
      if (result.success) {
        await deletePendingOperation(primaryOp.id);
        for (const dup of duplicateOps) {
          await deletePendingOperation(dup.id);
        }
        await deletePendingOperation(deterministicId);
        successfulUploads++;
      }
      // On failure, uploadSongToCloud already persisted status: 'failed', incremented retryCount, and error
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown upload error';
      const latest = await db.pendingOperations.get(deterministicId);
      if (!latest || latest.status !== 'failed') {
        await savePendingOperation({
          ...(latest || primaryOp),
          id: deterministicId,
          status: 'failed',
          lastAttempt: new Date().toISOString(),
          retryCount: Math.max((latest || primaryOp).retryCount || 0, maxRetryCount) + 1,
          error: msg,
        });
      }
    }
  }

  const remaining = await getPendingSyncCount();
  updateSyncState({ pendingCount: remaining });
  return successfulUploads;
}

/**
 * Process pending offline mutations (rename, soft-delete, restore, favorites).
 */
export async function drainMutationQueue(user: UserProfile): Promise<number> {
  const operations = await getPendingOperations();
  const mutationOps = operations.filter((op) => op.type !== 'UPLOAD');
  let successfulMutations = 0;

  for (const op of mutationOps) {
    try {
      let success = false;

      switch (op.type) {
        case 'RENAME': {
          const newTitle = String(op.payload.newTitle || '');
          if (newTitle) {
            success = await cloudRenameSong(op.songId, newTitle, user);
          } else {
            success = true; // Drop invalid rename
          }
          break;
        }

        case 'DELETE': {
          success = await cloudSoftDeleteSong(op.songId, user);
          break;
        }

        case 'RESTORE': {
          success = await cloudRestoreSong(op.songId, user);
          break;
        }

        case 'FAVORITE': {
          const shouldFavorite = Boolean(op.payload.isFavorite);
          const favRes = await syncFavoriteToCloud(op.songId, shouldFavorite, user);
          success = favRes.synced || !isValidUUID(op.songId);
          break;
        }

        case 'PERMANENT_DELETE': {
          const storagePaths = Array.isArray(op.payload.storagePaths)
            ? (op.payload.storagePaths as string[])
            : [];
          const bucketId = String(op.payload.bucketId || STORAGE_BUCKET);

          let allClean = true;
          if (isValidUUID(op.songId)) {
            const { data: rpcRes, error: rpcErr } = await supabase.rpc('permanently_delete_song', {
              p_song_id: op.songId,
            });
            if (rpcErr) {
              await supabase.from('user_favorites').delete().eq('song_id', op.songId);
              await supabase.from('song_files').delete().eq('song_id', op.songId);
              await supabase.from('songs').delete().eq('id', op.songId);
            } else if (rpcRes?.success === false) {
              // Blocked by an active program — drop stale pending purge cleanly
              allClean = true;
            }
          }

          if (storagePaths.length > 0) {
            const { error: rmErr } = await supabase.storage.from(bucketId).remove(storagePaths);
            if (rmErr) {
              allClean = false;
            }
          }
          success = allClean;
          break;
        }

        default:
          success = true;
      }

      if (success) {
        await deletePendingOperation(op.id);
        successfulMutations++;
      } else {
        await savePendingOperation({
          ...op,
          status: 'failed',
          retryCount: (op.retryCount || 0) + 1,
        });
      }
    } catch (err) {
      console.warn(`[SyncManager] Mutation ${op.type} failed:`, err);
    }
  }

  const remaining = await getPendingSyncCount();
  updateSyncState({ pendingCount: remaining });
  return successfulMutations;
}

/**
 * Incremental synchronization:
 * Fetches only songs modified or added since lastSyncCheckpoint.
 * Server-authoritative timestamps resolve conflicts.
 * Never deletes or overwrites existing local audio files.
 */
export async function performIncrementalSync(user: UserProfile): Promise<number> {
  if (!isSupabaseConfigured() || user.status !== 'APPROVED') {
    return 0;
  }

  const lastCheckpoint = await getAppSetting<string | null>(CHECKPOINT_SETTING_KEY, null);

  let query = supabase
    .from('songs')
    .select('*, song_files(storage_path, bucket_id)')
    .order('updated_at', { ascending: true });

  if (lastCheckpoint) {
    query = query.gt('updated_at', lastCheckpoint);
  }

  const { data: modifiedSongs, error } = await query;
  if (error || !modifiedSongs) {
    throw new Error(error?.message || 'Failed to query incremental songs');
  }

  // Fetch user favorites to restore account favorites on new device
  const { data: userFavRows, error: favError } = await supabase
    .from('user_favorites')
    .select('song_id')
    .eq('user_id', user.id);

  const favFetchSucceeded = !favError && Array.isArray(userFavRows);
  const favoriteSongIds = new Set((userFavRows || []).map((r) => r.song_id));

  let changesApplied = 0;
  let latestTimestamp = lastCheckpoint || '';

  for (const cs of modifiedSongs) {
    if (cs.updated_at > latestTimestamp) {
      latestTimestamp = cs.updated_at;
    }

    const localSong = await db.songs.get(cs.id);
    const hasAudioBlob = Boolean(await getSongAudioBlob(cs.id));

    const files = cs.song_files as { storage_path: string; bucket_id: string }[] | undefined;
    const primaryFile = Array.isArray(files) && files.length > 0 ? files[0] : null;

    const isFav = favFetchSucceeded
      ? favoriteSongIds.has(cs.id)
      : localSong
        ? Boolean(localSong.isFavorite)
        : false;

    if (localSong) {
      // Conflict Resolution:
      // Compare server updated_at vs local updatedAt
      // Server timestamp is authoritative, but NEVER delete local audio blob!
      const serverUpdated = new Date(cs.updated_at).getTime();
      const localUpdated = new Date(localSong.updatedAt).getTime();

      if (serverUpdated >= localUpdated || !localSong.updatedAt) {
        await db.songs.update(cs.id, {
          title: cs.title,
          originalFilename: cs.original_filename,
          category: cs.category || 'Other',
          ragam: cs.ragam || undefined,
          talam: cs.talam || undefined,
          composer: cs.composer || undefined,
          duration: cs.duration !== null ? Number(cs.duration) : null,
          isFavorite: isFav,
          isDeleted: Boolean(cs.is_deleted),
          deletedAt: cs.deleted_at || undefined,
          deletedBy: cs.deleted_by || undefined,
          storagePath: primaryFile?.storage_path || localSong.storagePath,
          bucketId: primaryFile?.bucket_id || localSong.bucketId || STORAGE_BUCKET,
          updatedAt: cs.updated_at,
          // PRESERVE local audio availability
          isLocalAvailable: hasAudioBlob,
          syncStatus: 'synced',
        });
        changesApplied++;
      }
    } else {
      // New remote song added by another student/teacher
      const newSong: Song = {
        id: cs.id,
        title: cs.title,
        originalFilename: cs.original_filename,
        fileType: cs.file_type,
        fileSize: Number(cs.file_size) || 0,
        duration: cs.duration !== null ? Number(cs.duration) : null,
        createdAt: cs.created_at,
        updatedAt: cs.updated_at,
        isFavorite: isFav,
        isLocalAvailable: hasAudioBlob, // false on fresh device
        syncStatus: 'synced',
        ragam: cs.ragam || undefined,
        talam: cs.talam || undefined,
        composer: cs.composer || undefined,
        category: cs.category || 'Other',
        isDeleted: Boolean(cs.is_deleted),
        deletedAt: cs.deleted_at || undefined,
        deletedBy: cs.deleted_by || undefined,
        storagePath: primaryFile?.storage_path,
        bucketId: primaryFile?.bucket_id || STORAGE_BUCKET,
        uploadedBy: cs.uploaded_by,
        uploadedByName: cs.uploaded_by_name,
      };

      await db.songs.put(newSong);
      changesApplied++;
    }
    if (isFav) {
      await db.favorites.put({ id: cs.id, songId: cs.id, createdAt: cs.created_at });
    } else {
      await db.favorites.delete(cs.id);
    }
  }

  // Reconcile per-user favorites across existing local songs (since favorites don't bump songs.updated_at)
  if (favFetchSucceeded) {
    const pendingFavOps = await db.pendingOperations.filter((op) => op.type === 'FAVORITE').toArray();
    const pendingFavSongIds = new Set(pendingFavOps.map((op) => op.songId));
    const allLocal = await db.songs.toArray();

    for (const ls of allLocal) {
      if (pendingFavSongIds.has(ls.id)) continue;
      const shouldFav = favoriteSongIds.has(ls.id);
      if (Boolean(ls.isFavorite) !== shouldFav) {
        await db.songs.update(ls.id, { isFavorite: shouldFav });
        if (shouldFav) {
          await db.favorites.put({ id: ls.id, songId: ls.id, createdAt: ls.createdAt });
        } else {
          await db.favorites.delete(ls.id);
        }
        changesApplied++;
      }
    }
  }

  // Update sync checkpoint
  if (latestTimestamp) {
    await setAppSetting(CHECKPOINT_SETTING_KEY, latestTimestamp);
  }

  return changesApplied;
}

export type SyncAllResult = {
  success: boolean;
  uploadedCount: number;
  mutationsCount: number;
  changesApplied: number;
  error?: string;
};

const runSyncForUser = createUserSyncMutex<SyncAllResult>();

/**
 * Full Sync Orchestrator:
 * 1. Drain pending upload queue (including stranded local songs).
 * 2. Drain pending mutations (renames, soft-deletions, restores).
 * 3. Perform incremental sync with Supabase.
 * Guarded by a user-keyed mutex so same-user calls share one run and
 * user-switch calls wait before running a fresh sync for the new user.
 */
export async function syncAll(user: UserProfile | null): Promise<SyncAllResult> {
  if (!user || user.status !== 'APPROVED' || !isSupabaseConfigured() || !navigator.onLine) {
    const count = await getPendingSyncCount();
    updateSyncState({ isSyncing: false, pendingCount: count });
    return {
      success: false,
      uploadedCount: 0,
      mutationsCount: 0,
      changesApplied: 0,
      error: 'Device is offline or user not approved',
    };
  }

  return runSyncForUser(user.id, async (): Promise<SyncAllResult> => {
    updateSyncState({ isSyncing: true, error: null });

    try {
      const uploadedCount = await drainUploadQueue(user);
      const mutationsCount = await drainMutationQueue(user);
      const changesApplied = await performIncrementalSync(user);

      const now = new Date().toISOString();
      const remaining = await getPendingSyncCount();

      updateSyncState({
        isSyncing: false,
        pendingCount: remaining,
        lastSyncTime: now,
        error: null,
      });

      return {
        success: true,
        uploadedCount,
        mutationsCount,
        changesApplied,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Sync failed';
      const remaining = await getPendingSyncCount();

      updateSyncState({
        isSyncing: false,
        pendingCount: remaining,
        error: errorMsg,
      });

      return {
        success: false,
        uploadedCount: 0,
        mutationsCount: 0,
        changesApplied: 0,
        error: errorMsg,
      };
    }
  });
}

/**
 * Download a single track from Supabase Storage and cache in IndexedDB.
 */
export async function downloadTrack(
  song: Song,
  user: UserProfile | null,
  onProgress?: (percent: number) => void
): Promise<{ success: boolean; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { success: false, error: 'Cloud sync is currently unavailable.' };
  }

  try {
    await updateDownloadProgress(song.id, 'downloading', 10);
    if (onProgress) onProgress(10);

    let storagePath = song.storagePath;
    if (!storagePath) {
      const { data: fileData, error: fileError } = await supabase
        .from('song_files')
        .select('storage_path')
        .eq('song_id', song.id)
        .maybeSingle();

      if (fileError || !fileData?.storage_path) {
        await updateDownloadProgress(song.id, 'failed', 0, 'Storage path not found');
        return { success: false, error: 'Storage path not found.' };
      }
      storagePath = fileData.storage_path;
    }

    if (!storagePath) {
      await updateDownloadProgress(song.id, 'failed', 0, 'Storage path missing');
      return { success: false, error: 'Storage path is missing.' };
    }

    if (onProgress) onProgress(40);

    // Download audio blob
    const { data: blob, error: downloadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(storagePath);

    if (downloadError || !blob) {
      const msg = downloadError?.message || 'Failed to download binary audio';
      await updateDownloadProgress(song.id, 'failed', 0, msg);
      return { success: false, error: msg };
    }

    if (onProgress) onProgress(80);

    // Save into IndexedDB audioBlobs and mark song available
    const updated: Song = {
      ...song,
      isLocalAvailable: true,
      storagePath,
      syncStatus: 'synced',
    };
    await saveSongWithBlob(updated, blob);

    await updateDownloadProgress(song.id, 'downloaded', 100);
    if (onProgress) onProgress(100);

    // Log activity
    if (user) {
      await supabase.from('activity_logs').insert({
        account_id: user.id,
        username: user.username,
        action_type: 'DOWNLOAD',
        song_id: song.id,
        song_title: song.title,
        details: { performed_by_name: user.fullName },
        timestamp: new Date().toISOString(),
      });
    }

    return { success: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Download failed';
    await updateDownloadProgress(song.id, 'failed', 0, msg);
    return { success: false, error: msg };
  }
}

/**
 * Bulk download multiple selected tracks.
 */
export async function downloadTracksBatch(
  songsToDownload: Song[],
  user: UserProfile | null,
  onBatchProgress?: (progress: DownloadBatchProgress) => void
): Promise<{ successful: number; failed: number }> {
  const total = songsToDownload.length;
  let successful = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const song = songsToDownload[i];
    if (onBatchProgress) {
      onBatchProgress({
        current: i + 1,
        total,
        currentSongTitle: song.title,
        percent: Math.round(((i) / total) * 100),
      });
    }

    const res = await downloadTrack(song, user);
    if (res.success) {
      successful++;
    } else {
      failed++;
    }

    if (onBatchProgress) {
      onBatchProgress({
        current: i + 1,
        total,
        currentSongTitle: song.title,
        percent: Math.round(((i + 1) / total) * 100),
      });
    }
  }

  return { successful, failed };
}

/**
 * Download entire repertoire for full offline capability.
 */
export async function downloadEntireRepertoire(
  allSongs: Song[],
  user: UserProfile | null,
  onBatchProgress?: (progress: DownloadBatchProgress) => void
): Promise<{ successful: number; failed: number }> {
  const undownloaded = allSongs.filter(
    (s) => !s.isDeleted && !s.isLocalAvailable && s.storagePath
  );
  return await downloadTracksBatch(undownloaded, user, onBatchProgress);
}
