import React from 'react';
import { Share2, Download, Music2 } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import type { PendingPreparedShare } from '../../hooks/useAudioShare';

export interface ShareReadyModalProps {
  pendingShare: PendingPreparedShare | null;
  isPreparing?: boolean;
  preparingSongTitle?: string | null;
  onConfirmShare: () => void;
  onDownloadInstead: () => void;
  onClose: () => void;
}

/**
 * Displays both a brief loading indicator while preparing/converting cloud or
 * unlisted audio formats and a 1-tap confirmation modal if the browser's
 * transient user-activation window expired during preparation.
 */
export const ShareReadyModal: React.FC<ShareReadyModalProps> = ({
  pendingShare,
  isPreparing = false,
  preparingSongTitle,
  onConfirmShare,
  onDownloadInstead,
  onClose,
}) => {
  return (
    <>
      <Modal
        isOpen={isPreparing && !pendingShare}
        onClose={() => {}}
        title="Preparing Audio to Share"
      >
        <div className="py-5 text-center space-y-3">
          <div className="w-10 h-10 border-3 border-sage border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-medium text-charcoal truncate px-4">
            {preparingSongTitle || 'Loading audio track...'}
          </p>
          <p className="text-xs text-charcoal-muted">
            Formatting audio file for your phone&apos;s share menu...
          </p>
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(pendingShare)}
        onClose={onClose}
        title="Ready to Share"
        description={
          pendingShare?.convertedToWav
            ? 'Converted into a universally shareable audio format.'
            : 'Audio file is ready for your phone share menu.'
        }
      >
        {pendingShare && (
          <div className="space-y-4 py-1">
            <div className="p-3.5 rounded-xl bg-canvas-subtle border border-border flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-sage-light text-sage flex items-center justify-center flex-shrink-0">
                <Music2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-charcoal truncate">
                  {pendingShare.songTitle}
                </p>
                <p className="text-xs text-charcoal-muted truncate">
                  {pendingShare.preparedFile.name} •{' '}
                  {(pendingShare.preparedFile.size / 1024 / 1024).toFixed(1)} MB
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                size="md"
                onClick={onConfirmShare}
                className="w-full flex items-center justify-center gap-2"
              >
                <Share2 className="w-4 h-4" />
                <span>Open Share Sheet</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={onDownloadInstead}
                className="w-full flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Save to Device Instead</span>
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
};
