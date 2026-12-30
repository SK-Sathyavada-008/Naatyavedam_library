/**
 * Pure, dependency-free upload & sync helpers shared by cloudLibrary, syncManager, and tests.
 */

export function isValidStoragePathForSong(
  storagePath: string | undefined | null,
  songId: string
): boolean {
  return typeof storagePath === 'string' && storagePath.startsWith(`audio/${songId}/`);
}

export function formatStorageUploadError(
  rawMessage: string | undefined | null,
  fileType?: string
): string {
  const rawMsg = rawMessage || 'Unknown storage error';
  if (/size|limit|413|payload too large|exceed/i.test(rawMsg)) {
    return `Storage upload failed: File exceeds cloud storage size limit (e.g., Supabase Free tier limit is 50 MB per file). Details: ${rawMsg}`;
  }
  if (/mime|content.?type|invalid.*type|not supported/i.test(rawMsg)) {
    return `Storage upload failed: Unsupported audio format or content type (${fileType || 'unknown'}). Details: ${rawMsg}`;
  }
  return `Storage upload failed: ${rawMsg}`;
}

/**
 * User-keyed async mutex:
 * - Concurrent calls for the SAME userId share the in-flight promise.
 * - Calls for a DIFFERENT userId wait for the previous user's run to settle,
 *   then start a fresh run for the new user.
 */
export function createUserSyncMutex<T>() {
  let activePromise: Promise<T> | null = null;
  let activeUserId: string | null = null;
  let activeToken: symbol | null = null;

  return async function runForUser(userId: string, fn: () => Promise<T>): Promise<T> {
    while (activePromise) {
      if (activeUserId === userId) {
        return activePromise;
      }
      await activePromise.catch(() => undefined);
    }

    const token = Symbol('sync-run');
    const currentPromise = (async () => {
      try {
        return await fn();
      } finally {
        if (activeToken === token) {
          activePromise = null;
          activeUserId = null;
          activeToken = null;
        }
      }
    })();

    activePromise = currentPromise;
    activeUserId = userId;
    activeToken = token;
    return currentPromise;
  };
}

/**
 * Per-song in-flight upload tracker so overlapping callers reuse one upload promise.
 */
export function createInFlightUploadTracker<T>() {
  const inFlight = new Map<string, { token: symbol; promise: Promise<T> }>();

  return function runDeduplicated(songId: string, fn: () => Promise<T>): Promise<T> {
    const existing = inFlight.get(songId);
    if (existing) {
      return existing.promise;
    }

    const token = Symbol('upload-run');
    const promise = (async () => {
      try {
        return await fn();
      } finally {
        if (inFlight.get(songId)?.token === token) {
          inFlight.delete(songId);
        }
      }
    })();

    inFlight.set(songId, { token, promise });
    return promise;
  };
}

export interface DeduplicatedUploadGroup<T> {
  songId: string;
  deterministicId: string;
  primaryOp: T;
  duplicateOps: T[];
  maxRetryCount: number;
}

/**
 * Group UPLOAD pending operations by songId, prefer the deterministic ID,
 * list duplicate legacy IDs for deletion, and carry over the highest retryCount.
 */
export function groupAndDeduplicateUploadOps<
  T extends { id: string; type: string; songId: string; retryCount?: number }
>(
  operations: T[],
  getDeterministicId: (songId: string) => string
): DeduplicatedUploadGroup<T>[] {
  const bySongId = new Map<string, T[]>();
  for (const op of operations) {
    if (op.type !== 'UPLOAD') continue;
    const list = bySongId.get(op.songId) || [];
    list.push(op);
    bySongId.set(op.songId, list);
  }

  const groups: DeduplicatedUploadGroup<T>[] = [];
  for (const [songId, ops] of bySongId.entries()) {
    const deterministicId = getDeterministicId(songId);
    const primaryOp = ops.find((o) => o.id === deterministicId) || ops[0];
    const duplicateOps = ops.filter((o) => o.id !== deterministicId);
    const maxRetryCount = ops.reduce((max, o) => Math.max(max, o.retryCount || 0), 0);
    groups.push({ songId, deterministicId, primaryOp, duplicateOps, maxRetryCount });
  }

  return groups;
}

/**
 * Count pending sync work without double-counting:
 * - all non-UPLOAD pending operations
 * - unique songIds across UPLOAD ops and active local_only / pending_upload songs with local audio
 */
export function computePendingSyncCount(
  operations: { type: string; songId: string }[],
  songs: { id: string; isDeleted?: boolean; isLocalAvailable?: boolean; syncStatus?: string }[]
): number {
  let nonUploadCount = 0;
  const uploadSongIds = new Set<string>();

  for (const op of operations) {
    if (op.type === 'UPLOAD') {
      uploadSongIds.add(op.songId);
    } else {
      nonUploadCount++;
    }
  }

  for (const song of songs) {
    if (
      !song.isDeleted &&
      song.isLocalAvailable &&
      (song.syncStatus === 'local_only' || song.syncStatus === 'pending_upload')
    ) {
      uploadSongIds.add(song.id);
    }
  }

  return nonUploadCount + uploadSongIds.size;
}

export interface UploadPipelineDeps {
  uploadToStorage: (
    storagePath: string,
    bucketId: string
  ) => PromiseLike<{ error?: { message?: string } | null }>;
  persistLocalStoragePath: (storagePath: string, bucketId: string) => PromiseLike<void>;
  upsertSongRow: () => PromiseLike<{ error?: { message?: string } | null }>;
  upsertSongFileRow: (
    storagePath: string,
    bucketId: string
  ) => PromiseLike<{ error?: { message?: string } | null }>;
}

/**
 * Executes binary upload + immediate local storagePath persistence + songs upsert + song_files upsert.
 * Both `songs` and `song_files` errors throw so the caller keeps `pending_upload` and retries
 * without re-uploading an already-persisted binary.
 */
export async function runUploadPipeline(params: {
  songId: string;
  fileType?: string;
  existingStoragePath?: string | null;
  existingBucketId?: string | null;
  defaultBucketId: string;
  generatePath: () => string;
  deps: UploadPipelineDeps;
}): Promise<{ storagePath: string; bucketId: string; uploadedBinary: boolean }> {
  const {
    songId,
    fileType,
    existingStoragePath,
    existingBucketId,
    defaultBucketId,
    generatePath,
    deps,
  } = params;

  const canReuse = isValidStoragePathForSong(existingStoragePath, songId);
  const bucketId = canReuse ? existingBucketId || defaultBucketId : defaultBucketId;
  const storagePath = canReuse ? (existingStoragePath as string) : generatePath();
  let uploadedBinary = false;

  if (!canReuse) {
    const { error: storageError } = await deps.uploadToStorage(storagePath, bucketId);
    if (storageError) {
      throw new Error(formatStorageUploadError(storageError.message, fileType));
    }
    uploadedBinary = true;
    await deps.persistLocalStoragePath(storagePath, bucketId);
  }

  const { error: songError } = await deps.upsertSongRow();
  if (songError) {
    throw new Error(`Song metadata save failed: ${songError.message || 'Unknown database error'}`);
  }

  const { error: fileError } = await deps.upsertSongFileRow(storagePath, bucketId);
  if (fileError) {
    throw new Error(
      `Song file metadata save failed: ${fileError.message || 'Unknown database error'}`
    );
  }

  return { storagePath, bucketId, uploadedBinary };
}
