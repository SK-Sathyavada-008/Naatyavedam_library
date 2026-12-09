import Fuse, { type IFuseOptions, type FuseResult, type FuseResultMatch } from 'fuse.js';
import type { Song } from '../types/index.ts';

export interface SearchResult {
  song: Song;
  matches?: FuseResult<Song>['matches'];
  score?: number;
}

const SEARCHABLE_FIELDS: { key: keyof Song; weight: number }[] = [
  { key: 'title', weight: 0.5 },
  { key: 'originalFilename', weight: 0.25 },
  { key: 'category', weight: 0.15 },
  { key: 'ragam', weight: 0.1 },
  { key: 'talam', weight: 0.05 },
  { key: 'composer', weight: 0.05 },
];

const FUSE_OPTIONS: IFuseOptions<Song> = {
  keys: SEARCHABLE_FIELDS.map((f) => ({ name: f.key, weight: f.weight })),
  threshold: 0.38, // Tuned for good typo tolerance without false positives
  distance: 100,
  minMatchCharLength: 2,
  ignoreLocation: true,
  includeMatches: true,
  includeScore: true,
  shouldSort: true,
};

interface DirectMatchInfo {
  rank: number;
  matches: FuseResultMatch[];
}

function findWordPrefixIndex(lowerText: string, lowerQuery: string): number {
  if (lowerText.startsWith(lowerQuery)) return 0;
  // Match at start of any word separated by spaces, underscores, hyphens, dots, slashes, or parens
  const separators = /[\s_\-./()]+/g;
  let match: RegExpExecArray | null;
  while ((match = separators.exec(lowerText)) !== null) {
    const startIdx = match.index + match[0].length;
    if (lowerText.startsWith(lowerQuery, startIdx)) {
      return startIdx;
    }
  }
  return -1;
}

/**
 * Evaluate exact prefix, word-boundary prefix, and exact substring matching
 * across a song's searchable fields.
 */
function evaluateDirectMatch(
  song: Song,
  lowerQuery: string,
  allowSubstring: boolean
): DirectMatchInfo | null {
  let bestRank = Number.POSITIVE_INFINITY;
  const matches: FuseResultMatch[] = [];

  for (let i = 0; i < SEARCHABLE_FIELDS.length; i++) {
    const fieldKey = SEARCHABLE_FIELDS[i].key;
    const rawVal = song[fieldKey];
    if (typeof rawVal !== 'string' || !rawVal) continue;
    if (fieldKey === 'category' && (rawVal === 'General' || rawVal === 'Other')) continue;

    const lowerVal = rawVal.toLowerCase();
    const fieldPenalty = i * 0.03;

    if (lowerVal.startsWith(lowerQuery)) {
      bestRank = Math.min(bestRank, 0.01 + fieldPenalty);
      matches.push({
        key: fieldKey,
        value: rawVal,
        indices: [[0, lowerQuery.length - 1]],
      });
      continue;
    }

    const wordIdx = findWordPrefixIndex(lowerVal, lowerQuery);
    if (wordIdx !== -1) {
      bestRank = Math.min(bestRank, 0.04 + fieldPenalty);
      matches.push({
        key: fieldKey,
        value: rawVal,
        indices: [[wordIdx, wordIdx + lowerQuery.length - 1]],
      });
      continue;
    }

    if (allowSubstring) {
      const subIdx = lowerVal.indexOf(lowerQuery);
      if (subIdx !== -1) {
        bestRank = Math.min(bestRank, 0.1 + fieldPenalty);
        matches.push({
          key: fieldKey,
          value: rawVal,
          indices: [[subIdx, subIdx + lowerQuery.length - 1]],
        });
      }
    }
  }

  if (matches.length === 0) return null;
  return { rank: bestRank, matches };
}

/**
 * Perform offline search supporting:
 * - Single-character queries (prioritizes title/word prefixes without returning everything)
 * - Two-character prefix & substring queries
 * - Typos and missing letters (e.g. "Krshna" -> "Krishna")
 * - Multi-word order-agnostic matching (e.g. "Shabdam Krishna" -> "Krishna Shabdam")
 * - Original phone filename as well as display title
 */
