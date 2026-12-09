import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AppLayout } from './components/layout/AppLayout';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { WelcomePage } from './pages/WelcomePage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { LibraryPage } from './pages/LibraryPage';
import { PlayerPage } from './pages/PlayerPage';
import { SettingsPage } from './pages/SettingsPage';
import { ProgramsPage } from './pages/ProgramsPage';
import { ActivityPage } from './pages/ActivityPage';
import { PendingApprovalPage } from './pages/PendingApprovalPage';
import { AppView, Song, UserProfile, ActivityLogEntry } from './types';
import {
  getLocalSongs,
  getRecoveryBinSongs,
  toggleSongFavorite,
  renameSong,
  deleteLocalSong,
  restoreLocalSong,
  bulkDeleteSongs,
  bulkFavoriteSongs,
  saveSongWithBlob,
  getSongAudioBlob,
  getAppSetting,
  setAppSetting,
  clearAllPrograms,
  cleanupSongsKeepOnlyAalokaye,
  removeLocalSongAudio,
  bulkRemoveLocalSongAudio,
  clearAllLocalAudioCache,
} from './services/db';
import {
  uploadSongToCloud,
  cloudRenameSong,
  cloudSoftDeleteSong,
  cloudRestoreSong,
  cloudPermanentlyDeleteSong,
  syncFavoriteToCloud,
  fetchSharedCloudLibrary,
  fetchCloudRecoveryBin,
  fetchSharedActivityLogs,
  recordDeviceActivity,
} from './services/cloudLibrary';
import {
  syncAll,
  downloadTrack,
  downloadTracksBatch,
  downloadEntireRepertoire,
  queueOfflineOperation,
  subscribeToSyncState,
  getSyncState,
} from './services/syncManager';
import { importAudioFiles } from './services/audioImporter';
import { useAudioPlayer } from './hooks/useAudioPlayer';
import { revalidateSession, signOutUser } from './services/auth';
import {
  getPendingSharedFiles,
  clearAllSharedFiles,
  type IncomingSharedFileRecord,
} from './services/shareTarget';
import { IncomingShareModal } from './components/pwa/IncomingShareModal';
import { InstallModal } from './components/pwa/InstallModal';
import { usePwaInstall } from './hooks/usePwaInstall';
import { extractAudioDuration } from './services/audioImporter';
import { generateUUID } from './utils';
import type { SyncState, DownloadBatchProgress, DanceCategory } from './types';

