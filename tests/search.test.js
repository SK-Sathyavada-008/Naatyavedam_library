import test from 'node:test';
import assert from 'node:assert/strict';
import { searchSongsFuzzy } from '../src/services/fuzzySearch.ts';

const SAMPLE_SONGS = [
  {
    id: 's-1',
    title: 'Krishna Shabdam',
    originalFilename: 'krishna_gopika_shabdam.mp3',
    fileType: 'audio/mpeg',
    fileSize: 4000000,
    duration: 320,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    isFavorite: false,
    isLocalAvailable: true,
    syncStatus: 'local_only',
    category: 'Shabdam',
    ragam: 'Ragamalika',
    talam: 'Misra Chapu',
    isDeleted: false,
  },
  {
    id: 's-2',
    title: 'Kalyani Jatiswaram',
    originalFilename: 'kalyani_jatiswaram_rupakam.mp3',
    fileType: 'audio/mpeg',
    fileSize: 5000000,
    duration: 280,
    createdAt: '2024-01-02T00:00:00Z',
    updatedAt: '2024-01-02T00:00:00Z',
    isFavorite: true,
    isLocalAvailable: true,
    syncStatus: 'local_only',
    category: 'Jatiswaram',
    ragam: 'Kalyani',
    talam: 'Rupaka',
    isDeleted: false,
  },
  {
    id: 's-3',
    title: 'Sami Ninne Kori Varnam',
    originalFilename: 'shankarabharanam_varnam.mp3',
    fileType: 'audio/mpeg',
    fileSize: 8000000,
    duration: 650,
    createdAt: '2024-01-03T00:00:00Z',
    updatedAt: '2024-01-03T00:00:00Z',
    isFavorite: false,
    isLocalAvailable: true,
    syncStatus: 'local_only',
    category: 'Varnam',
    ragam: 'Shankarabharanam',
    talam: 'Adi',
    isDeleted: false,
  },
];

test('Fuzzy Search - finds "Krishna Shabdam" with exact name "Krishna"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Krishna');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds "Krishna Shabdam" with typo "Krshna"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Krshna');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds "Krishna Shabdam" with partial name "Shabdam"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Shabdam');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds "Krishna Shabdam" with partial phrase "Krishna Shab"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Krishna Shab');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds "Krishna Shabdam" with short prefix "Shab"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Shab');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds "Krishna Shabdam" with inverted word order "Shabdam Krishna"', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'Shabdam Krishna');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-1');
});

test('Fuzzy Search - finds song by original filename', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'shankarabharanam');
  assert.ok(results.length > 0);
  assert.equal(results[0].song.id, 's-3');
});

test('Fuzzy Search - single alphabet query "K" finds relevant prefix/word matches without returning everything indiscriminately', () => {
  const results = searchSongsFuzzy(SAMPLE_SONGS, 'K');
  assert.ok(results.length > 0);
  const ids = results.map((r) => r.song.id);
  // Matches "Krishna Shabdam", "Kalyani Jatiswaram", and "Sami Ninne Kori Varnam" (word "Kori")
  assert.ok(ids.includes('s-1'));
  assert.ok(ids.includes('s-2'));
  assert.ok(ids.includes('s-3'));
  // Highlight index populated for UI highlighting
  assert.ok(results[0].matches && results[0].matches.length > 0);

  // Search "S" should NOT include songs that don't start with "S" on title/words when prefix matches exist
  const extraSongs = [
    ...SAMPLE_SONGS,
    {
      id: 's-4',
      title: 'Aalokaye Baala',
      originalFilename: 'aalokaye.aac',
      fileType: 'audio/aac',
      fileSize: 1000,
      duration: 120,
      createdAt: '2024-01-04T00:00:00Z',
      updatedAt: '2024-01-04T00:00:00Z',
      isFavorite: false,
      isLocalAvailable: true,
      syncStatus: 'local_only',
      category: 'Tarangam',
      ragam: 'Hamsanandi',
      talam: 'Adi',
      isDeleted: false,
    },
  ];
  const sMatches = searchSongsFuzzy(extraSongs, 's');
  const sIds = sMatches.map((r) => r.song.id);
  assert.ok(sIds.includes('s-3')); // Sami Ninne Kori Varnam
  assert.ok(!sIds.includes('s-4')); // Aalokaye Baala has zero "s" prefix words
});

test('Fuzzy Search - single alphabet query with letter "A" only matches word-starts cleanly and handles case/spaces/empty', () => {
  const aSongs = [
    {
      id: 'a-1',
      title: 'Aalokaye Sri Baala Krishnam',
      originalFilename: 'aalokaye.aac',
      fileType: 'audio/aac',
      fileSize: 1000,
      duration: 200,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-01T00:00:00Z',
      isFavorite: false,
      isLocalAvailable: true,
      syncStatus: 'local_only',
      category: 'Tarangam',
      ragam: 'Hamsanandi',
      talam: 'Adi',
      isDeleted: false,
    },
    {
      id: 'a-2',
      title: 'Ganapathi Taalam',
      originalFilename: 'ganapathi.m4a',
      fileType: 'audio/mp4',
      fileSize: 1000,
      duration: 200,
      createdAt: '2024-01-02T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z',
      isFavorite: false,
      isLocalAvailable: true,
      syncStatus: 'local_only',
      category: 'General',
      ragam: 'Malahari',
      talam: 'Roopakam',
      isDeleted: false,
    },
  ];

  // 'A' matches Aalokaye (starts with A), not Ganapathi Taalam (even though it contains 'a')
  const aRes = searchSongsFuzzy(aSongs, 'A');
  assert.equal(aRes.length, 1);
  assert.equal(aRes[0].song.id, 'a-1');

  // Two-character prefix "Kr" (lowercase) finds Krishna / Krishnam
  const krRes = searchSongsFuzzy([...SAMPLE_SONGS, ...aSongs], 'kr');
  assert.ok(krRes.some((r) => r.song.id === 's-1'));
  assert.ok(krRes.some((r) => r.song.id === 'a-1'));

  // Extra spaces & case variations
  const spaceRes = searchSongsFuzzy(SAMPLE_SONGS, '   kRsHnA   ');
  assert.ok(spaceRes.length > 0);
  assert.equal(spaceRes[0].song.id, 's-1');

  // Empty query returns all
  const emptyRes = searchSongsFuzzy(SAMPLE_SONGS, '   ');
  assert.equal(emptyRes.length, SAMPLE_SONGS.length);
});

