import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type { Song, UserProfile, ActivityLogEntry, PendingOperation } from '../types';
import { isValidUUID, generateUUID } from '../utils';
import {
  db,
  getSongAudioBlob,
  saveSongWithBlob,
  getLocalSongs,
  deleteLocalSong,
  checkLocalSongDeletionReferences,
} from './db';

const STORAGE_BUCKET = 'music-library';
const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB

/**
 * Sanitize filename for secure storage paths.
 */
function sanitizeFilename(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Generate a unique, non-overwriting storage path for an audio file.
 * Format: audio/{songId}/{timestamp}_{cleanFilename}
 */
export function generateAudioStoragePath(songId: string, filename: string): string {
  const timestamp = Date.now();
  const cleanName = sanitizeFilename(filename);
  return `audio/${songId}/${timestamp}_${cleanName}`;
}

/**
 * Get or initialize persistent Device ID for device records.
 */
export function getDeviceId(): string {
  let deviceId = localStorage.getItem('naatyavedam_device_id');
  if (!deviceId) {
    deviceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    localStorage.setItem('naatyavedam_device_id', deviceId);
  }
  return deviceId;
}

/**
 * Record current device activity to Supabase.
 */
export async function recordDeviceActivity(user: UserProfile | null): Promise<void> {
  if (!user || !isSupabaseConfigured()) return;

  try {
    const deviceId = getDeviceId();
    const userAgent = navigator.userAgent || 'Unknown Device';
    const isMobile = /Android|iPhone|iPad|iPod/i.test(userAgent);
    const deviceName = isMobile ? 'Mobile Device' : 'Desktop / Laptop';

    await supabase.rpc('record_device', {
      p_device_id: deviceId,
      p_device_name: deviceName,
      p_user_agent: userAgent,
    });
  } catch (err) {
    // Non-blocking device logging
    console.warn('[CloudLibrary] Could not record device activity:', err);
  }
}

/**
 * Upload a song and its audio blob to Supabase Storage and PostgreSQL.
 * Follows the 6-step lifecycle:
 * 1. Saved locally first (handled by caller).
 * 2. Create pending upload record.
 * 3. Upload audio to Supabase Storage.
 * 4. Save metadata in PostgreSQL.
 * 5. Mark local record as synchronized.
 * 6. Add activity log entry.
 *
 * If upload fails, preserves local copy and pending upload for retry.
 */
export async function uploadSongToCloud(
  song: Song,
  audioBlob: Blob,
  user: UserProfile
): Promise<{ success: boolean; storagePath?: string; error?: string }> {
  const pendingOpId = `upload_${song.id}`;

  // 1 & 2. Create pending upload record in IndexedDB
  const pendingOp: PendingOperation = {
    id: pendingOpId,
    type: 'UPLOAD',
    songId: song.id,
    payload: {
      songId: song.id,
      title: song.title,
      filename: song.originalFilename,
    },
    createdAt: new Date().toISOString(),
    status: 'processing',
    retryCount: 0,
  };
  await db.pendingOperations.put(pendingOp);

  // Validate configuration & user status
  if (!isSupabaseConfigured()) {
    const msg = 'Cloud sync is currently unavailable.';
    await db.pendingOperations.update(pendingOpId, { status: 'failed' });
    return { success: false, error: msg };
  }

  if (user.status !== 'APPROVED') {
    const msg = 'User account is not approved to upload songs.';
    await db.pendingOperations.update(pendingOpId, { status: 'failed' });
    return { success: false, error: msg };
  }

  if (audioBlob.size > MAX_FILE_SIZE) {
    const msg = `Audio file exceeds maximum size of 100MB (${(audioBlob.size / 1024 / 1024).toFixed(1)}MB).`;
    await db.pendingOperations.update(pendingOpId, { status: 'failed' });
    return { success: false, error: msg };
  }

  // Ensure song.id is a valid UUID for PostgreSQL
  let validSongId = song.id;
  if (!isValidUUID(validSongId)) {
    validSongId = generateUUID();
    const oldId = song.id;
    song.id = validSongId;
    // Migrate local db record
    try {
      await db.songs.delete(oldId);
      await db.songs.put({ ...song, id: validSongId });
      const b = await db.audioBlobs.get(oldId);
      if (b) {
        await db.audioBlobs.delete(oldId);
        await db.audioBlobs.put({ ...b, id: validSongId, songId: validSongId });
      }
    } catch (migErr) {
      console.warn('[CloudLibrary] Note: Local id migration warning:', migErr);
    }
  }

  const uploaderId = isValidUUID(user.id) ? user.id : null;
  const storagePath = generateAudioStoragePath(validSongId, song.originalFilename);

  try {
    // 3. Upload binary audio to Supabase Storage (private bucket, authenticated RLS)
    const { error: storageError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(storagePath, audioBlob, {
        contentType: song.fileType || 'audio/mpeg',
        upsert: false, // Prevent accidental overwrite
      });

    if (storageError) {
      throw new Error(`Storage upload failed: ${storageError.message}`);
    }

    // 4. Save song metadata in PostgreSQL `songs` table
    const { error: songError } = await supabase.from('songs').upsert(
      {
        id: validSongId,
        title: song.title,
        original_filename: song.originalFilename,
        file_type: song.fileType,
        file_size: song.fileSize,
        duration: song.duration,
        ragam: song.ragam || null,
        talam: song.talam || null,
        composer: song.composer || null,
        category: song.category || 'Other',
        notes: null,
        is_favorite: song.isFavorite || false,
        is_deleted: false,
        uploaded_by: uploaderId,
        uploaded_by_name: user.fullName || user.username,
        created_at: song.createdAt,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    );

    if (songError) {
      throw new Error(`Song metadata save failed: ${songError.message}`);
    }

    // Save song file metadata in `song_files` table
    const { error: fileError } = await supabase.from('song_files').upsert(
      {
        song_id: validSongId,
        bucket_id: STORAGE_BUCKET,
        storage_path: storagePath,
        file_name: song.originalFilename,
        mime_type: song.fileType,
        size_bytes: song.fileSize,
        duration_seconds: song.duration,
        uploaded_by: uploaderId,
        created_at: song.createdAt,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'storage_path' }
    );

    if (fileError) {
      console.warn('[CloudLibrary] Note: song_files insert warning:', fileError.message);
    }

    // 5. Mark local record as synchronized
    await db.songs.update(validSongId, {
      syncStatus: 'synced',
      isLocalAvailable: true,
      storagePath,
      bucketId: STORAGE_BUCKET,
      uploadedBy: uploaderId || undefined,
      uploadedByName: user.fullName,
    });

    // Remove pending operation on success
    await db.pendingOperations.delete(pendingOpId);

    // 6. Add activity log entry to Supabase
    if (uploaderId) {
      await supabase.from('activity_logs').insert({
        account_id: uploaderId,
        username: user.username,
        action_type: 'UPLOAD',
        song_id: validSongId,
        song_title: song.title,
        details: {
          performed_by_name: user.fullName,
          filename: song.originalFilename,
          category: song.category,
        },
        timestamp: new Date().toISOString(),
      });
    }

    return { success: true, storagePath };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown upload error';
    console.error('[CloudLibrary] Upload error:', errorMsg);

    // Keep local copy & update pending record with error for retry
    await db.pendingOperations.update(pendingOpId, {
      status: 'failed',
      retryCount: (pendingOp.retryCount || 0) + 1,
      payload: { ...pendingOp.payload, error: errorMsg },
    });

    await db.songs.update(song.id, {
      syncStatus: 'pending_upload',
    });

    return { success: false, error: errorMsg };
  }
}

/**
 * Retry an existing pending upload idempotently.
 */
export async function retryPendingUpload(
  pendingOpId: string,
  user: UserProfile
): Promise<{ success: boolean; error?: string }> {
  const pendingOp = await db.pendingOperations.get(pendingOpId);
  if (!pendingOp) {
    return { success: false, error: 'Pending operation not found.' };
  }

  const song = await db.songs.get(pendingOp.songId);
  if (!song) {
    await db.pendingOperations.delete(pendingOpId);
    return { success: false, error: 'Local song not found.' };
  }

  const blob = await getSongAudioBlob(song.id);
  if (!blob) {
    await db.pendingOperations.update(pendingOpId, {
      status: 'failed',
      payload: { ...pendingOp.payload, error: 'Local audio file missing for retry.' },
    });
    return { success: false, error: 'Local audio file is missing.' };
  }

  return await uploadSongToCloud(song, blob, user);
}

/**
 * Fetch all active songs from Supabase shared library, merging with local offline availability
 * and per-user favorites synchronization (preventing overwrites from stale song rows).
 */
export async function fetchSharedCloudLibrary(
  currentUser: UserProfile | null
): Promise<Song[]> {
  if (!isSupabaseConfigured()) {
    return await getLocalSongs('recent');
  }

  try {
    // Ensure a valid auth session exists before querying RLS-protected tables;
    // otherwise RLS returns [] and would overwrite offline local songs.
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) {
      return await getLocalSongs('recent');
    }

    const { data: cloudSongs, error } = await supabase
      .from('songs')
      .select('*, song_files(storage_path, bucket_id)')
      .eq('is_deleted', false)
      .order('created_at', { ascending: false });

    if (error) {
      console.warn('[CloudLibrary] Could not fetch cloud songs:', error.message);
      return await getLocalSongs('recent');
    }

    if (!cloudSongs) return await getLocalSongs('recent');

    // Fetch per-user favorites from cloud when available
    let cloudFavSet: Set<string> | null = null;
    if (currentUser && isValidUUID(currentUser.id)) {
      const { data: favRows, error: favError } = await supabase
        .from('user_favorites')
        .select('song_id')
        .eq('user_id', currentUser.id);
      if (!favError && Array.isArray(favRows)) {
        cloudFavSet = new Set(favRows.map((r) => r.song_id));
      }
    }

    // Preserve any pending offline FAVORITE toggles until drained
    const pendingOps = await db.pendingOperations.toArray();
    const pendingFavMap = new Map<string, boolean>();
    const pendingDeleteSet = new Set<string>();
    const pendingPermDeleteSet = new Set<string>();
    for (const op of pendingOps.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (op.type === 'FAVORITE') {
        pendingFavMap.set(op.songId, Boolean(op.payload.isFavorite));
      } else if (op.type === 'DELETE') {
        pendingDeleteSet.add(op.songId);
      } else if (op.type === 'RESTORE') {
        pendingDeleteSet.delete(op.songId);
      } else if (op.type === 'PERMANENT_DELETE') {
        pendingPermDeleteSet.add(op.songId);
      }
    }

    const localFavs = await db.favorites.toArray();
    const localFavSet = new Set(localFavs.map((f) => f.songId));
    const localAll = await db.songs.toArray();
    const localSongMap = new Map(localAll.map((s) => [s.id, s]));

    // Merge each cloud song with local IndexedDB state
    const mergedSongs: Song[] = [];
    const cloudSongIds = new Set<string>();

    for (const cs of cloudSongs) {
      if (pendingPermDeleteSet.has(cs.id)) {
        continue;
      }

      cloudSongIds.add(cs.id);
      const localBlob = await getSongAudioBlob(cs.id);
      const isLocalAvailable = Boolean(localBlob);
      const existingLocal = localSongMap.get(cs.id);

      const files = cs.song_files as { storage_path: string; bucket_id: string }[] | undefined;
      const primaryFile = Array.isArray(files) && files.length > 0 ? files[0] : null;

      let resolvedFavorite: boolean;
      if (pendingFavMap.has(cs.id)) {
        resolvedFavorite = pendingFavMap.get(cs.id)!;
      } else if (cloudFavSet !== null) {
        resolvedFavorite = cloudFavSet.has(cs.id);
      } else {
        resolvedFavorite = existingLocal ? Boolean(existingLocal.isFavorite) : localFavSet.has(cs.id);
      }

      const isLocallyDeleted = pendingDeleteSet.has(cs.id);

      const song: Song = {
        id: cs.id,
        title: cs.title,
        originalFilename: cs.original_filename,
        fileType: cs.file_type,
        fileSize: Number(cs.file_size) || 0,
        duration: cs.duration !== null ? Number(cs.duration) : null,
        createdAt: cs.created_at,
        updatedAt: cs.updated_at,
        isFavorite: resolvedFavorite,
        isLocalAvailable,
        syncStatus: 'synced',
        ragam: cs.ragam || undefined,
        talam: cs.talam || undefined,
        composer: cs.composer || undefined,
        category: cs.category || 'General',
        isDeleted: isLocallyDeleted,
        storagePath: primaryFile?.storage_path,
        bucketId: primaryFile?.bucket_id || STORAGE_BUCKET,
        uploadedBy: cs.uploaded_by,
        uploadedByName: cs.uploaded_by_name,
      };

      // Upsert into local IndexedDB for instant offline search & fast cache
      await db.songs.put(song);
      if (resolvedFavorite) {
        await db.favorites.put({ id: cs.id, songId: cs.id, createdAt: cs.created_at });
      } else {
        await db.favorites.delete(cs.id);
      }

      if (!isLocallyDeleted) {
        mergedSongs.push(song);
      }
    }

    // Preserve local-only / pending upload tracks not yet in cloud
    for (const localSong of localAll) {
      if (
        !localSong.isDeleted &&
        !cloudSongIds.has(localSong.id) &&
        !pendingPermDeleteSet.has(localSong.id) &&
        (localSong.syncStatus === 'local_only' || localSong.syncStatus === 'pending_upload')
      ) {
        mergedSongs.unshift(localSong);
      }
    }

    return mergedSongs;
  } catch (err) {
    console.error('[CloudLibrary] Error in fetchSharedCloudLibrary:', err);
    return await getLocalSongs('recent');
  }
}

/**
 * Persist a single favorite toggle to cloud (user_favorites), deduplicating any pending toggles.
 * Returns false if offline or cloud sync failed so caller can queue/retry cleanly.
 */
export async function syncFavoriteToCloud(
  songId: string,
  isFavorite: boolean,
  user: UserProfile | null
): Promise<{ synced: boolean; error?: string }> {
  if (!isSupabaseConfigured() || !navigator.onLine || !user || user.status !== 'APPROVED') {
    return { synced: false };
  }

  if (!isValidUUID(user.id) || !isValidUUID(songId)) {
    return { synced: false };
  }

  try {
    if (isFavorite) {
      const { error } = await supabase
        .from('user_favorites')
        .upsert({ user_id: user.id, song_id: songId }, { onConflict: 'user_id,song_id' });
      if (error) {
        console.warn('[Favorites] Cloud upsert failed:', error.message);
        return { synced: false, error: error.message };
      }
    } else {
      const { error } = await supabase
        .from('user_favorites')
        .delete()
        .eq('user_id', user.id)
        .eq('song_id', songId);
      if (error) {
        console.warn('[Favorites] Cloud delete failed:', error.message);
        return { synced: false, error: error.message };
      }
    }

    // Clear any stale pending FAVORITE ops for this song
    await db.pendingOperations
      .where('songId')
      .equals(songId)
      .filter((op) => op.type === 'FAVORITE')
      .delete();

    return { synced: true };
  } catch (err: unknown) {
    return {
      synced: false,
      error: err instanceof Error ? err.message : 'Favorite sync error',
    };
  }
}

/**
 * Check whether permanently deleting a song is blocked by active dance programs
 * or shares a cloud storage asset with another song/program-audio entry.
 */
export async function checkSongDeletionSafety(
  song: Song
): Promise<{
  canDelete: boolean;
  activePrograms: { id: string; title: string }[];
  sharesStorageAsset: boolean;
  storagePaths: string[];
}> {
  const localRefs = await checkLocalSongDeletionReferences(song.id, song.storagePath);
  const activeProgMap = new Map<string, { id: string; title: string }>();
  for (const p of localRefs.activePrograms) {
    activeProgMap.set(p.id, { id: p.id, title: p.title });
  }

  let sharesStorageAsset = localRefs.sharesLocalStoragePath;
  const pathSet = new Set<string>();
  if (song.storagePath) pathSet.add(song.storagePath);

  if (isSupabaseConfigured() && navigator.onLine && isValidUUID(song.id)) {
    try {
      // Check cloud program references
      const { data: cloudItems } = await supabase
        .from('program_items')
        .select('program_id, programs(id, title, is_deleted)')
        .eq('song_id', song.id);

      if (Array.isArray(cloudItems)) {
        for (const row of cloudItems) {
          const rawProg = (row as unknown as {
            programs?:
              | { id: string; title: string; is_deleted: boolean }
              | { id: string; title: string; is_deleted: boolean }[]
              | null;
          }).programs;
          const prog = Array.isArray(rawProg) ? rawProg[0] : rawProg;
          if (prog && !prog.is_deleted) {
            activeProgMap.set(prog.id, { id: prog.id, title: prog.title });
          }
        }
      }

      // Check cloud song_files paths for this song
      const { data: songFileRows } = await supabase
        .from('song_files')
        .select('storage_path')
        .eq('song_id', song.id);

      if (Array.isArray(songFileRows)) {
        for (const sf of songFileRows) {
          if (sf.storage_path) pathSet.add(sf.storage_path);
        }
      }

      // Verify none of those storage paths are used by other songs or program audio
      for (const path of pathSet) {
        const { count: otherSongRefs } = await supabase
          .from('song_files')
          .select('id', { count: 'exact', head: true })
          .eq('storage_path', path)
          .neq('song_id', song.id);

        const { count: progAudioRefs } = await supabase
          .from('program_audio')
          .select('id', { count: 'exact', head: true })
          .eq('storage_path', path)
          .eq('is_deleted', false);

        if ((otherSongRefs || 0) > 0 || (progAudioRefs || 0) > 0) {
          sharesStorageAsset = true;
        }
      }
    } catch (err) {
      console.warn('[CloudLibrary] Reference safety check warning:', err);
    }
  }

  const activePrograms = Array.from(activeProgMap.values());
  return {
    canDelete: activePrograms.length === 0,
    activePrograms,
    sharesStorageAsset,
    storagePaths: Array.from(pathSet),
  };
}

/**
 * Permanently delete a song from Recovery Bin (both Teacher and Approved Students).
 * - Blocks deletion if an active program still uses the song.
 * - Preserves shared storage objects if another song or program audio references them.
 * - Removes cloud storage object + database metadata + local cache atomically and queues retries on transient failures.
 */
export async function cloudPermanentlyDeleteSong(
  song: Song,
  user: UserProfile
): Promise<{
  success: boolean;
  blockedByPrograms?: { id: string; title: string }[];
  storageDeleted?: boolean;
  storagePreservedShared?: boolean;
  error?: string;
}> {
  if (!user || user.status !== 'APPROVED') {
    return {
      success: false,
      error: 'Only approved school members can permanently delete songs.',
    };
  }

  const safety = await checkSongDeletionSafety(song);
  if (!safety.canDelete) {
    const names = safety.activePrograms.map((p) => p.title).join(', ');
    return {
      success: false,
      blockedByPrograms: safety.activePrograms,
      error: `Cannot permanently delete "${song.title}" because it is currently used in: ${names}. Remove it from those program(s) first.`,
    };
  }

  const bucketId = song.bucketId || STORAGE_BUCKET;
  let storageDeleted = false;
  let storageDeleteFailed = false;
  let storagePathsToRemove = safety.sharesStorageAsset ? [] : safety.storagePaths;

  if (isSupabaseConfigured() && navigator.onLine && isValidUUID(song.id)) {
    try {
      // 1. Try atomic server-side RPC first (cleans obsolete program_items, favorites, song_files, songs & logs)
      const { data: rpcData, error: rpcError } = await supabase.rpc('permanently_delete_song', {
        p_song_id: song.id,
      });

      if (!rpcError && rpcData) {
        if (rpcData.success === false) {
          const blocked = Array.isArray(rpcData.blocked_by_programs)
            ? rpcData.blocked_by_programs.map((t: string, idx: number) => ({
                id: `prog-${idx}`,
                title: t,
              }))
            : [];
          return {
            success: false,
            blockedByPrograms: blocked,
            error: rpcData.error || 'Cannot permanently delete: active program references remain.',
          };
        }

        if (Array.isArray(rpcData.safe_storage_paths)) {
          storagePathsToRemove = rpcData.safe_storage_paths as string[];
        }
      } else {
        // Fallback: Direct RLS-protected deletion when RPC is not yet installed
        // Clean obsolete program_items (from deleted programs), favorites, song_files, and song
        await supabase.from('user_favorites').delete().eq('song_id', song.id);
        await supabase.from('song_files').delete().eq('song_id', song.id);
        const { error: deleteErr } = await supabase.from('songs').delete().eq('id', song.id);
        if (deleteErr) {
          throw new Error(deleteErr.message);
        }

        if (isValidUUID(user.id)) {
          await supabase.from('activity_logs').insert({
            account_id: user.id,
            username: user.username,
            action_type: 'PERMANENT_DELETE',
            song_id: null,
            song_title: song.title,
            previous_value: 'recovery_bin',
            new_value: 'permanently_deleted',
            details: {
              performed_by_name: user.fullName,
              deleted_song_id: song.id,
            },
            timestamp: new Date().toISOString(),
          });
        }
      }

      // 2. Remove unshared audio objects from Supabase Storage
      if (!safety.sharesStorageAsset && storagePathsToRemove.length > 0) {
        const { error: storageError } = await supabase.storage
          .from(bucketId)
          .remove(storagePathsToRemove);

        if (storageError) {
          console.warn('[CloudLibrary] Storage object removal failed, queueing retry:', storageError.message);
          storageDeleteFailed = true;
        } else {
          storageDeleted = true;
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cloud permanent deletion failed';
      return { success: false, error: msg };
    }
  } else if (isSupabaseConfigured() && isValidUUID(song.id)) {
    // Offline: mark for retry once online
    storageDeleteFailed = true;
  }

  // Queue storage/cloud purge retry if offline or storage removal failed transiently
  if (storageDeleteFailed) {
    await db.pendingOperations.put({
      id: `op_perm_delete_${song.id}`,
      type: 'PERMANENT_DELETE',
      songId: song.id,
      payload: {
        songTitle: song.title,
        storagePaths: storagePathsToRemove,
        bucketId,
      },
      createdAt: new Date().toISOString(),
      status: 'pending',
      retryCount: 0,
    });
  } else {
    await db.pendingOperations.where('songId').equals(song.id).delete();
  }

  // Always remove local IndexedDB song & blob safely (except leave audioBlob if another local copy existed)
  await deleteLocalSong(song.id, false);

  return {
    success: true,
    storageDeleted,
    storagePreservedShared: safety.sharesStorageAsset,
  };
}

/**
 * Fetch deleted songs in Recovery Bin from Supabase.
 */
export async function fetchCloudRecoveryBin(): Promise<Song[]> {
  if (!isSupabaseConfigured()) {
    return await db.songs.filter((s) => s.isDeleted).toArray();
  }

  try {
    const { data, error } = await supabase
      .from('songs')
      .select('*')
      .eq('is_deleted', true)
      .order('deleted_at', { ascending: false });

    if (error) throw error;
    if (!data) return [];

    return data.map((cs) => ({
      id: cs.id,
      title: cs.title,
      originalFilename: cs.original_filename,
      fileType: cs.file_type,
      fileSize: Number(cs.file_size) || 0,
      duration: cs.duration !== null ? Number(cs.duration) : null,
      createdAt: cs.created_at,
      updatedAt: cs.updated_at,
      isFavorite: Boolean(cs.is_favorite),
      isLocalAvailable: false,
      syncStatus: 'synced',
      ragam: cs.ragam || undefined,
      talam: cs.talam || undefined,
      composer: cs.composer || undefined,
      category: cs.category || 'Other',
      isDeleted: true,
      deletedAt: cs.deleted_at,
      deletedBy: cs.deleted_by,
      uploadedBy: cs.uploaded_by,
      uploadedByName: cs.uploaded_by_name,
    }));
  } catch (err) {
    console.error('[CloudLibrary] Error fetching recovery bin:', err);
    return await db.songs.filter((s) => s.isDeleted).toArray();
  }
}

/**
 * Rename song across cloud and local storage.
 * All approved members have full permission to rename any repertoire track.
 */
export async function cloudRenameSong(
  songId: string,
  newTitle: string,
  user: UserProfile
): Promise<boolean> {
  const cleanTitle = newTitle.trim();
  if (!cleanTitle) return false;

  // 1. Update local IndexedDB
  const localSong = await db.songs.get(songId);
  const oldTitle = localSong?.title || '';
  if (localSong) {
    await db.songs.update(songId, {
      title: cleanTitle,
      updatedAt: new Date().toISOString(),
    });
  }

  if (!isSupabaseConfigured() || user.status !== 'APPROVED') {
    return true;
  }

  try {
    // 2. Call atomic rename RPC in Supabase
    const { error: rpcError } = await supabase.rpc('rename_song', {
      p_song_id: songId,
      p_new_title: cleanTitle,
    });

    if (rpcError) {
      // Fallback to direct update if RPC fails
      await supabase
        .from('songs')
        .update({ title: cleanTitle, updated_at: new Date().toISOString() })
        .eq('id', songId);

      await supabase.from('activity_logs').insert({
        account_id: user.id,
        username: user.username,
        action_type: 'RENAME',
        song_id: songId,
        song_title: cleanTitle,
        previous_value: oldTitle,
        new_value: cleanTitle,
        details: { performed_by_name: user.fullName },
        timestamp: new Date().toISOString(),
      });
    }

    return true;
  } catch (err) {
    console.error('[CloudLibrary] Rename error:', err);
    return false;
  }
}

/**
 * Soft delete a song into the shared Recovery Bin.
 * Records who deleted it and timestamp. Does NOT delete cloud audio file.
 */
export async function cloudSoftDeleteSong(
  songId: string,
  user: UserProfile
): Promise<boolean> {
  const now = new Date().toISOString();

  // 1. Update local IndexedDB
  const localSong = await db.songs.get(songId);
  if (localSong) {
    await db.songs.update(songId, {
      isDeleted: true,
      deletedAt: now,
      deletedBy: user.id,
      updatedAt: now,
    });
  }

  if (!isSupabaseConfigured() || user.status !== 'APPROVED') {
    return true;
  }

  try {
    // 2. Call atomic soft delete RPC in Supabase
    const { error: rpcError } = await supabase.rpc('soft_delete_song', {
      p_song_id: songId,
    });

    if (rpcError) {
      // Fallback direct update
      await supabase
        .from('songs')
        .update({
          is_deleted: true,
          deleted_at: now,
          deleted_by: user.id,
          updated_at: now,
        })
        .eq('id', songId);

      await supabase.from('activity_logs').insert({
        account_id: user.id,
        username: user.username,
        action_type: 'DELETE',
        song_id: songId,
        song_title: localSong?.title || 'Unknown Song',
        previous_value: 'active',
        new_value: 'deleted',
        details: { performed_by_name: user.fullName },
        timestamp: now,
      });
    }

    return true;
  } catch (err) {
    console.error('[CloudLibrary] Delete error:', err);
    return false;
  }
}

/**
 * Restore a song from the shared Recovery Bin.
 * Records who restored it and timestamp.
 */
export async function cloudRestoreSong(
  songId: string,
  user: UserProfile
): Promise<boolean> {
  const now = new Date().toISOString();

  // 1. Update local IndexedDB
  const localSong = await db.songs.get(songId);
  if (localSong) {
    await db.songs.update(songId, {
      isDeleted: false,
      deletedAt: undefined,
      deletedBy: undefined,
      restoredAt: now,
      restoredBy: user.id,
      updatedAt: now,
    });
  }

  if (!isSupabaseConfigured() || user.status !== 'APPROVED') {
    return true;
  }

  try {
    // 2. Call atomic restore RPC in Supabase
    const { error: rpcError } = await supabase.rpc('restore_song', {
      p_song_id: songId,
    });

    if (rpcError) {
      // Fallback direct update
      await supabase
        .from('songs')
        .update({
          is_deleted: false,
          deleted_at: null,
          deleted_by: null,
          restored_at: now,
          restored_by: user.id,
          updated_at: now,
        })
        .eq('id', songId);

      await supabase.from('activity_logs').insert({
        account_id: user.id,
        username: user.username,
        action_type: 'RESTORE',
        song_id: songId,
        song_title: localSong?.title || 'Unknown Song',
        previous_value: 'deleted',
        new_value: 'active',
        details: { performed_by_name: user.fullName },
        timestamp: now,
      });
    }

    return true;
  } catch (err) {
    console.error('[CloudLibrary] Restore error:', err);
    return false;
  }
}

/**
 * Generate a short-lived signed URL for secure playback without making bucket public.
 */
export async function getSignedAudioPlaybackUrl(
  storagePath: string,
  bucketId: string = STORAGE_BUCKET
): Promise<string | null> {
  if (!isSupabaseConfigured() || !storagePath) return null;

  try {
    const { data, error } = await supabase.storage
      .from(bucketId || STORAGE_BUCKET)
      .createSignedUrl(storagePath, 3600); // 1-hour signed URL

    if (error || !data) {
      console.warn('[CloudLibrary] Signed URL error:', error?.message);
      return null;
    }

    return data.signedUrl;
  } catch (err) {
    console.error('[CloudLibrary] Error generating signed URL:', err);
    return null;
  }
}

/**
 * Download a song from Supabase Storage and cache it in IndexedDB for 100% offline playback.
 */
export async function downloadSongForOffline(
  song: Song,
  user: UserProfile | null
): Promise<{ success: boolean; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { success: false, error: 'Cloud sync is currently unavailable.' };
  }

  try {
    let storagePath = song.storagePath;

    // If storagePath is not directly on song, fetch from `song_files`
    if (!storagePath) {
      const { data: fileData, error: fileError } = await supabase
        .from('song_files')
        .select('storage_path')
        .eq('song_id', song.id)
        .maybeSingle();

      if (fileError || !fileData?.storage_path) {
        return { success: false, error: 'Cloud storage path not found for song.' };
      }
      storagePath = fileData.storage_path;
    }

    if (!storagePath) {
      return { success: false, error: 'Cloud storage path is missing.' };
    }

    // Download raw audio blob from Supabase Storage
    const { data: blob, error: downloadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(storagePath);

    if (downloadError || !blob) {
      return { success: false, error: downloadError?.message || 'Failed to download audio.' };
    }

    // Save to local IndexedDB
    const updatedSong: Song = {
      ...song,
      isLocalAvailable: true,
      storagePath,
    };
    await saveSongWithBlob(updatedSong, blob);

    // Log download activity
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
    const msg = err instanceof Error ? err.message : 'Unknown download error';
    return { success: false, error: msg };
  }
}

/**
 * Fetch cloud activity history logs.
 */
export async function fetchSharedActivityLogs(): Promise<ActivityLogEntry[]> {
  if (!isSupabaseConfigured()) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from('activity_logs')
      .select('*')
      .order('timestamp', { ascending: false })
      .limit(100);

    if (error || !data) {
      console.warn('[CloudLibrary] Could not fetch activity logs:', error?.message);
      return [];
    }

    return data.map((row) => ({
      id: row.id,
      action: row.action_type as ActivityLogEntry['action'],
      songId: row.song_id || '',
      songTitle: row.song_title || 'Repertoire Song',
      performedBy: row.account_id || 'system',
      performedByName: row.details?.performed_by_name || row.username || 'Member',
      timestamp: row.timestamp,
      details:
        row.action_type === 'RENAME'
          ? `Renamed from "${row.previous_value}" to "${row.new_value}"`
          : row.action_type === 'UPLOAD'
            ? `Uploaded ${row.details?.category || 'repertoire'} audio`
            : row.action_type === 'DELETE'
              ? 'Moved track to Recovery Bin'
              : row.action_type === 'PERMANENT_DELETE'
                ? 'Permanently deleted track'
                : row.action_type === 'RESTORE'
                  ? 'Restored track from Recovery Bin'
                  : row.action_type === 'DOWNLOAD'
                    ? 'Downloaded for offline practice'
                    : `Action: ${row.action_type}`,
    }));
  } catch (err) {
    console.error('[CloudLibrary] Error in fetchSharedActivityLogs:', err);
    return [];
  }
}
