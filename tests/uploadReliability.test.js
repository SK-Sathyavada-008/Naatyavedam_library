import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getUploadPendingOpId } from '../src/utils/index.ts';
import {
  isValidStoragePathForSong,
  formatStorageUploadError,
  createUserSyncMutex,
  createInFlightUploadTracker,
  groupAndDeduplicateUploadOps,
  computePendingSyncCount,
  runUploadPipeline,
} from '../src/services/uploadHelpers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. REAL MODULE TESTS: Pure Upload & Sync Helpers
// ---------------------------------------------------------------------------
describe('Upload Reliability - Deterministic IDs & Storage Path Validation (Real Module)', () => {
  it('returns deterministic upload_<songId> ID across repeated calls', () => {
    const songId = 'a10ca7e0-0000-4000-8000-000000000099';
    assert.equal(getUploadPendingOpId(songId), `upload_${songId}`);
    assert.equal(getUploadPendingOpId(songId), getUploadPendingOpId(songId));
    assert.notEqual(getUploadPendingOpId('song-a'), getUploadPendingOpId('song-b'));
  });

  it('validates storagePath ownership strictly against audio/<songId>/', () => {
    assert.equal(isValidStoragePathForSong('audio/song-1/12345_track.mp3', 'song-1'), true);
    assert.equal(isValidStoragePathForSong('audio/song-2/12345_track.mp3', 'song-1'), false);
    assert.equal(isValidStoragePathForSong('audio/song-10/12345_track.mp3', 'song-1'), false);
    assert.equal(isValidStoragePathForSong('other/song-1/track.mp3', 'song-1'), false);
    assert.equal(isValidStoragePathForSong(undefined, 'song-1'), false);
    assert.equal(isValidStoragePathForSong(null, 'song-1'), false);
  });

  it('formats actionable errors for size/413 limits, MIME rejections, and generic storage errors', () => {
    const sizeErr = formatStorageUploadError('Payload too large (413)', 'audio/mpeg');
    assert.match(sizeErr, /50 MB/);
    assert.match(sizeErr, /Payload too large \(413\)/);

    const mimeErr = formatStorageUploadError('Invalid mime type', 'audio/webm');
    assert.match(mimeErr, /Unsupported audio format or content type/);
    assert.match(mimeErr, /audio\/webm/);

    const genericErr = formatStorageUploadError('Network reset');
    assert.equal(genericErr, 'Storage upload failed: Network reset');
  });
});

