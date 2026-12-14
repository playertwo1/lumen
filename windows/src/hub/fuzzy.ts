// Zero-dependency fuzzy subsequence, acronym, and single-character typo scorer
// for the Lumen Hub command palette and settings search.

export type MatchRange = [number, number];

export interface FuzzyMatchResult {
  score: number;
  ranges: MatchRange[];
}

interface NormalizedWithMap {
  norm: string;
  /** Maps each index in `norm` to the starting UTF-16 index in the original string. */
  starts: number[];
  /** Maps each index in `norm` to the exclusive end UTF-16 index in the original string. */
  ends: number[];
}

function isAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function isSeparator(ch: string): boolean {
  return (
    ch === " " ||
    ch === "-" ||
    ch === "_" ||
    ch === "/" ||
    ch === "." ||
    ch === "·" ||
    ch === ":" ||
    ch === "(" ||
    ch === ")" ||
    ch === "›" ||
    ch === "→" ||
    ch === "," ||
    ch === "\t"
  );
}

function isWordBoundary(text: string, idx: number): boolean {
  return idx === 0 || isSeparator(text[idx - 1]);
}

/**
 * Normalizes `raw` to lowercase accent-stripped characters while preserving
 * exact UTF-16 index ranges back into `raw` for highlight rendering.
 * Uses a zero-normalize fast path for ASCII strings.
 */
function normalizeWithMap(raw: string): NormalizedWithMap {
  if (isAscii(raw)) {
    const norm = raw.toLowerCase();
    const starts = new Array<number>(norm.length);
    const ends = new Array<number>(norm.length);
    for (let i = 0; i < norm.length; i++) {
      starts[i] = i;
      ends[i] = i + 1;
    }
    return { norm, starts, ends };
  }

  let norm = "";
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x7f) {
      norm +=
        code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : raw[i];
      starts.push(i);
      ends.push(i + 1);
      continue;
    }
    // Combine surrogate pairs if present
    const charEnd =
      code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length ? i + 2 : i + 1;
    const slice = raw.slice(i, charEnd);
    const base = slice
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (let j = 0; j < base.length; j++) {
      norm += base[j];
      starts.push(i);
      ends.push(charEnd);
    }
    i = charEnd - 1;
  }

  return { norm, starts, ends };
}

/** Merges sorted or unsorted `[start, end)` ranges into non-overlapping sorted ranges. */
export function mergeRanges(ranges: MatchRange[]): MatchRange[] {
  if (ranges.length <= 1) return ranges.slice();
  const sorted = ranges
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 1) return sorted;
  const merged: MatchRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1]) {
      if (curr[1] > prev[1]) prev[1] = curr[1];
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

/**
 * Checks whether two normalized strings are within Damerau-Levenshtein distance <= 1
 * (single insertion, deletion, substitution, or adjacent transposition).
 */
export function isWithinEditDistanceOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;

  let i = 0;
  while (i < la && i < lb && a.charCodeAt(i) === b.charCodeAt(i)) {
    i++;
  }

  // Same length: either single substitution or adjacent transposition.
  if (la === lb) {
    // Check adjacent transposition at i, i+1
    if (
      i + 1 < la &&
      a.charCodeAt(i) === b.charCodeAt(i + 1) &&
      a.charCodeAt(i + 1) === b.charCodeAt(i)
    ) {
      for (let k = i + 2; k < la; k++) {
        if (a.charCodeAt(k) !== b.charCodeAt(k)) return false;
      }
      return true;
    }
    // Check single substitution at i
    for (let k = i + 1; k < la; k++) {
      if (a.charCodeAt(k) !== b.charCodeAt(k)) return false;
    }
    return true;
  }

  // Differ by 1: single insertion or deletion at i.
  const longer = la > lb ? a : b;
  const shorter = la > lb ? b : a;
  for (let k = i; k < shorter.length; k++) {
    if (longer.charCodeAt(k + 1) !== shorter.charCodeAt(k)) return false;
  }
  return true;
}

interface InternalTokenMatch {
  score: number;
  /** Matched character indices in the normalized string. */
  indices: number[];
}