export const App: React.FC = () => {
  // Navigation & Authentication state
  const getInitialView = (): AppView => {
    try {
      const hash = window.location.hash.replace(/^#/, '') as AppView;
      const validViews: AppView[] = ['library', 'programs', 'player', 'settings', 'activity'];
      if (validViews.includes(hash)) {
        return hash;
      }
    } catch {}
    return 'welcome';
  };

  const [currentView, setCurrentView] = useState<AppView>(getInitialView);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [revocationMessage, setRevocationMessage] = useState<string | null>(null);
  const isInitializedRef = useRef<boolean>(false);

  const navigateTo = useCallback((newView: AppView) => {
    setCurrentView(newView);
    try {
      if (window.location.hash.replace(/^#/, '') !== newView) {
        window.location.hash = newView;
      }
    } catch {}
  }, []);

  // Sync with browser history / Android back button
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace(/^#/, '') as AppView;
      const validViews: AppView[] = ['library', 'programs', 'player', 'settings', 'activity', 'welcome', 'login', 'register'];
      if (validViews.includes(hash)) {
        setCurrentView(hash);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // IndexedDB Data State
  const [songs, setSongs] = useState<Song[]>([]);
  const [activePlaylist, setActivePlaylist] = useState<Song[]>([]);
  const [deletedSongs, setDeletedSongs] = useState<Song[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [isDbInitialized, setIsDbInitialized] = useState<boolean>(false);

  // Import State
  const [importProgress, setImportProgress] = useState<{
    current: number;
    total: number;
    currentFileName: string;
  } | null>(null);
  const [importFailures, setImportFailures] = useState<{ fileName: string; reason: string }[]>([]);

  // Connectivity & Synchronization
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [syncState, setSyncState] = useState<SyncState>(getSyncState());
  const [downloadBatchProgress, setDownloadBatchProgress] = useState<DownloadBatchProgress | null>(null);

  // Incoming PWA Share Target & Installation State
  const [incomingSharedFiles, setIncomingSharedFiles] = useState<IncomingSharedFileRecord[]>([]);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState<boolean>(false);
  const pwaInstall = usePwaInstall();

  // Check for any incoming shared files from Android Share Target (e.g. WhatsApp, Files)
  const checkIncomingShares = useCallback(async () => {
    try {
      const pending = await getPendingSharedFiles();
      if (pending && pending.length > 0) {
        setIncomingSharedFiles(pending);
        if (window.location.search.includes('incoming_share')) {
          const cleanUrl = window.location.pathname + window.location.hash;
          window.history.replaceState({}, '', cleanUrl);
        }
      }
    } catch (err) {
      console.warn('[PWA Share Target] Error checking incoming files:', err);
    }
  }, []);

  // Listen for app focus/visibility or initial mount to process incoming shares
  useEffect(() => {
    checkIncomingShares();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIncomingShares();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', checkIncomingShares);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', checkIncomingShares);
    };
  }, [checkIncomingShares]);

  // Subscribe to sync state updates
  useEffect(() => {
    return subscribeToSyncState(setSyncState);
  }, []);

  // Load songs & recovery bin from IndexedDB and sync with shared cloud collection
  const refreshLibraryFromDB = useCallback(async (currentUser?: UserProfile | null) => {
    try {
      const activeUser = currentUser !== undefined ? currentUser : user;
      // 1. If online and approved user, fetch shared cloud library
      if (navigator.onLine && activeUser && activeUser.status === 'APPROVED') {
        const cloudActiveSongs = await fetchSharedCloudLibrary(activeUser);
        const cloudBinSongs = await fetchCloudRecoveryBin();
        const logs = await fetchSharedActivityLogs();
        setSongs(cloudActiveSongs);
        setDeletedSongs(cloudBinSongs);
        if (logs.length > 0) {
          setActivityLogs(logs);
        }
        await recordDeviceActivity(activeUser);
        return;
      }

      // 2. Offline / local fallback
      const activeSongs = await getLocalSongs();
      const binSongs = await getRecoveryBinSongs();
      setSongs(activeSongs);
      setDeletedSongs(binSongs);
    } catch (err) {
      console.error('Failed to load songs from IndexedDB/Cloud:', err);
      const activeSongs = await getLocalSongs();
      const binSongs = await getRecoveryBinSongs();
      setSongs(activeSongs);
      setDeletedSongs(binSongs);
    }
  }, [user]);

  // Audio Player Hook (Playing REAL audio from IndexedDB, synchronized with active filtered & sorted list)
  const currentQueue = activePlaylist.length > 0 ? activePlaylist : songs;
  const player = useAudioPlayer(currentQueue, (newSong) => {
    player.playSong(newSong);
  });

  // Revalidate live session with backend safely without false logouts
  const checkLiveSession = useCallback(async (localUser: UserProfile | null): Promise<boolean> => {
    if (!navigator.onLine || !localUser) return true;

    try {
      const { profile: backendProfile, isRevoked, reason } = await revalidateSession();

      if (isRevoked) {
        console.warn('[Auth] Session revoked or expired. Prompting re-login.');
        setUser(null);
        await setAppSetting('currentUser', null);
        setRevocationMessage(reason || 'Your account access has been revoked or your session has expired.');
        navigateTo('login');
        return false;
      } else if (backendProfile) {
        setUser((prev) => {
          if (!prev) return backendProfile;
          if (
            prev.id !== backendProfile.id ||
            prev.role !== backendProfile.role ||
            prev.status !== backendProfile.status ||
            prev.fullName !== backendProfile.fullName
          ) {
            setAppSetting('currentUser', backendProfile);
            return backendProfile;
          }
          return prev;
        });
      }
      return true;
    } catch (err) {
      console.error('[Auth] Error revalidating session:', err);
      return true;
    }
  }, [navigateTo]);

  // Initial load from IndexedDB and persistent user session (RUNS STRICTLY ONCE ON MOUNT)
  useEffect(() => {
    if (isInitializedRef.current) return;
    isInitializedRef.current = true;

    async function init() {
      // 1. One-time initial clean-up (runs once on device, protects future user data)
      const hasCleaned = await getAppSetting<boolean>('hasCleanedInitialData_v2', false);
      if (!hasCleaned) {
        await clearAllPrograms();
        await cleanupSongsKeepOnlyAalokaye();
        await setAppSetting('hasCleanedInitialData_v2', true);
      }

      // 2. Preload Aalokaye Sri Baala Krishnam if not yet present in local storage
      const existingSongs = await getLocalSongs();
      const hasAalokaye = existingSongs.some(
        (s) =>
          (s.title && s.title.toLowerCase().includes('aalokaye')) ||
          (s.originalFilename && s.originalFilename.toLowerCase().includes('aalokaye'))
      );

      if (!hasAalokaye) {
        try {
          const res = await fetch('/audio/Aalokaye_Sri_Baala_Krishnam.aac');
          if (res.ok) {
            const blob = await res.blob();
            const aalokayeSong: Song = {
              id: 'a10ca7e0-0000-4000-8000-000000000001',
              title: 'Aalokaye Sri Baala Krishnam',
              originalFilename: 'Aalokaye Sri Baala Krishnam.aac',
              fileType: 'audio/aac',
              fileSize: blob.size,
              duration: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              isFavorite: true,
              isLocalAvailable: true,
              syncStatus: 'local_only',
              ragam: 'Hamsanandi / Traditional',
              talam: 'Adi',
              composer: 'Narayana Teertha',
              category: 'Tarangam',
              isDeleted: false,
              uploadedByName: 'SK',
            };
            await saveSongWithBlob(aalokayeSong, blob);
          }
        } catch (fetchErr) {
          console.warn('[Init] Could not load pre-bundled Aalokaye audio:', fetchErr);
        }
      }

      // 3. Restore saved user session if exists
      const savedUser = await getAppSetting<UserProfile | null>('currentUser', null);
      if (savedUser) {
        setUser(savedUser);
        if (savedUser.status === 'APPROVED') {
          // Only switch view if user is currently on an auth intro screen
          setCurrentView((prev) => {
            if (prev === 'welcome' || prev === 'login') {
              const hash = window.location.hash.replace(/^#/, '') as AppView;
              const validViews: AppView[] = ['library', 'programs', 'player', 'settings', 'activity'];
              return validViews.includes(hash) ? hash : 'library';
            }
            return prev;
          });
        }
      }

      // 4. Verify/refresh session BEFORE cloud fetch so expired tokens do not return empty RLS lists
      const isSessionValid = await checkLiveSession(savedUser);

      // 5. Load songs from local storage & cloud
      await refreshLibraryFromDB(isSessionValid ? savedUser : null);
      setIsDbInitialized(true);
    }
    init();
  }, []); // Run strictly once on mount!

  // Online / offline listeners & auto-sync when network returns or window becomes active
  useEffect(() => {
    let lastSyncTime = 0;
    const SYNC_THROTTLE_MS = 20000; // 20s throttle to avoid mobile tab tap re-render loops

    const handleOnline = async () => {
      setIsOnline(true);
      if (user && user.status === 'APPROVED') {
        await checkLiveSession(user);
        await syncAll(user);
        await refreshLibraryFromDB(user);
      }
    };

    const handleOffline = () => setIsOnline(false);

    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && user && user.status === 'APPROVED' && navigator.onLine) {
        const now = Date.now();
        if (now - lastSyncTime > SYNC_THROTTLE_MS) {
          lastSyncTime = now;
          await checkLiveSession(user);
          await syncAll(user);
          await refreshLibraryFromDB(user);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user, checkLiveSession, refreshLibraryFromDB]);

  const handleLoginSuccess = async (profile: UserProfile) => {
    setUser(profile);
    await setAppSetting('currentUser', profile);
    setRevocationMessage(null);

    if (profile.status === 'APPROVED') {
      navigateTo('library');
      await refreshLibraryFromDB(profile);
      syncAll(profile)
        .then(() => refreshLibraryFromDB(profile))
        .catch((err) => console.warn('[Sync] Post-login background sync warning:', err));
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    setUser(null);
    await setAppSetting('currentUser', null);
    setRevocationMessage(null);
    player.pause();
    navigateTo('welcome');
  };

  // Import files from user's phone / computer
  const handleImportFiles = async (files: FileList | File[]) => {
    setImportFailures([]);
    const result = await importAudioFiles(files, (current, total, fileName) => {
      setImportProgress({ current, total, currentFileName: fileName });
    });

    setImportProgress(null);

    if (result.failures.length > 0) {
      setImportFailures(result.failures);
    }

    if (result.importedSongs.length > 0) {
      // 1. Process imported songs: if online, upload; if offline, queue persistent upload
      if (user && user.status === 'APPROVED') {
        if (navigator.onLine) {
          for (const s of result.importedSongs) {
            const blob = await getSongAudioBlob(s.id);
            if (blob) {
              await uploadSongToCloud(s, blob, user);
            }
          }
        } else {
          // Queue offline uploads so they automatically sync upon reconnection
          for (const s of result.importedSongs) {
            await queueOfflineOperation('UPLOAD', s.id, {
              title: s.title,
              originalFilename: s.originalFilename,
            });
          }
        }
      }

      await refreshLibraryFromDB();

      // If nothing is playing, load first imported song
      if (!player.currentSong) {
        player.playSong(result.importedSongs[0]);
      }
    }
  };

  // Confirm incoming shared audio tracks (from Android Share Target / WhatsApp)
  const handleConfirmIncomingShare = async (
    itemsWithMetadata: { file: Blob | File; title: string; category: DanceCategory }[]
  ) => {
    setImportProgress({
      current: 0,
      total: itemsWithMetadata.length,
      currentFileName: 'Importing shared audio tracks...',
    });

    try {
      for (let i = 0; i < itemsWithMetadata.length; i++) {
        const item = itemsWithMetadata[i];
        setImportProgress({
          current: i + 1,
          total: itemsWithMetadata.length,
          currentFileName: item.title,
        });

        const duration = await extractAudioDuration(item.file).catch(() => null);
        const songId = generateUUID();

        const newSong: Song = {
          id: songId,
          title: item.title,
          originalFilename: item.file instanceof File ? item.file.name : `${item.title.replace(/[^a-zA-Z0-9_-]/g, '_')}.mp3`,
          fileType: item.file.type || 'audio/mpeg',
          fileSize: item.file.size,
          duration: duration || null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          isFavorite: false,
          isLocalAvailable: true,
          syncStatus: 'local_only',
          ragam: 'Various',
          talam: 'Adi (8 beats)',
          composer: user?.fullName ? `Shared by ${user.fullName}` : 'Shared Audio',
          category: item.category,
          isDeleted: false,
          uploadedBy: user?.id,
          uploadedByName: user?.fullName || user?.username || 'member',
        };

        // 1. Save locally in IndexedDB first
        await saveSongWithBlob(newSong, item.file);

        // 2. If online and approved, upload to Supabase or queue offline operation
        if (navigator.onLine && user && user.status === 'APPROVED') {
          try {
            const uploadRes = await uploadSongToCloud(newSong, item.file, user);
            if (!uploadRes.success) {
              await queueOfflineOperation('UPLOAD', newSong.id, {
                title: newSong.title,
                category: newSong.category,
              });
            }
          } catch {
            await queueOfflineOperation('UPLOAD', newSong.id, {
              title: newSong.title,
              category: newSong.category,
            });
          }
        } else if (user && user.status === 'APPROVED') {
          await queueOfflineOperation('UPLOAD', newSong.id, {
            title: newSong.title,
            category: newSong.category,
          });
        }
      }

      // 3. Clear temporary incoming share IndexedDB store
      await clearAllSharedFiles();
      setIncomingSharedFiles([]);

      // 4. Refresh library state
      await refreshLibraryFromDB(user);
    } catch (err) {
      console.error('Failed to import shared audio tracks:', err);
    } finally {
      setImportProgress(null);
    }
  };

  const handleCancelIncomingShare = async () => {
    await clearAllSharedFiles();
    setIncomingSharedFiles([]);
  };

  // Rename song (Offline-first with cloud sync)
  const handleRenameSong = async (songId: string, newTitle: string) => {
    const target = songs.find((s) => s.id === songId);
    if (!target) return;
    const oldTitle = target.title;

    if (navigator.onLine && user && user.status === 'APPROVED') {
      await cloudRenameSong(songId, newTitle, user);
    } else {
      await renameSong(songId, newTitle);
      if (user && user.status === 'APPROVED') {
        await queueOfflineOperation('RENAME', songId, { newTitle, oldTitle });
      }
    }
    await refreshLibraryFromDB();

    // Update currently playing track metadata without restarting audio playback
    if (player.currentSong?.id === songId) {
      player.updateCurrentSongMetadata(songId, { title: newTitle });
    }
  };

  // Delete song (move to recovery bin / trash) - Allowed for both Teacher and Student
  const handleDeleteSong = async (songId: string) => {
    const target = songs.find((s) => s.id === songId);
    if (!target) return;

    // If playing this song, pause
    if (player.currentSong?.id === songId) {
      player.pause();
    }

    if (navigator.onLine && user && user.status === 'APPROVED') {
      await cloudSoftDeleteSong(songId, user);
    } else {
      await deleteLocalSong(songId, true);
      if (user && user.status === 'APPROVED') {
        await queueOfflineOperation('DELETE', songId, { title: target.title });
      }
    }
    await refreshLibraryFromDB();
  };

  // Restore song from recovery bin - Allowed for both Teacher and Student
  const handleRestoreSong = async (songId: string) => {
    const target = deletedSongs.find((s) => s.id === songId);
    if (!target) return;

    if (navigator.onLine && user && user.status === 'APPROVED') {
      await cloudRestoreSong(songId, user);
    } else {
      await restoreLocalSong(songId);
      if (user && user.status === 'APPROVED') {
        await queueOfflineOperation('RESTORE', songId, { title: target.title });
      }
    }
    await refreshLibraryFromDB();
  };

  // Download song from Supabase Storage for offline practice
  const handleDownloadSong = async (song: Song) => {
    await downloadTrack(song, user);
    await refreshLibraryFromDB();
  };

  // Bulk Download selected tracks
  const handleBulkDownload = async (songIds: string[]) => {
    const targetSongs = songs.filter((s) => songIds.includes(s.id) && !s.isLocalAvailable);
    if (targetSongs.length === 0) return;
    try {
      await downloadTracksBatch(targetSongs, user, (progress) => {
        setDownloadBatchProgress(progress);
      });
    } finally {
      setDownloadBatchProgress(null);
      await refreshLibraryFromDB();
    }
  };

  // Download entire repertoire for full offline capability
  const handleDownloadAll = async () => {
    try {
      await downloadEntireRepertoire(songs, user, (progress) => {
        setDownloadBatchProgress(progress);
      });
    } finally {
      setDownloadBatchProgress(null);
      await refreshLibraryFromDB();
    }
  };

  // Manual Sync trigger
  const handleManualSync = async () => {
    if (user && user.status === 'APPROVED' && navigator.onLine) {
      await syncAll(user);
      await refreshLibraryFromDB(user);
    }
  };

  // Remove downloaded audio from device storage (Free up offline space without deleting from DB or app)
  const handleRemoveOfflineDownload = async (songId: string) => {
    const target = songs.find((s) => s.id === songId);
    if (!target) return;

    const res = await removeLocalSongAudio(songId);
    if (!res.success) {
      alert(res.error || 'Failed to remove offline download.');
      return;
    }

    if (player.currentSong?.id === songId) {
      player.playSong({ ...player.currentSong, isLocalAvailable: false });
    }

    await refreshLibraryFromDB(user);
  };

  // Bulk remove offline downloads
  const handleBulkRemoveOffline = async (songIds: string[]) => {
    const res = await bulkRemoveLocalSongAudio(songIds);
    await refreshLibraryFromDB(user);
    return res;
  };

  // Clear all offline audio cache
  const handleClearAllOfflineCache = async () => {
    const res = await clearAllLocalAudioCache();
    await refreshLibraryFromDB(user);
    return res;
  };

  // Permanent Delete Song - Allowed for both Teacher and Approved Students (Library Admins)
  const handlePermanentlyDeleteSong = async (
    songId: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!user || user.status !== 'APPROVED') {
      const err = 'Unauthorized: Only approved members can permanently delete songs.';
      alert(err);
      return { success: false, error: err };
    }

    const target = deletedSongs.find((s) => s.id === songId);
    if (!target) {
      return { success: false, error: 'Song not found in Recovery Bin.' };
    }

    const res = await cloudPermanentlyDeleteSong(target, user);
    if (!res.success) {
      alert(res.error || 'Could not permanently delete song.');
      return { success: false, error: res.error };
    }

    player.stopIfCurrentSong(songId);
    await refreshLibraryFromDB(user);
    return { success: true };
  };

  // Empty Recovery Bin - Allowed for both Teacher and Approved Students (Library Admins)
  const handleEmptyRecoveryBin = async () => {
    if (!user || user.status !== 'APPROVED') {
      alert('Unauthorized: Only approved members can empty the recovery bin.');
      return;
    }

    if (deletedSongs.length === 0) return;

    const blockedNames: string[] = [];
    for (const song of deletedSongs) {
      const res = await cloudPermanentlyDeleteSong(song, user);
      if (res.success) {
        player.stopIfCurrentSong(song.id);
      } else {
        blockedNames.push(song.title);
      }
    }

    await refreshLibraryFromDB(user);

    if (blockedNames.length > 0) {
      alert(
        `Could not permanently delete ${blockedNames.length} song(s) (${blockedNames.join(
          ', '
        )}) because they are still used in active dance programs. Remove them from those programs first.`
      );
    }
  };

  // Toggle favorite (Offline-first with resilient cloud user_favorites sync)
  const handleToggleFavorite = async (songId: string) => {
    const target = songs.find((s) => s.id === songId);
    if (!target) return;
    const newStatus = !target.isFavorite;

    // 1. Instant optimistic UI & player metadata update (without interrupting audio playback)
    setSongs((prev) => prev.map((s) => (s.id === songId ? { ...s, isFavorite: newStatus } : s)));
    player.updateCurrentSongMetadata(songId, { isFavorite: newStatus });

    // 2. Persist locally in IndexedDB
    await toggleSongFavorite(songId);

    // 3. Synchronize with cloud (or queue for sync if offline / sync fails)
    if (user && user.status === 'APPROVED') {
      const favRes = await syncFavoriteToCloud(songId, newStatus, user);
      if (!favRes.synced) {
        await queueOfflineOperation('FAVORITE', songId, { isFavorite: newStatus });
      }
    }

    await refreshLibraryFromDB(user);
  };

  // Bulk Delete (Moves to Recovery Bin)
  const handleBulkDelete = async (songIds: string[]) => {
    if (songIds.length === 0) return;
    if (player.currentSong && songIds.includes(player.currentSong.id)) {
      player.pause();
    }

    if (navigator.onLine && user && user.status === 'APPROVED') {
      for (const id of songIds) {
        await cloudSoftDeleteSong(id, user);
      }
    } else {
      await bulkDeleteSongs(songIds, true);
      if (user && user.status === 'APPROVED') {
        for (const id of songIds) {
          const t = songs.find((s) => s.id === id);
          await queueOfflineOperation('DELETE', id, { title: t?.title || 'Song' });
        }
      }
    }

    await refreshLibraryFromDB(user);
  };

  // Bulk Favorite / Unfavorite
  const handleBulkFavorite = async (songIds: string[], shouldFavorite: boolean) => {
    if (songIds.length === 0) return;

    setSongs((prev) =>
      prev.map((s) => (songIds.includes(s.id) ? { ...s, isFavorite: shouldFavorite } : s))
    );
    for (const id of songIds) {
      player.updateCurrentSongMetadata(id, { isFavorite: shouldFavorite });
    }

    await bulkFavoriteSongs(songIds, shouldFavorite);

    if (user && user.status === 'APPROVED') {
      for (const id of songIds) {
        const favRes = await syncFavoriteToCloud(id, shouldFavorite, user);
        if (!favRes.synced) {
          await queueOfflineOperation('FAVORITE', id, { isFavorite: shouldFavorite });
        }
      }
    }

    await refreshLibraryFromDB(user);
  };

  if (!isDbInitialized) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-3 border-sage border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-semibold text-charcoal">Loading Naatyavedam Library...</p>
        </div>
      </div>
    );
  }

  // If a logged-in user is PENDING approval, display the Pending Approval screen
  if (user && user.status === 'PENDING') {
    return (
      <PendingApprovalPage
        user={user}
        onApproved={async (updated) => {
          setUser(updated);
          await setAppSetting('currentUser', updated);
          navigateTo('library');
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  // Render view
  const renderViewContent = () => {
    switch (currentView) {
      case 'welcome':
        return <WelcomePage onNavigate={navigateTo} />;
      case 'login':
        return (
          <LoginPage
            onNavigate={navigateTo}
            onLoginSuccess={handleLoginSuccess}
            revocationMessage={revocationMessage}
          />
        );
      case 'register':
        return <RegisterPage onNavigate={navigateTo} />;
      case 'player':
        return (
          <PlayerPage
            song={player.currentSong}
            isPlaying={player.isPlaying}
            currentTime={player.currentTime}
            duration={player.duration}
            isLooping={player.isLooping}
            playbackRate={player.playbackRate}
            isLoadingAudio={player.isLoadingAudio}
            audioError={player.audioError}
            volume={player.volume}
            onTogglePlay={player.togglePlay}
            onSeek={player.seek}
            onNextSong={player.nextSong}
            onPrevSong={player.prevSong}
            onToggleLoop={player.toggleLoop}
            onSetPlaybackRate={player.setPlaybackRate}
            onSetVolume={player.setVolume}
            onToggleFavorite={handleToggleFavorite}
            onNavigate={navigateTo}
            onClearError={player.clearError}
            onDownloadSong={handleDownloadSong}
            onRemoveOfflineDownload={handleRemoveOfflineDownload}
          />
        );
      case 'programs':
        return (
          <ProgramsPage
            user={user}
            librarySongs={songs}
            currentSong={player.currentSong}
            isPlaying={player.isPlaying}
            isLoadingAudio={player.isLoadingAudio}
            onPlaySong={player.playSong}
            onTogglePlay={player.togglePlay}
            onQueueChange={setActivePlaylist}
          />
        );
      case 'settings':
        return (
          <SettingsPage
            user={user}
            onSignOut={handleSignOut}
            deletedSongs={deletedSongs}
            activityLogs={activityLogs}
            onRestoreSong={handleRestoreSong}
            onPermanentlyDeleteSong={handlePermanentlyDeleteSong}
            onEmptyRecoveryBin={handleEmptyRecoveryBin}
            onOpenInstall={() => setIsInstallModalOpen(true)}
            isStandalone={pwaInstall.isInstalled}
            songs={songs}
            syncState={syncState}
            onManualSync={handleManualSync}
            onNavigate={navigateTo}
            onLibraryRestored={() => refreshLibraryFromDB(user)}
            onRemoveOfflineDownload={handleRemoveOfflineDownload}
            onClearAllOfflineDownloads={handleClearAllOfflineCache}
          />
        );
      case 'activity':
        return (
          <ActivityPage
            activityLogs={activityLogs}
            librarySongs={songs}
            onPlaySong={player.playSong}
            onNavigate={navigateTo}
            onRefreshLogs={() => refreshLibraryFromDB(user)}
          />
        );
      case 'library':
      default:
        return (
          <LibraryPage
            songs={songs}
            currentSong={player.currentSong}
            isPlaying={player.isPlaying}
            isLoadingAudio={player.isLoadingAudio}
            user={user}
            onPlaySong={player.playSong}
            onTogglePlay={player.togglePlay}
            onToggleFavorite={handleToggleFavorite}
            onDeleteSong={handleDeleteSong}
            onRenameSong={handleRenameSong}
            onImportFiles={handleImportFiles}
            onBulkDelete={handleBulkDelete}
            onBulkFavorite={handleBulkFavorite}
            onActiveListChange={setActivePlaylist}
            importProgress={importProgress}
            importFailures={importFailures}
            onClearImportFailures={() => setImportFailures([])}
            onDownloadSong={handleDownloadSong}
            onBulkDownload={handleBulkDownload}
            onDownloadAll={handleDownloadAll}
            downloadBatchProgress={downloadBatchProgress}
            syncState={syncState}
            onManualSync={handleManualSync}
            isOnline={isOnline}
            showInstallBanner={!pwaInstall.isInstalled && !pwaInstall.isDismissed}
            onInstallPrompt={() => setIsInstallModalOpen(true)}
            onDismissInstallBanner={pwaInstall.dismissInstall}
            onRemoveOfflineDownload={handleRemoveOfflineDownload}
            onBulkRemoveOffline={handleBulkRemoveOffline}
          />
        );
    }
  };

  return (
    <>
      <AppLayout
        currentView={currentView}
        onNavigate={navigateTo}
        user={user}
        currentSong={player.currentSong}
        isPlaying={player.isPlaying}
        isLoadingAudio={player.isLoadingAudio}
        onTogglePlay={player.togglePlay}
        isOnline={isOnline}
      >
        <ErrorBoundary onReset={() => navigateTo('library')}>
          {renderViewContent()}
        </ErrorBoundary>
      </AppLayout>

      {/* Incoming Share Modal from Android Web Share Target */}
      {incomingSharedFiles.length > 0 && (
        <IncomingShareModal
          isOpen={incomingSharedFiles.length > 0}
          items={incomingSharedFiles}
          onConfirmImport={handleConfirmIncomingShare}
          onCancel={handleCancelIncomingShare}
        />
      )}

      {/* PWA Installation Guidance Modal */}
      <InstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        canInstall={pwaInstall.canInstall}
        onPromptInstall={pwaInstall.promptInstall}
      />
    </>
  );
};
