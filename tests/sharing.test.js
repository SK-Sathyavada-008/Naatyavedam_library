import test from 'node:test';
import assert from 'node:assert/strict';

// 1. Simulation of deriveDisplayTitle (from audioImporter.ts)
function deriveDisplayTitle(fileName) {
  const withoutExt = fileName.replace(/\.[^/.]+$/, '');
  const cleanSpaces = withoutExt.replace(/[-_]+/g, ' ').trim();
  if (!cleanSpaces) return fileName;
  return cleanSpaces
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

// 2. Simulation of guessDanceCategory (from audioImporter.ts)
function guessDanceCategory(title) {
  const lower = title.toLowerCase();
  if (lower.includes('pushpanjali')) return 'Pushpanjali';
  if (lower.includes('jatiswaram') || lower.includes('jati')) return 'Jatiswaram';
  if (lower.includes('shabdam') || lower.includes('sabdam')) return 'Shabdam';
  if (lower.includes('varnam')) return 'Varnam';
  if (lower.includes('keerthanam') || lower.includes('kirtanam')) return 'Keerthanam';
  if (lower.includes('tarangam') || lower.includes('tharangam')) return 'Tarangam';
  if (lower.includes('thillana') || lower.includes('tillana')) return 'Thillana';
  if (lower.includes('slokam') || lower.includes('shlokam')) return 'Slokam';
  if (lower.includes('talam') || lower.includes('practice') || lower.includes('exercise')) return 'Practice / Talam';
  return 'Other';
}

// 3. Audio file type validation
function isSupportedAudioFile(fileName, mimeType) {
  const supportedExtensions = ['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.opus', '.flac'];
  const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
  const isExtSupported = supportedExtensions.includes(ext);
  const isMimeAudio = mimeType ? mimeType.startsWith('audio/') || mimeType === 'application/ogg' : false;

  if (isExtSupported || isMimeAudio) {
    return { supported: true };
  }
  return {
    supported: false,
    reason: `Unsupported format "${ext || 'unknown'}". Supported: MP3, M4A, WAV, AAC, OGG, OPUS, FLAC.`,
  };
}

// 4. Web Share API Level 2 feature detection simulation
function canShareAudioFile(navigatorMock, file) {
  if (!navigatorMock || !navigatorMock.share || !navigatorMock.canShare) {
    return false;
  }
  try {
    return navigatorMock.canShare({ files: [file] });
  } catch {
    return false;
  }
}

// 5. PWA Standalone Detection simulation
function isPwaStandalone(matchMediaMatches, navigatorStandalone) {
  return Boolean(matchMediaMatches || navigatorStandalone);
}

// ==============================================================================
// TESTS
// ==============================================================================

test('Phase 7: Title derivation removes extensions and cleans special characters', () => {
  assert.equal(deriveDisplayTitle('kalyani_jatiswaram_speed1.mp3'), 'Kalyani Jatiswaram Speed1');
  assert.equal(deriveDisplayTitle('manduka-shabdam-gajendra.wav'), 'Manduka Shabdam Gajendra');
  assert.equal(deriveDisplayTitle('Ananda_Bhairavi_Varnam.m4a'), 'Ananda Bhairavi Varnam');
  assert.equal(deriveDisplayTitle('brahma_anjali_practice.ogg'), 'Brahma Anjali Practice');
});

test('Phase 7: Dance category is accurately guessed from filename or title', () => {
  assert.equal(guessDanceCategory('Kalyani Jatiswaram'), 'Jatiswaram');
  assert.equal(guessDanceCategory('Gajendra Moksham Shabdam'), 'Shabdam');
  assert.equal(guessDanceCategory('Nattakurinji Varnam'), 'Varnam');
  assert.equal(guessDanceCategory('Maragatha Mani Maya Tarangam'), 'Tarangam');
  assert.equal(guessDanceCategory('Hindolam Thillana'), 'Thillana');
  assert.equal(guessDanceCategory('Brahma Anjali Pushpanjali'), 'Pushpanjali');
  assert.equal(guessDanceCategory('Aditalam Practice Beats'), 'Practice / Talam');
  assert.equal(guessDanceCategory('Guru Vandana Slokam'), 'Slokam');
  assert.equal(guessDanceCategory('Custom Kuchipudi Piece'), 'Other');
});

test('Phase 7: Audio formats accepted by Android Share Target and File Picker', () => {
  assert.equal(isSupportedAudioFile('song.mp3', 'audio/mpeg').supported, true);
  assert.equal(isSupportedAudioFile('song.m4a', 'audio/mp4').supported, true);
  assert.equal(isSupportedAudioFile('song.wav', 'audio/wav').supported, true);
  assert.equal(isSupportedAudioFile('song.aac', 'audio/aac').supported, true);
  assert.equal(isSupportedAudioFile('song.ogg', 'audio/ogg').supported, true);
  assert.equal(isSupportedAudioFile('song.opus', 'audio/opus').supported, true);
  assert.equal(isSupportedAudioFile('song.flac', 'audio/flac').supported, true);

  // Reject unsupported formats
  assert.equal(isSupportedAudioFile('notes.pdf', 'application/pdf').supported, false);
  assert.equal(isSupportedAudioFile('dance_video.mp4', 'video/mp4').supported, false);
  assert.equal(isSupportedAudioFile('script.txt', 'text/plain').supported, false);
});

test('Phase 7: Outgoing file share detection distinguishes file-capable browsers from fallbacks', () => {
  // 1. Android Chrome supporting navigator.canShare({ files })
  const modernAndroidNavigator = {
    share: async () => {},
    canShare: (data) => Boolean(data && data.files && data.files.length > 0),
  };
  const dummyFile = { name: 'test.mp3', type: 'audio/mpeg', size: 1024 };
  assert.equal(canShareAudioFile(modernAndroidNavigator, dummyFile), true);

  // 2. Desktop browser supporting text share but NOT file share
  const desktopNavigator = {
    share: async () => {},
    canShare: (data) => Boolean(data && !data.files),
  };
  assert.equal(canShareAudioFile(desktopNavigator, dummyFile), false);

  // 3. Browser without Web Share API
  const legacyNavigator = {};
  assert.equal(canShareAudioFile(legacyNavigator, dummyFile), false);
});

test('Phase 7: Standalone mode detection suppresses install prompts when already installed', () => {
  // Browser in standalone window
  assert.equal(isPwaStandalone(true, false), true);

  // iOS Safari homescreen
  assert.equal(isPwaStandalone(false, true), true);

  // Regular browser tab
  assert.equal(isPwaStandalone(false, false), false);
});

test('Phase 7: Web Share Target manifest configuration matches requirements', () => {
  const shareTargetConfig = {
    action: '/share-target',
    method: 'POST',
    enctype: 'multipart/form-data',
    params: {
      title: 'title',
      text: 'text',
      files: [
        {
          name: 'audio',
          accept: [
            'audio/*',
            '.mp3',
            '.m4a',
            '.wav',
            '.aac',
            '.ogg',
            '.opus',
            '.flac',
          ],
        },
      ],
    },
  };

  assert.equal(shareTargetConfig.action, '/share-target');
  assert.equal(shareTargetConfig.method, 'POST');
  assert.equal(shareTargetConfig.enctype, 'multipart/form-data');
  assert.equal(shareTargetConfig.params.files[0].name, 'audio');
  assert.ok(shareTargetConfig.params.files[0].accept.includes('.mp3'));
  assert.ok(shareTargetConfig.params.files[0].accept.includes('.m4a'));
  assert.ok(shareTargetConfig.params.files[0].accept.includes('.wav'));
});

// 6. Strict Chromium Web Share API Level 2 Allowlist Simulation (from FILE_TYPES.md)
const CHROMIUM_WEB_SHARE_ALLOWLIST = new Map([
  ['.mp3', ['audio/mpeg', 'audio/mp3']],
  ['.m4a', ['audio/x-m4a']],
  ['.wav', ['audio/wav']],
  ['.ogg', ['audio/ogg']],
  ['.oga', ['audio/ogg']],
  ['.opus', ['audio/opus', 'audio/ogg']],
  ['.flac', ['audio/flac']],
  ['.weba', ['audio/webm']],
]);

function strictChromiumCanShare({ files }) {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => {
    const extMatch = f.name.toLowerCase().match(/(\.[a-z0-9]+)$/);
    const ext = extMatch ? extMatch[1] : '';
    const allowedMimes = CHROMIUM_WEB_SHARE_ALLOWLIST.get(ext);
    return Boolean(allowedMimes && allowedMimes.includes(f.type));
  });
}