function findBestSubstringMatch(
  token: string,
  text: string,
): InternalTokenMatch | null {
  let idx = text.indexOf(token);
  if (idx === -1) return null;

  // Prefer the best occurrence (exact full match > prefix > word boundary > earlier).
  let bestIdx = idx;
  let bestScore = -Infinity;

  while (idx !== -1) {
    let score = 72;
    if (text === token) {
      score = 130;
    } else if (idx === 0) {
      score = 112;
    } else if (isWordBoundary(text, idx)) {
      score = 96;
    }
    // Bonus if the match also ends at a word boundary.
    const endIdx = idx + token.length;
    if (endIdx === text.length || isSeparator(text[endIdx])) {
      score += 8;
    }
    // Slight preference for earlier occurrence and shorter target (capped for long body haystacks).
    score -= Math.min(idx * 0.25, 12);
    score -= Math.min(text.length * 0.12, 8);

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
    idx = text.indexOf(token, idx + 1);
  }

  const indices: number[] = [];
  for (let k = 0; k < token.length; k++) {
    indices.push(bestIdx + k);
  }
  return { score: bestScore, indices };
}

/**
 * Finds the best subsequence alignment of `token` in `text`, rewarding
 * word-boundary/acronym hits, consecutive runs, and compact spans, while
 * rejecting noisy sparse subsequences across unrelated words.
 */