export function searchSongsFuzzy(songs: Song[], query: string): SearchResult[] {
  const activeSongs = songs.filter((s) => !s.isDeleted);
  const normalized = query.trim().replace(/\s+/g, ' ');
  if (!normalized) {
    return activeSongs.map((song) => ({ song }));
  }

  const lowerQuery = normalized.toLowerCase();

  // 1. Single-character query: prioritize title prefix & word-start matches cleanly
  //    so common vowels do not match every song indiscriminately; fall back to exact
  //    substring only if no word-start matches exist.
  if (lowerQuery.length === 1) {
    const prefixMatches: SearchResult[] = [];
    for (const song of activeSongs) {
      const info = evaluateDirectMatch(song, lowerQuery, false);
      if (info) {
        prefixMatches.push({
          song,
          matches: info.matches,
          score: info.rank,
        });
      }
    }

    if (prefixMatches.length > 0) {
      return prefixMatches.sort((a, b) => (a.score ?? 1) - (b.score ?? 1));
    }

    const substringFallback: SearchResult[] = [];
    for (const song of activeSongs) {
      const info = evaluateDirectMatch(song, lowerQuery, true);
      if (info) {
        substringFallback.push({
          song,
          matches: info.matches,
          score: info.rank,
        });
      }
    }
    return substringFallback.sort((a, b) => (a.score ?? 1) - (b.score ?? 1));
  }

  // 2. Two-character & longer queries: collect exact prefix/word/substring matches first
  const directResults: SearchResult[] = [];
  const seenIds = new Set<string>();

  for (const song of activeSongs) {
    const info = evaluateDirectMatch(song, lowerQuery, true);
    if (info) {
      seenIds.add(song.id);
      directResults.push({
        song,
        matches: info.matches,
        score: info.rank,
      });
    }
  }
  directResults.sort((a, b) => (a.score ?? 1) - (b.score ?? 1));

  // For 2-character queries, return exact/substring matches first and apply a tight fuzzy pass if needed
  if (lowerQuery.length === 2) {
    if (directResults.length > 0) {
      return directResults;
    }
    const tightFuse = new Fuse(activeSongs, {
      ...FUSE_OPTIONS,
      threshold: 0.22,
      minMatchCharLength: 2,
    });
    return tightFuse.search(normalized).map((res) => ({
      song: res.item,
      matches: res.matches,
      score: res.score,
    }));
  }

  // 3. Multi-character query (3+ chars): combine exact/prefix priority with Fuse.js typo tolerance
  const fuse = new Fuse(activeSongs, FUSE_OPTIONS);
  const fuseResults = fuse.search(normalized);

  const combinedResults: SearchResult[] = [...directResults];
  for (const res of fuseResults) {
    if (!seenIds.has(res.item.id)) {
      seenIds.add(res.item.id);
      combinedResults.push({
        song: res.item,
        matches: res.matches,
        score: Math.max(0.18, res.score ?? 0.3),
      });
    }
  }

  if (combinedResults.length > 0) {
    return combinedResults;
  }

  // 4. Multi-token search for varied word order (e.g. "Shabdam Krishna")
  const words = normalized.split(' ').filter((w) => w.length >= 2);
  if (words.length > 1) {
    const perWordResults = words.map((w) => searchSongsFuzzy(activeSongs, w));
    const firstWordMatches = perWordResults[0];
    const matchedSongs: SearchResult[] = [];

    for (const candidate of firstWordMatches) {
      const matchesAllWords = perWordResults
        .slice(1)
        .every((wordRes) => wordRes.some((r) => r.song.id === candidate.song.id));

      if (matchesAllWords) {
        matchedSongs.push({
          song: candidate.song,
          matches: candidate.matches,
          score: 0.25,
        });
      }
    }

    if (matchedSongs.length > 0) {
      return matchedSongs;
    }
  }

  return [];
}
