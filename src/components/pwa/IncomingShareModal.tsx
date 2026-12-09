import React, { useState } from 'react';
import { Music2, Check, AlertCircle } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Badge } from '../ui/Badge';
import type { DanceCategory } from '../../types';
import { deriveDisplayTitle, isSupportedAudioFile } from '../../services/audioImporter';

export interface IncomingShareItem {
  id: string;
  blob: Blob | File;
  name: string;
  type: string;
  size: number;
}

export interface IncomingShareModalProps {
  isOpen: boolean;
  items: IncomingShareItem[];
  onConfirmImport: (itemsWithMetadata: { file: Blob | File; title: string; category: DanceCategory }[]) => Promise<void>;
  onCancel: () => void;
}

export const IncomingShareModal: React.FC<IncomingShareModalProps> = ({
  isOpen,
  items,
  onConfirmImport,
  onCancel,
}) => {
  const [editedMetadata, setEditedMetadata] = useState<
    Record<string, { title: string; category: DanceCategory }>
  >(() => {
    const initial: Record<string, { title: string; category: DanceCategory }> = {};
    for (const item of items) {
      initial[item.id] = {
        title: deriveDisplayTitle(item.name),
        category: '',
      };
    }
    return initial;
  });

  const [isSubmitting, setIsSubmitting] = useState(false);

  React.useEffect(() => {
    const updated: Record<string, { title: string; category: DanceCategory }> = {};
    for (const item of items) {
      updated[item.id] = {
        title: deriveDisplayTitle(item.name),
        category: '',
      };
    }
    setEditedMetadata(updated);
  }, [items]);

  const handleTitleChange = (id: string, title: string) => {
    setEditedMetadata((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        title,
      },
    }));
  };

  const handleCategoryChange = (id: string, category: DanceCategory) => {
    setEditedMetadata((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        category,
      },
    }));
  };

  const handleConfirm = async () => {
    setIsSubmitting(true);
    try {
      const prepared = items.map((item) => ({
        file: item.blob,
        title: (editedMetadata[item.id]?.title || deriveDisplayTitle(item.name)).trim(),
        category: (editedMetadata[item.id]?.category || '').trim() || 'General',
      }));
      await onConfirmImport(prepared);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen || items.length === 0) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title="Shared Music Received"
      description={`Received ${items.length} audio file${items.length === 1 ? '' : 's'}`}
    >
      <div className="space-y-4 py-2">
        <p className="text-xs text-charcoal-muted leading-relaxed">
          Review the song title before adding to your Kuchipudi music library.
        </p>

        <div className="max-h-[50vh] overflow-y-auto space-y-3 pr-1">
          {items.map((item) => {
            const meta = editedMetadata[item.id] || {
              title: deriveDisplayTitle(item.name),
              category: '',
            };
            const valid = isSupportedAudioFile(
              item.blob instanceof File ? item.blob : new File([item.blob], item.name, { type: item.type })
            );

            return (
              <div
                key={item.id}
                className="p-3.5 rounded-xl border border-border bg-canvas-card space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-sage-light text-sage flex items-center justify-center flex-shrink-0">
                      <Music2 className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-charcoal truncate block">
                        {item.name}
                      </span>
                      <span className="text-[11px] text-charcoal-muted">
                        {(item.size / 1024 / 1024).toFixed(2)} MB
                      </span>
                    </div>
                  </div>
                  {valid.supported ? (
                    <Badge variant="sage" size="sm">Ready</Badge>
                  ) : (
                    <Badge variant="warning" size="sm">Warning</Badge>
                  )}
                </div>

                {!valid.supported && (
                  <div className="text-[11px] text-red-600 flex items-center gap-1 bg-red-50 p-1.5 rounded-lg">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{valid.reason}</span>
                  </div>
                )}

                {/* Title Input */}
                <div>
                  <label className="text-[11px] font-semibold text-charcoal-muted block mb-1">
                    Song Title
                  </label>
                  <Input
                    value={meta.title}
                    onChange={(e) => handleTitleChange(item.id, e.target.value)}
                    placeholder="e.g. Aalokaye Sri Baala Krishnam"
                    className="text-xs py-1.5"
                  />
                </div>

                {/* Flexible Optional Label Input (No fixed Bharatanatyam presets) */}
                <div>
                  <label className="text-[11px] font-semibold text-charcoal-muted block mb-1">
                    Custom Label / Tag (Optional)
                  </label>
                  <Input
                    value={meta.category}
                    onChange={(e) => handleCategoryChange(item.id, e.target.value)}
                    placeholder="e.g. Tarangam, Practice, Recital"
                    className="text-xs py-1.5"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Action Buttons */}
        <div className="pt-2 border-t border-border flex items-center justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            Discard
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleConfirm}
            disabled={isSubmitting}
            className="flex items-center gap-1.5"
          >
            {isSubmitting ? (
              <div className="w-3.5 h-3.5 border-2 border-canvas border-t-transparent rounded-full animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>{isSubmitting ? 'Saving...' : 'Save to Library'}</span>
          </Button>
        </div>
      </div>
    </Modal>
  );
};