function findBestSubsequenceMatch(
  token: string,
  text: string,
): InternalTokenMatch | null {
  const m = token.length;
  const n = text.length;
  if (m === 0 || m > n) return null;
  if (m === 1) return null; // Single-char matches are handled by substring only.

  // Quick existence check before doing DP/alignment work.
  let scan = 0;
  for (let i = 0; i < m; i++) {
    scan = text.indexOf(token[i], scan);
    if (scan === -1) return null;
    scan++;
  }

  // Prefer DP for typical UI titles/subtitles (fast & exact); fall back to
  // boundary-preferring greedy for very long haystacks.
  let matchedIndices: number[] | null = null;
  let rawScore = -Infinity;

  if (m <= 24 && n <= 160) {
    const NEG = -1e9;
    // dp[i][j] = best score matching token[0..i] ending at text[j]
    const dp = new Float64Array(m * n);
    const prev = new Int16Array(m * n);
    dp.fill(NEG);
    prev.fill(-1);

    for (let j = 0; j < n; j++) {
      if (text.charCodeAt(j) === token.charCodeAt(0)) {
        const boundary = isWordBoundary(text, j);
        dp[j] = (boundary ? 24 : 6) - Math.min(j * 0.35, 14);
      }
    }

    for (let i = 1; i < m; i++) {
      const ch = token.charCodeAt(i);
      const rowOffset = i * n;
      const prevRowOffset = (i - 1) * n;

      // Track best predecessor score across k < j
      let bestPrevScore = NEG;
      let bestPrevIdx = -1;

      for (let j = i; j < n; j++) {
        // Candidate k = j - 1 becomes available for non-consecutive transitions
        const prevScoreAtJm1 = dp[prevRowOffset + (j - 1)];
        if (prevScoreAtJm1 > NEG / 2) {
          // Discount previous best by 1 for each step further
          if (bestPrevScore - 1 < prevScoreAtJm1) {
            bestPrevScore = prevScoreAtJm1;
            bestPrevIdx = j - 1;
          } else {
            bestPrevScore -= 1;
          }
        } else if (bestPrevIdx !== -1) {
          bestPrevScore -= 1;
        }

        if (text.charCodeAt(j) !== ch) continue;

        const boundary = isWordBoundary(text, j);
        let bestForCell = NEG;
        let chosenPrev = -1;

        // Option 1: consecutive match (k = j - 1)
        if (prevScoreAtJm1 > NEG / 2) {
          const cand = prevScoreAtJm1 + 16 + (boundary ? 8 : 0);
          if (cand > bestForCell) {
            bestForCell = cand;
            chosenPrev = j - 1;
          }
        }

        // Option 2: non-consecutive match from best predecessor
        if (bestPrevIdx !== -1 && bestPrevIdx < j - 1) {
          const gap = j - bestPrevIdx - 1;
          const gapPenalty = Math.min(gap * 2.2, 18);
          const cand =
            dp[prevRowOffset + bestPrevIdx] + (boundary ? 22 : 4) - gapPenalty;
          if (cand > bestForCell) {
            bestForCell = cand;
            chosenPrev = bestPrevIdx;
          }
        }

        // Also check direct word-boundary predecessor if bestPrevIdx wasn't optimal
        // due to the capped gap penalty.
        if (boundary) {
          for (let k = i - 1; k < j - 1; k++) {
            const pk = dp[prevRowOffset + k];
            if (pk <= NEG / 2) continue;
            const gap = j - k - 1;
            const gapPenalty = Math.min(gap * 2.2, 18);
            const cand = pk + 22 - gapPenalty;
            if (cand > bestForCell) {
              bestForCell = cand;
              chosenPrev = k;
            }
          }
        }

        dp[rowOffset + j] = bestForCell;
        prev[rowOffset + j] = chosenPrev;
      }
    }

    let bestEnd = -1;
    const lastRow = (m - 1) * n;
    for (let j = m - 1; j < n; j++) {
      if (dp[lastRow + j] > rawScore) {
        rawScore = dp[lastRow + j];
        bestEnd = j;
      }
    }

    if (bestEnd === -1 || rawScore <= NEG / 2) return null;

    matchedIndices = new Array<number>(m);
    let cur = bestEnd;
    for (let i = m - 1; i >= 0; i--) {
      matchedIndices[i] = cur;
      cur = prev[i * n + cur];
    }
  } else {
    // Greedy fallback for very long haystacks: prefer word boundaries.
    matchedIndices = new Array<number>(m);
    let pos = 0;
    for (let i = 0; i < m; i++) {
      const ch = token[i];
      let chosen = -1;
      let firstFound = -1;
      for (let j = pos; j < n; j++) {
        if (text[j] === ch) {
          if (firstFound === -1) firstFound = j;
          if (isWordBoundary(text, j)) {
            chosen = j;
            break;
          }
        }
      }
      if (chosen === -1) chosen = firstFound;
      if (chosen === -1) return null;
      matchedIndices[i] = chosen;
      pos = chosen + 1;
    }
    rawScore = 30;
  }

  // Cohesion & quality gate to prevent noisy sparse subsequences across unrelated words.
  const firstIdx = matchedIndices[0];
  const lastIdx = matchedIndices[m - 1];
  const span = lastIdx - firstIdx + 1;

  let crossesSeparator = false;
  for (let k = firstIdx; k <= lastIdx; k++) {
    if (isSeparator(text[k])) {
      crossesSeparator = true;
      break;
    }
  }

  let boundaryCount = 0;
  let consecutiveCount = 0;
  let allBoundaryOrConsecutive = true;
  for (let i = 0; i < m; i++) {
    const idx = matchedIndices[i];
    const isBound = isWordBoundary(text, idx);
    const isConsec = i > 0 && idx === matchedIndices[i - 1] + 1;
    if (isBound) boundaryCount++;
    if (isConsec) consecutiveCount++;
    if (!isBound && !isConsec) {
      allBoundaryOrConsecutive = false;
    }
  }

  const isPureAcronym = boundaryCount === m;
  const isSameWord = !crossesSeparator && span <= Math.max(m * 2 + 2, 6);
  const isCompactMixed =
    span <= Math.ceil(m * 2.5) + 1 &&
    boundaryCount + consecutiveCount >= Math.ceil(m * 0.5);

  // Reject weak 2-char matches that aren't acronym, same-word, or compact with a boundary.
  if (m === 2) {
    if (!isPureAcronym && !isSameWord && !(boundaryCount >= 1 && span <= 5)) {
      return null;
    }
  } else if (
    !isPureAcronym &&
    !allBoundaryOrConsecutive &&
    !isSameWord &&
    !isCompactMixed
  ) {
    return null;
  }

  let score = 46;
  if (isPureAcronym) {
    score += 36;
  } else if (allBoundaryOrConsecutive) {
    score += 24;
  } else if (isSameWord) {
    score += 18;
  }
  score += boundaryCount * 4 + consecutiveCount * 3;
  score -= Math.min((span - m) * 1.4, 20);
  score -= Math.min(text.length * 0.12, 18);
  if (rawScore > 0) {
    score += Math.min(rawScore * 0.15, 16);
  }

  return { score: Math.max(10, score), indices: matchedIndices };
}

