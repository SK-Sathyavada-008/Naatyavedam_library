import React, { useState, useEffect, useCallback } from 'react';
import {
  User,
  HardDrive,
  Trash2,
  LogOut,
  CheckCircle2,
  Users,
  History,
  RotateCcw,
  KeyRound,
  ShieldCheck,
  UserX,
  Check,
  X,
  RefreshCw,
  Copy,
  AlertTriangle,
  Smartphone,
  Download,
  FileArchive,
} from 'lucide-react';
import {
  UserProfile,
  Song,
  ActivityLogEntry,
  PasswordResetRequest,
  StorageEstimateInfo,
  AppView,
  SyncState,
} from '../types';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { Modal } from '../components/ui/Modal';
import { BackupModal } from '../components/pwa/BackupModal';
import { formatDate } from '../utils';
import {
  getDetailedStorageEstimate,
  requestPersistentStorage,
} from '../services/db';
import { checkSongDeletionSafety } from '../services/cloudLibrary';
import {
  fetchPendingStudents,
  fetchActiveStudents,
  approveStudent,
  rejectStudent,
  removeStudent,
  fetchPasswordResetRequests,
  approvePasswordReset,
} from '../services/auth';

export interface SettingsPageProps {
  user: UserProfile | null;
  onSignOut: () => void;
  deletedSongs: Song[];
  activityLogs: ActivityLogEntry[];
  onRestoreSong: (songId: string) => void;
  onPermanentlyDeleteSong: (songId: string) => Promise<{ success: boolean; error?: string }> | void;
  onEmptyRecoveryBin: () => Promise<void> | void;
  onRefreshUserData?: () => void;
  onOpenInstall?: () => void;
  isStandalone?: boolean;
  songs?: Song[];
  syncState?: SyncState;
  isOnline?: boolean;
  onManualSync?: () => Promise<void>;
  onNavigate?: (view: AppView) => void;
  onLibraryRestored?: () => void;
  onRemoveOfflineDownload?: (songId: string) => Promise<void>;
  onClearAllOfflineDownloads?: () => Promise<{ count: number; skipped: number }>;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  user,
  onSignOut,
  deletedSongs,
  activityLogs,
  onRestoreSong,
  onPermanentlyDeleteSong,
  onEmptyRecoveryBin,
  onOpenInstall,
  isStandalone = false,
  songs = [],
  syncState,
  isOnline,
  onManualSync,
  onNavigate,
  onLibraryRestored,
  onRemoveOfflineDownload,
  onClearAllOfflineDownloads,
}) => {
  const isTeacher = user?.role === 'TEACHER';
  const isLibraryAdmin = user?.status === 'APPROVED';

  // Modals
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState(false);
  const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
  const [isTeacherAdminModalOpen, setIsTeacherAdminModalOpen] = useState(false);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [isManageStorageModalOpen, setIsManageStorageModalOpen] = useState(false);
  const [songToPermanentlyDelete, setSongToPermanentlyDelete] = useState<Song | null>(null);
  const [permanentDeleteCheck, setPermanentDeleteCheck] = useState<{
    checking: boolean;
    canDelete: boolean;
    activePrograms: { id: string; title: string }[];
    sharesStorageAsset: boolean;
  } | null>(null);
  const [isPurgingSong, setIsPurgingSong] = useState(false);

  // Storage & Sync Metrics (Requirement 3)
  const downloadedCount = songs.filter((s) => s.isLocalAvailable && !s.isDeleted).length;
  const awaitingDownloadCount = songs.filter((s) => !s.isLocalAvailable && !s.isDeleted).length;
  const unsyncedLocalSongsCount = songs.filter(
    (s) =>
      !s.isDeleted &&
      s.isLocalAvailable &&
      (s.syncStatus === 'local_only' || s.syncStatus === 'pending_upload')
  ).length;
  const awaitingUploadCount = Math.max(syncState?.pendingCount ?? 0, unsyncedLocalSongsCount);
  const online = isOnline ?? navigator.onLine;
  const syncStatus = syncState?.isSyncing
    ? 'Syncing with cloud...'
    : !online
    ? 'Offline'
    : syncState?.error
    ? 'Sync Error'
    : awaitingUploadCount > 0
    ? 'Pending Upload'
    : 'Fully Synchronized';

  // Offline Storage Info
  const [isStoragePersisted, setIsStoragePersisted] = useState(false);
  const [storageInfo, setStorageInfo] = useState<StorageEstimateInfo | null>(null);

  const loadStorageInfo = useCallback(async () => {
    try {
      const info = await getDetailedStorageEstimate();
      setStorageInfo(info);
      setIsStoragePersisted(info.isPersisted);
    } catch (e) {
      console.warn('Storage estimate failed:', e);
    }
  }, []);

  useEffect(() => {
    loadStorageInfo();
  }, [loadStorageInfo]);

  // Teacher Administration Data
  const [activeTab, setActiveTab] = useState<'pending' | 'students' | 'resets'>('pending');
  const [pendingStudents, setPendingStudents] = useState<UserProfile[]>([]);
  const [activeStudents, setActiveStudents] = useState<UserProfile[]>([]);
  const [resetRequests, setResetRequests] = useState<PasswordResetRequest[]>([]);
  const [isTeacherDataLoading, setIsTeacherDataLoading] = useState(false);
  const [actionSuccessMessage, setActionSuccessMessage] = useState<string | null>(null);

  // Student Removal Confirmation
  const [studentToRemove, setStudentToRemove] = useState<UserProfile | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);

  // Approved Password Reset Code Display Modal
  const [revealedResetCode, setRevealedResetCode] = useState<{ code: string; username: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Empty Bin Confirmation Modal
  const [isEmptyBinConfirmOpen, setIsEmptyBinConfirmOpen] = useState(false);

  // Load teacher management data
  const loadTeacherAdminData = useCallback(async () => {
    if (!isTeacher) return;
    setIsTeacherDataLoading(true);
    try {
      const [pending, active, resets] = await Promise.all([
        fetchPendingStudents(),
        fetchActiveStudents(),
        fetchPasswordResetRequests(),
      ]);
      setPendingStudents(pending);
      setActiveStudents(active);
      setResetRequests(resets);
    } catch (e) {
      console.error('Failed to load teacher admin data:', e);
    } finally {
      setIsTeacherDataLoading(false);
    }
  }, [isTeacher]);

  useEffect(() => {
    if (isTeacher) {
      loadTeacherAdminData();
    }
  }, [isTeacher, loadTeacherAdminData]);

  const handleRequestStorage = async () => {
    const granted = await requestPersistentStorage();
    setIsStoragePersisted(granted);
    await loadStorageInfo();
    alert(
      granted
        ? 'Offline storage protection enabled! Your downloaded songs are protected against automatic clearing.'
        : 'Storage protection status updated.'
    );
  };

  const handleOpenPermanentDeleteConfirm = async (song: Song) => {
    setSongToPermanentlyDelete(song);
    setPermanentDeleteCheck({
      checking: true,
      canDelete: true,
      activePrograms: [],
      sharesStorageAsset: false,
    });
    const safety = await checkSongDeletionSafety(song);
    setPermanentDeleteCheck({
      checking: false,
      canDelete: safety.canDelete,
      activePrograms: safety.activePrograms,
      sharesStorageAsset: safety.sharesStorageAsset,
    });
  };

  // Teacher approves student
  const handleApproveStudent = async (studentId: string) => {
    const res = await approveStudent(studentId);
    if (res.success) {
      setActionSuccessMessage('Student registration approved! They now have library access.');
      await loadTeacherAdminData();
      setTimeout(() => setActionSuccessMessage(null), 4000);
    } else {
      alert(res.error || 'Failed to approve student');
    }
  };

  // Teacher rejects student
  const handleRejectStudent = async (studentId: string) => {
    if (!confirm('Reject this student registration request?')) return;
    const res = await rejectStudent(studentId);
    if (res.success) {
      setActionSuccessMessage('Student registration request rejected.');
      await loadTeacherAdminData();
      setTimeout(() => setActionSuccessMessage(null), 4000);
    } else {
      alert(res.error || 'Failed to reject student');
    }
  };

  // Teacher removes active student
  const handleConfirmRemoveStudent = async () => {
    if (!studentToRemove) return;
    setIsRemoving(true);
    try {
      const res = await removeStudent(studentToRemove.id);
      if (res.success) {
        setActionSuccessMessage(`Student @${studentToRemove.username} removed. Access revoked immediately.`);
        setStudentToRemove(null);
        await loadTeacherAdminData();
        setTimeout(() => setActionSuccessMessage(null), 4000);
      } else {
        alert(res.error || 'Failed to remove student');
      }
    } finally {
      setIsRemoving(false);
    }
  };

  // Teacher approves password reset
  const handleApproveReset = async (requestId: string) => {
    const res = await approvePasswordReset(requestId);
    if (res.success && res.resetCode) {
      const targetReq = resetRequests.find((r) => r.id === requestId);
      setRevealedResetCode({
        code: res.resetCode,
        username: targetReq?.username || 'student',
      });
      await loadTeacherAdminData();
    } else {
      alert(res.error || 'Failed to approve reset request');
    }
  };

  const handleCopyCode = () => {
    if (!revealedResetCode) return;
    navigator.clipboard.writeText(revealedResetCode.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  return (
    <div className="flex-1 flex flex-col p-4 sm:p-6 w-full space-y-6">
      {/* Page Title */}
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-charcoal">Account & Settings</h2>
        <p className="text-sm text-charcoal-muted mt-0.5">
          Manage your profile, dance school accounts, and offline storage
        </p>
      </div>

      {/* Profile Card */}
      <Card className="flex items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-sage-light text-sage flex items-center justify-center flex-shrink-0">
          <User className="w-7 h-7" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-charcoal truncate">
              {user?.fullName || 'Kuchipudi Member'}
            </h3>
            <Badge variant={isTeacher ? 'sage' : 'neutral'} size="sm">
              {user?.role}
            </Badge>
          </div>
          <p className="text-xs text-charcoal-muted mt-0.5">
            @{user?.username || 'member'} • Joined {user ? formatDate(user.createdAt) : 'Recently'}
          </p>
          <div className="flex items-center gap-1 text-[11px] text-sage font-medium mt-1">
            <CheckCircle2 className="w-3 h-3" />
            <span>Approved {isTeacher ? 'Teacher / Administrator' : 'Dance Student'}</span>
          </div>
        </div>
      </Card>

      {/* Teacher Administration Hub (Teacher Only) */}
      {isTeacher && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-charcoal-muted">
              Teacher Administration
            </h4>
            <span className="text-[11px] font-semibold text-sage flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Full School Controls</span>
            </span>
          </div>

          <Card className="space-y-4 border-sage-border bg-sage-light/20">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-sage-light text-sage flex items-center justify-center">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-charcoal">Student & Account Management</h4>
                  <p className="text-xs text-charcoal-muted">
                    {pendingStudents.length} pending registration{pendingStudents.length === 1 ? '' : 's'} •{' '}
                    {resetRequests.length} reset request{resetRequests.length === 1 ? '' : 's'}
                  </p>
                </div>
              </div>

              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  loadTeacherAdminData();
                  setIsTeacherAdminModalOpen(true);
                }}
                className="text-xs font-semibold"
              >
                Manage School
              </Button>
            </div>

            {/* Quick Pending Registrations Summary */}
            {pendingStudents.length > 0 && (
              <div className="pt-2 border-t border-sage-border/60">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-charcoal">
                    Pending Approvals ({pendingStudents.length})
                  </span>
                  <button
                    onClick={() => {
                      setActiveTab('pending');
                      setIsTeacherAdminModalOpen(true);
                    }}
                    className="text-xs font-medium text-sage-hover hover:underline"
                  >
                    View All &rarr;
                  </button>
                </div>
                <div className="space-y-1.5">
                  {pendingStudents.slice(0, 2).map((s) => (
                    <div
                      key={s.id}
                      className="p-2.5 rounded-lg bg-canvas-card border border-border flex items-center justify-between"
                    >
                      <div className="min-w-0 pr-2">
                        <span className="text-xs font-bold text-charcoal block truncate">{s.fullName}</span>
                        <span className="text-[11px] text-charcoal-muted">@{s.username}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="sage-subtle"
                          size="sm"
                          onClick={() => handleApproveStudent(s.id)}
                          className="text-xs h-7 px-2"
                        >
                          <Check className="w-3.5 h-3.5 mr-1" />
                          Approve
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleRejectStudent(s.id)}
                          className="text-xs h-7 px-2 text-red-600 hover:text-red-700"
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Mobile App Setup */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-charcoal">
            <Smartphone className="w-4 h-4 text-sage" />
            <h4 className="text-sm font-semibold">Mobile App Setup</h4>
          </div>
          {isStandalone ? (
            <Badge variant="sage" size="sm">Installed</Badge>
          ) : (
            <Badge variant="neutral" size="sm">Web View</Badge>
          )}
        </div>

        <p className="text-xs text-charcoal-muted leading-relaxed">
          {isStandalone
            ? 'Naatyavedam Library is installed on your phone for offline rehearsals and quick audio sharing.'
            : 'Install this app on your phone home screen for full-screen offline use and easy WhatsApp audio sharing.'}
        </p>

        {isStandalone && (
          <div className="p-2.5 rounded-xl bg-sage-light/40 border border-sage/30 text-xs text-charcoal space-y-1.5">
            <span className="font-semibold text-sage-hover block">
              WhatsApp Audio Sharing Guide:
            </span>
            <p className="text-[11px] text-charcoal-muted leading-relaxed">
              1. In WhatsApp, tap or long-press the audio file, then tap the <strong>three dots menu (⋮) &rarr; Share</strong> (do not use the Forward arrow).<br />
              2. Select <strong>Naatyavedam Library</strong> from Android&apos;s share list.<br />
              3. <em>Note:</em> If the icon doesn&apos;t appear yet, remove the app icon from your home screen and install it again from Chrome.
            </p>
          </div>
        )}

        {!isStandalone && onOpenInstall && (
          <div className="pt-1">
            <Button
              variant="primary"
              size="sm"
              onClick={onOpenInstall}
              className="w-full flex items-center justify-center gap-1.5 text-xs font-semibold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install App on Android / Home Screen</span>
            </Button>
          </div>
        )}
      </Card>

      {/* Storage & Cloud Synchronization Hub (Requirement 3) */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-charcoal">
            <HardDrive className="w-4 h-4 text-sage" />
            <h4 className="text-sm font-semibold">Storage &amp; Synchronization</h4>
          </div>
          <Badge
            variant={
              syncStatus === 'Syncing with cloud...'
                ? 'sage'
                : syncStatus === 'Offline' || syncStatus === 'Pending Upload'
                ? 'warning'
                : 'neutral'
            }
            size="sm"
          >
            {syncStatus}
          </Badge>
        </div>

        <p className="text-xs text-charcoal-muted leading-relaxed">
          Music tracks are saved on your device so you can rehearse uninterrupted without internet.
        </p>

        {/* Live Storage Meter */}
        {storageInfo && storageInfo.quotaBytes > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="flex justify-between text-xs text-charcoal-muted">
              <span>Storage Used: {(storageInfo.usageBytes / 1024 / 1024).toFixed(1)} MB</span>
              <span>Available: {(storageInfo.quotaBytes / 1024 / 1024 / 1024).toFixed(1)} GB</span>
            </div>
            <div className="w-full bg-border rounded-full h-2 overflow-hidden">
              <div
                className="bg-sage h-2 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(1, isNaN(storageInfo.percentageUsed) ? 1 : storageInfo.percentageUsed))}%` }}
              />
            </div>
          </div>
        )}

        {/* Repertoire Storage Metrics Grid (Requirement 3) */}
        <div className="grid grid-cols-3 gap-2 pt-1 text-center">
          <div className="p-2.5 rounded-xl bg-canvas-subtle border border-border/60">
            <span className="text-base font-bold text-charcoal block leading-none">
              {downloadedCount}
            </span>
            <span className="text-[10px] sm:text-[11px] text-charcoal-muted mt-1 block">
              Downloaded Songs
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-canvas-subtle border border-border/60">
            <span className="text-base font-bold text-charcoal block leading-none">
              {awaitingUploadCount}
            </span>
            <span className="text-[10px] sm:text-[11px] text-charcoal-muted mt-1 block">
              Awaiting Upload
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-canvas-subtle border border-border/60">
            <span className="text-base font-bold text-charcoal block leading-none">
              {awaitingDownloadCount}
            </span>
            <span className="text-[10px] sm:text-[11px] text-charcoal-muted mt-1 block">
              Awaiting Download
            </span>
          </div>
        </div>

        {/* Repertoire Protection Guarantee (Requirement 3) */}
        <div className="p-2.5 rounded-xl bg-sage-light/40 border border-sage/30 flex items-start gap-2 text-xs text-charcoal">
          <ShieldCheck className="w-4 h-4 text-sage flex-shrink-0 mt-0.5" />
          <span className="text-[11px] leading-relaxed text-charcoal-muted">
            <strong className="text-charcoal font-semibold">Protected Repertoire:</strong> Local audio files are never automatically deleted from your phone or tablet just to save space. Your rehearsals always remain offline-ready.
          </span>
        </div>

        <div className="pt-1 flex items-center justify-between gap-2">
          <span className="text-xs text-charcoal-muted">
            {isStoragePersisted ? 'Storage status: Protected' : 'Storage status: Standard'}
          </span>
          <div className="flex items-center gap-1.5">
            {onManualSync && (
              <Button
                variant="secondary"
                size="sm"
                onClick={onManualSync}
                className="text-xs"
              >
                <RefreshCw className="w-3 h-3 mr-1" />
                <span>Sync Now</span>
              </Button>
            )}
            {!isStoragePersisted && (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleRequestStorage}
                className="text-xs"
              >
                Protect Storage
              </Button>
            )}
          </div>
        </div>

        {/* Device Storage Management Control */}
        <div className="pt-2 border-t border-border flex items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-charcoal block">Manage Offline Audio</span>
            <span className="text-[11px] text-charcoal-muted block">
              {downloadedCount} song{downloadedCount === 1 ? '' : 's'} stored on device
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setIsManageStorageModalOpen(true)}
            className="text-xs flex items-center gap-1.5"
          >
            <HardDrive className="w-3.5 h-3.5 text-sage" />
            <span>Manage Storage</span>
          </Button>
        </div>
      </Card>

      {/* School & Library Management */}
      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-charcoal-muted px-1">
          Library Management
        </h4>

        {/* Backup & Recovery Hub (Requirement 1) */}
        <button
          onClick={() => setIsBackupModalOpen(true)}
          className="w-full p-3.5 rounded-xl border border-border bg-canvas-card hover:bg-canvas-subtle flex items-center justify-between transition-colors text-left"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-sage-light text-sage flex items-center justify-center">
              <FileArchive className="w-4 h-4" />
            </div>
            <div>
              <span className="text-sm font-medium text-charcoal block">Backup &amp; Restore</span>
              <span className="text-xs text-charcoal-muted">
                Export portable .zip archive or restore repertoire
              </span>
            </div>
          </div>
          <span className="text-xs font-medium text-sage-hover">Open Hub</span>
        </button>

        {/* Recovery Bin */}
        <button
          onClick={() => setIsRecoveryModalOpen(true)}
          className="w-full p-3.5 rounded-xl border border-border bg-canvas-card hover:bg-canvas-subtle flex items-center justify-between transition-colors text-left"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-red-50 text-red-600 flex items-center justify-center">
              <Trash2 className="w-4 h-4" />
            </div>
            <div>
              <span className="text-sm font-medium text-charcoal block">Recovery Bin (Trash)</span>
              <span className="text-xs text-charcoal-muted">
                {deletedSongs.length} {deletedSongs.length === 1 ? 'song' : 'songs'} in recovery
              </span>
            </div>
          </div>
          <span className="text-xs font-medium text-sage-hover">View Bin</span>
        </button>

        {/* Activity Timeline (Requirement 4) */}
        <button
          onClick={() => {
            if (onNavigate) {
              onNavigate('activity');
            } else {
              setIsActivityModalOpen(true);
            }
          }}
          className="w-full p-3.5 rounded-xl border border-border bg-canvas-card hover:bg-canvas-subtle flex items-center justify-between transition-colors text-left"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-canvas-subtle text-charcoal flex items-center justify-center">
              <History className="w-4 h-4" />
            </div>
            <div>
              <span className="text-sm font-medium text-charcoal block">Activity Timeline</span>
              <span className="text-xs text-charcoal-muted">Uploads, renames and changes</span>
            </div>
          </div>
          <span className="text-xs font-medium text-sage-hover">View Timeline &rarr;</span>
        </button>
      </div>

      {/* Application Information */}
      <div className="p-4 rounded-xl bg-canvas-subtle/70 border border-border/80 text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-charcoal-muted">Application</span>
          <span className="font-semibold text-charcoal">Naatyavedam Library</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-charcoal-muted">School Access</span>
          <span className="font-semibold text-sage">Verified Member Library</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-charcoal-muted">Offline Playback</span>
          <span className="font-semibold text-charcoal">Enabled for Rehearsals</span>
        </div>
      </div>

      {/* Sign Out Button */}
      <div className="pt-2">
        <Button
          variant="secondary"
          size="lg"
          onClick={onSignOut}
          className="w-full flex items-center justify-center gap-2 text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign Out</span>
        </Button>
      </div>

      {/* ============================================================================== */}
      {/* MODALS */}
      {/* ============================================================================== */}

      {/* Teacher Administration Modal */}
      <Modal
        isOpen={isTeacherAdminModalOpen}
        onClose={() => setIsTeacherAdminModalOpen(false)}
        title="Dance School Administration"
        description="Manage student registrations, active accounts, and password resets."
      >
        <div className="space-y-4 py-1">
          {actionSuccessMessage && (
            <div className="p-2.5 rounded-xl bg-sage-light border border-sage-border text-xs text-sage-hover flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>{actionSuccessMessage}</span>
            </div>
          )}

          {/* Navigation Tabs */}
          <div className="flex border-b border-border text-xs font-semibold">
            <button
              onClick={() => setActiveTab('pending')}
              className={`pb-2 px-3 border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'pending'
                  ? 'border-sage text-sage-hover'
                  : 'border-transparent text-charcoal-muted hover:text-charcoal'
              }`}
            >
              <span>Pending Approvals</span>
              {pendingStudents.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-sage text-canvas text-[10px]">
                  {pendingStudents.length}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('students')}
              className={`pb-2 px-3 border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'students'
                  ? 'border-sage text-sage-hover'
                  : 'border-transparent text-charcoal-muted hover:text-charcoal'
              }`}
            >
              <span>Active Students</span>
              <span className="text-[11px] text-charcoal-muted">({activeStudents.length})</span>
            </button>
            <button
              onClick={() => setActiveTab('resets')}
              className={`pb-2 px-3 border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'resets'
                  ? 'border-sage text-sage-hover'
                  : 'border-transparent text-charcoal-muted hover:text-charcoal'
              }`}
            >
              <span>Password Resets</span>
              {resetRequests.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-500 text-white text-[10px]">
                  {resetRequests.length}
                </span>
              )}
            </button>
          </div>

          {/* Tab 1: Pending Approvals */}
          {activeTab === 'pending' && (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between text-xs text-charcoal-muted px-1">
                <span>Registration requests requiring teacher verification</span>
                <button
                  onClick={loadTeacherAdminData}
                  className="flex items-center gap-1 text-sage-hover hover:underline"
                >
                  <RefreshCw className={`w-3 h-3 ${isTeacherDataLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {pendingStudents.length === 0 ? (
                <div className="text-center py-8 text-charcoal-muted text-xs bg-canvas-subtle/50 rounded-xl border border-dashed border-border">
                  No pending student registration requests.
                </div>
              ) : (
                pendingStudents.map((s) => (
                  <div
                    key={s.id}
                    className="p-3 rounded-xl border border-border bg-canvas-card flex items-center justify-between"
                  >
                    <div className="min-w-0 pr-2 text-left">
                      <h5 className="text-sm font-semibold text-charcoal truncate">{s.fullName}</h5>
                      <p className="text-xs text-charcoal-muted">
                        @{s.username} • Submitted {formatDate(s.createdAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleApproveStudent(s.id)}
                        className="text-xs h-8 px-2.5"
                      >
                        <Check className="w-3.5 h-3.5 mr-1" />
                        Approve
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleRejectStudent(s.id)}
                        className="text-xs h-8 px-2.5 text-red-600 hover:text-red-700"
                        title="Reject registration"
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 2: Active Students */}
          {activeTab === 'students' && (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between text-xs text-charcoal-muted px-1">
                <span>Enrolled students with music library access</span>
                <button
                  onClick={loadTeacherAdminData}
                  className="flex items-center gap-1 text-sage-hover hover:underline"
                >
                  <RefreshCw className={`w-3 h-3 ${isTeacherDataLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {activeStudents.length === 0 ? (
                <div className="text-center py-8 text-charcoal-muted text-xs bg-canvas-subtle/50 rounded-xl border border-dashed border-border">
                  No enrolled students currently registered.
                </div>
              ) : (
                activeStudents.map((s) => (
                  <div
                    key={s.id}
                    className="p-3 rounded-xl border border-border bg-canvas-card flex items-center justify-between"
                  >
                    <div className="min-w-0 pr-2 text-left">
                      <h5 className="text-sm font-semibold text-charcoal truncate">{s.fullName}</h5>
                      <p className="text-xs text-charcoal-muted">
                        @{s.username} • Enrolled {s.approvedAt ? formatDate(s.approvedAt) : formatDate(s.createdAt)}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setStudentToRemove(s)}
                      className="text-xs h-8 px-2.5 text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200"
                      title="Remove student from school"
                    >
                      <UserX className="w-3.5 h-3.5 mr-1" />
                      Remove
                    </Button>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 3: Password Resets */}
          {activeTab === 'resets' && (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between text-xs text-charcoal-muted px-1">
                <span>Student password reset requests</span>
                <button
                  onClick={loadTeacherAdminData}
                  className="flex items-center gap-1 text-sage-hover hover:underline"
                >
                  <RefreshCw className={`w-3 h-3 ${isTeacherDataLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {resetRequests.length === 0 ? (
                <div className="text-center py-8 text-charcoal-muted text-xs bg-canvas-subtle/50 rounded-xl border border-dashed border-border">
                  No pending password reset requests.
                </div>
              ) : (
                resetRequests.map((r) => (
                  <div
                    key={r.id}
                    className="p-3 rounded-xl border border-border bg-canvas-card flex items-center justify-between"
                  >
                    <div className="min-w-0 pr-2 text-left">
                      <h5 className="text-sm font-semibold text-charcoal truncate">@{r.username}</h5>
                      <p className="text-xs text-charcoal-muted">
                        Requested {formatDate(r.createdAt)}
                      </p>
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => handleApproveReset(r.id)}
                      className="text-xs h-8 px-2.5"
                    >
                      <KeyRound className="w-3.5 h-3.5 mr-1" />
                      Approve & Get Code
                    </Button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Remove Student Confirmation Modal */}
      <Modal
        isOpen={Boolean(studentToRemove)}
        onClose={() => setStudentToRemove(null)}
        title="Revoke Student Access?"
        description="Immediate session revocation across all devices."
      >
        <div className="space-y-3 py-1">
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
            <div>
              Are you sure you want to remove <strong className="font-bold">@{studentToRemove?.username}</strong>?
              They will be signed out immediately and denied library access.
            </div>
          </div>

          <div className="flex gap-2 justify-end pt-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setStudentToRemove(null)}
              disabled={isRemoving}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={handleConfirmRemoveStudent}
              disabled={isRemoving}
            >
              {isRemoving ? 'Revoking...' : 'Confirm Remove Student'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Revealed Password Reset Code Modal (For Teacher to share with Student) */}
      <Modal
        isOpen={Boolean(revealedResetCode)}
        onClose={() => setRevealedResetCode(null)}
        title="Temporary Reset Code Generated"
        description="Share this 6-character code with the student."
      >
        <div className="space-y-4 py-2 text-center">
          <p className="text-xs text-charcoal-muted">
            The student <strong className="text-charcoal">@{revealedResetCode?.username}</strong> can now enter this code on the Sign In &rarr; Forgot Password screen to set their new password.
          </p>

          <div className="p-4 rounded-2xl bg-canvas-subtle border-2 border-dashed border-sage flex flex-col items-center justify-center gap-2">
            <span className="text-3xl font-mono font-extrabold tracking-widest text-charcoal">
              {revealedResetCode?.code}
            </span>
            <span className="text-[11px] text-sage font-medium">Valid for 24 hours</span>
          </div>

          <div className="flex justify-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleCopyCode}
              className="flex items-center gap-1.5 text-xs font-semibold"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-sage" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCode ? 'Copied to Clipboard' : 'Copy Code'}</span>
            </Button>

            <Button
              variant="primary"
              size="sm"
              onClick={() => setRevealedResetCode(null)}
              className="text-xs font-semibold"
            >
              Done
            </Button>
          </div>
        </div>
      </Modal>

      {/* Recovery Bin Modal (With Library Admin Restore & Permanent Delete) */}
      <Modal
        isOpen={isRecoveryModalOpen}
        onClose={() => setIsRecoveryModalOpen(false)}
        title="Shared Recovery Bin"
        description="Deleted songs stay here so nothing is accidentally lost."
      >
        <div className="space-y-3 py-1">
          {/* Role Permission Notice */}
          <div className="p-2.5 rounded-xl bg-canvas-subtle border border-border text-[11px] text-charcoal-muted flex items-start gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-sage flex-shrink-0 mt-0.5" />
            <span>
              {isLibraryAdmin
                ? 'Library Admin Access: You can restore deleted songs to the library or permanently delete them.'
                : 'View deleted repertoire items awaiting recovery.'}
            </span>
          </div>

          {/* Empty Bin Trigger (Teacher & Approved Students) */}
          {isLibraryAdmin && deletedSongs.length > 0 && (
            <div className="flex justify-end">
              <Button
                variant="danger"
                size="sm"
                onClick={() => setIsEmptyBinConfirmOpen(true)}
                className="text-xs flex items-center gap-1 h-7"
              >
                <Trash2 className="w-3 h-3" />
                <span>Empty Recovery Bin</span>
              </Button>
            </div>
          )}

          <div className="space-y-2 max-h-80 overflow-y-auto">
            {deletedSongs.length === 0 ? (
              <div className="text-center py-8 text-charcoal-muted text-xs bg-canvas-subtle/50 rounded-xl border border-dashed border-border">
                The recovery bin is currently empty.
              </div>
            ) : (
              deletedSongs.map((song) => (
                <div
                  key={song.id}
                  className="p-3 rounded-xl border border-border bg-canvas-card space-y-2 text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h5 className="text-sm font-semibold text-charcoal truncate">{song.title}</h5>
                      <div className="flex items-center gap-1.5 text-xs text-charcoal-muted mt-0.5">
                        <span>Deleted by <strong className="text-charcoal font-medium">@{song.deletedBy || song.uploadedByName || 'member'}</strong></span>
                        <span>•</span>
                        <span>{song.deletedAt ? formatDate(song.deletedAt) : 'Recently'}</span>
                      </div>
                      {song.category && song.category !== 'General' && song.category !== 'Other' && (
                        <span className="text-[11px] text-charcoal-muted block mt-0.5">
                          Label: {song.category}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {isLibraryAdmin && (
                        <Button
                          variant="sage-subtle"
                          size="sm"
                          onClick={() => onRestoreSong(song.id)}
                          className="flex items-center gap-1 text-xs h-8 px-2.5 font-medium"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restore</span>
                        </Button>
                      )}

                      {isLibraryAdmin && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleOpenPermanentDeleteConfirm(song)}
                          className="text-xs h-8 px-2.5 text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200 flex items-center gap-1"
                          title="Permanently Delete Song"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span className="hidden xs:inline">Delete</span>
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      {/* Empty Recovery Bin Confirmation Modal */}
      <Modal
        isOpen={isEmptyBinConfirmOpen}
        onClose={() => setIsEmptyBinConfirmOpen(false)}
        title="Empty Recovery Bin?"
        description="Permanent deletion cannot be undone."
      >
        <div className="space-y-3 py-1">
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
            <span>
              This will permanently delete all <strong className="font-bold">{deletedSongs.length} songs</strong> in the recovery bin from both your device and the shared cloud library. Any audio still used by active dance programs will be protected. This action cannot be undone.
            </span>
          </div>

          <div className="flex gap-2 justify-end pt-2">
            <Button variant="secondary" size="sm" onClick={() => setIsEmptyBinConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                await onEmptyRecoveryBin();
                setIsEmptyBinConfirmOpen(false);
              }}
            >
              Permanently Empty Bin
            </Button>
          </div>
        </div>
      </Modal>

      {/* Activity History Modal */}
      <Modal
        isOpen={isActivityModalOpen}
        onClose={() => setIsActivityModalOpen(false)}
        title="School Activity Log"
        description="Chronological record of repertoire updates."
      >
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {activityLogs.length === 0 ? (
            <div className="text-center py-8 text-charcoal-muted text-xs bg-canvas-subtle/50 rounded-xl border border-dashed border-border">
              No recent activity recorded yet.
            </div>
          ) : (
            activityLogs.map((log) => (
              <div
                key={log.id}
                className="p-3 rounded-xl border border-border bg-canvas-card text-left text-xs"
              >
                <div className="flex items-center justify-between font-semibold text-charcoal mb-1">
                  <span>{log.songTitle}</span>
                  <Badge
                    variant={
                      log.action === 'UPLOAD'
                        ? 'sage'
                        : log.action === 'DELETE'
                        ? 'warning'
                        : 'neutral'
                    }
                    size="sm"
                  >
                    {log.action}
                  </Badge>
                </div>
                <p className="text-charcoal-muted">
                  By <strong className="text-charcoal">{log.performedByName}</strong>
                  {log.details ? ` (${log.details})` : ''}
                </p>
                <span className="text-[10px] text-charcoal-subtle block mt-1">
                  {formatDate(log.timestamp)}
                </span>
              </div>
            ))
          )}
        </div>
      </Modal>

      {/* Explicit Permanent Deletion Confirmation Modal with Reference Protection */}
      <Modal
        isOpen={Boolean(songToPermanentlyDelete)}
        onClose={() => {
          if (!isPurgingSong) {
            setSongToPermanentlyDelete(null);
            setPermanentDeleteCheck(null);
          }
        }}
        title="Permanently Delete Song?"
        description="This action cannot be undone."
      >
        <div className="space-y-4 py-1">
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
              <span>&ldquo;{songToPermanentlyDelete?.title}&rdquo;</span>
            </div>
            <p className="text-[11px] text-red-700 leading-relaxed">
              This will permanently remove the song, its details, and its saved audio file from both the cloud library and your device. This action cannot be undone.
            </p>
          </div>

          {permanentDeleteCheck?.checking && (
            <div className="p-3 rounded-xl bg-canvas-subtle border border-border text-xs text-charcoal-muted flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-sage" />
              <span>Checking program references before deletion...</span>
            </div>
          )}

          {permanentDeleteCheck && !permanentDeleteCheck.checking && !permanentDeleteCheck.canDelete && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
              <strong className="block font-semibold">Protected by Active Dance Program</strong>
              <p className="text-[11px] leading-relaxed">
                This audio file is still used in: <strong>{permanentDeleteCheck.activePrograms.map((p) => p.title).join(', ')}</strong>. Remove it from those programs first to prevent broken sequences.
              </p>
            </div>
          )}

          {permanentDeleteCheck && !permanentDeleteCheck.checking && permanentDeleteCheck.sharesStorageAsset && permanentDeleteCheck.canDelete && (
            <div className="p-3 rounded-xl bg-sage-light/50 border border-sage/30 text-[11px] text-charcoal-muted leading-relaxed">
              <strong className="text-charcoal font-semibold">Shared Audio Protection:</strong> The underlying audio file is still referenced by another entry and will remain safely intact.
            </div>
          )}

          {/* Documented Retention Policy */}
          <div className="p-3 rounded-xl bg-canvas-subtle border border-border text-xs text-charcoal space-y-1.5">
            <div className="font-bold flex items-center gap-1 text-charcoal">
              <ShieldCheck className="w-3.5 h-3.5 text-sage" />
              <span>Recovery Policy</span>
            </div>
            <p className="text-[11px] text-charcoal-muted leading-relaxed">
              Deleted songs stay in the Recovery Bin for <strong>30 days</strong> so rehearsals are protected against accidental deletes. Confirming now removes this song immediately and permanently.
            </p>
          </div>

          <div className="flex gap-2 justify-end pt-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={isPurgingSong}
              onClick={() => {
                setSongToPermanentlyDelete(null);
                setPermanentDeleteCheck(null);
              }}
            >
              Cancel (Keep in Bin)
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={isPurgingSong || Boolean(permanentDeleteCheck && !permanentDeleteCheck.canDelete) || Boolean(permanentDeleteCheck?.checking)}
              onClick={async () => {
                if (songToPermanentlyDelete) {
                  setIsPurgingSong(true);
                  try {
                    await onPermanentlyDeleteSong(songToPermanentlyDelete.id);
                    setSongToPermanentlyDelete(null);
                    setPermanentDeleteCheck(null);
                  } finally {
                    setIsPurgingSong(false);
                  }
                }
              }}
            >
              {isPurgingSong ? 'Deleting...' : 'Delete Permanently'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Manage Offline Storage Modal */}
      <Modal
        isOpen={isManageStorageModalOpen}
        onClose={() => setIsManageStorageModalOpen(false)}
        title="Manage Offline Storage"
        description="Free up phone space by removing downloaded audio. Songs stay safely in your library and cloud."
      >
        <div className="space-y-4 py-1">
          {/* Storage Summary Box */}
          <div className="p-3.5 rounded-xl bg-canvas-subtle border border-border space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-charcoal-muted">Local Storage Used:</span>
              <span className="font-semibold text-charcoal">
                {storageInfo ? (storageInfo.usageBytes / 1024 / 1024).toFixed(1) : '0.0'} MB
              </span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-charcoal-muted">Available Device Space:</span>
              <span className="font-semibold text-charcoal">
                {storageInfo && storageInfo.quotaBytes > 0 ? (storageInfo.quotaBytes / 1024 / 1024 / 1024).toFixed(1) : '0.0'} GB
              </span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-charcoal-muted">Downloaded Tracks:</span>
              <span className="font-semibold text-sage">{downloadedCount} active songs</span>
            </div>
          </div>

          <div className="p-2.5 rounded-xl bg-sage-light/40 border border-sage/30 text-[11px] text-charcoal-muted leading-relaxed">
            <strong className="text-charcoal font-semibold">Safe Deletion:</strong> Removing a song from offline storage only deletes the local audio file from this device. The song title, notes, and cloud backup remain 100% safe. You can stream or re-download it anytime.
          </div>

          {/* Clear All Downloads Action */}
          {downloadedCount > 0 && onClearAllOfflineDownloads && (
            <div className="pt-1">
              <Button
                variant="secondary"
                size="sm"
                onClick={async () => {
                  if (confirm(`Clear all ${downloadedCount} downloaded audio files from this phone to free up space?\n\n• All songs remain in your library, programs, and cloud.\n• You can stream them or download individual songs again anytime.`)) {
                    const res = await onClearAllOfflineDownloads();
                    alert(`Removed ${res.count} downloaded tracks from this device. Storage freed up!`);
                    await loadStorageInfo();
                  }
                }}
                className="w-full text-xs text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border-amber-200 py-2.5 font-medium flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5 text-amber-600" />
                <span>Clear All Offline Downloads (Free Up All Space)</span>
              </Button>
            </div>
          )}

          {/* List of downloaded songs */}
          <div className="space-y-2 pt-2">
            <h5 className="text-xs font-semibold uppercase tracking-wider text-charcoal-muted">
              Downloaded Songs on this Device ({downloadedCount})
            </h5>

            {downloadedCount === 0 ? (
              <div className="p-6 text-center rounded-xl bg-canvas-card border border-border">
                <CheckCircle2 className="w-8 h-8 text-sage mx-auto mb-2 opacity-80" />
                <p className="text-xs font-semibold text-charcoal">Offline storage is clear</p>
                <p className="text-[11px] text-charcoal-muted mt-0.5">
                  All songs are streaming from the cloud. No audio files are taking space on this device.
                </p>
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1 divide-y divide-border/60">
                {songs
                  .filter((s) => s.isLocalAvailable && !s.isDeleted)
                  .map((s) => (
                    <div
                      key={s.id}
                      className="pt-2 first:pt-0 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="text-xs font-semibold text-charcoal block truncate">
                          {s.title}
                        </span>
                        <div className="flex items-center gap-2 text-[10px] text-charcoal-muted">
                          {s.category && <span>{s.category}</span>}
                          {s.fileSize ? <span>• {(s.fileSize / 1024 / 1024).toFixed(1)} MB</span> : null}
                          {s.duration ? <span>• {formatDate(s.createdAt)}</span> : null}
                        </div>
                      </div>

                      {onRemoveOfflineDownload && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={async () => {
                            if (!s.storagePath && s.syncStatus !== 'synced') {
                              alert('Cannot remove: track has not synced to cloud yet.');
                              return;
                            }
                            if (confirm(`Remove downloaded audio for "${s.title}" from this device? It stays safely in your cloud library.`)) {
                              await onRemoveOfflineDownload(s.id);
                              await loadStorageInfo();
                            }
                          }}
                          className="text-[11px] h-7 px-2 text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border-amber-200 flex-shrink-0"
                          title="Remove from device storage"
                        >
                          Free Space
                        </Button>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* Repertoire Backup & Restore Modal (Requirement 1) */}
      <BackupModal
        isOpen={isBackupModalOpen}
        onClose={() => setIsBackupModalOpen(false)}
        user={user}
        onLibraryRestored={onLibraryRestored}
      />
    </div>
  );
};