describe('Upload Reliability - runUploadPipeline Partial-Failure & Reuse (Real Module)', () => {
  it('throws on song_files failure and preserves persisted storagePath so retry skips binary re-upload', async () => {
    const localSong = { id: 'song-pf', storagePath: null, bucketId: null, syncStatus: 'pending_upload' };
    let storageUploads = 0;
    let songUpserts = 0;
    let fileUpserts = 0;
    let failFileUpsert = true;

    const deps = {
      uploadToStorage: async () => {
        storageUploads += 1;
        return { error: null };
      },
      persistLocalStoragePath: async (storagePath, bucketId) => {
        localSong.storagePath = storagePath;
        localSong.bucketId = bucketId;
        localSong.syncStatus = 'pending_upload';
      },
      upsertSongRow: async () => {
        songUpserts += 1;
        return { error: null };
      },
      upsertSongFileRow: async () => {
        fileUpserts += 1;
        return failFileUpsert ? { error: { message: 'temporary song_files error' } } : { error: null };
      },
    };

    await assert.rejects(
      () =>
        runUploadPipeline({
          songId: localSong.id,
          fileType: 'audio/mpeg',
          existingStoragePath: localSong.storagePath,
          existingBucketId: localSong.bucketId,
          defaultBucketId: 'music-library',
          generatePath: () => `audio/${localSong.id}/111_track.mp3`,
          deps,
        }),
      /Song file metadata save failed: temporary song_files error/
    );

    assert.equal(storageUploads, 1);
    assert.equal(songUpserts, 1);
    assert.equal(fileUpserts, 1);
    assert.equal(localSong.storagePath, 'audio/song-pf/111_track.mp3');
    assert.equal(localSong.syncStatus, 'pending_upload');

    // Retry: must reuse persisted storagePath and skip Storage upload
    failFileUpsert = false;
    const res = await runUploadPipeline({
      songId: localSong.id,
      fileType: 'audio/mpeg',
      existingStoragePath: localSong.storagePath,
      existingBucketId: localSong.bucketId,
      defaultBucketId: 'music-library',
      generatePath: () => `audio/${localSong.id}/222_track.mp3`,
      deps,
    });

    assert.equal(res.uploadedBinary, false);
    assert.equal(res.storagePath, 'audio/song-pf/111_track.mp3');
    assert.equal(storageUploads, 1, 'Binary must NOT be re-uploaded on retry');
    assert.equal(songUpserts, 2);
    assert.equal(fileUpserts, 2);
  });

  it('rejects foreign storagePath and uploads under audio/<songId>/ with default bucket', async () => {
    let uploadedPath = '';
    let uploadedBucket = '';

    const res = await runUploadPipeline({
      songId: 'song-new',
      fileType: 'audio/aac',
      existingStoragePath: 'audio/other-song/999_old.aac',
      existingBucketId: 'wrong-bucket',
      defaultBucketId: 'music-library',
      generatePath: () => 'audio/song-new/123_fresh.aac',
      deps: {
        uploadToStorage: async (p, b) => {
          uploadedPath = p;
          uploadedBucket = b;
          return { error: null };
        },
        persistLocalStoragePath: async () => {},
        upsertSongRow: async () => ({ error: null }),
        upsertSongFileRow: async () => ({ error: null }),
      },
    });

    assert.equal(res.uploadedBinary, true);
    assert.equal(uploadedPath, 'audio/song-new/123_fresh.aac');
    assert.equal(uploadedBucket, 'music-library');
  });

  it('reuses valid existing storagePath and existing bucketId', async () => {
    let uploaded = false;
    let fileBucket = '';

    const res = await runUploadPipeline({
      songId: 'song-ok',
      existingStoragePath: 'audio/song-ok/555_ok.mp3',
      existingBucketId: 'custom-bucket',
      defaultBucketId: 'music-library',
      generatePath: () => 'audio/song-ok/999_should_not_use.mp3',
      deps: {
        uploadToStorage: async () => {
          uploaded = true;
          return { error: null };
        },
        persistLocalStoragePath: async () => {},
        upsertSongRow: async () => ({ error: null }),
        upsertSongFileRow: async (_p, b) => {
          fileBucket = b;
          return { error: null };
        },
      },
    });

    assert.equal(uploaded, false);
    assert.equal(res.uploadedBinary, false);
    assert.equal(res.bucketId, 'custom-bucket');
    assert.equal(fileBucket, 'custom-bucket');
  });
});

describe('Upload Reliability - User-Keyed Sync Mutex & Per-Song Upload Guard (Real Module)', () => {
  it('shares in-flight sync promise for the SAME user, and waits + runs fresh sync for a DIFFERENT user', async () => {
    const runForUser = createUserSyncMutex();
    const events = [];
    let releaseUserA;
    const userAGate = new Promise((resolve) => {
      releaseUserA = resolve;
    });

    const pA1 = runForUser('user-A', async () => {
      events.push('A-start');
      await userAGate;
      events.push('A-end');
      return { user: 'A', run: 1 };
    });

    const pA2 = runForUser('user-A', async () => {
      events.push('A-duplicate-should-not-run');
      return { user: 'A', run: 2 };
    });

    const pB = runForUser('user-B', async () => {
      events.push('B-start');
      return { user: 'B', run: 1 };
    });

    // Release user A after queuing user A2 and user B
    releaseUserA();
    const [rA1, rA2, rB] = await Promise.all([pA1, pA2, pB]);

    assert.deepEqual(rA1, { user: 'A', run: 1 });
    assert.deepEqual(rA2, { user: 'A', run: 1 });
    assert.deepEqual(rB, { user: 'B', run: 1 });
    assert.deepEqual(events, ['A-start', 'A-end', 'B-start']);

    // Subsequent call after completion starts a fresh run
    const rA3 = await runForUser('user-A', async () => {
      events.push('A-fresh');
      return { user: 'A', run: 3 };
    });
    assert.deepEqual(rA3, { user: 'A', run: 3 });
    assert.deepEqual(events, ['A-start', 'A-end', 'B-start', 'A-fresh']);
  });

  it('deduplicates overlapping uploads for the same songId while allowing distinct songs concurrently', async () => {
    const runDedup = createInFlightUploadTracker();
    let s1Calls = 0;
    let s2Calls = 0;

    const task = (label, delay) => async () => {
      if (label === 's1') s1Calls += 1;
      if (label === 's2') s2Calls += 1;
      await new Promise((r) => setTimeout(r, delay));
      return `${label}-done`;
    };

    const [a, b, c] = await Promise.all([
      runDedup('s1', task('s1', 20)),
      runDedup('s1', task('s1', 20)),
      runDedup('s2', task('s2', 10)),
    ]);

    assert.equal(a, 's1-done');
    assert.equal(b, 's1-done');
    assert.equal(c, 's2-done');
    assert.equal(s1Calls, 1);
    assert.equal(s2Calls, 1);

    // Cleans up after settlement so a retry runs fresh
    const d = await runDedup('s1', task('s1', 1));
    assert.equal(d, 's1-done');
    assert.equal(s1Calls, 2);
  });
});

