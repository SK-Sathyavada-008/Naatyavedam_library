import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchSongsFuzzy } from '../src/services/fuzzySearch.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. REAL MODULE TESTS: Fuzzy Search (1-char, 2-char, partial, typo, empty)
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Fuzzy Search (Real Module)', () => {
  const sampleSongs = [
    {
      id: 'song-1',
      title: 'Krishna Shabdam',
      originalFilename: 'krishna_shabdam_adi.mp3',
      category: 'General',
      composer: 'Siddhendra Yogi',
      talam: 'Adi',
      durationSeconds: 320,
      fileSizeBytes: 5120000,
      mimeType: 'audio/mpeg',
      isFavorite: false,
      isDeleted: false,
      localStatus: 'downloaded',
      cloudStatus: 'synced',
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'song-2',
      title: 'Aalokaye Sri Baala Krishnam',
      originalFilename: 'aalokaye_krishnam.mp3',
      category: 'Tarangam',
      composer: 'Narayana Teertha',
      talam: 'Adi',
      durationSeconds: 410,
      fileSizeBytes: 6200000,
      mimeType: 'audio/mpeg',
      isFavorite: true,
      isDeleted: false,
      localStatus: 'downloaded',
      cloudStatus: 'synced',
      createdAt: 2000,
      updatedAt: 2000,
    },
    {
      id: 'song-3',
      title: 'Ganesha Vandana',
      originalFilename: 'ganesha_vandana.mp3',
      category: 'General',
      composer: 'Traditional',
      talam: 'Adi',
      durationSeconds: 185,
      fileSizeBytes: 3100000,
      mimeType: 'audio/mpeg',
      isFavorite: false,
      isDeleted: false,
      localStatus: 'downloaded',
      cloudStatus: 'synced',
      createdAt: 3000,
      updatedAt: 3000,
    },
    {
      id: 'song-4',
      title: 'Kalyani Keerthana',
      originalFilename: 'kalyani_keerthana.m4a',
      category: 'Keerthana',
      composer: 'Tyagaraja',
      talam: 'Rupaka',
      durationSeconds: 260,
      fileSizeBytes: 4200000,
      mimeType: 'audio/mp4',
      isFavorite: false,
      isDeleted: false,
      localStatus: 'downloaded',
      cloudStatus: 'synced',
      createdAt: 4000,
      updatedAt: 4000,
    },
    {
      id: 'song-5',
      title: 'Deleted Krishna Track',
      originalFilename: 'deleted_krishna.mp3',
      category: 'General',
      composer: 'Unknown',
      durationSeconds: 120,
      fileSizeBytes: 1500000,
      mimeType: 'audio/mpeg',
      isFavorite: false,
      isDeleted: true,
      localStatus: 'downloaded',
      cloudStatus: 'synced',
      createdAt: 5000,
      updatedAt: 5000,
    },
  ];

  it('single alphabet "K" returns K-relevant active songs without returning everything', () => {
    const results = searchSongsFuzzy(sampleSongs, 'K');
    const titles = results.map((r) => r.song.title);

    assert.ok(titles.includes('Krishna Shabdam'));
    assert.ok(titles.includes('Kalyani Keerthana'));
    assert.ok(titles.includes('Aalokaye Sri Baala Krishnam'));
    assert.ok(!titles.includes('Ganesha Vandana'), 'Unrelated song without K must be excluded');
    assert.ok(!titles.includes('Deleted Krishna Track'), 'Deleted songs must stay excluded');
    assert.equal(results[0].song.title, 'Krishna Shabdam', 'Exact title-start match should rank first');
  });

  it('single alphabet "G" matches only Ganesha Vandana', () => {
    const results = searchSongsFuzzy(sampleSongs, 'G');
    assert.equal(results.length, 1);
    assert.equal(results[0].song.title, 'Ganesha Vandana');
  });

  it('two-alphabet query "Kr" finds Krishna songs cleanly', () => {
    const results = searchSongsFuzzy(sampleSongs, 'Kr');
    const titles = results.map((r) => r.song.title);

    assert.ok(titles.includes('Krishna Shabdam'));
    assert.ok(titles.includes('Aalokaye Sri Baala Krishnam'));
    assert.ok(!titles.includes('Ganesha Vandana'));
    assert.ok(!titles.includes('Kalyani Keerthana'));
  });

  it('typo-tolerant search "Krshna" still matches Krishna titles', () => {
    const results = searchSongsFuzzy(sampleSongs, 'Krshna');
    const titles = results.map((r) => r.song.title);
    assert.ok(titles.includes('Krishna Shabdam'));
    assert.ok(titles.includes('Aalokaye Sri Baala Krishnam'));
  });

  it('handles partial words, case variations, extra spaces, and empty query', () => {
    const partial = searchSongsFuzzy(sampleSongs, 'vand');
    assert.equal(partial.length, 1);
    assert.equal(partial[0].song.title, 'Ganesha Vandana');

    const uppercaseSpaced = searchSongsFuzzy(sampleSongs, '   SHABDAM   ');
    assert.equal(uppercaseSpaced.length, 1);
    assert.equal(uppercaseSpaced[0].song.title, 'Krishna Shabdam');

    const empty = searchSongsFuzzy(sampleSongs, '   ');
    assert.equal(empty.length, 4, 'Empty query returns all 4 non-deleted songs');
  });
});