/**
 * Single-character typo match (Damerau-Levenshtein distance <= 1) for longer tokens (>= 4 chars).
 * Checks each word and word prefix in `text`.
 */
function findBestTypoMatch(
  token: string,
  text: string,
): InternalTokenMatch | null {
  const m = token.length;
  if (m < 4) return null;

  let bestScore = -Infinity;
  let bestStart = -1;
  let bestEnd = -1;

  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && isSeparator(text[i])) i++;
    if (i >= n) break;
    const start = i;
    while (i < n && !isSeparator(text[i])) i++;
    const end = i;
    const wordLen = end - start;
    if (wordLen < m - 1) continue;

    const word = text.slice(start, end);
    let matchedEnd = -1;
    let exactWord = false;

    if (Math.abs(wordLen - m) <= 1 && isWithinEditDistanceOne(token, word)) {
      matchedEnd = end;
      exactWord = true;
    } else if (wordLen > m) {
      // Allow prefix typo match on longer words (e.g. "confgi" -> "configuracoes").
      if (isWithinEditDistanceOne(token, word.slice(0, m))) {
        matchedEnd = start + m;
      } else if (
        wordLen >= m + 1 &&
        isWithinEditDistanceOne(token, word.slice(0, m + 1))
      ) {
        matchedEnd = start + m + 1;
      }
    }

    if (matchedEnd !== -1) {
      const score =
        (exactWord ? 38 : 30) +
        (start === 0 ? 6 : 0) -
        Math.min(start * 0.15, 8) -
        Math.min(text.length * 0.1, 12);
      if (score > bestScore) {
        bestScore = score;
        bestStart = start;
        bestEnd = matchedEnd;
      }
    }
  }

  if (bestStart === -1) return null;
  const indices: number[] = [];
  for (let k = bestStart; k < bestEnd; k++) {
    indices.push(k);
  }
  return { score: Math.max(8, bestScore), indices };
}

function matchTokenNormalized(
  token: string,
  normText: string,
): InternalTokenMatch | null {
  if (!token || !normText) return null;
  const sub = findBestSubstringMatch(token, normText);
  if (sub) return sub;
  const seq = findBestSubsequenceMatch(token, normText);
  if (seq) return seq;
  return findBestTypoMatch(token, normText);
}

/**
 * Fast corpus scorer over a pre-normalized string (zero `String.prototype.normalize` calls).
 * Returns a deterministic positive score when every query token matches, or `null`.
 */
export function fuzzyScoreNormalized(
  qWords: readonly string[],
  normText: string,
): number | null {
  if (qWords.length === 0) return 0;
  if (!normText) return null;

  let total = 0;
  for (let i = 0; i < qWords.length; i++) {
    const res = matchTokenNormalized(qWords[i], normText);
    if (!res) return null;
    total += res.score;
  }
  return total / qWords.length;
}

/**
 * Scores a single already-normalized query token against a pre-normalized string.
 */
export function fuzzyScoreSingleToken(
  token: string,
  normText: string,
): number | null {
  const res = matchTokenNormalized(token, normText);
  return res ? res.score : null;
}

/**
 * Matches normalized `qWords` against an original display string `rawText` and returns
 * the score and merged `[start, end)` highlight ranges in `rawText`'s UTF-16 coordinates.
 */
export function fuzzyMatchDisplay(
  qWords: readonly string[],
  rawText: string,
): FuzzyMatchResult | null {
  if (qWords.length === 0 || !rawText) return null;
  const { norm, starts, ends } = normalizeWithMap(rawText);
  if (!norm) return null;

  let total = 0;
  let matchedCount = 0;
  const rawRanges: MatchRange[] = [];

  for (let i = 0; i < qWords.length; i++) {
    const res = matchTokenNormalized(qWords[i], norm);
    if (!res) continue;
    matchedCount++;
    total += res.score;
    for (let k = 0; k < res.indices.length; k++) {
      const idx = res.indices[k];
      if (idx >= 0 && idx < starts.length) {
        rawRanges.push([starts[idx], ends[idx]]);
      }
    }
  }

  if (matchedCount === 0) return null;
  return {
    score: total / matchedCount,
    ranges: mergeRanges(rawRanges),
  };
}