describe('Upload Reliability - Queue Deduplication & Pending Count (Real Module)', () => {
  it('deduplicates legacy op_upload_* ops, prefers deterministic ID, and carries over max retryCount', () => {
    const ops = [
      { id: 'op_upload_s1_1001', type: 'UPLOAD', songId: 's1', retryCount: 4 },
      { id: 'upload_s1', type: 'UPLOAD', songId: 's1', retryCount: 1 },
      { id: 'op_upload_s2_2001', type: 'UPLOAD', songId: 's2', retryCount: 2 },
      { id: 'op_upload_s2_2002', type: 'UPLOAD', songId: 's2', retryCount: 5 },
      { id: 'op_favorite_s1', type: 'FAVORITE', songId: 's1', retryCount: 0 },
    ];

    const groups = groupAndDeduplicateUploadOps(ops, getUploadPendingOpId);
    assert.equal(groups.length, 2);

    const g1 = groups.find((g) => g.songId === 's1');
    assert.equal(g1.deterministicId, 'upload_s1');
    assert.equal(g1.primaryOp.id, 'upload_s1');
    assert.deepEqual(g1.duplicateOps.map((d) => d.id), ['op_upload_s1_1001']);
    assert.equal(g1.maxRetryCount, 4);

    const g2 = groups.find((g) => g.songId === 's2');
    assert.equal(g2.deterministicId, 'upload_s2');
    assert.equal(g2.primaryOp.id, 'op_upload_s2_2001');
    assert.equal(g2.duplicateOps.length, 2);
    assert.equal(g2.maxRetryCount, 5);
  });

  it('computes accurate pending count without double counting queued + unsynced local songs', () => {
    const ops = [
      { type: 'UPLOAD', songId: 's1' },
      { type: 'UPLOAD', songId: 's1' }, // legacy duplicate
      { type: 'FAVORITE', songId: 's1' },
      { type: 'RENAME', songId: 's2' },
    ];
    const songs = [
      { id: 's1', isDeleted: false, isLocalAvailable: true, syncStatus: 'pending_upload' }, // already in ops
      { id: 's3', isDeleted: false, isLocalAvailable: true, syncStatus: 'local_only' }, // stranded
      { id: 's4', isDeleted: false, isLocalAvailable: false, syncStatus: 'pending_upload' }, // ghost without blob
      { id: 's5', isDeleted: true, isLocalAvailable: true, syncStatus: 'local_only' }, // deleted
      { id: 's6', isDeleted: false, isLocalAvailable: true, syncStatus: 'synced' }, // synced
    ];

    // 2 non-UPLOAD ops (FAVORITE, RENAME) + 2 unique upload songs (s1, s3) = 4
    assert.equal(computePendingSyncCount(ops, songs), 4);
  });
});