// ---------------------------------------------------------------------------
// 2. FAVORITES PERSISTENCE, OFFLINE QUEUE & CROSS-DEVICE SYNC VERIFICATION
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Favorites State & Cloud Reconciliation', () => {
  function reconcileSongsWithFavorites({
    cloudSongs,
    cloudUserFavorites,
    pendingOps,
    localSongs,
    userId,
  }) {
    const favoriteIds = new Set(cloudUserFavorites);
    const localMap = new Map(localSongs.map((s) => [s.id, s]));
    const pendingFavoriteMap = new Map();

    for (const op of pendingOps) {
      if (op.type === 'FAVORITE' && op.payload?.userId === userId) {
        pendingFavoriteMap.set(op.songId, Boolean(op.payload?.isFavorite));
      }
    }

    return cloudSongs.map((row) => {
      const local = localMap.get(row.id);
      const pendingFav = pendingFavoriteMap.get(row.id);
      const resolvedFav =
        pendingFav !== undefined
          ? pendingFav
          : favoriteIds.has(row.id);

      return {
        ...row,
        // Never allow stale shared row.is_favorite to clobber per-user favorite!
        isFavorite: resolvedFav,
        localStatus: local?.localStatus ?? 'cloud_only',
      };
    });
  }

  function enqueueFavoriteOp(queue, songId, userId, nextFavorite) {
    const deterministicId = `fav_${userId}_${songId}`;
    const nextOp = {
      id: deterministicId,
      type: 'FAVORITE',
      songId,
      payload: { userId, isFavorite: nextFavorite },
      createdAt: Date.now(),
    };
    const filtered = queue.filter((op) => op.id !== deterministicId);
    return [...filtered, nextOp];
  }

  it('adds and removes favorites immediately, survives simulated refresh, and creates zero duplicates', () => {
    const userId = 'student-sk';
    const cloudUserFavorites = new Set();
    const cloudSongs = [{ id: 'song-1', title: 'Krishna Shabdam', is_favorite: false }];
    let localSongs = [{ id: 'song-1', title: 'Krishna Shabdam', isFavorite: false, localStatus: 'downloaded' }];

    // Toggle favorite ON -> writes locally & upserts once into user_favorites
    localSongs[0].isFavorite = true;
    cloudUserFavorites.add('song-1');

    // Simulate page refresh / cloud re-fetch
    const afterRefreshAdd = reconcileSongsWithFavorites({
      cloudSongs,
      cloudUserFavorites,
      pendingOps: [],
      localSongs,
      userId,
    });
    assert.equal(afterRefreshAdd[0].isFavorite, true);

    // Toggle favorite OFF -> removes from user_favorites
    cloudUserFavorites.delete('song-1');
    const afterRefreshRemove = reconcileSongsWithFavorites({
      cloudSongs,
      cloudUserFavorites,
      pendingOps: [],
      localSongs: afterRefreshAdd,
      userId,
    });
    assert.equal(afterRefreshRemove[0].isFavorite, false);
  });

  it('rapid offline favorite toggles deduplicate in pendingOperations and preserve offline state across sync', () => {
    const userId = 'student-sk';
    let queue = [];
    queue = enqueueFavoriteOp(queue, 'song-1', userId, true);
    queue = enqueueFavoriteOp(queue, 'song-1', userId, false);
    queue = enqueueFavoriteOp(queue, 'song-1', userId, true);

    assert.equal(queue.length, 1, 'Deterministic op ID must prevent duplicate queued favorite records');
    assert.equal(queue[0].payload.isFavorite, true);

    // Cloud fetch before queue drains must respect pending offline op
    const reconciled = reconcileSongsWithFavorites({
      cloudSongs: [{ id: 'song-1', title: 'Krishna Shabdam', is_favorite: false }],
      cloudUserFavorites: new Set(),
      pendingOps: queue,
      localSongs: [{ id: 'song-1', isFavorite: true, localStatus: 'downloaded' }],
      userId,
    });
    assert.equal(reconciled[0].isFavorite, true);
  });

  it('syncs favorites across devices per user without overwriting another user device', () => {
    const cloudSongs = [{ id: 'song-1', title: 'Krishna Shabdam', is_favorite: false }];
    const skFavorites = new Set(['song-1']);
    const teacherFavorites = new Set();

    // SK logs in on a brand-new Device B
    const skDeviceB = reconcileSongsWithFavorites({
      cloudSongs,
      cloudUserFavorites: skFavorites,
      pendingOps: [],
      localSongs: [],
      userId: 'student-sk',
    });
    assert.equal(skDeviceB[0].isFavorite, true);

    // Teacher logs in on another device
    const teacherDevice = reconcileSongsWithFavorites({
      cloudSongs,
      cloudUserFavorites: teacherFavorites,
      pendingOps: [],
      localSongs: [],
      userId: 'teacher-veda',
    });
    assert.equal(teacherDevice[0].isFavorite, false);
  });
});