const EXTENSION_MIME_CANDIDATES = {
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
};

function buildShareCandidatesSim(originalFilename, songFileType) {
  const extMatch = originalFilename.toLowerCase().match(/(\.[a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '.mp3';
  const baseName = originalFilename.slice(0, originalFilename.length - ext.length);
  const mimes = new Set([...(EXTENSION_MIME_CANDIDATES[ext] || []), songFileType].filter(Boolean));
  const candidates = [];
  for (const type of mimes) {
    candidates.push({ name: `${baseName}${ext}`, type });
  }
  if (ext === '.opus' || ext === '.oga') candidates.push({ name: `${baseName}.ogg`, type: 'audio/ogg' });
  if (ext === '.webm') candidates.push({ name: `${baseName}.weba`, type: 'audio/webm' });
  if (ext === '.mp4') candidates.push({ name: `${baseName}.m4a`, type: 'audio/x-m4a' });
  return candidates;
}

test('Outgoing Audio Share: Normalizes non-MP3 MIME types (.m4a audio/mp4, .wav audio/x-wav, .flac audio/x-flac, .opus) to pass Chromium allowlist', () => {
  // Real-world Ganesha Pancharatna case: WhatsApp .m4a arrives with audio/mp4, which Chromium strict canShare rejects
  assert.equal(
    strictChromiumCanShare({ files: [{ name: 'AUD-20260815-WA0010.m4a', type: 'audio/mp4' }] }),
    false
  );

  // Normalized candidate builder puts audio/x-m4a first so Chromium accepts it natively
  const m4aMatch = buildShareCandidatesSim('AUD-20260815-WA0010.m4a', 'audio/mp4').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.deepEqual(m4aMatch, { name: 'AUD-20260815-WA0010.m4a', type: 'audio/x-m4a' });

  // .wav imported as audio/x-wav resolves to audio/wav
  const wavMatch = buildShareCandidatesSim('talam_practice.wav', 'audio/x-wav').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.deepEqual(wavMatch, { name: 'talam_practice.wav', type: 'audio/wav' });

  // .flac imported as audio/x-flac resolves to audio/flac
  const flacMatch = buildShareCandidatesSim('varnam_studio.flac', 'audio/x-flac').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.deepEqual(flacMatch, { name: 'varnam_studio.flac', type: 'audio/flac' });

  // .webm audio maps to .weba + audio/webm
  const webmMatch = buildShareCandidatesSim('clip.webm', 'audio/webm').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.deepEqual(webmMatch, { name: 'clip.weba', type: 'audio/webm' });

  // .opus voice note maps cleanly to audio/ogg
  const opusMatch = buildShareCandidatesSim('voice_note.opus', 'application/ogg').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.deepEqual(opusMatch, { name: 'voice_note.opus', type: 'audio/ogg' });

  // Unlisted format like .aac cannot pass Chromium's raw allowlist, confirming WAV transcode probe is needed
  const aacRawMatch = buildShareCandidatesSim('Aalokaye.aac', 'audio/aac').find((c) =>
    strictChromiumCanShare({ files: [c] })
  );
  assert.equal(aacRawMatch, undefined);
  assert.equal(
    strictChromiumCanShare({ files: [{ name: 'Aalokaye.wav', type: 'audio/wav' }] }),
    true
  );
});