// ---------------------------------------------------------------------------
// 2. SOURCE CONTRACT VERIFICATION
// ---------------------------------------------------------------------------
describe('Upload Reliability - Integration Contracts', () => {
  it('cloudLibrary.ts wires real helpers, atomic UUID migration (no caller mutation), and non-blocking log error check', () => {
    const src = readProjectFile('src/services/cloudLibrary.ts');

    assert.match(src, /createInFlightUploadTracker/);
    assert.match(src, /runUploadPipeline/);
    assert.match(src, /db\.transaction\(\s*'rw'/);
    assert.match(src, /db\.programItems/);
    assert.match(src, /db\.pendingOperations\.update\(op\.id,/);
    assert.match(src, /const \{ error: logError \} = await supabase\.from\('activity_logs'\)\.insert/);
    assert.doesNotMatch(src, /song\.id\s*=\s*validSongId/);
    assert.doesNotMatch(src, /song\.storagePath\s*=/);
    assert.doesNotMatch(src, /song_files insert warning/);
  });

  it('syncManager.ts wires user mutex, dedup helper, missing-blob flag alignment, and Aalokaye/cloud existence check', () => {
    const src = readProjectFile('src/services/syncManager.ts');

    assert.match(src, /createUserSyncMutex/);
    assert.match(src, /groupAndDeduplicateUploadOps/);
    assert.match(src, /computePendingSyncCount/);
    assert.match(src, /existing\?\.status === 'processing' \? 'processing' : 'pending'/);
    assert.match(src, /update\(song\.id, \{ isLocalAvailable: false \}\)/);
    assert.match(src, /select\('id, song_files\(storage_path, bucket_id\)'\)/);
  });

  it('App.tsx wires write-ahead queueing, refresh-before-sync, per-song retry guard, per-item share catch, and sign-out cleanup', () => {
    const src = readProjectFile('src/App.tsx');

    assert.match(src, /retryingSongIdsRef/);
    assert.match(src, /handleOnline[\s\S]*?refreshLibraryFromDB\(user\)[\s\S]*?syncAll\(user\)/);
    assert.match(src, /handleVisibilityChange[\s\S]*?refreshLibraryFromDB\(user\)[\s\S]*?syncAll\(user\)/);
    assert.match(src, /handleSignOut[\s\S]*?setImportFailures\(\[\]\)[\s\S]*?refreshPendingSyncCount\(\)/);

    const importMatch = src.match(/const handleImportFiles[\s\S]*?const handleRetryUploadSong/);
    assert.ok(importMatch);
    assert.ok(importMatch[0].indexOf("queueOfflineOperation('UPLOAD'") < importMatch[0].indexOf('if (navigator.onLine)'));

    const shareMatch = src.match(/const handleConfirmIncomingShare[\s\S]*?const handleCancelIncomingShare/);
    assert.ok(shareMatch);
    assert.match(shareMatch[0], /Failed to import shared audio item:/);
    assert.ok(shareMatch[0].indexOf("queueOfflineOperation('UPLOAD'") < shareMatch[0].indexOf('if (navigator.onLine)'));
  });

  it('UI pages & COMPLETE_SETUP.sql match hardened contracts', () => {
    const librarySrc = readProjectFile('src/pages/LibraryPage.tsx');
    const settingsSrc = readProjectFile('src/pages/SettingsPage.tsx');
    const sql = readProjectFile('supabase/COMPLETE_SETUP.sql');

    assert.match(librarySrc, /Some files need attention:/);
    assert.match(librarySrc, /Open the song menu or tap 'Sync Now' to upload\./);
    assert.match(librarySrc, /Upload to Cloud \/ Retry/);
    assert.match(settingsSrc, /isOnline\?:\s*boolean/);
    assert.match(settingsSrc, /'Pending Upload'/);

    assert.match(sql, /'audio\/x-flac'/);
    assert.match(sql, /'audio\/webm'/);
    assert.match(sql, /'application\/ogg'/);
    assert.match(sql, /allowed_mime_types = EXCLUDED\.allowed_mime_types/);
    assert.match(sql, /SET search_path = public, pg_temp/);
    assert.match(sql, /IF NOT public\.is_approved\(\) THEN/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.record_device\(TEXT, TEXT, TEXT\) FROM PUBLIC, anon;/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.record_device\(TEXT, TEXT, TEXT\) TO authenticated;/);
    // Ensure REVOKE appears AFTER the global GRANT ALL ON ALL ROUTINES
    assert.ok(
      sql.indexOf('REVOKE ALL ON FUNCTION public.record_device') >
        sql.lastIndexOf('GRANT ALL ON ALL ROUTINES IN SCHEMA public'),
      'REVOKE on record_device must appear after global GRANT ALL ON ALL ROUTINES'
    );
  });
});