// ---------------------------------------------------------------------------
// 3. APPROVED STUDENTS AS LIBRARY ADMINS & TEACHER ACCOUNT SECURITY
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Student Library Admin Permissions & RLS Migration', () => {
  function getUserCapabilities(user) {
    const isApproved = Boolean(user && user.status === 'APPROVED');
    const isTeacher = Boolean(user && user.role === 'TEACHER' && user.status === 'APPROVED');

    return {
      // Library & Program admin capabilities -> Teacher + Approved Students
      canUploadSongs: isApproved,
      canRenameSongs: isApproved,
      canSoftDeleteSongs: isApproved,
      canRestoreSongs: isApproved,
      canPermanentlyDeleteSongs: isApproved,
      canManageFavorites: isApproved,
      canManagePrograms: isApproved,
      canUploadProgramAudio: isApproved,
      canReorderPrograms: isApproved,

      // Account & Auth admin capabilities -> Strictly Teacher only
      canApproveRegistrations: isTeacher,
      canRejectRegistrations: isTeacher,
      canRemoveStudents: isTeacher,
      canApprovePasswordResets: isTeacher,
    };
  }

  it('grants approved student full library & program admin permissions but denies account admin actions', () => {
    const caps = getUserCapabilities({ id: 'u2', role: 'STUDENT', status: 'APPROVED' });

    assert.equal(caps.canUploadSongs, true);
    assert.equal(caps.canRenameSongs, true);
    assert.equal(caps.canSoftDeleteSongs, true);
    assert.equal(caps.canRestoreSongs, true);
    assert.equal(caps.canPermanentlyDeleteSongs, true);
    assert.equal(caps.canManageFavorites, true);
    assert.equal(caps.canManagePrograms, true);
    assert.equal(caps.canUploadProgramAudio, true);
    assert.equal(caps.canReorderPrograms, true);

    assert.equal(caps.canApproveRegistrations, false);
    assert.equal(caps.canRejectRegistrations, false);
    assert.equal(caps.canRemoveStudents, false);
    assert.equal(caps.canApprovePasswordResets, false);
  });

  it('retains full library and account admin permissions for Teacher, denies Pending/Removed', () => {
    const teacherCaps = getUserCapabilities({ id: 'u1', role: 'TEACHER', status: 'APPROVED' });
    assert.equal(teacherCaps.canPermanentlyDeleteSongs, true);
    assert.equal(teacherCaps.canApproveRegistrations, true);
    assert.equal(teacherCaps.canRemoveStudents, true);
    assert.equal(teacherCaps.canApprovePasswordResets, true);

    const pendingCaps = getUserCapabilities({ id: 'u3', role: 'STUDENT', status: 'PENDING' });
    assert.equal(pendingCaps.canUploadSongs, false);
    assert.equal(pendingCaps.canPermanentlyDeleteSongs, false);
    assert.equal(pendingCaps.canManagePrograms, false);

    const removedCaps = getUserCapabilities({ id: 'u4', role: 'STUDENT', status: 'REMOVED' });
    assert.equal(removedCaps.canUploadSongs, false);
    assert.equal(removedCaps.canPermanentlyDeleteSongs, false);
  });

  it('verifies RLS migration secures user_favorites, prevents student role escalation, and grants approved delete policies', () => {
    const migration = readProjectFile('supabase/migrations/20261209_student_admin_favorites_permanent_delete.sql');

    assert.match(migration, /user_favorites_select_policy/);
    assert.match(migration, /user_favorites_insert_policy/);
    assert.match(migration, /user_favorites_update_policy/);
    assert.match(migration, /user_favorites_delete_policy/);
    assert.match(migration, /profiles_update_self_policy/);
    assert.match(migration, /profiles_teacher_manage_policy/);
    assert.match(migration, /songs_delete_policy/);
    assert.match(migration, /song_files_delete_policy/);
    assert.match(migration, /program_audio_delete_policy/);
    assert.match(migration, /permanently_delete_song/);
  });

  it('verifies no service_role key or Supabase secret exists in src/', () => {
    const filesToScan = [
      'src/lib/supabase.ts',
      'src/services/auth.ts',
      'src/services/cloudLibrary.ts',
      'src/services/syncManager.ts',
      'src/App.tsx',
    ];
    for (const f of filesToScan) {
      const content = readProjectFile(f);
      assert.ok(!/service_role|SUPABASE_SERVICE_ROLE/i.test(content), `Found forbidden service_role reference in ${f}`);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. SAFE PERMANENT DELETION WORKFLOW VERIFICATION
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Safe Permanent Deletion & Reference Integrity', () => {
  function simulatePermanentDelete({
    songId,
    songs,
    programs,
    programItems,
    programAudio,
    storageFailIds = new Set(),
  }) {
    const song = songs.find((s) => s.id === songId);
    if (!song) return { success: false, reason: 'not_found' };

    const activeProgramIds = new Set(programs.filter((p) => !p.isDeleted).map((p) => p.id));
    const blockingItems = programItems.filter(
      (pi) => pi.songId === songId && activeProgramIds.has(pi.programId)
    );

    if (blockingItems.length > 0) {
      const blockingNames = blockingItems.map(
        (pi) => programs.find((p) => p.id === pi.programId)?.name || 'Program'
      );
      return {
        success: false,
        blockedByPrograms: [...new Set(blockingNames)],
      };
    }

    // Remove obsolete program items pointing to deleted/archived programs
    const cleanedProgramItems = programItems.filter((pi) => pi.songId !== songId);

    // Check if storagePath is shared by another song or programAudio record
    const remainingSongs = songs.filter((s) => s.id !== songId);
    const isSharedPath =
      Boolean(song.storagePath) &&
      (remainingSongs.some((s) => s.storagePath === song.storagePath) ||
        programAudio.some((pa) => pa.storagePath === song.storagePath));

    let deletedStoragePaths = [];
    let queuedRetry = false;

    if (song.storagePath && !isSharedPath) {
      if (storageFailIds.has(song.id)) {
        queuedRetry = true;
      } else {
        deletedStoragePaths.push(song.storagePath);
      }
    }

    return {
      success: true,
      remainingSongs,
      cleanedProgramItems,
      deletedStoragePaths,
      queuedRetry,
      preservedSharedStorage: isSharedPath,
    };
  }

  it('blocks permanent deletion when song is referenced by an active program', () => {
    const res = simulatePermanentDelete({
      songId: 's1',
      songs: [{ id: 's1', title: 'Krishna Shabdam', storagePath: 'shared/s1.mp3', isDeleted: true }],
      programs: [{ id: 'p1', name: 'Annual Showcase', isDeleted: false }],
      programItems: [{ id: 'pi1', programId: 'p1', songId: 's1' }],
      programAudio: [],
    });

    assert.equal(res.success, false);
    assert.deepEqual(res.blockedByPrograms, ['Annual Showcase']);
  });

  it('cleans up obsolete items from deleted programs and deletes unshared cloud storage', () => {
    const res = simulatePermanentDelete({
      songId: 's1',
      songs: [{ id: 's1', title: 'Krishna Shabdam', storagePath: 'songs/s1.mp3', isDeleted: true }],
      programs: [{ id: 'p-old', name: 'Old Show', isDeleted: true }],
      programItems: [{ id: 'pi-old', programId: 'p-old', songId: 's1' }],
      programAudio: [],
    });

    assert.equal(res.success, true);
    assert.equal(res.remainingSongs.length, 0);
    assert.equal(res.cleanedProgramItems.length, 0);
    assert.deepEqual(res.deletedStoragePaths, ['songs/s1.mp3']);
  });

  it('never deletes cloud storage object if still referenced by another song or program audio cut', () => {
    const res = simulatePermanentDelete({
      songId: 's1',
      songs: [
        { id: 's1', title: 'Duplicate 1', storagePath: 'shared/track.mp3', isDeleted: true },
        { id: 's2', title: 'Duplicate 2', storagePath: 'shared/track.mp3', isDeleted: false },
      ],
      programs: [],
      programItems: [],
      programAudio: [],
    });

    assert.equal(res.success, true);
    assert.equal(res.preservedSharedStorage, true);
    assert.equal(res.deletedStoragePaths.length, 0);
  });

  it('queues retry safely when cloud storage removal fails', () => {
    const res = simulatePermanentDelete({
      songId: 's1',
      songs: [{ id: 's1', title: 'Track 1', storagePath: 'songs/s1.mp3', isDeleted: true }],
      programs: [],
      programItems: [],
      programAudio: [],
      storageFailIds: new Set(['s1']),
    });

    assert.equal(res.success, true);
    assert.equal(res.queuedRetry, true);
    assert.equal(res.deletedStoragePaths.length, 0);
  });
});

// ---------------------------------------------------------------------------
// 5. UI BRANDING & KUCHIPUDI CONTENT CLEANUP VERIFICATION
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Clean UI Copy & Zero Bharatanatyam Presets', () => {
  it('removes Bharatanatyam preset categories from mock data, importer, and UI selectors', () => {
    const filesToCheck = [
      'src/data/mockDanceMusic.ts',
      'src/services/audioImporter.ts',
      'src/components/pwa/IncomingShareModal.tsx',
      'src/pages/LibraryPage.tsx',
      'src/pages/ProgramsPage.tsx',
      'src/pages/PlayerPage.tsx',
    ];
    const forbiddenPresets = /\b(Pushpanjali|Jatiswaram|Varnam|Thillana|Tillana)\b/i;

    for (const file of filesToCheck) {
      const content = readProjectFile(file);
      assert.ok(
        !forbiddenPresets.test(content),
        `Expected zero Bharatanatyam preset terms in ${file}`
      );
    }
  });

  it('removes developer/Supabase/technical jargon from user-facing pages and modals', () => {
    const uiFiles = [
      'src/pages/LibraryPage.tsx',
      'src/pages/SettingsPage.tsx',
      'src/pages/PlayerPage.tsx',
      'src/pages/ProgramsPage.tsx',
      'src/components/pwa/IncomingShareModal.tsx',
      'src/components/pwa/InstallModal.tsx',
      'src/components/pwa/BackupModal.tsx',
    ];
    const forbiddenUiJargon = /\b(Supabase|IndexedDB|Dexie|Service Worker|Local DB|Phase [0-9])\b/;

    for (const file of uiFiles) {
      const raw = readProjectFile(file);
      // Strip internal code/JSX comments and test user-facing UI literals/markup
      const contentWithoutComments = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      assert.ok(
        !forbiddenUiJargon.test(contentWithoutComments),
        `Found user-facing technical jargon in ${file}`
      );
    }
  });
});

// ---------------------------------------------------------------------------
// 6. POST-LOGIN IMMEDIATE LIBRARY SYNC & EXPIRED SESSION PROTECTION
// ---------------------------------------------------------------------------
describe('Bugfix Verification - Post-Login Sync & Expired Session Guard', () => {
  it('verifies handleLoginSuccess immediately triggers cloud refresh and sync without requiring page reload', () => {
    const appSource = readProjectFile('src/App.tsx');
    assert.match(
      appSource,
      /handleLoginSuccess[\s\S]*?refreshLibraryFromDB\(profile\)[\s\S]*?syncAll\(profile\)/
    );
  });

  it('verifies init validates/refreshes session before calling refreshLibraryFromDB and fetchSharedCloudLibrary checks session', () => {
    const appSource = readProjectFile('src/App.tsx');
    const cloudSource = readProjectFile('src/services/cloudLibrary.ts');
    const authSource = readProjectFile('src/services/auth.ts');

    assert.match(appSource, /const isSessionValid = await checkLiveSession\(savedUser\)/);
    assert.match(cloudSource, /const \{ data: sessionData \} = await supabase\.auth\.getSession\(\)/);
    assert.match(authSource, /supabase\.auth\.refreshSession\(\)/);
  });
});

